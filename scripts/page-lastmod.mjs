/**
 * Дата изменения публичных страниц по истории git.
 *
 * `lastmod` в sitemap помогает Google и Яндексу понять, что страница обновилась. Дата,
 * вписанная в данные руками, устаревает при первой же правке, поэтому перед сборкой она
 * уточняется по последнему коммиту, который трогал содержимое страницы.
 *
 * Страницы блога, посадочные и документы лежат в общих файлах данных, поэтому для них
 * дата считается по строкам нужного блока (через `git blame`), а не по файлу целиком:
 * правка одной статьи не должна менять дату остальных. Общие шаблоны и стили учитываются
 * у всех страниц группы — их изменение тоже меняет страницу.
 *
 * Запуск: `node scripts/page-lastmod.mjs --json` печатает карту «адрес → дата».
 * В CI карта передаётся в Docker-сборку аргументом `PAGE_LASTMOD`; локально пререндер
 * вызывает `computePageLastmod` сам. Без git (например, в образе без `.git`) карта пустая,
 * и остаются даты из данных.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const LANDINGS_DATA = "src/features/landing-pages/landing-pages.ts";
const BLOG_DATA = "src/features/blog/blog-posts.ts";
const LEGAL_CONTENT = "src/features/legal/legal-docs.ts";
const LEGAL_META = "src/lib/legal.ts";

/** Общие файлы: их правка меняет все страницы группы. */
const SHARED = {
  landing: ["src/features/landing-pages/LandingPageScreen.tsx", "src/features/landing-pages/landing-pages.css"],
  blog: ["src/features/blog/BlogScreen.tsx"],
  legal: ["src/features/legal/LegalScreen.tsx"],
};

/** Страницы с собственным экраном: адрес → файлы, из которых складывается страница. */
const FIXED_PAGES = {
  "/": [
    "src/features/landing/LandingScreen.tsx",
    "src/features/landing/landing.css",
    "src/features/landing-pages/landing-pages.css",
    "src/site/home-faq.ts",
    LANDINGS_DATA,
  ],
  "/pricing": ["src/features/pricing/pricing-data.ts", "src/features/pricing/PricingScreen.tsx"],
  "/showcase": ["src/features/showcase/showcase.ts", "src/features/showcase/ShowcaseScreen.tsx"],
  "/status": ["src/features/status/status.ts", "src/features/status/StatusPage.tsx"],
};

/** Строки `git blame --line-porcelain`: массив unix-времени коммита по номеру строки (с нуля). */
export function parseBlameDates(output) {
  let commitTime = 0;
  const dates = [];
  for (const line of output.split("\n")) {
    const header = /^[0-9a-f]{40} \d+ (\d+)(?: \d+)?$/.exec(line);
    if (header) {
      dates[Number(header[1]) - 1] = 0;
      continue;
    }
    const time = /^committer-time (\d+)$/.exec(line);
    if (time) {
      commitTime = Number(time[1]);
      // committer-time идёт после заголовка строки: заполняем все строки этого блока.
      for (let index = dates.length - 1; index >= 0 && dates[index] === 0; index -= 1) dates[index] = commitTime;
    }
  }
  return dates;
}

/** Диапазоны строк по якорям вида `key: "..."`: от строки якоря до следующего якоря. */
export function blockRanges(lines, anchor, options = {}) {
  const { from = 0, to = lines.length, prefix = "" } = options;
  const starts = [];
  for (let index = from; index < to; index += 1) {
    const match = anchor.exec(lines[index]);
    if (match) starts.push({ key: match[1], start: index });
  }
  return starts.map((item, position) => ({
    key: prefix + item.key,
    start: item.start,
    end: position + 1 < starts.length ? starts[position + 1].start - 1 : to - 1,
  }));
}

function isoDate(seconds) {
  return seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 10) : "";
}

function later(left, right) {
  if (!left) return right || "";
  if (!right) return left;
  return left > right ? left : right;
}

function readText(root, file) {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
}

