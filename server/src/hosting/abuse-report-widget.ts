import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getPlatformEnv } from "../platform/platform-env.js";

/**
 * Ссылка «Пожаловаться» на страницах, опубликованных на поддомене платформы.
 *
 * Скрипт ставится в `_webnestdev/` готового релиза (как API-мост) и подключается к каждому
 * HTML. На своём домене пользователя он ничего не делает: проверка `location.hostname`
 * сравнивает имя с доменом публикации и его поддоменами. Поэтому один и тот же релиз
 * безопасно отдаётся и на `*.host.nestdev.ru`, и на custom domain, где репутацией
 * распоряжается владелец домена.
 *
 * Ссылка ведёт на форму жалобы `/legal/abuse` на сайте платформы (`PLATFORM_URL`, по
 * умолчанию `https://nestdev.ru`) и передаёт адрес текущей страницы. Она добавляется в
 * подвал сайта (`footer` или `[role="contentinfo"]`), а если подвала нет — в конец
 * страницы отдельным блоком. Ссылка не закреплена на экране и не мешает содержимому.
 * Виджет живёт в Shadow DOM, чтобы стили чужого сайта не ломали ссылку.
 */

export const REPORT_WIDGET_DIR = "_webnestdev";
export const REPORT_WIDGET_PATH = "/_webnestdev/report.js";
export const REPORT_WIDGET_ID = "webnestdev-report-host";
const DEFAULT_PLATFORM_URL = "https://nestdev.ru";
const TAG_RE = /<script\b[^>]*src=["']\/_webnestdev\/report\.js["'][^>]*>\s*<\/script>/i;

/** Адрес формы жалобы на платформе. Чужие схемы и относительные пути не принимаются. */
export function platformReportUrl(raw: string | undefined = getPlatformEnv("PLATFORM_URL")): string {
  const fallback = DEFAULT_PLATFORM_URL + "/legal/abuse";
  const value = (raw ?? "").trim();
  if (!value) return fallback;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return fallback;
    return url.origin + "/legal/abuse";
  } catch {
    return fallback;
  }
}

export function reportWidgetSource(input: { publicDomain: string; reportUrl: string }): string {
  const publicDomain = input.publicDomain.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  const reportUrl = input.reportUrl;
  return `/* WebnestDev: ссылка «Пожаловаться» только на поддоменах публикации. */
(function () {
  "use strict";
  var publicDomain = ${JSON.stringify(publicDomain)};
  var reportUrl = ${JSON.stringify(reportUrl)};
  var host = String(location.hostname || "").toLowerCase();
  if (!publicDomain) return;
  if (host !== publicDomain && host.slice(-publicDomain.length - 1) !== "." + publicDomain) return;

  function reportHref() {
    return reportUrl + "?url=" + encodeURIComponent(location.href) + "#complaint";
  }

  function mount() {
    if (!document.body || document.getElementById("${REPORT_WIDGET_ID}")) return;
    var footer = document.querySelector("footer, [role='contentinfo']");
    if (!footer) {
      // Подвала нет — ставим ссылку в конец страницы отдельным блоком, а не поверх содержимого.
      footer = document.createElement("footer");
      footer.id = "webnestdev-report-footer";
      footer.style.cssText = "display:block;padding:12px 16px;text-align:center;";
      document.body.appendChild(footer);
    }
    var box = document.createElement("span");
    box.id = "${REPORT_WIDGET_ID}";
    box.style.cssText = "display:inline-block;margin-left:8px;";
    var root = typeof box.attachShadow === "function" ? box.attachShadow({ mode: "open" }) : box;
    var link = document.createElement("a");
    link.href = reportHref();
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Пожаловаться";
    link.title = "Сообщить о нарушении на этой странице";
    link.setAttribute("aria-label", "Пожаловаться на содержимое страницы");
    var linkStyle = "display:inline-block;padding:2px 0;border:0;background:none;color:inherit;font:inherit;font-size:12px;line-height:1.5;text-decoration:underline;text-underline-offset:2px;opacity:.72;";
    if (root === box) {
      link.style.cssText = linkStyle;
    } else {
      var style = document.createElement("style");
      style.textContent = "a{" + linkStyle + "}a:hover,a:focus{opacity:1;}@media print{*{display:none!important}}";
      root.appendChild(style);
    }
    link.addEventListener("click", function () { link.href = reportHref(); });
    root.appendChild(link);
    footer.appendChild(box);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();`;
}

async function htmlFiles(root: string, depth = 0): Promise<string[]> {
  if (depth > 16) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name === REPORT_WIDGET_DIR || entry.isSymbolicLink()) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await htmlFiles(full, depth + 1));
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function injectTag(html: string) {
  if (TAG_RE.test(html)) return html;
  const tag = '<script src="' + REPORT_WIDGET_PATH + '"></script>';
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + "\n" + tag + html.slice(at);
  }
  const bodyClose = html.search(/<\/body\s*>/i);
  if (bodyClose >= 0) return html.slice(0, bodyClose) + tag + "\n" + html.slice(bodyClose);
  return html;
}

/**
 * Ставит виджет в staging-копию релиза, а не в проект. Возвращает `true`, если файл
 * скрипта или хотя бы один HTML изменились: вызывающий код после этого пересчитывает
 * манифест, потому что размер и sha256 файлов изменились.
 */
export async function installAbuseReportWidget(
  dir: string,
  options: { publicDomain: string; reportUrl?: string },
): Promise<boolean> {
  const root = await lstat(dir).catch(() => null);
  if (!root?.isDirectory() || root.isSymbolicLink()) return false;
  const widgetDir = path.join(dir, REPORT_WIDGET_DIR);
  await mkdir(widgetDir, { recursive: true, mode: 0o755 });
  const scriptFile = path.join(widgetDir, "report.js");
  const source = reportWidgetSource({
    publicDomain: options.publicDomain,
    reportUrl: options.reportUrl ?? platformReportUrl(),
  });
  let changed = false;
  const existing = await readFile(scriptFile, "utf8").catch(() => null);
  if (existing !== source) {
    await writeFile(scriptFile, source, { encoding: "utf8", mode: 0o644 });
    changed = true;
  }
  for (const file of await htmlFiles(dir)) {
    const html = await readFile(file, "utf8");
    const next = injectTag(html);
    if (next !== html) {
      await writeFile(file, next, { encoding: "utf8" });
      changed = true;
    }
  }
  return changed;
}
