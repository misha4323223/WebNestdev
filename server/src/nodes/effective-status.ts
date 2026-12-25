import { isNodeFresh, nodeStaleMs } from "./placement.js";
import type { SandboxNode, SandboxNodeStatus } from "./node-store.js";

/**
 * Эффективный статус узла для экранов админки.
 *
 * В реестре у выключенной ВМ может остаться `status: "online"`: heartbeat просто перестаёт
 * приходить, а запись никто не переводит в `offline`. Для размещения такой узел уже не годен
 * (`rankNodes` требует свежий heartbeat), но админка показывала его «включённым». Поэтому в
 * ответах админки `online` без свежего heartbeat отдаётся как `offline`; сохранённый статус
 * реестра остаётся в `registryStatus`. Когда ВМ снова поднимется и heartbeat придёт, `status`
 * сам вернётся в `online` — оператору не нужно ничего переключать.
 */
export function effectiveNodeStatus(
  node: Pick<SandboxNode, "status" | "lastSeenAt">,
  now = Date.now(),
  staleMs = nodeStaleMs(),
): SandboxNodeStatus {
  if (node.status === "online" && !isNodeFresh(node, now, staleMs)) return "offline";
  return node.status;
}
