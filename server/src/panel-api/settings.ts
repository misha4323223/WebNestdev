import { getPlatformEnv, savePlatformEnv } from "../platform/platform-env.js";
import { nodeId } from "../nodes/identity.js";

/**
 * Выбор маршрута API панели хранится в шифрованном хранилище платформы (общий DATA_DIR всех
 * нод), поэтому одна и та же настройка видна API на каждой ноде и переживает выкатку.
 *
 * `target` — id ноды, чей API обслуживает панель, или `null` — маршрут выключен, и каждая нода
 * отвечает своим локальным API. Пока админ ничего не сохранял, работает прежняя переменная
 * `PANEL_API_VIA_NODE1=1` (только на ноде, где она задана, и не на самой node-1): так текущий
 * прод после выкатки ведёт себя как раньше, без ручного переноса настройки.
 */
export const PANEL_API_ROUTE_ENV = "PANEL_API_ROUTE";
export const PANEL_API_ROUTE_VERSION = 1;
/** Нода прежней переменной `PANEL_API_VIA_NODE1`. */
export const LEGACY_PANEL_API_NODE = "node-1";

export type SavedPanelApiRoute = { target: string | null };
export type PanelApiRouteSource = "admin" | "env" | "default";
export type EffectivePanelApiRoute = {
  target: string | null;
  saved: boolean;
  source: PanelApiRouteSource;
};

/** Сохранённый в админке выбор или `null`, если его ещё нет (или запись повреждена). */
export function savedPanelApiRoute(): SavedPanelApiRoute | null {
  const raw = (getPlatformEnv(PANEL_API_ROUTE_ENV) ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { target?: unknown };
    const target = typeof parsed.target === "string" ? parsed.target.trim() : "";
    return { target: target || null };
  } catch {
    // Испорченное значение — как «не сохраняли»: работает прежняя переменная окружения.
    return null;
  }
}

/** Прежнее поведение через `PANEL_API_VIA_NODE1=1`; на самой node-1 маршрут не нужен. */
export function legacyPanelApiTarget(localNode = nodeId()): string | null {
  if ((process.env.PANEL_API_VIA_NODE1 ?? "").trim() !== "1") return null;
  if (localNode === LEGACY_PANEL_API_NODE) return null;
  return LEGACY_PANEL_API_NODE;
}

export function effectivePanelApiRoute(): EffectivePanelApiRoute {
  const saved = savedPanelApiRoute();
  if (saved) return { target: saved.target, saved: true, source: "admin" };
  const legacy = legacyPanelApiTarget();
  if (legacy) return { target: legacy, saved: false, source: "env" };
  return { target: null, saved: false, source: "default" };
}

/** Сохраняет выбор; ошибка хранилища пробрасывается, чтобы админка не показывала ложный успех. */
export async function savePanelApiRouteSetting(target: string | null): Promise<void> {
  const result = await savePlatformEnv({
    [PANEL_API_ROUTE_ENV]: JSON.stringify({ version: PANEL_API_ROUTE_VERSION, target: target ?? "" }),
  });
  const skipped = result.skipped.find(item => item.name === PANEL_API_ROUTE_ENV);
  if (skipped) throw new Error(skipped.message);
}
