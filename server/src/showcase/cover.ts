import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { hostingSiteUrl } from "../hosting/config.js";
import { uploadScreenshotBuffer } from "../media/media-upload.js";
import { launchGuardedBrowser } from "../tools/browser-network.js";
import { setShowcaseEntryCover } from "./store.js";

/**
 * Обложка карточки витрины: снимок главной страницы опубликованного сайта.
 *
 * Снимок делается в фоне после сохранения карточки, чтобы переключатель отвечал сразу.
 * Браузер ходит через сетевой фильтр (`launchGuardedBrowser`): разрешён только origin
 * опубликованного сайта, приватные адреса закрыты. Готовый JPEG уходит в хранилище медиа;
 * если хранилище не настроено, файл остаётся в каталоге данных и отдаётся маршрутом
 * `/api/showcase/cover/:siteId` (удобно для локальной разработки и тестов).
 */

const COVER_DIR_NAME = "showcase-covers";
const SCREENSHOT_TIMEOUT_MS = 15_000;
const NETWORK_IDLE_MS = 4_000;
const SETTLE_MS = 800;
// 16:10 — тот же формат, что у рамки карточки на витрине (`.showcase-community-shot`):
// снимок ложится в неё без обрезки и на десктопе, и на телефоне.
const COVER_VIEWPORT = { width: 1280, height: 800 };

type CoverCapture = (url: string) => Promise<Buffer | null>;
let captureOverride: CoverCapture | null = null;

/** Подмена снимка в тестах: настоящий браузер и внешняя сеть не нужны. */
export function setShowcaseCoverCaptureForTests(capture: CoverCapture | null): void {
  captureOverride = capture;
}

export function showcaseCoverFile(siteId: string): string {
  const safe = siteId.replace(/[^A-Za-z0-9_-]/g, "_");
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), COVER_DIR_NAME, safe + ".jpg");
}

/** Убирает локальный файл обложки при выключении показа; снимок в хранилище медиа не трогаем. */
export async function removeShowcaseCoverFile(siteId: string): Promise<void> {
  await rm(showcaseCoverFile(siteId), { force: true }).catch(() => undefined);
}

async function capturePublishedSite(url: string): Promise<Buffer | null> {
  if (process.env.WEBNESTDEV_SHOWCASE_SCREENSHOTS === "0") return null;
  const guarded = await launchGuardedBrowser(
    chromium.launch.bind(chromium),
    { headless: true, executablePath: process.env.WEBNESTDEV_BROWSER_EXECUTABLE || undefined },
    [url],
  );
  try {
    const context = await guarded.browser.newContext({ viewport: COVER_VIEWPORT, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: SCREENSHOT_TIMEOUT_MS });
      await page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_MS }).catch(() => undefined);
      await page.waitForTimeout(SETTLE_MS);
      return await page.screenshot({ type: "jpeg", quality: 80 });
    } finally {
      await context.close().catch(() => undefined);
    }
  } finally {
    await guarded.close();
  }
}

export async function buildShowcaseCover(input: {
  siteId: string;
  userId: string;
  projectId: string;
  url: string;
  now?: number;
}): Promise<string> {
  try {
    const bytes = captureOverride ? await captureOverride(input.url) : await capturePublishedSite(input.url);
    if (!bytes || bytes.length === 0) return "";
    try {
      const stored = await uploadScreenshotBuffer({
        userId: input.userId,
        projectId: input.projectId,
        name: "showcase-cover-" + input.siteId + ".jpg",
        bytes,
        contentType: "image/jpeg",
      });
      if (stored?.publicUrl) return stored.publicUrl;
    } catch (error) {
      console.warn("[showcase] не удалось загрузить обложку в хранилище", error);
    }
    const file = showcaseCoverFile(input.siteId);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, bytes, { mode: 0o600 });
    return "/api/showcase/cover/" + encodeURIComponent(input.siteId) + "?v=" + (input.now ?? Date.now());
  } catch (error) {
    console.warn("[showcase] не удалось сделать обложку сайта", error);
    return "";
  }
}

const pendingCoverTasks = new Set<Promise<void>>();

/** Ставит обновление обложки в фон и записывает ссылку в карточку, если снимок удался. */
export function scheduleShowcaseCover(input: {
  siteId: string;
  userId: string;
  projectId: string;
  slug: string;
}): void {
  const task = (async () => {
    const coverUrl = await buildShowcaseCover({
      siteId: input.siteId,
      userId: input.userId,
      projectId: input.projectId,
      url: hostingSiteUrl(input.slug),
    });
    if (coverUrl) await setShowcaseEntryCover(input.siteId, coverUrl);
  })()
    .catch(error => console.warn("[showcase] фоновое обновление обложки не удалось", error))
    .finally(() => pendingCoverTasks.delete(task));
  pendingCoverTasks.add(task);
}

/** Дождаться фоновых обложек: нужно тестам, чтобы не ждать таймером. */
export async function waitForShowcaseCoverTasksForTests(): Promise<void> {
  await Promise.allSettled([...pendingCoverTasks]);
}
