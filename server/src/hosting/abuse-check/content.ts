import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  CONTENT_RULES,
  EXECUTABLE_LINK_RE,
  MINER_RE,
  PHISHING_BRAND_RE,
} from "./rules.js";
import type { HostingAbuseFinding } from "./types.js";

/**
 * Чтение и разбор файлов опубликованного релиза для автопроверки.
 *
 * Берём только HTML (до 12 файлов, каждый до 512 КиБ), каталог `_webnestdev` и скрытые
 * каталоги пропускаем. Сеть для этого не нужна: проверяется именно то, что лежит в релизе
 * и отдаётся посетителям.
 */

const MAX_HTML_FILES = 12;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 6_000;
const MAX_EVIDENCE_CHARS = 180;

export type ReleasePage = {
  /** Путь внутри релиза, например `index.html` или `about/index.html`. */
  path: string;
  /** Путь в адресе сайта: `/`, `/about/` или `/page.html`. */
  urlPath: string;
  title: string;
  text: string;
  html: string;
};

export type ReleaseContent = {
  pages: ReleasePage[];
  combinedText: string;
  htmlFiles: string[];
};

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&laquo;/gi, "«")
    .replace(/&raquo;/gi, "»")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&amp;/gi, "&");
}

function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ")
      .replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, " ")
      .replace(/<template\b[\s\S]*?<\/template\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
}

function htmlTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  return match ? visibleText(match[1] ?? "").slice(0, 200) : "";
}

function urlPathFor(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized === "index.html" || normalized === "index.htm") return "/";
  if (normalized.endsWith("/index.html") || normalized.endsWith("/index.htm")) {
    return "/" + normalized.replace(/\/index\.html?$/i, "") + "/";
  }
  return "/" + normalized.replace(/^\/+/, "");
}

function truncateText(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) + "…" : value;
}

async function collectHtmlFiles(root: string, depth = 0): Promise<string[]> {
  if (depth > 10) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (files.length >= MAX_HTML_FILES) break;
    if (entry.name.startsWith(".") || entry.name === "_webnestdev" || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectHtmlFiles(full, depth + 1));
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files.slice(0, MAX_HTML_FILES);
}

export async function readReleaseContent(root: string): Promise<ReleaseContent> {
  const rootInfo = await lstat(root).catch(() => null);
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) {
    return { pages: [], combinedText: "", htmlFiles: [] };
  }
  const htmlFiles = await collectHtmlFiles(root);
  const pages: ReleasePage[] = [];
  for (const file of htmlFiles) {
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink() || info.size > MAX_HTML_BYTES) continue;
    const html = await readFile(file, "utf8").catch(() => "");
    if (!html) continue;
    const relative = path.relative(root, file).replace(/\\/g, "/");
    pages.push({
      path: relative,
      urlPath: urlPathFor(relative),
      title: htmlTitle(html),
      text: truncateText(visibleText(html), MAX_TEXT_CHARS),
      html,
    });
  }
  const combinedText = truncateText(
    pages.map(page => (page.title ? page.title + "\n" : "") + page.text).join("\n\n"),
    MAX_TEXT_CHARS * 2,
  );
  return { pages, combinedText, htmlFiles: pages.map(page => page.path) };
}

function evidenceAround(text: string, index: number, match: string): string {
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + Math.max(match.length, 1) + 80);
  return truncateText(text.slice(start, end).replace(/\s+/g, " ").trim(), MAX_EVIDENCE_CHARS);
}

function hostOfUrl(value: string): string | null {
  try {
    return new URL(value, "https://placeholder.invalid").hostname.toLowerCase();
  } catch {
    return null;
  }
}

type FormInfo = {
  action: string;
  actionHost: string | null;
  hasPassword: boolean;
  hasCard: boolean;
};

