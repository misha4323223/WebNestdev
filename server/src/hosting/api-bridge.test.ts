import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { API_BRIDGE_PATH, apiBridgeSource, installApiBridge } from "./api-bridge.js";

test("переписывает /api на отдельный хост и вставляет мост ровно один раз", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "webnestdev-api-bridge-"));
  try {
    await mkdir(path.join(root, "about"));
    await writeFile(path.join(root, "index.html"), "<html><head><title>x</title></head><body></body></html>");
    await writeFile(path.join(root, "about", "index.html"), "<html><body>about</body></html>");
    await writeFile(path.join(root, "app.js"), "fetch('/api/orders')");

    assert.equal(await installApiBridge(root, "https://api.host.nestdev.ru/demo"), true);
    const index = await readFile(path.join(root, "index.html"), "utf8");
    assert.match(index, /<head>\n<script src="\/_webnestdev\/api-bridge.js"><\/script><title>x<\/title><\/head>/);
    assert.match(await readFile(path.join(root, "about", "index.html"), "utf8"), /api-bridge\.js/);
    const script = await readFile(path.join(root, "_webnestdev", "api-bridge.js"), "utf8");
    assert.match(script, /https:\/\/api\.host\.nestdev\.ru\/demo/);
    assert.match(script, /value === "\/api"/);

    // Повторная публикация не должна добавлять второй тег.
    assert.equal(await installApiBridge(root, "https://api.host.nestdev.ru/demo"), false);
    assert.equal((await readFile(path.join(root, "index.html"), "utf8")).match(/api-bridge\.js/g)?.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("перехватывает отправку нативной формы с /api и ведёт её на API-хост", () => {
  const script = apiBridgeSource("https://api.nestdev.ru/demo");
  const listeners: Array<{ type: string; handler: (event: unknown) => void; capture: unknown }> = [];
  const document = {
    addEventListener(type: string, handler: (event: unknown) => void, capture?: unknown) {
      listeners.push({ type, handler, capture });
    },
  };
  const context: Record<string, unknown> = {
    console,
    URL,
    document,
    location: {
      hostname: "demo.host.nestdev.ru",
      href: "https://demo.host.nestdev.ru/",
      origin: "https://demo.host.nestdev.ru",
    },
    navigator: {},
    XMLHttpRequest: function XMLHttpRequest() {},
  };
  context.window = context;
  vm.runInNewContext(script, context);

  const submit = listeners.find(item => item.type === "submit");
  assert.ok(submit, "мост должен слушать submit");
  assert.equal(submit.capture, true);

  const attrs: Record<string, string> = { action: "/api/bookings", method: "post" };
  const form = {
    tagName: "FORM",
    getAttribute: (name: string) => attrs[name] ?? null,
    setAttribute: (name: string, value: string) => { attrs[name] = value; },
  };
  submit.handler({ target: form, submitter: null });
  assert.equal(attrs.action, "https://api.nestdev.ru/demo/api/bookings");

  const contact: Record<string, string> = { action: "/contact", method: "post" };
  const contactForm = {
    tagName: "FORM",
    getAttribute: (name: string) => contact[name] ?? null,
    setAttribute: (name: string, value: string) => { contact[name] = value; },
  };
  submit.handler({ target: contactForm, submitter: null });
  assert.equal(contact.action, "/contact", "остальные формы не трогаем");
});

test("не трогает HTML без head/body и не выходит за staging-каталог", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "webnestdev-api-bridge-"));
  try {
    await writeFile(path.join(root, "fragment.html"), "<p>fragment</p>");
    assert.equal(await installApiBridge(root, "https://api.host.nestdev.ru/demo"), false);
    assert.equal(await readFile(path.join(root, "fragment.html"), "utf8"), "<p>fragment</p>");
    assert.ok(API_BRIDGE_PATH.startsWith("/_webnestdev/"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
