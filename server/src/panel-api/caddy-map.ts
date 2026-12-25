import { writePanelApiCaddy } from "../hosting/caddy-config-writer.js";
import { refreshPlatformEnv } from "../platform/platform-env.js";
import { panelApiNodes, type PanelApiNode } from "./addresses.js";
import { legacyPanelApiTarget, savedPanelApiRoute } from "./settings.js";

/**
 * Map-файл для Caddy: по id этой ноды (`{env.WEBNESTDEV_NODE_ID}`) он выбирает, куда слать
 * запросы API панели. `"local"` — отвечает локальный контейнер ноды, адрес `IP:8787` —
 * API выбранной ноды (вторым upstream в Caddyfile идёт локальный, для возврата при сбое).
 *
 * Активный health-check в Caddy не работает для upstream, заданного placeholder'ом, поэтому
 * Caddyfile перечисляет статические адреса нод (`10.0.0.4/5/6:8787`) отдельными `handle`-
 * блоками и сверяет их с `{panel_api_upstream}`. Новая нода с другим IP требует строки в
 * Caddyfile; число нод в контуре (три) от этого не страдает.
 *
 * Пустое значение (`default ""`) означает «выбора ещё нет»: тогда решает прежняя переменная
 * `PANEL_API_VIA_NODE1` в Caddyfile. Сохранённый выбор всегда пишет явные строки, поэтому
 * старая переменная не может его перебить.
 */
export const PANEL_API_LOCAL = "local";
export const PANEL_API_MAP_RELOAD_SECONDS = 30;

const HEADER = [
  "# Файл пишет API по выбору из удалённой админки (GET/PUT /api/admin/nodes/panel-api-route).",
  "# Таймер webnestdev-caddy-reload замечает изменение *.map и перечитывает Caddy (до ~30 с).",
];

/** Файл до первого сохранения выбора: Caddy работает по PANEL_API_VIA_NODE1, как раньше. */
export function renderUnsavedPanelApiMap(): string {
  return [
    "# Маршрут API панели: выбор в админке ещё не сохранён — решает PANEL_API_VIA_NODE1 в Caddyfile.",
    ...HEADER.slice(1),
    "map {env.WEBNESTDEV_NODE_ID} {panel_api_upstream} {",
    '\tdefault ""',
    "}",
    "",
  ].join("\n");
}

/**
 * Map для сохранённого выбора. `target = null` — выключено (каждая нода отвечает сама).
 * Выбранной ноде пишется `"local"`: её Caddy не должна ходить в свой же опубликованный порт.
 */
export function renderPanelApiMap(target: string | null, nodes: PanelApiNode[]): string {
  const comment = target
    ? "# Маршрут API панели: выбран узел " + target + "."
    : "# Маршрут API панели: выключен — каждая нода отвечает своим локальным API.";
  const lines = [comment, ...HEADER, "map {env.WEBNESTDEV_NODE_ID} {panel_api_upstream} {"];
  if (target !== null) {
    const sorted = [...nodes].sort((left, right) => left.id.localeCompare(right.id));
    const targetUpstream = sorted.find(node => node.id === target)?.upstream;
    if (!targetUpstream) {
      throw new Error("У выбранного узла нет приватного адреса API: " + target);
    }
    for (const node of sorted) {
      lines.push("\t" + node.id + " " + JSON.stringify(node.id === target ? PANEL_API_LOCAL : targetUpstream));
    }
  }
  lines.push("\tdefault " + JSON.stringify(PANEL_API_LOCAL));
  lines.push("}", "");
  return lines.join("\n");
}

export type PanelApiMapResult = {
  file: string;
  changed: boolean;
  target: string | null;
  saved: boolean;
};

/** Пишет map-файл для сохранённого выбора; содержимое сравнивается, лишнего reload нет. */
export async function applyPanelApiRoute(
  target: string | null,
  options: { dir?: string } = {},
): Promise<PanelApiMapResult> {
  const nodes = await panelApiNodes();
  const content = renderPanelApiMap(target, nodes);
  const result = await writePanelApiCaddy(content, options);
  return { file: result.file, changed: result.changed, target, saved: true };
}

/** Откат к файлу «выбор не сохранён» (если запись настройки не удалась после записи map). */
export async function applyDefaultPanelApiMap(options: { dir?: string } = {}) {
  return writePanelApiCaddy(renderUnsavedPanelApiMap(), options);
}

/**
 * Применение маршрута при старте API: сохранённый выбор переписывает map (одинаково с любой
 * ноды — содержимое детерминировано), а без сохранённого выбора файл пишет только нода с
 * `PANEL_API_VIA_NODE1=1`, чтобы не было гонки двух реплик за общий файл. Ошибку вызывающий
 * только логирует: старт сервера из-за маршрута панели падать не должен.
 */
export async function syncPanelApiMapOnStartup(options: { dir?: string } = {}): Promise<PanelApiMapResult | null> {
  // Настройку мог записать другой процесс или соседняя нода: getPlatformEnv читает кэш процесса.
  await refreshPlatformEnv();
  const saved = savedPanelApiRoute();
  if (saved) {
    const result = await applyPanelApiRoute(saved.target, options);
    console.log("[panel-api] маршрут API панели из админки: " + (saved.target ?? "выключен"));
    return result;
  }
  const legacy = legacyPanelApiTarget();
  if (!legacy) return null;
  const result = await applyPanelApiRoute(legacy, options);
  console.log("[panel-api] маршрут API панели по PANEL_API_VIA_NODE1: " + legacy);
  return result;
}
