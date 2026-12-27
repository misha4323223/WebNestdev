import test from "node:test";
import assert from "node:assert/strict";
import { mkdir,mkdtemp,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { registerPanelFiles } from "./panel-static.js";

const DOCUMENT = '<!doctype html><html><head><script type="module" src="/assets/app-1a2b3c.js"></script></head><body><div id="root"></div></body></html>';

/** Собранная панель: документ, файл сборки с хэшем в имени и файл без хэша. */
async function builtPanel() {
  const dir = await mkdtemp(path.join(tmpdir(), "panel-static-"));
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await mkdir(path.join(dir, "brand"), { recursive: true });
  await writeFile(path.join(dir, "index.html"), DOCUMENT);
  await writeFile(path.join(dir, "assets", "app-1a2b3c.js"), "console.log(1);\n");
  await writeFile(path.join(dir, "brand", "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

async function panelApp(dir: string) {
  const app = Fastify();
  assert.equal(await registerPanelFiles(app, dir), true);
  await app.ready();
  return app;
}

/**
 * Документ не должен ни жить в кэше, ни подтверждаться по валидатору: с `etag` посредник вправе
 * ответить `304 Not Modified`, и вкладка остаётся на прошлой сборке — вместе со ссылками на её
 * ассеты, которые лежат в кэше 30 дней и потому продолжают работать. Это ровно то, что выглядит как
 * «после выкатки показывается старая версия».
 */
test("the document is never cached and carries no validator to confirm a stale copy with", async () => {
  const panel = await builtPanel();
  const app = await panelApp(panel.dir);
  try {
    const root = await app.inject({ method: "GET", url: "/" });
    assert.equal(root.statusCode, 200);
    assert.equal(root.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");
    assert.equal(root.headers.pragma, "no-cache");
    assert.equal(root.headers.expires, "0");
    assert.equal(root.headers.etag, undefined, "с etag посредник мог бы ответить 304 и оставить старый документ");
    assert.equal(root.headers["last-modified"], undefined);
    assert.match(String(root.headers["content-type"]), /text\/html/);

    // Даже если посредник пришёл со своим etag, ответ — полный документ, а не 304.
    const conditional = await app.inject({ method: "GET", url: "/", headers: { "if-none-match": 'W/"old-build"' } });
    assert.equal(conditional.statusCode, 200);
    assert.equal(conditional.body, DOCUMENT);

    // SPA-фолбэк отдаёт тот же документ: адрес мог быть закэширован посредником отдельно от корня.
    const route = await app.inject({ method: "GET", url: "/projects/abc?tab=preview" });
    assert.equal(route.statusCode, 200);
    assert.equal(route.body, DOCUMENT);
    assert.equal(route.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");
    assert.equal(route.headers.etag, undefined);
    assert.equal(route.headers["last-modified"], undefined);
  } finally {
    await app.close();
    await panel.cleanup();
  }
});

test("build files stay cached by their hashed name and unhashed files are revalidated", async () => {
  const panel = await builtPanel();
  const app = await panelApp(panel.dir);
  try {
    // Хэш в имени — новая сборка приходит с новыми именами, поэтому 30 дней тут безопасны.
    const asset = await app.inject({ method: "GET", url: "/assets/app-1a2b3c.js" });
    assert.equal(asset.statusCode, 200);
    assert.match(String(asset.headers["cache-control"]), /immutable/);

    // Файл без хэша может измениться на месте — сервер спрашивают при каждой загрузке.
    const icon = await app.inject({ method: "GET", url: "/brand/icon.png" });
    assert.equal(icon.statusCode, 200);
    assert.equal(icon.headers["cache-control"], "no-cache");
  } finally {
    await app.close();
    await panel.cleanup();
  }
});

test("without a built panel nothing is registered, so a source run still starts", async () => {
  const app = Fastify();
  try {
    assert.equal(await registerPanelFiles(app, path.join(tmpdir(), "panel-static-missing-" + Date.now())), false);
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/" });
    assert.equal(response.statusCode, 404);
  } finally {
    await app.close();
  }
});

const LANDING_PAGE = '<!doctype html><html><head><title>NestDev — создать сайт с помощью нейросети</title></head><body>Лендинг</body></html>';
const BLOG_PAGE = '<!doctype html><html><head><title>Блог — NestDev</title></head><body>Блог</body></html>';
const POST_PAGE = '<!doctype html><html><head><title>Статья — NestDev</title></head><body>Статья</body></html>';
const NOT_FOUND_PAGE = '<!doctype html><html><head><title>Страница не найдена</title></head><body>Нет такой страницы</body></html>';

/** Сборка с пререндером: готовые документы, манифест адресов и страница 404. */
async function prerenderedPanel() {
  const dir = await mkdtemp(path.join(tmpdir(), "panel-static-prerender-"));
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await mkdir(path.join(dir, "blog", "connectors"), { recursive: true });
  await writeFile(path.join(dir, "index.html"), LANDING_PAGE);
  await writeFile(path.join(dir, "assets", "app-1a2b3c.js"), "console.log(1);\n");
  await writeFile(path.join(dir, "site-routes.json"), JSON.stringify({ pages: ["/", "/blog", "/blog/connectors", "/blog/missing-file"] }));
  await writeFile(path.join(dir, "blog", "index.html"), BLOG_PAGE);
  await writeFile(path.join(dir, "blog", "connectors", "index.html"), POST_PAGE);
  await writeFile(path.join(dir, "404.html"), NOT_FOUND_PAGE);
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * В production `WEBNESTDEV_SITE_DOMAIN` задаёт домен панели: `/home` ведёт на абсолютный
 * `https://nestdev.ru/`, как ждёт краулер и проверка `curl -I https://nestdev.ru/home`.
 */
test("with WEBNESTDEV_SITE_DOMAIN /home redirects to the absolute public URL", async () => {
  const previous = process.env.WEBNESTDEV_SITE_DOMAIN;
  process.env.WEBNESTDEV_SITE_DOMAIN = "nestdev.ru";
  const panel = await prerenderedPanel();
  const app = await panelApp(panel.dir);
  try {
    for (const [url, location] of [
      ["/home", "https://nestdev.ru/"],
      ["/home/", "https://nestdev.ru/"],
      ["/Home?tab=projects", "https://nestdev.ru/?tab=projects"],
      ["/home/?utm_source=test", "https://nestdev.ru/?utm_source=test"],
    ] as const) {
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.statusCode, 301, url);
      assert.equal(response.headers.location, location, url);
    }
    const head = await app.inject({ method: "HEAD", url: "/home/" });
    assert.equal(head.statusCode, 301);
    assert.equal(head.headers.location, "https://nestdev.ru/");
    assert.equal(head.body, "");
  } finally {
    await app.close();
    await panel.cleanup();
    if (previous === undefined) delete process.env.WEBNESTDEV_SITE_DOMAIN;
    else process.env.WEBNESTDEV_SITE_DOMAIN = previous;
  }
});

/**
 * Адрес страницы отдаётся своим документом без JavaScript, `/blog/` и `/Blog` ведут на канонический
 * адрес, а несуществующий путь получает 404 со страницей, а не 200 с приложением.
 */
test("prerendered pages are served as files, normalized, and unknown paths are 404", async () => {
  const panel = await prerenderedPanel();
  const app = await panelApp(panel.dir);
  try {
    const blog = await app.inject({ method: "GET", url: "/blog" });
    assert.equal(blog.statusCode, 200);
    assert.equal(blog.body, BLOG_PAGE);
    assert.equal(blog.headers["cache-control"], "public, max-age=60, must-revalidate");
    assert.ok(blog.headers.etag, "публичная страница должна подтверждаться по etag");
    assert.ok(blog.headers["last-modified"], "у публичной страницы должен быть last-modified");

    const conditional = await app.inject({
      method: "GET",
      url: "/blog",
      headers: { "if-none-match": String(blog.headers.etag) },
    });
    assert.equal(conditional.statusCode, 304);
    assert.equal(conditional.body, "");

    const post = await app.inject({ method: "GET", url: "/blog/connectors?utm_source=mail" });
    assert.equal(post.statusCode, 200);
    assert.equal(post.body, POST_PAGE);

    // Страница есть в манифесте, но файла нет: ошибка не должна получить публичный кэш.
    const broken = await app.inject({ method: "GET", url: "/blog/missing-file" });
    assert.equal(broken.statusCode, 404);
    assert.equal(broken.body, NOT_FOUND_PAGE);
    assert.equal(broken.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");

    const slash = await app.inject({ method: "GET", url: "/blog/?utm_source=mail" });
    assert.equal(slash.statusCode, 301);
    assert.equal(slash.headers.location, "/blog?utm_source=mail");

    const upper = await app.inject({ method: "GET", url: "/Blog" });
    assert.equal(upper.statusCode, 301);
    assert.equal(upper.headers.location, "/blog");

    // HEAD — тот же контракт: краулер и мониторинг должны видеть 301, а не 404 от статики.
    const slashHead = await app.inject({ method: "HEAD", url: "/blog/?utm_source=mail" });
    assert.equal(slashHead.statusCode, 301);
    assert.equal(slashHead.headers.location, "/blog?utm_source=mail");
    assert.equal(slashHead.body, "");

    const upperHead = await app.inject({ method: "HEAD", url: "/Blog" });
    assert.equal(upperHead.statusCode, 301);
    assert.equal(upperHead.headers.location, "/blog");
    assert.equal(upperHead.body, "");

    const pageHead = await app.inject({ method: "HEAD", url: "/blog" });
    assert.equal(pageHead.statusCode, 200);
    assert.equal(pageHead.body, "");
    assert.equal(pageHead.headers["cache-control"], "public, max-age=60, must-revalidate");
    assert.ok(pageHead.headers.etag);

    const favicon = await app.inject({ method: "GET", url: "/favicon.ico" });
    assert.equal(favicon.statusCode, 301);
    assert.equal(favicon.headers.location, "/brand/nestdev-icon-64.png");

    for (const url of ["/no-such-page", "/blog/no-such-post", "/assets/missing.js", "/missing.png"]) {
      const missing = await app.inject({ method: "GET", url });
      assert.equal(missing.statusCode, 404, url);
      assert.equal(missing.body, NOT_FOUND_PAGE, url);
      assert.equal(missing.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0", url);
    }

    const missingHead = await app.inject({ method: "HEAD", url: "/no-such-page" });
    assert.equal(missingHead.statusCode, 404);
    assert.equal(missingHead.body, "");
    assert.equal(missingHead.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");

    // Главная — пререндеренная публичная страница: короткий общий кэш и валидаторы.
    const home = await app.inject({ method: "GET", url: "/?verify_email=abc" });
    assert.equal(home.statusCode, 200);
    assert.equal(home.body, LANDING_PAGE);
    assert.equal(home.headers["cache-control"], "public, max-age=60, must-revalidate");
    assert.ok(home.headers.etag, "у главной должен быть etag");
    assert.ok(home.headers["last-modified"], "у главной должен быть last-modified");

    const homeConditional = await app.inject({
      method: "GET",
      url: "/",
      headers: { "if-none-match": String(home.headers.etag) },
    });
    assert.equal(homeConditional.statusCode, 304);
    assert.equal(homeConditional.body, "");

    // `/home` — старый адрес приложения: 301 на публичную главную, без второй копии лендинга.
    const appHome = await app.inject({ method: "GET", url: "/home" });
    assert.equal(appHome.statusCode, 301);
    assert.equal(appHome.headers.location, "/");
    const appHomeHead = await app.inject({ method: "HEAD", url: "/home?tab=projects" });
    assert.equal(appHomeHead.statusCode, 301);
    assert.equal(appHomeHead.headers.location, "/?tab=projects");
    assert.equal(appHomeHead.body, "");

    // `/app` — шаблон кабинета: 200, без кэша и с noindex. Гостя на главную возвращает клиент.
    const cabinet = await app.inject({ method: "GET", url: "/app" });
    assert.equal(cabinet.statusCode, 200);
    assert.equal(cabinet.body, LANDING_PAGE);
    assert.equal(cabinet.headers["x-robots-tag"], "noindex");
    assert.match(String(cabinet.headers["cache-control"]), /no-store/);
  } finally {
    await app.close();
    await panel.cleanup();
  }
});
