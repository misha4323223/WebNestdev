import { nodeAddress, nodeApiAddress, nodeId } from "../nodes/identity.js";
import { listNodes, type SandboxNode } from "../nodes/node-store.js";

/**
 * Адреса API нод для маршрута панели (docs/ADMIN_API.md, «Маршрут API панели»).
 *
 * Администратор выбирает ноду по id, а Caddy нужен только приватный адрес её API: порт
 * `8787` опубликован в приватную сеть на каждой ноде (override в `deploy/node1` и `deploy/node2`).
 * Приватный IP берётся из уже известных API мест: собственный `WEBNESTDEV_API_ADDRESS`,
 * соседи из `WEBNESTDEV_REMOTE_NODES` и реестр нод. Значение проходит строгую проверку, потому
 * что попадает в конфиг Caddy (`panel-api.map`).
 */
export const PANEL_API_PORT = 8787;

export type PanelApiNode = {
  id: string;
  /** Приватный адрес API ноды, например `10.0.0.4:8787`. */
  upstream: string;
};

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** Хост из адреса вида `10.0.0.4:8790`, `10.0.0.4:8791` или `http://host:port/`. */
export function panelApiHost(address: string): string | null {
  const raw = address.trim();
  if (!raw) return null;
  const withoutScheme = raw.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const hostPort = withoutScheme.split("/")[0] ?? "";
  // IPv6 в скобках не нужен: приватная сеть нод — IPv4, а упрощённый разбор безопаснее.
  if (!hostPort || hostPort.startsWith("[")) return null;
  const host = hostPort.split(":")[0] ?? "";
  if (IPV4.test(host)) {
    return host.split(".").every(part => Number(part) >= 0 && Number(part) <= 255) ? host : null;
  }
  return HOSTNAME.test(host) ? host : null;
}

function configuredRemoteNodes(): Array<{ id: string; address: string }> {
  const raw = process.env.WEBNESTDEV_REMOTE_NODES?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap(item => {
      const value = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const id = typeof value.id === "string" ? value.id.trim() : "";
      const address = typeof value.address === "string" ? value.address.trim() : "";
      return id && address ? [{ id, address }] : [];
    });
  } catch {
    // Кривой JSON не должен ломать админку: останутся локальная нода и реестр.
    return [];
  }
}

/**
 * Известные ноды и их приватные адреса API, отсортированные по id. Порядок источников:
 * локальная нода, `WEBNESTDEV_REMOTE_NODES`, затем реестр — первый известный адрес ноды
 * побеждает, поэтому одинаковый на всех нодах результат даёт одинаковый map-файл.
 */
export async function panelApiNodes(registry?: SandboxNode[]): Promise<PanelApiNode[]> {
  const hosts = new Map<string, string>();
  const put = (rawId: string, address: string) => {
    const id = rawId.trim();
    if (!NODE_ID.test(id) || hosts.has(id)) return;
    const host = panelApiHost(address);
    if (host) hosts.set(id, host);
  };

  put(nodeId(), nodeApiAddress() || nodeAddress());
  for (const entry of configuredRemoteNodes()) put(entry.id, entry.address);

  let nodes = registry;
  if (!nodes) nodes = await listNodes().catch(() => []);
  for (const node of nodes) put(node.id, node.apiAddress || node.address);

  return [...hosts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, host]) => ({ id, upstream: host + ":" + PANEL_API_PORT }));
}
