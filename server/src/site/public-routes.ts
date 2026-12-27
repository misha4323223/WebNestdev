import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Адреса, у которых есть готовый HTML: что отдать файлом, что перенаправить, а что — 404.
 *
 * Список берётся из манифеста сборки (`dist/site-routes.json`), который пишет
 * `scripts/prerender.mjs` из карты страниц фронтенда. Второго списка адресов на сервере нет:
 * новая статья попадает в sitemap, в готовый HTML и в эту политику одной правкой данных.
 *
 * Если манифеста нет (сборка без пререндера, `vite dev`), сервер ведёт себя как раньше и отдаёт
 * панель на любой адрес — иначе локальная сборка без пререндера отдавала бы 404 на всё.
 */
export type PublicSite = {
  /** false — манифеста нет: политика адресов не применяется. */
  known: boolean;
  pages: Set<string>;
  notFoundHtml: string | null;
};

export type PanelDecision =
  | { kind: "page"; file: string }
  | { kind: "shell" }
  | { kind: "redirect"; location: string }
  | { kind: "notFound" };

const MANIFEST = "site-routes.json";

/**
 * Как эти адреса иногда называют поисковики и ИИ-ответы — не по ссылкам сайта, а по смыслу
 * заголовков («vibecoding» вместо «vibe-coding», «generator-lendingov» вместо «landing-ai»).
 * Сами по себе они не страницы: 301 ведёт на настоящую посадочную страницу, чтобы человек
 * по такой ссылке не попадал в 404. Цель берётся из манифеста: исчезла страница — исчез и 301.
 */
const PAGE_ALIASES = new Map<string, string>([
  ["/vibecoding", "/vibe-coding"],
  ["/sozdat-sajt-nejrosetyu", "/sozdat-sajt-besplatno"],
  ["/generator-lendingov", "/landing-ai"],
  ["/internet-magazin-s-ai", "/internet-magazin-ai"],
  ["/oblachnaya-ide-s-ai", "/ai-ide"],
  ["/tarify", "/pricing"],
  ["/tariffs", "/pricing"],
]);

export function loadPublicSite(rootDir: string): PublicSite {
  const pages = new Set<string>();
  let known = false;
  try {
    const raw = JSON.parse(readFileSync(path.join(rootDir, MANIFEST), "utf8")) as { pages?: unknown };
    for (const item of Array.isArray(raw.pages) ? raw.pages : []) {
      if (typeof item === "string" && item.startsWith("/")) pages.add(item);
    }
    known = true;
  } catch {
    // Нет манифеста или он битый — работаем по старой схеме (см. комментарий выше).
  }
  let notFoundHtml: string | null = null;
  try {
    notFoundHtml = readFileSync(path.join(rootDir, "404.html"), "utf8");
  } catch {
    notFoundHtml = null;
  }
  return { known, pages, notFoundHtml };
}

/** Адрес в том написании, в котором он есть на сайте: точное совпадение или нижний регистр. */
function canonicalPath(site: PublicSite, pathname: string): string | null {
  if (site.pages.has(pathname)) return pathname;
  const lower = pathname.toLowerCase();
  return site.pages.has(lower) ? lower : null;
}

export function decidePublicRequest(site: PublicSite, rawUrl: string, publicOrigin = ""): PanelDecision {
  const withoutHash = rawUrl.split("#")[0] ?? rawUrl;
  const queryAt = withoutHash.indexOf("?");
  const pathname = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const query = queryAt === -1 ? "" : withoutHash.slice(queryAt);

  // `/favicon.ico` браузер спрашивает всегда, а иконка лежит под своим адресом.
  if (pathname === "/favicon.ico") return { kind: "redirect", location: "/brand/nestdev-icon-64.png" };

  // Один вариант косой черты и регистра на весь сайт: `/blog/` и `/Blog` — не отдельные страницы.
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  // `/home` — старый адрес, отдельного документа у него нет. Без JavaScript это была бы
  // вторая копия лендинга, поэтому 301 на публичную главную. В production publicOrigin задаёт
  // `WEBNESTDEV_SITE_DOMAIN`: краулер и `curl -I` получают абсолютный Location https://nestdev.ru/.
  if (trimmed.toLowerCase() === "/home") {
    const origin = publicOrigin.trim().replace(/\/+$/, "");
    return { kind: "redirect", location: (origin ? origin : "") + "/" + query };
  }
  // `/app` — домашняя страница после входа. Отдельного публичного документа нет: отдаём
  // шаблон приложения с noindex, а гостя клиент возвращает на лендинг. `/app/` и `/App`
  // ведут на канонический адрес.
  if (trimmed.toLowerCase() === "/app") {
    return pathname === "/app" ? { kind: "shell" } : { kind: "redirect", location: "/app" + query };
  }
  if (!site.known) return { kind: "shell" };

  const canonical = canonicalPath(site, trimmed);
  if (canonical && canonical !== pathname) return { kind: "redirect", location: canonical + query };
  if (canonical) return { kind: "page", file: canonical === "/" ? "index.html" : canonical.slice(1) + "/index.html" };
  const aliasTarget = PAGE_ALIASES.get(trimmed.toLowerCase());
  if (aliasTarget && site.pages.has(aliasTarget)) return { kind: "redirect", location: aliasTarget + query };
  // Главная без записи в манифесте (старая сборка) остаётся шаблоном приложения.
  // `/canvas/<id>` — отдельная вкладка канваса предпросмотра, тоже страница приложения.
  // `/enterprise` — вход в «Бизнес» по ссылке из письма (`?token=...`): страница приложения.
  if (pathname === "/" || pathname === "/enterprise" || /^\/canvas\/[a-z0-9][a-z0-9-]{0,62}\/?$/i.test(pathname)) {
    return { kind: "shell" };
  }
  return { kind: "notFound" };
}