function fileDate(root, file) {
  try {
    return execFileSync("git", ["log", "-1", "--format=%cs", "--", file], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function blameDates(root, file) {
  try {
    const output = execFileSync("git", ["blame", "--line-porcelain", "--", file], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return parseBlameDates(output);
  } catch {
    return [];
  }
}

function blockDates(root, file, anchor, options = {}) {
  const lines = readText(root, file).split("\n");
  const dates = blameDates(root, file);
  const result = {};
  for (const range of blockRanges(lines, anchor, options)) {
    let latest = "";
    for (let index = range.start; index <= range.end; index += 1) latest = later(latest, isoDate(dates[index] ?? 0));
    if (latest) result[range.key] = nowLatest(result[range.key], latest);
  }
  return result;
}

function nowLatest(left, right) {
  return later(left, right);
}

function applyGroupDates(map, dates, sharedRoot, sharedFiles) {
  for (const key of Object.keys(dates)) {
    let date = dates[key];
    for (const file of sharedFiles) date = later(date, fileDate(sharedRoot, file));
    map[key] = later(map[key], date);
  }
}

/** Карта «адрес страницы → дата последнего изменения (YYYY-MM-DD)». */
export function computePageLastmod(root) {
  const map = {};
  for (const [page, files] of Object.entries(FIXED_PAGES)) {
    let date = "";
    for (const file of files) date = later(date, fileDate(root, file));
    if (date) map[page] = date;
  }

  const landings = blockDates(root, LANDINGS_DATA, /^\s*path: "([^"]+)"/);
  applyGroupDates(map, landings, root, SHARED.landing);

  const posts = blockDates(root, BLOG_DATA, /^\s*slug: "([^"]+)"/, { prefix: "/blog/" });
  applyGroupDates(map, posts, root, SHARED.blog);

  const legalLines = readText(root, LEGAL_CONTENT).split("\n");
  const legalStart = legalLines.findIndex(line => line.startsWith("export const LEGAL_CONTENT"));
  const legalEnd = legalStart === -1 ? 0 : legalLines.findIndex((line, index) => index > legalStart && line === "};");
  const docs = legalStart === -1
    ? {}
    : blockDates(root, LEGAL_CONTENT, /^  ([a-z]+): \{$/, { from: legalStart, to: legalEnd === -1 ? legalLines.length : legalEnd, prefix: "/legal/" });
  const metaDates = blockDates(root, LEGAL_META, /^\s*id: "([a-z]+)"/, { prefix: "/legal/" });
  for (const [key, date] of Object.entries(metaDates)) docs[key] = later(docs[key], date);
  applyGroupDates(map, docs, root, SHARED.legal);

  // Хабы получают самую свежую дату своих материалов: список статей и документов меняется вместе с ними.
  const latestIn = (prefix) => Object.entries(map)
    .filter(([key]) => key.startsWith(prefix) && key !== prefix.slice(0, -1))
    .reduce((latest, [, date]) => later(latest, date), "");
  map["/blog"] = latestIn("/blog/");
  map["/legal"] = latestIn("/legal/");
  return Object.fromEntries(Object.entries(map).filter(([, date]) => date));
}

/** Уточняет даты страниц по карте: берётся более поздняя из даты данных и даты коммита. */
export function mergeLastmod(pages, map) {
  return pages.map(page => {
    const committed = map[page.path];
    if (!committed) return { ...page };
    return { ...page, lastmod: later(page.lastmod, committed) || undefined };
  });
}

/** Карта из окружения сборки (её передаёт CI в Docker) или из истории git. */
export function loadLastmod(root) {
  const raw = process.env.PAGE_LASTMOD?.trim();
  if (raw && raw.startsWith("{")) {
    try {
      return JSON.parse(raw);
    } catch {
      // Битый аргумент не должен ломать сборку: считаем даты по git.
    }
  }
  return computePageLastmod(root);
}

function main() {
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify(computePageLastmod(process.cwd())));
    return;
  }
  console.log("Запуск: node scripts/page-lastmod.mjs --json");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
