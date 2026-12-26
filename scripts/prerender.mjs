/**
 * Готовый HTML для публичных адресов после `vite build`.
 *
 * Собирает серверный бандл `src/entry-server.tsx`, рендерит каждый адрес из карты страниц в
 * шаблон `dist/index.html` и кладёт рядом `404.html`, `sitemap.xml` и манифест `site-routes.json`.
 * Манифест читает сервер (`server/src/site/public-routes.ts`): по нему он решает, какой адрес
 * отдать файлом, какой — 301, а какой — 404.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadLastmod, mergeLastmod } from "./page-lastmod.mjs";

const root = process.cwd();
const dist = path.join(root, "dist");
const templatePath = path.join(dist, "index.html");
const ssrDir = path.join(root, "dist-ssr");

if (!existsSync(templatePath)) {
  console.error("[prerender] нет dist/index.html: сначала соберите клиент (vite build)");
  process.exit(1);
}

const vite = path.join(root, "node_modules", "vite", "bin", "vite.js");
const build = spawnSync(
  process.execPath,
  [vite, "build", "--ssr", "src/entry-server.tsx", "--outDir", "dist-ssr", "--emptyOutDir", "--logLevel", "warn"],
  { cwd: root, stdio: "inherit" },
);
if (build.status !== 0) process.exit(build.status ?? 1);

const { buildPublicPages, renderPage, renderNotFound, renderSitemap, siteManifest, renderLlmsTxt, renderLlmsFullTxt } =
  await import(pathToFileURL(path.join(ssrDir, "entry-server.js")).href);

const template = readFileSync(templatePath, "utf8");
// Дата изменения — по последнему коммиту, который трогал страницу (или из PAGE_LASTMOD в CI).
const pages = mergeLastmod(buildPublicPages(), loadLastmod(root));

for (const page of pages) {
  const dir = path.join(dist, ...page.path.split("/").filter(Boolean));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "index.html"), renderPage(page, template));
}

writeFileSync(path.join(dist, "404.html"), renderNotFound(template));
writeFileSync(path.join(dist, "sitemap.xml"), renderSitemap(pages));
writeFileSync(path.join(dist, "site-routes.json"), siteManifest());
writeFileSync(path.join(dist, "llms.txt"), renderLlmsTxt());
writeFileSync(path.join(dist, "llms-full.txt"), renderLlmsFullTxt());

console.log("[prerender] страниц: " + pages.length + " + 404.html, sitemap.xml, site-routes.json, llms.txt, llms-full.txt");
