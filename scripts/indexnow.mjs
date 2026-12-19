/**
 * Уведомление IndexNow после выкатки: адреса из `dist/sitemap.xml` уходят в
 * `https://api.indexnow.org/indexnow`. Этот общий адрес передаёт список Яндексу, Bing и другим
 * участникам протокола; Google IndexNow не поддерживает.
 *
 * Ключ сайта лежит в `public/<ключ>.txt` и отдаётся с сайта по адресу `KEY_LOCATION`.
 * Перед отправкой скрипт проверяет, что боевой сайт уже отдаёт этот файл с нужным содержимым:
 * иначе поисковик ответит 403, а запрос уйдёт впустую.
 *
 * Запуск: `node scripts/indexnow.mjs` (после `npm run build`), `--dry-run` — только проверка.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const SITE = "https://nestdev.ru";
const HOST = "nestdev.ru";
const KEY = "2cbb45e8848bea640808247eb2cbd858";
const KEY_LOCATION = SITE + "/" + KEY + ".txt";
const ENDPOINT = "https://api.indexnow.org/indexnow";
const MAX_URLS_PER_REQUEST = 10_000;
const KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/;
const CONFIRM_TIMEOUT_MS = 90_000;
const CONFIRM_INTERVAL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [5_000, 15_000];

const dryRun = process.argv.includes("--dry-run");

function log(message) {
  console.log("[indexnow] " + message);
}

function fail(message) {
  console.error("[indexnow] ОШИБКА: " + message);
  process.exit(1);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Адреса из карты сайта: только https://nestdev.ru, без повторов. */
function readSitemapUrls(root) {
  const sitemapPath = path.join(root, "dist", "sitemap.xml");
  if (!existsSync(sitemapPath)) fail("нет dist/sitemap.xml — сначала выполните npm run build");
  const xml = readFileSync(sitemapPath, "utf8");
  const urls = [];
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const value = match[1].trim().replaceAll("&amp;", "&");
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      fail("некорректный адрес в sitemap: " + value);
    }
    if (parsed.protocol !== "https:" || parsed.host !== HOST) {
      fail("адрес не с " + SITE + ": " + value);
    }
    urls.push(value);
  }
  const unique = [...new Set(urls)];
  if (unique.length === 0) fail("в sitemap нет адресов");
  return unique;
}

/** Файл ключа должен лежать в public/ и содержать ровно ключ. */
function checkLocalKeyFile(root) {
  const keyFile = path.join(root, "public", KEY + ".txt");
  if (!existsSync(keyFile)) fail("нет файла ключа public/" + KEY + ".txt");
  const content = readFileSync(keyFile, "utf8").trim();
  if (content !== KEY) fail("содержимое public/" + KEY + ".txt не совпадает с ключом");
}

/** Ждём, пока прод начнёт отдавать файл ключа: к этому моменту выкатка уже завершена. */
async function waitForLiveKeyFile() {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  let lastReason = "нет ответа";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(KEY_LOCATION, {
        headers: { "cache-control": "no-cache" },
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.text()).trim();
      if (res.status === 200 && body === KEY) return;
      lastReason = "HTTP " + res.status + (res.status === 200 ? ", содержимое не совпадает" : "");
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    await sleep(CONFIRM_INTERVAL_MS);
  }
  fail("сайт не отдаёт ключ " + KEY_LOCATION + " за " + CONFIRM_TIMEOUT_MS / 1000 + " с (" + lastReason + ")");
}

/** Один POST: до 10 000 адресов. 200 — принято, 202 — принято, ключ ещё проверяется. */
async function postBatch(urlList) {
  const payload = JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList });
  let lastProblem = "нет попытки";
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: payload,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = (await res.text()).trim().slice(0, 300);
      if (res.status === 200) {
        log("принято: " + urlList.length + " адресов, HTTP 200");
        return;
      }
      if (res.status === 202) {
        log("принято: " + urlList.length + " адресов, HTTP 202 (ключ ещё проверяется поисковиком)");
        return;
      }
      lastProblem = "HTTP " + res.status + (body ? " — " + body : "");
      // 4xx — ошибка запроса или ключа: повтор не поможет. 429 и 5xx пробуем ещё раз.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : String(error);
    }
  }
  fail("IndexNow не принял список адресов: " + lastProblem);
}

async function main() {
  if (!KEY_PATTERN.test(KEY)) fail("ключ не соответствует требованиям IndexNow");
  const root = process.cwd();
  const urls = readSitemapUrls(root);
  checkLocalKeyFile(root);
  log("адресов из sitemap: " + urls.length);
  if (dryRun) {
    log("dry-run: отправка не выполняется, ключ будет доступен по " + KEY_LOCATION);
    return;
  }
  await waitForLiveKeyFile();
  log("ключ доступен на сайте: " + KEY_LOCATION);
  for (let start = 0; start < urls.length; start += MAX_URLS_PER_REQUEST) {
    await postBatch(urls.slice(start, start + MAX_URLS_PER_REQUEST));
  }
  log("готово: " + urls.length + " адресов передано");
}

main().catch(error => fail(error instanceof Error ? error.message : String(error)));
