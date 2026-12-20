import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { previewStatus } from "../preview-manager.js";
import { previewAccessFor } from "../preview/owner-access.js";
import { withBrowserSlot } from "../tools/browser-limiter.js";
import { launchGuardedBrowser } from "../tools/browser-network.js";
import { SCREENSHOT_DIR, screenshotUrl } from "../tools/screenshot-file.js";
import type { CanvasScreenshot, CanvasSelection } from "./types.js";

/**
 * Снимок выделенного участка страницы.
 *
 * Кадр предпросмотра может быть с чужого origin, поэтому из панели пиксели не забрать.
 * Сервер открывает ту же страницу в headless-браузере с тем же размером окна и прокруткой,
 * что были у человека, и вырезает прямоугольник выделения. Снимок — необязательная часть
 * задачи: если браузер занят или страница не открылась, задача всё равно уходит агенту с
 * селектором и описанием.
 */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export async function captureCanvasArea(input: {
  projectId: string;
  userId: string;
  root: string;
  selection: CanvasSelection;
}): Promise<CanvasScreenshot | null> {
  const selection = input.selection;
  const rect = selection.rect;
  if (rect.width < 8 || rect.height < 8) return null;

  return withBrowserSlot(async () => {
    const status = await previewStatus(input.projectId);
    if (!status.running) throw new Error("Предпросмотр не запущен");
    const access = previewAccessFor(input.projectId, status);
    const viewport = {
      width: clamp(Math.round(selection.page.width), 320, 2560),
      height: clamp(Math.round(selection.page.height), 240, 3000),
    };

    const guarded = await launchGuardedBrowser(
      chromium.launch.bind(chromium),
      { headless: true, executablePath: process.env.WEBNESTDEV_BROWSER_EXECUTABLE || undefined },
      [access.baseUrl],
    );
    const browser = guarded.browser;
    try {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      try {
        if (access.cookie) {
          await context.addCookies([{ ...access.cookie, url: new URL(access.baseUrl).origin }]);
        }
        const page = await context.newPage();
        const target = selection.page.path + selection.page.search;
        await page.goto(access.urlFor(target), { waitUntil: "domcontentloaded", timeout: 12_000 });
        await page.waitForLoadState("networkidle", { timeout: 2_000 }).catch(() => undefined);
        await page.waitForTimeout(300);
        await page.evaluate(
          ({ x, y }) => window.scrollTo(x, y),
          { x: selection.page.scrollX, y: selection.page.scrollY },
        );
        await page.waitForTimeout(120);

        // Клип считается от видимой области окна: страница уже прокручена туда же, где была у человека.
        const clip = {
          x: clamp(rect.x, 0, viewport.width - 1),
          y: clamp(rect.y, 0, viewport.height - 1),
          width: clamp(rect.width, 1, viewport.width - clamp(rect.x, 0, viewport.width - 1)),
          height: clamp(rect.height, 1, viewport.height - clamp(rect.y, 0, viewport.height - 1)),
        };
        if (clip.width < 4 || clip.height < 4) return null;
        const buffer = await page.screenshot({ type: "png", clip, timeout: 8_000 });
        const folder = path.join(input.root, SCREENSHOT_DIR);
        await mkdir(folder, { recursive: true });
        const name = "canvas-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6) + ".png";
        await writeFile(path.join(folder, name), buffer);
        const relative = SCREENSHOT_DIR + "/" + name;
        return { path: relative, url: screenshotUrl(input.projectId, relative), bytes: buffer.length };
      } finally {
        await context.close().catch(() => undefined);
      }
    } finally {
      await guarded.close().catch(() => undefined);
    }
  }).then(result => (result ? { path: result.path, url: result.url } : null));
}
