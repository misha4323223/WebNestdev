import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { applyNoStoreToReply,isFreshOnlyResponse } from "./cache-headers.js";
import { decidePublicRequest,loadPublicSite,type PublicSite } from "../site/public-routes.js";

/**
 * Раздача собранной панели — и единственное место, где решается, что можно кэшировать.
 *
 * Здесь это вынесено из index.ts не ради красоты: «после выкатки показывается старая версия» —
 * ошибка в этих нескольких строках, и её нужно уметь проверить тестом (см. panel-static.test.ts),
 * а не глазами на ВМ. Проверка идёт настоящими запросами к настоящему Fastify, только без порта.
 *
 * Правила:
 * - `index.html` (и SPA-фолбэк на произвольный адрес, который отдаёт тот же документ) — без кэша и
 *   **без валидаторов**: с `etag` посредник имеет право ответить `304 Not Modified`, и вкладка
 *   остаётся на документе прошлой сборки вместе со ссылками на её ассеты. Именно так «старая
 *   версия» и переживала выкатки;
 * - файлы сборки в `assets/` — наоборот, надолго и с `immutable`: у них хэш в имени, поэтому новая
 *   сборка приходит с новыми именами, а старые остаются валидными и не перекачиваются;
 * - всё остальное (иконки и прочее без хэша в имени) — `no-cache`: хранить можно, но спрашивать
 *   сервер при каждой загрузке.
 *
 * Адреса публичных страниц разбираются не здесь, а в `site/public-routes.ts`: этот файл только
 * исполняет решение — отдаёт готовый HTML, делает 301 или отвечает 404.
 */
export async function registerPanelFiles(app: FastifyInstance, rootDir: string): Promise<boolean> {
  if (!existsSync(rootDir)) return false;
  const site = loadPublicSite(rootDir);

  // Валидаторы кэша снимаются на самой отправке: заголовки документа ставятся и внутри sendFile,
  // поэтому правило должно срабатывать позже них — здесь. Этот же хук защищает документ предпросмотра,
  // если приложение внутри него отдаёт HTML напрямую (прокси ещё и ставит no-store сам).
  app.addHook("onSend", async (_request, reply) => {
    if (isFreshOnlyResponse(String(reply.getHeader("content-type") ?? ""))) applyNoStoreToReply(reply);
  });

  // Решение по адресу принимается до статики: иначе её собственный разбор каталогов отдал бы
  // `/blog/` файлом `blog/index.html` со статусом 200, и косая черта на конце перестала бы быть
  // одним 301. Хук висит на этом же экземпляре и поэтому применяется только к файлам панели, а
  // не к `/api`: те маршруты зарегистрированы раньше.
  app.addHook("onRequest", async (request, reply) => {
    if (request.method !== "GET") return;
    const url = request.raw.url ?? "";
    if (url.startsWith("/api")) return;
    const decision = decidePublicRequest(site, url);
    if (decision.kind === "redirect") return reply.redirect(decision.location, 301);
    if (decision.kind === "page") return sendDocument(reply, decision.file);
    // `shell` и `notFound` остаются статике: файл может существовать (ассет, иконка), а главную
    // отдаёт сам `index.html` сборки.
  });

  await app.register(fastifyStatic, {
    root: rootDir,
    maxAge: "30d",
    immutable: true,
    setHeaders: (reply, filePath) => {
      if (filePath.endsWith(".html")) {
        applyNoStoreToReply(reply);
        return;
      }
      if (!filePath.includes(path.sep + "assets" + path.sep)) {
        reply.header("cache-control", "no-cache");
      }
    },
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? "";
    if (request.method !== "GET" || url.startsWith("/api")) {
      return reply.code(404).send({ error: "Not Found" });
    }
    // Сборка без пререндера (нет манифеста) ведёт себя по-старому: адрес внутри приложения
    // получает документ панели, а не 404.
    if (!site.known) return sendDocument(reply, "index.html");
    return sendNotFound(reply, site);
  });

  return true;
}

/** Документ без кэша и без валидаторов: иначе посредник закрепит прошлую сборку вместе с её ассетами. */
function sendDocument(reply: FastifyReply, file: string) {
  applyNoStoreToReply(reply);
  return reply.sendFile(file, { maxAge: 0, immutable: false, etag: false, lastModified: false });
}

/**
 * Неизвестный адрес: статус 404 и страница с навигацией, а не 200 с приложением. Иначе каждый
 * битый внешний адрес выглядит для поисковика как ещё одна страница сайта.
 */
function sendNotFound(reply: FastifyReply, site: PublicSite) {
  if (site.notFoundHtml === null) return reply.code(404).send({ error: "Not Found" });
  applyNoStoreToReply(reply);
  reply.code(404).header("content-type", "text/html; charset=utf-8");
  return reply.send(site.notFoundHtml);
}