function formsIn(html: string): FormInfo[] {
  const forms: FormInfo[] = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = formRe.exec(html))) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const actionMatch = /\baction\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const action = (actionMatch?.[1] ?? actionMatch?.[2] ?? actionMatch?.[3] ?? "").trim();
    const hasPassword = /<input\b[^>]*\btype\s*=\s*["']?password/i.test(body);
    const hasCard = /<input\b[^>]*(?:autocomplete\s*=\s*["']?(?:cc-number|cc-csc)|name\s*=\s*["']?(?:cc-number|cc-csc|card[-_]?number|cvv|cvc))/i.test(body);
    const actionHost = /^(?:https?:)?\/\//i.test(action) ? hostOfUrl(action) : null;
    forms.push({ action, actionHost, hasPassword, hasCard });
  }
  // Поля вне <form> тоже встречаются в поддельных страницах (форма собирается скриптом).
  const outside = html.replace(/<form\b[\s\S]*?<\/form\s*>/gi, " ");
  const loosePassword = /<input\b[^>]*\btype\s*=\s*["']?password/i.test(outside);
  const looseCard = /<input\b[^>]*(?:autocomplete\s*=\s*["']?(?:cc-number|cc-csc)|name\s*=\s*["']?(?:cc-number|cc-csc|card[-_]?number|cvv|cvc))/i.test(outside);
  if (loosePassword && !forms.some(form => form.hasPassword)) {
    forms.push({ action: "", actionHost: null, hasPassword: true, hasCard: looseCard });
  }
  return forms;
}

/**
 * Локальные правила по содержимому релиза. `siteHosts` — домены самого сайта (поддомен
 * платформы и, если известны, свои домены): отправка формы на другой домен считается чужой.
 */
export function scanReleaseContent(
  content: ReleaseContent,
  options: { siteHosts?: string[] } = {},
): HostingAbuseFinding[] {
  const siteHosts = new Set((options.siteHosts ?? []).map(host => host.toLowerCase()));
  const findings: HostingAbuseFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: HostingAbuseFinding) => {
    const key = finding.source + "|" + finding.severity + "|" + finding.category + "|" + finding.title;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };

  for (const page of content.pages) {
    const text = (page.title ? page.title + "\n" : "") + page.text;
    for (const rule of CONTENT_RULES) {
      const match = rule.pattern.exec(text);
      if (!match) continue;
      add({
        source: "heuristics",
        severity: rule.severity,
        category: rule.category,
        title: rule.title,
        evidence: evidenceAround(text, match.index, match[0]),
      });
    }

    const forms = formsIn(page.html);
    for (const form of forms) {
      const external = Boolean(form.actionHost && siteHosts.size > 0 && !siteHosts.has(form.actionHost));
      if (external && form.hasPassword) {
        add({
          source: "heuristics",
          severity: "critical",
          category: "phishing",
          title: "Форма отправляет пароль на чужой сайт",
          evidence: truncateText("Страница " + page.urlPath + ", action=\"" + form.action + "\"", MAX_EVIDENCE_CHARS),
        });
      }
      if (external && form.hasCard) {
        add({
          source: "heuristics",
          severity: "critical",
          category: "phishing",
          title: "Форма отправляет данные банковской карты на чужой сайт",
          evidence: truncateText("Страница " + page.urlPath + ", action=\"" + form.action + "\"", MAX_EVIDENCE_CHARS),
        });
      }
    }
    // Название бренда рядом с полем пароля — признак поддельной формы входа. Обычный магазин
    // с оплатой картой (ЮKassa, Робокасса, CloudPayments, Тинькофф и т.п.) сюда не попадает:
    // для него достаточно критической проверки action формы, а не предупреждения.
    const hasPasswordField = forms.some(form => form.hasPassword);
    if (hasPasswordField) {
      const brand = PHISHING_BRAND_RE.exec(text);
      if (brand) {
        add({
          source: "heuristics",
          severity: "warning",
          category: "phishing",
          title: "Страница похожа на поддельную форму входа известного сервиса",
          evidence: evidenceAround(text, brand.index, brand[0]),
        });
      }
    }

    const miner = MINER_RE.exec(page.html);
    if (miner) {
      add({
        source: "heuristics",
        severity: "critical",
        category: "malware",
        title: "Страница подключает скрипт майнинга криптовалюты",
        evidence: evidenceAround(page.html, miner.index, miner[0]),
      });
    }
    const executable = EXECUTABLE_LINK_RE.exec(page.html);
    if (executable) {
      add({
        source: "heuristics",
        severity: "warning",
        category: "malware",
        title: "Ссылка на скачивание исполняемого файла",
        evidence: truncateText("Страница " + page.urlPath + ": " + executable[1], MAX_EVIDENCE_CHARS),
      });
    }
    const obfuscated = /eval\s*\(\s*(?:atob|unescape)\s*\(/i.exec(page.html);
    if (obfuscated) {
      add({
        source: "heuristics",
        severity: "warning",
        category: "malware",
        title: "Обфусцированный код на странице",
        evidence: evidenceAround(page.html, obfuscated.index, obfuscated[0]),
      });
    }
  }
  return findings.slice(0, 24);
}
