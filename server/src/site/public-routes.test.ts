import test from "node:test";
import assert from "node:assert/strict";
import { mkdir,mkdtemp,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { decidePublicRequest,loadPublicSite,type PublicSite } from "./public-routes.js";

const SITE: PublicSite = {
  known: true,
  pages: new Set([
    "/",
    "/blog",
    "/blog/connectors",
    "/legal",
    "/legal/offer",
    "/sozdat-sajt-besplatno",
    "/landing-ai",
    "/internet-magazin-ai",
    "/ai-ide",
    "/vibe-coding",
    "/pricing",
  ]),
  notFoundHtml: "<html>404</html>",
};

test("готовый HTML отдаётся файлом, а не приложением", () => {
  assert.deepEqual(decidePublicRequest(SITE, "/blog"), { kind: "page", file: "blog/index.html" });
  assert.deepEqual(decidePublicRequest(SITE, "/blog/connectors?utm_source=mail"), {
    kind: "page",
    file: "blog/connectors/index.html",
  });
});

test("косая черта и регистр ведут 301 на канонический адрес, метки сохраняются", () => {
  assert.deepEqual(decidePublicRequest(SITE, "/blog/"), { kind: "redirect", location: "/blog" });
  assert.deepEqual(decidePublicRequest(SITE, "/blog//"), { kind: "redirect", location: "/blog" });
  assert.deepEqual(decidePublicRequest(SITE, "/Blog"), { kind: "redirect", location: "/blog" });
  assert.deepEqual(decidePublicRequest(SITE, "/legal/Offer/"), { kind: "redirect", location: "/legal/offer" });
  assert.deepEqual(decidePublicRequest(SITE, "/blog/?utm_source=mail"), {
    kind: "redirect",
    location: "/blog?utm_source=mail",
  });
});

test("адреса, названные поисковиком не так, ведут 301 на настоящие страницы", () => {
  const aliases: [string, string][] = [
    ["/vibecoding", "/vibe-coding"],
    ["/sozdat-sajt-nejrosetyu", "/sozdat-sajt-besplatno"],
    ["/generator-lendingov", "/landing-ai"],
    ["/internet-magazin-s-ai", "/internet-magazin-ai"],
    ["/oblachnaya-ide-s-ai", "/ai-ide"],
    ["/tarify", "/pricing"],
    ["/tariffs", "/pricing"],
  ];
  for (const [alias, target] of aliases) {
    assert.deepEqual(decidePublicRequest(SITE, alias), { kind: "redirect", location: target }, alias);
    assert.deepEqual(decidePublicRequest(SITE, alias.toUpperCase()), { kind: "redirect", location: target }, alias);
    assert.deepEqual(decidePublicRequest(SITE, alias + "/?utm_source=mail"), {
      kind: "redirect",
      location: target + "?utm_source=mail",
    }, alias);
  }
  // Цель исчезла из манифеста — адрес снова обычный 404, а не 301 в никуда.
  const withoutLanding: PublicSite = { ...SITE, pages: new Set(["/", "/blog"]) };
  assert.deepEqual(decidePublicRequest(withoutLanding, "/vibecoding"), { kind: "notFound" });
});

test("неизвестный адрес — 404, а не приложение", () => {
  assert.deepEqual(decidePublicRequest(SITE, "/no-such-page"), { kind: "notFound" });
  assert.deepEqual(decidePublicRequest(SITE, "/blog/no-such-post"), { kind: "notFound" });
  assert.deepEqual(decidePublicRequest(SITE, "/blog/no-such-post/"), { kind: "notFound" });
});

test("главная — пререндеренная страница, /home ведёт 301 на неё, /app — шаблон кабинета, favicon обрабатывается отдельно", () => {
  assert.deepEqual(decidePublicRequest(SITE, "/"), { kind: "page", file: "index.html" });
  assert.deepEqual(decidePublicRequest(SITE, "/?verify_email=abc"), { kind: "page", file: "index.html" });
  // `/app` — домашняя после входа: шаблон приложения, а не публичная страница и не 404.
  assert.deepEqual(decidePublicRequest(SITE, "/app"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(SITE, "/app?tab=projects"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(SITE, "/app/"), { kind: "redirect", location: "/app" });
  assert.deepEqual(decidePublicRequest(SITE, "/App?tab=projects"), { kind: "redirect", location: "/app?tab=projects" });
  assert.deepEqual(decidePublicRequest(SITE, "/home"), { kind: "redirect", location: "/" });
  assert.deepEqual(decidePublicRequest(SITE, "/home/"), { kind: "redirect", location: "/" });
  assert.deepEqual(decidePublicRequest(SITE, "/Home?tab=projects"), { kind: "redirect", location: "/?tab=projects" });
  assert.deepEqual(decidePublicRequest(SITE, "/home", "https://nestdev.ru"), {
    kind: "redirect",
    location: "https://nestdev.ru/",
  });
  assert.deepEqual(decidePublicRequest(SITE, "/home/", "https://nestdev.ru/"), {
    kind: "redirect",
    location: "https://nestdev.ru/",
  });
  assert.deepEqual(decidePublicRequest(SITE, "/Home?tab=projects", "https://nestdev.ru"), {
    kind: "redirect",
    location: "https://nestdev.ru/?tab=projects",
  });
  // Вход в «Бизнес» по ссылке из письма — страница приложения, а не 404.
  assert.deepEqual(decidePublicRequest(SITE, "/enterprise"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(SITE, "/enterprise?token=abc"), { kind: "shell" });
  // Отдельная вкладка канваса — страница приложения, а не публичная страница и не 404.
  assert.deepEqual(decidePublicRequest(SITE, "/canvas/6f1f0b5e-0000-4000-8000-000000000000"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(SITE, "/canvas/6f1f0b5e-0000-4000-8000-000000000000/"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(SITE, "/canvas/"), { kind: "notFound" });
  assert.deepEqual(decidePublicRequest(SITE, "/favicon.ico"), {
    kind: "redirect",
    location: "/brand/nestdev-icon-64.png",
  });
});

test("старый манифест без главной оставляет её шаблоном приложения, а /home всё равно ведёт на неё", () => {
  const old: PublicSite = { ...SITE, pages: new Set(["/blog"]) };
  assert.deepEqual(decidePublicRequest(old, "/"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(old, "/app"), { kind: "shell" });
  assert.deepEqual(decidePublicRequest(old, "/home"), { kind: "redirect", location: "/" });
});

test("без манифеста сборки сервер отдаёт панель на любой адрес, как раньше", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "public-routes-empty-"));
  try {
    const site = loadPublicSite(dir);
    assert.equal(site.known, false);
    assert.deepEqual(decidePublicRequest(site, "/projects/abc?tab=preview"), { kind: "shell" });
    assert.deepEqual(decidePublicRequest(site, "/no-such-page"), { kind: "shell" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("манифест сборки и страница 404 читаются с диска", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "public-routes-"));
  try {
    await mkdir(path.join(dir, "blog"), { recursive: true });
    await writeFile(path.join(dir, "site-routes.json"), JSON.stringify({ pages: ["/", "/blog", "nonsense", 42] }));
    await writeFile(path.join(dir, "404.html"), "<html>404</html>");
    const site = loadPublicSite(dir);
    assert.equal(site.known, true);
    assert.deepEqual([...site.pages], ["/", "/blog"]);
    assert.equal(site.notFoundHtml, "<html>404</html>");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
