import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { nodeId } from "../nodes/identity.js";
import { listNodes, type SandboxNode } from "../nodes/node-store.js";
import { effectiveNodeStatus } from "../nodes/effective-status.js";
import { panelApiNodes } from "../panel-api/addresses.js";
import { refreshPlatformEnv } from "../platform/platform-env.js";
import {
  applyDefaultPanelApiMap,
  applyPanelApiRoute,
  PANEL_API_MAP_RELOAD_SECONDS,
} from "../panel-api/caddy-map.js";
import { effectivePanelApiRoute, savePanelApiRouteSetting } from "../panel-api/settings.js";

/**
 * Маршрут API панели для удалённой админки (docs/ADMIN_API.md).
 *
 * `target` — id ноды, чей API обслуживает панель, или `null` — маршрут выключен и каждая нода
 * отвечает своим локальным API. Выбор сохраняется в общем хранилище платформы и применяется
 * map-файлом Caddy; таймер webnestdev-caddy-reload перечитывает Caddy в пределах ~30 с.
 * Второй upstream в Caddyfile всегда локальный API ноды: если выбранная нода упала, запросы
 * сами возвращаются на неё.
 */
const putSchema = z.object({
  target: z.string().trim().max(120, "Слишком длинный id узла").nullable(),
  confirm: z.literal(true, "Нужно подтверждение: confirm: true"),
}).strict();

function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

type RouteView = {
  localNodeId: string;
  target: string | null;
  saved: boolean;
  source: "admin" | "env" | "default";
  /** Адрес API, куда эта нода шлёт запросы панели; `null` — отвечает локальный API. */
  upstream: string | null;
  reloadSeconds: number;
  nodes: Array<{ id: string; upstream: string; local: boolean; status: string | null }>;
};

async function buildView(registry?: SandboxNode[]): Promise<{ view: RouteView; registry: SandboxNode[] }> {
  const nodes = registry ?? await listNodes().catch(() => []);
  const options = await panelApiNodes(nodes);
  // Выбор могли сохранить на другой ноде: перед чтением сверяем кэш платформы с общим файлом.
  await refreshPlatformEnv();
  const route = effectivePanelApiRoute();
  const local = nodeId();
  // У выключенной ВМ в реестре может остаться `online` без свежего heartbeat: показываем
  // эффективный статус, иначе админка считает выключенную node-3 включённой.
  const statusById = new Map(nodes.map(node => [node.id, effectiveNodeStatus(node)]));
  const targetNode = route.target ? options.find(node => node.id === route.target) : undefined;
  const upstream = route.target && route.target !== local ? targetNode?.upstream ?? null : null;
  return {
    registry: nodes,
    view: {
      localNodeId: local,
      target: route.target,
      saved: route.saved,
      source: route.source,
      upstream,
      reloadSeconds: PANEL_API_MAP_RELOAD_SECONDS,
      nodes: options.map(node => ({
        id: node.id,
        upstream: node.upstream,
        local: node.id === local,
        status: statusById.get(node.id) ?? null,
      })),
    },
  };
}

export async function registerAdminPanelApiRouteRoutes(app: FastifyInstance) {
  app.get("/api/admin/nodes/panel-api-route", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return (await buildView()).view;
  });

  app.put("/api/admin/nodes/panel-api-route", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = putSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return reply.code(400).send({
        error: issue?.message ?? "Укажите target: id узла или null, чтобы выключить",
        code: "BAD_REQUEST",
      });
    }

    await refreshPlatformEnv();
    const before = effectivePanelApiRoute();
    const registry = await listNodes().catch(() => []);
    const options = await panelApiNodes(registry);
    const target = parsed.data.target ? parsed.data.target : null;
    if (target !== null && !options.some(node => node.id === target)) {
      return reply.code(400).send({
        error: "Узел не найден или у него нет приватного адреса API: " + target,
        code: "UNKNOWN_TARGET",
      });
    }

    try {
      await applyPanelApiRoute(target);
    } catch (error) {
      return reply.code(502).send({
        error: "Не удалось записать маршрут Caddy: " + errorText(error),
        code: "CADDY_MAP_FAILED",
      });
    }
    try {
      await savePanelApiRouteSetting(target);
    } catch (error) {
      // Настройка не сохранилась — возвращаем прежний map, чтобы Caddy не разошёлся с админкой.
      try {
        if (before.saved) await applyPanelApiRoute(before.target);
        else await applyDefaultPanelApiMap();
      } catch {
        // Откат — лучшее усилие; главное — честно вернуть ошибку сохранения.
      }
      return reply.code(500).send({
        error: "Не удалось сохранить выбор: " + errorText(error),
        code: "SAVE_FAILED",
      });
    }

    await recordAudit({
      action: "node.panel_api_route",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      target: target ?? "off",
      targetLabel: target ?? "выключен",
      ip: request.ip,
      details: { from: before.target ?? "off", to: target ?? "off" },
    });

    const { view } = await buildView(registry);
    const targetStatus = target !== null ? view.nodes.find(node => node.id === target)?.status : undefined;
    const warning = targetStatus === "offline"
      ? "Узел " + target + " сейчас offline: Caddy будет отвечать локальным API, пока он не поднимется."
      : targetStatus === "draining"
        ? "Узел " + target + " в статусе draining: API он обслуживает, но новые проекты туда не размещаются."
        : undefined;
    return { ...view, saved: true, ...(warning ? { warning } : {}) };
  });
}
