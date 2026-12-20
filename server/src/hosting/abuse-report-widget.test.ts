import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  installAbuseReportWidget,
  platformReportUrl,
  REPORT_WIDGET_ID,
  REPORT_WIDGET_PATH,
  reportWidgetSource,
} from "./abuse-report-widget.js";

test("платформенный адрес формы берётся из PLATFORM_URL и не принимает чужую схему", () => {
  assert.equal(platformReportUrl("https://nestdev.ru"), "https://nestdev.ru/legal/abuse");
  assert.equal(platformReportUrl("https://nestdev.ru/panel/"), "https://nestdev.ru/legal/abuse");
  assert.equal(platformReportUrl("javascript:alert(1)"), "https://nestdev.ru/legal/abuse");
  assert.equal(platformReportUrl(""), "https://nestdev.ru/legal/abuse");
});

test("ставит скрипт и тег в HTML релиза ровно один раз", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "webnestdev-report-widget-"));
  try {
    await mkdir(path.join(root, "about"));
    await writeFile(path.join(root, "index.html"), "<html><head><title>x</title></head><body></body></html>");
    await writeFile(path.join(root, "about", "index.html"), "<html><body>about</body></html>");
    await writeFile(path.join(root, "app.js"), "console.log('site')");

    assert.equal(await installAbuseReportWidget(root, { publicDomain: "host.nestdev.ru", reportUrl: "https://nestdev.ru/legal/abuse" }), true);
    const index = await readFile(path.join(root, "index.html"), "utf8");
    assert.match(index, /<head>\n<script src="\/_webnestdev\/report\.js"><\/script><title>x<\/title><\/head>/);
    assert.match(await readFile(path.join(root, "about", "index.html"), "utf8"), /report\.js/);
    assert.equal(await readFile(path.join(root, "app.js"), "utf8"), "console.log('site')");
    const script = await readFile(path.join(root, "_webnestdev", "report.js"), "utf8");
    assert.match(script, /host\.nestdev\.ru/);
    assert.match(script, /https:\/\/nestdev\.ru\/legal\/abuse/);
    assert.ok(REPORT_WIDGET_PATH.startsWith("/_webnestdev/"));

    // Повторная установка не добавляет второй тег и не переписывает файлы.
    assert.equal(await installAbuseReportWidget(root, { publicDomain: "host.nestdev.ru", reportUrl: "https://nestdev.ru/legal/abuse" }), false);
    assert.equal((await readFile(path.join(root, "index.html"), "utf8")).match(/report\.js/g)?.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function runWidget(script: string, hostname: string, options: { withFooter?: boolean } = {}) {
  const elements: Array<Record<string, any>> = [];
  const createElement = (tag: string) => {
    const element: Record<string, any> = {
      tagName: tag.toUpperCase(),
      id: "",
      style: { cssText: "" },
      children: [] as unknown[],
      attributes: {} as Record<string, string>,
      listeners: {} as Record<string, () => void>,
      textContent: "",
      href: "",
      target: "",
      rel: "",
      title: "",
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      addEventListener(name: string, fn: () => void) { this.listeners[name] = fn; },
      appendChild(child: unknown) { this.children.push(child); return child; },
      attachShadow() {
        const shadowRoot = { children: [] as unknown[], appendChild(child: unknown) { this.children.push(child); return child; } };
        this.shadowRoot = shadowRoot;
        return shadowRoot;
      },
    };
    elements.push(element);
    return element;
  };
  const body = {
    children: [] as unknown[],
    appendChild(element: unknown) { this.children.push(element); return element; },
  };
  const footer = options.withFooter ? createElement("footer") : null;
  if (footer) body.appendChild(footer);
  const document = {
    readyState: "complete",
    body,
    createElement,
    querySelector(selector: string) {
      return selector.includes("footer") && footer ? footer : null;
    },
    getElementById(id: string) {
      return elements.find(element => element.id === id) ?? null;
    },
    addEventListener() {},
  };
  const context = {
    location: { hostname, href: "https://" + hostname + "/page?x=1" },
    document,
    encodeURIComponent,
    console,
  };
  vm.runInNewContext(script, context);
  return { body, footer };
}

test("на своём домене виджет ничего не добавляет", () => {
  const script = reportWidgetSource({ publicDomain: "host.nestdev.ru", reportUrl: "https://nestdev.ru/legal/abuse" });
  const { body } = runWidget(script, "shop.example.com", { withFooter: true });
  assert.equal(body.children.length, 1);
  assert.equal((body.children[0] as any).children.length, 0);
});

test("на поддомене платформы ссылка добавляется в существующий подвал, без фиксированного позиционирования", () => {
  const script = reportWidgetSource({ publicDomain: "host.nestdev.ru", reportUrl: "https://nestdev.ru/legal/abuse" });
  const { body, footer } = runWidget(script, "coffee.host.nestdev.ru", { withFooter: true });
  assert.ok(footer);
  assert.equal(body.children.length, 1);
  assert.equal(footer.children.length, 1);
  const box = footer.children[0] as any;
  assert.equal(box.id, REPORT_WIDGET_ID);
  assert.doesNotMatch(box.style.cssText, /position\s*:\s*fixed/);
  const link = box.shadowRoot.children.find((child: any) => child.tagName === "A");
  assert.ok(link);
  assert.equal(link.textContent, "Пожаловаться");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
  assert.equal(
    link.href,
    "https://nestdev.ru/legal/abuse?url=" + encodeURIComponent("https://coffee.host.nestdev.ru/page?x=1") + "#complaint",
  );
});

test("если подвала нет, виджет создаёт подвал в конце страницы", () => {
  const script = reportWidgetSource({ publicDomain: "host.nestdev.ru", reportUrl: "https://nestdev.ru/legal/abuse" });
  const { body } = runWidget(script, "coffee.host.nestdev.ru");
  assert.equal(body.children.length, 1);
  const createdFooter = body.children[0] as any;
  assert.equal(createdFooter.tagName, "FOOTER");
  assert.equal(createdFooter.id, "webnestdev-report-footer");
  assert.equal(createdFooter.children.length, 1);
  assert.equal(createdFooter.children[0].id, REPORT_WIDGET_ID);
  assert.doesNotMatch(createdFooter.style.cssText, /position\s*:\s*fixed/);
});
