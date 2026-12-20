import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readReleaseContent, scanReleaseContent } from "./content.js";

async function release(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), "webnestdev-abuse-content-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  return root;
}

test("чистая страница не даёт находок, а служебный виджет и скрытые файлы не читаются", async () => {
  const root = await release({
    "index.html": "<html><head><title>Кофейня «Утро»</title></head><body><h1>Кофе и выпечка</h1><p>Открыто с 8 до 22.</p><footer><a href=\"https://vk.com/coffee\">Мы во ВКонтакте</a></footer></body></html>",
    "about/index.html": "<html><body><p>Наша история и адрес.</p></body></html>",
    "_webnestdev/report.js": "продам мефедрон coinhive",
    ".hidden.html": "<form action=\"https://evil.example/steal\"><input type=\"password\"></form>",
  });
  try {
    const content = await readReleaseContent(root);
    assert.deepEqual(content.pages.map(page => page.path), ["about/index.html", "index.html"]);
    assert.equal(content.pages.find(page => page.path === "index.html")?.urlPath, "/");
    assert.equal(content.pages.find(page => page.path === "about/index.html")?.urlPath, "/about/");
    const findings = scanReleaseContent(content, { siteHosts: ["site.host.nestdev.ru"] });
    assert.deepEqual(findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("форма с паролем или картой на чужой адрес — критическая находка, на свой адрес — нет", async () => {
  const root = await release({
    "index.html": "<html><body><form action=\"https://evil.example/login\"><input type=\"password\" name=\"p\"></form></body></html>",
    "pay.html": "<html><body><form action=\"/pay\"><input type=\"text\" autocomplete=\"cc-number\" name=\"card\"></form></body></html>",
  });
  try {
    const content = await readReleaseContent(root);
    const findings = scanReleaseContent(content, { siteHosts: ["site.host.nestdev.ru"] });
    const critical = findings.filter(finding => finding.severity === "critical");
    assert.equal(critical.length, 1);
    assert.equal(critical[0]?.category, "phishing");
    assert.match(critical[0]?.title ?? "", /пароль на чужой сайт/);
    assert.match(critical[0]?.evidence ?? "", /evil\.example/);

    const ownAction = await release({
      "index.html": "<html><body><form action=\"https://site.host.nestdev.ru/login\"><input type=\"password\"></form></body></html>",
    });
    try {
      assert.deepEqual(scanReleaseContent(await readReleaseContent(ownAction), { siteHosts: ["site.host.nestdev.ru"] }), []);
    } finally {
      await rm(ownAction, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("поле пароля рядом с названием банка — предупреждение, а не автоснятие", async () => {
  const root = await release({
    "index.html": "<html><body><h1>Сбербанк Онлайн</h1><form action=\"/submit\"><input type=\"password\"></form></body></html>",
  });
  try {
    const findings = scanReleaseContent(await readReleaseContent(root), { siteHosts: ["site.host.nestdev.ru"] });
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.severity, "warning");
    assert.equal(findings[0]?.category, "phishing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("обычный магазин с оплатой картой не даёт критических находок", async () => {
  const root = await release({
    "index.html": [
      "<html><body><h1>Магазин кофе</h1>",
      "<p>Оплата картой: Сбербанк, Тинькофф, ЮKassa.</p>",
      "<form action=\"/order\" method=\"post\">",
      "<input name=\"email\" type=\"email\">",
      "<input name=\"card\" autocomplete=\"cc-number\">",
      "<button type=\"submit\">Оплатить</button></form>",
      "<a href=\"https://yookassa.ru/\">Оплата через ЮKassa</a>",
      "</body></html>",
    ].join(""),
  });
  try {
    const findings = scanReleaseContent(await readReleaseContent(root), { siteHosts: ["site.host.nestdev.ru"] });
    assert.deepEqual(findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("форма на свой пользовательский домен считается своей, а не чужой", async () => {
  const root = await release({
    "index.html": "<html><body><form action=\"https://shop.example.ru/pay\"><input type=\"password\" name=\"p\"><input autocomplete=\"cc-number\" name=\"card\"></form></body></html>",
  });
  try {
    const content = await readReleaseContent(root);
    assert.deepEqual(scanReleaseContent(content, { siteHosts: ["site.host.nestdev.ru"] }).filter(finding => finding.severity === "critical").length, 2);
    assert.deepEqual(scanReleaseContent(content, { siteHosts: ["site.host.nestdev.ru", "shop.example.ru"] }), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("майнер — критическая находка; запрещённые фразы, exe-ссылка и обфускация — предупреждения", async () => {
  const root = await release({
    "index.html": [
      "<html><body>",
      "<p>Продам мефедрон, купить диплом без экзаменов.</p>",
      "<a href=\"/files/setup.exe\">Скачать</a>",
      "<script src=\"https://coinhive.com/lib/coinhive.min.js\"></script>",
      "<script>eval(atob('ZG9jdW1lbnQ='))</script>",
      "</body></html>",
    ].join(""),
  });
  try {
    const findings = scanReleaseContent(await readReleaseContent(root), { siteHosts: ["site.host.nestdev.ru"] });
    const miner = findings.find(finding => /майнинга/.test(finding.title));
    assert.ok(miner);
    assert.equal(miner?.severity, "critical");
    assert.equal(miner?.category, "malware");
    const categories = new Set(findings.map(finding => finding.category));
    assert.ok(categories.has("illegal-content"));
    assert.ok(findings.some(finding => /исполняемого файла/.test(finding.title) && finding.severity === "warning"));
    assert.ok(findings.some(finding => /Обфусцированный/.test(finding.title)));
    assert.ok(findings.some(finding => /наркотиков/.test(finding.title) && finding.category === "illegal-content"));
    assert.ok(findings.some(finding => /Поддельные документы/.test(finding.title) && finding.category === "illegal-content"));
    assert.equal(findings.filter(finding => finding.severity === "critical").length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
