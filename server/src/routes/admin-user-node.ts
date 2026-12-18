import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { isRunActiveAnywhere } from "../agent/run-activity.js";
import { getUser } from "../auth/auth-store.js";
import { getNode } from "../nodes/node-store.js";
import { isNodeFresh } from "../nodes/placement.js";
import { getProject, listProjects, reassignProjectNodesAtomic } from "../project-store.js";
import { migrateProjectToNode } from "../storage/workspace-migration.js";
import { isLocalWorkspace } from "../sandbox/workspace-mode.js";
import { hydratePreview } from "../preview/preview-store.js";
import { listSandboxJobs } from "../sandbox/jobs.js";
import { recordAudit } from "../security/audit-journal.js";

/**
 * Массовый перенос проектов аккаунта на один узел — для внешней админки.
 *
 * Один запрос вместо N: выкатка и обслуживание узла обычно касаются всех проектов человека, а
 * N отдельных вызовов дают N записей в журнале и N промежуточных состояний, в которых половина
 * проектов уже на новом узле, а половина ещё на старом.
 *
 * В shared-режиме файлы не переносятся: все узлы видят общий workspace, поэтому меняется только
 * закрепление. Проект с живым предпросмотром, идущим прогоном или командой песочницы попадает в
 * `failed` с причиной — останавливать чужую работу ради переноса маршрут не имеет права.
 * Остальные shared-проекты переезжают одной транзакцией: либо все, либо ни один.
 * В local-режиме каждый проект переносится отдельно через snapshot/restore на целевой ноде
 * (владелец снимает snapshot и меняет pin); ошибка одного проекта попадает в `failed` и не
 * останавливает остальные.
 */

const paramsSchema = z.object({ id: z.string().min(1).max(100) });

const moveSchema = z.object({
  confirm: z.literal(true),
  node: z.string().trim().min(1).max(120),
  projectIds: z.array(z.string().trim().min(1).max(120)).min(1).max(500),
}).strict();

type FailedMove = { id: string; name: string; error: string };

export async function registerAdminUserNodeRoutes(app: FastifyInstance) {
  app.post("/api/admin/users/:id/projects/node", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const params = paramsSchema.parse(request.params);
    const parsed = moveSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Нужно подтверждение и непустой список: { confirm: true, node, projectIds: [...] }",
        code: "CONFIRM_REQUIRED",
      });
    }

    const user = await getUser(params.id);
    if (!user) return reply.code(404).send({ error: "Пользователь не найден", code: "USER_NOT_FOUND" });

    // Узел проверяется до первого изменения: перенос на узел, который не отвечает, оставил бы
    // проекты в подвешенном состоянии до следующей правки вручную.
    const target = await getNode(parsed.data.node);
    if (!target) return reply.code(404).send({ error: "Узел не найден", code: "NODE_NOT_FOUND" });
    if (target.status !== "online") {
      return reply.code(409).send({
        error: "Узел " + target.id + " в статусе " + target.status + ": перенос возможен только на online",
        code: "NODE_NOT_ONLINE",
      });
    }
    if (!isNodeFresh(target)) {
      return reply.code(409).send({
        error: "Узел " + target.id + " не отвечает: последний heartbeat " + target.lastSeenAt,
        code: "NODE_STALE",
      });
    }

    const ids = [...new Set(parsed.data.projectIds)];
    const owned = new Map((await listProjects(user.id)).map(project => [project.id, project]));
    const foreign: string[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      if (owned.has(id)) continue;
      const project = await getProject(id).catch(() => null);
      if (project) foreign.push(id);
      else missing.push(id);
    }
    if (foreign.length) {
      return reply.code(403).send({
        error: "Проекты принадлежат другому аккаунту: " + foreign.slice(0, 10).join(", "),
        code: "PROJECT_NOT_OWNED",
        projectIds: foreign,
      });
    }
    if (missing.length) {
      return reply.code(400).send({
        error: "Проекты не найдены: " + missing.slice(0, 10).join(", "),
        code: "PROJECT_NOT_FOUND",
        projectIds: missing,
      });
    }

    const failed: FailedMove[] = [];
    const movable = [];
    const toMigrate = [];
    for (const id of ids) {
      const project = owned.get(id)!;
      if (project.node === target.id) continue;
      const preview = await hydratePreview(project.id).catch(() => undefined);
      const jobs = listSandboxJobs(project.id).length;
      const running = await isRunActiveAnywhere(project.id).catch(() => false);
      if (preview || jobs || running) {
        failed.push({
          id: project.id,
          name: project.name,
          error: preview
            ? "Живой предпросмотр: остановите его и повторите"
            : running
              ? "Прогон агента идёт: дождитесь завершения"
              : "Команда песочницы выполняется: дождитесь завершения",
        });
        continue;
      }
      if (project.workspaceMode === "local" || isLocalWorkspace(project.id)) toMigrate.push(project);
      else movable.push(project);
    }

    let moved: Array<{ id: string; name: string }> = [];
    if (movable.length) {
      try {
        const count = await reassignProjectNodesAtomic(movable.map(project => project.id), user.id, target.id);
        if (count !== movable.length) throw new Error("PROJECT_CHANGED");
      } catch {
        return reply.code(409).send({
          error: "Список проектов изменился во время переноса — обновите карточку и повторите",
          code: "PROJECT_CHANGED",
        });
      }
      moved = movable.map(project => ({ id: project.id, name: project.name }));
    }
    for (const project of toMigrate) {
      try {
        await migrateProjectToNode(project.id, user.id, target.id);
        moved.push({ id: project.id, name: project.name });
      } catch (error) {
        failed.push({
          id: project.id,
          name: project.name,
          error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        });
      }
    }

    if (moved.length || failed.length) {
      await recordAudit({
        action: "user.projects.node",
        actorType: "admin",
        actorId: auth.admin.id,
        actorLabel: auth.admin.email,
        target: user.id,
        targetLabel: user.email,
        ip: request.ip,
        details: { node: target.id, moved: moved.length, failed: failed.length },
      });
    }

    return { ok: true, node: target.id, moved, failed };
  });
}
