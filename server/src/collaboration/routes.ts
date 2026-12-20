import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getUser, findUserByEmail } from "../auth/auth-store.js";
import { getProject } from "../project-store.js";
import { requireUser } from "../auth/auth.js";
import { requireProjectAccess, type ProjectAccess } from "./access.js";
import {
  createInviteToken,
  createProjectInvite,
  getInviteByTokenHash,
  getMember,
  hashInviteToken,
  listMembers,
  listProjectInvites,
  markInviteAccepted,
  pruneProjectInvites,
  removeMember,
  revokeProjectInvite,
  upsertMember,
} from "./store.js";
import {
  clearProjectRuntimeState,
  getProjectOperation,
  listPresence,
  removePresence,
  touchPresence,
} from "./presence.js";
import type { CollaborationState, MemberRole, ProjectInvite, PublicInvite, PublicMember, ProjectRole } from "./types.js";

const idParams = z.object({ id: z.string().min(1).max(200) });
const memberParams = z.object({ id: z.string().min(1).max(200), userId: z.string().min(1).max(200) });
const inviteParams = z.object({ id: z.string().min(1).max(200), inviteId: z.string().min(1).max(200) });
const tokenParams = z.object({ token: z.string().min(10).max(500) });
const roleSchema = z.enum(["editor", "viewer"]);
const presenceSchema = z.object({
  activity: z.enum(["viewing", "editing"]).optional(),
  file: z.string().trim().max(500).nullable().optional(),
});
const memberAddSchema = z.object({
  email: z.string().trim().email("Проверьте адрес почты").max(200),
  role: roleSchema,
});
const memberPatchSchema = z.object({ role: roleSchema });
const inviteCreateSchema = z.object({
  role: roleSchema,
  email: z.union([z.string().trim().email("Проверьте адрес почты").max(200), z.literal("")]).optional(),
});

function publicInvite(invite: ProjectInvite): PublicInvite {
  return {
    id: invite.id,
    role: invite.role,
    email: invite.email,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    acceptedAt: invite.acceptedAt,
  };
}

async function stateFor(access: ProjectAccess): Promise<CollaborationState> {
  const { project, actor, role } = access;
  const [owner, records, invites] = await Promise.all([
    getUser(project.userId).catch(() => null),
    listMembers(project.id),
    listProjectInvites(project.id),
  ]);
  const ownerEmail = owner?.email ?? "";
  const members: PublicMember[] = [{
    userId: project.userId,
    email: ownerEmail,
    role: "owner",
    isOwner: true,
    addedAt: project.createdAt ?? new Date(0).toISOString(),
  }];
  for (const record of records) {
    if (record.userId === project.userId) continue;
    const user = await getUser(record.userId).catch(() => null);
    members.push({
      userId: record.userId,
      email: user?.email ?? record.userId,
      role: record.role,
      isOwner: false,
      addedAt: record.addedAt,
    });
  }
  const now = Date.now();
  const activeInvites = role === "owner"
    ? invites
      .filter(invite => !invite.acceptedAt && Date.parse(invite.expiresAt) > now)
      .map(invite => ({ ...publicInvite(invite), note: "Ссылка показывается один раз при создании" }))
    : [];
  return {
    me: { userId: actor.id, email: actor.email, role: role as ProjectRole },
    owner: { id: project.userId, email: ownerEmail },
    role: role as ProjectRole,
    members,
    invites: activeInvites,
    online: listPresence(project.id),
    operation: getProjectOperation(project.id),
    capabilities: {
      canEdit: role === "owner" || role === "editor",
      canManage: role === "owner",
      canManageInvites: role === "owner",
    },
    serverTime: now,
  };
}

function roleLabel(role: MemberRole): string {
  return role === "editor" ? "Редактор" : "Наблюдатель";
}

export async function registerCollaborationRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Состояние совместной работы: участники, приглашения (только владельцу),
   * кто онлайн и какая операция сейчас занята. GET доступен любому участнику.
   */
  app.get("/api/projects/:id/collaboration", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "read");
    if (!access) return;
    return stateFor(access);
  });

  /**
   * Heartbeat присутствия. Разрешён и наблюдателю: он ничего не меняет в проекте,
   * только сообщает, что участник сейчас смотрит проект.
   */
  app.post("/api/projects/:id/collaboration/presence", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "read");
    if (!access) return;
    const body = presenceSchema.parse(request.body ?? {});
    touchPresence(access.project.id, {
      userId: access.actor.id,
      email: access.actor.email,
      role: access.role,
      activity: body.activity ?? "viewing",
      file: body.file ?? null,
    });
    return stateFor(access);
  });

  /** Добавить участника по почте или изменить роль уже добавленного. Только владелец. */
  app.post("/api/projects/:id/collaboration/members", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    const body = memberAddSchema.parse(request.body ?? {});
    const normalizedEmail = body.email.toLowerCase();
    const target = await findUserByEmail(normalizedEmail);
    if (!target) {
      return reply.code(404).send({ error: "Аккаунт с такой почтой не найден", code: "USER_NOT_FOUND" });
    }
    if (target.id === access.ownerId) {
      return reply.code(400).send({ error: "Вы уже владелец этого проекта", code: "ALREADY_OWNER" });
    }
    await upsertMember({
      projectId: access.project.id,
      userId: target.id,
      role: body.role,
      addedBy: access.actor.id,
    });
    return stateFor(access);
  });

  /** Сменить роль участника. Владельца изменить нельзя — только передать проект. */
  app.patch("/api/projects/:id/collaboration/members/:userId", async (request, reply) => {
    const params = memberParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    const body = memberPatchSchema.parse(request.body ?? {});
    if (params.userId === access.ownerId) {
      return reply.code(400).send({ error: "Владелец проекта всегда имеет полный доступ", code: "OWNER_IMMUTABLE" });
    }
    const existing = await getMember(access.project.id, params.userId);
    if (!existing) {
      return reply.code(404).send({ error: "Участник не найден", code: "MEMBER_NOT_FOUND" });
    }
    await upsertMember({
      projectId: access.project.id,
      userId: params.userId,
      role: body.role,
      addedBy: access.actor.id,
    });
    return stateFor(access);
  });

  /** Удалить участника из проекта. Только владелец. */
  app.delete("/api/projects/:id/collaboration/members/:userId", async (request, reply) => {
    const params = memberParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    if (params.userId === access.ownerId) {
      return reply.code(400).send({ error: "Владелец проекта всегда имеет полный доступ", code: "OWNER_IMMUTABLE" });
    }
    const removed = await removeMember(access.project.id, params.userId);
    if (!removed) {
      return reply.code(404).send({ error: "Участник не найден", code: "MEMBER_NOT_FOUND" });
    }
    removePresence(access.project.id, params.userId);
    return stateFor(access);
  });

  /** Выйти из чужого проекта. Владелец выйти не может — он может только передать проект. */
  app.post("/api/projects/:id/collaboration/leave", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "read");
    if (!access) return;
    if (access.role === "owner") {
      return reply.code(400).send({ error: "Владелец не может выйти из своего проекта — передайте его другому аккаунту", code: "OWNER_CANNOT_LEAVE" });
    }
    await removeMember(access.project.id, access.actor.id);
    removePresence(access.project.id, access.actor.id);
    return { left: true, projectId: access.project.id };
  });

  /** Создать приглашение по ссылке (и, необязательно, с ограничением по почте). Только владелец. */
  app.post("/api/projects/:id/collaboration/invites", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    const body = inviteCreateSchema.parse(request.body ?? {});
    const email = body.email ? body.email.toLowerCase() : null;
    const { token, tokenHash } = createInviteToken();
    const invite = await createProjectInvite({
      projectId: access.project.id,
      role: body.role,
      email,
      createdBy: access.actor.id,
      tokenHash,
    });
    return reply.code(201).send({
      invite: publicInvite(invite),
      token,
      url: `/invite/${token}`,
      roleLabel: roleLabel(body.role),
      note: "Ссылка показывается один раз. Если потеряли — отзовите приглашение и создайте новое.",
    });
  });

  /** Активные приглашения без секретных токенов. Только владелец. */
  app.get("/api/projects/:id/collaboration/invites", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    await pruneProjectInvites(access.project.id);
    const invites = await listProjectInvites(access.project.id);
    const now = Date.now();
    return {
      invites: invites
        .filter(invite => !invite.acceptedAt && Date.parse(invite.expiresAt) > now)
        .map(invite => ({ ...publicInvite(invite), note: "Ссылка показывается один раз при создании" })),
    };
  });

  /** Отозвать приглашение. Только владелец. */
  app.delete("/api/projects/:id/collaboration/invites/:inviteId", async (request, reply) => {
    const params = inviteParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    const removed = await revokeProjectInvite(access.project.id, params.inviteId);
    if (!removed) {
      return reply.code(404).send({ error: "Приглашение не найдено", code: "INVITE_NOT_FOUND" });
    }
    return stateFor(access);
  });

  /**
   * Принять приглашение по ссылке. Токен передаётся один раз и сверяется по хешу.
   * Если приглашение выписано на почту, войти можно только под этим аккаунтом.
   */
  app.post("/api/collaboration/invites/:token/accept", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const params = tokenParams.parse(request.params);
    const invite = await getInviteByTokenHash(hashInviteToken(params.token));
    if (!invite || invite.acceptedAt || Date.parse(invite.expiresAt) <= Date.now()) {
      return reply.code(404).send({ error: "Приглашение не найдено или уже истекло", code: "INVITE_INVALID" });
    }
    if (invite.email && invite.email.toLowerCase() !== user.email.toLowerCase()) {
      return reply.code(403).send({
        error: "Это приглашение создано для другой почты. Войдите под аккаунтом " + invite.email + ".",
        code: "INVITE_EMAIL_MISMATCH",
      });
    }
    const project = await getProject(invite.projectId);
    if (!project) {
      return reply.code(404).send({ error: "Проект не найден", code: "PROJECT_NOT_FOUND" });
    }
    let role: ProjectRole;
    if (project.userId === user.id) {
      role = "owner";
    } else {
      const existing = await getMember(project.id, user.id);
      if (existing) {
        role = existing.role;
      } else {
        await upsertMember({
          projectId: project.id,
          userId: user.id,
          role: invite.role,
          addedBy: invite.createdBy,
        });
        role = invite.role;
      }
    }
    const accepted = await markInviteAccepted(invite.id, user.id);
    if (!accepted) {
      return reply.code(404).send({ error: "Приглашение уже использовано или истекло", code: "INVITE_INVALID" });
    }
    return {
      ok: true,
      projectId: project.id,
      project: { id: project.id, name: project.name },
      role,
      roleLabel: roleLabel(role as MemberRole),
    };
  });

  /** Служебный сброс присутствия при удалении/переносе проекта (вызывается из проекта). */
  app.delete("/api/projects/:id/collaboration/runtime", async (request, reply) => {
    const params = idParams.parse(request.params);
    const access = await requireProjectAccess(request, reply, params.id, "owner");
    if (!access) return;
    clearProjectRuntimeState(access.project.id);
    return { ok: true };
  });
}

/** Экспорт для тестов и других модулей: публичное представление участника. */
export const collaborationInternals = { stateFor, roleLabel };
export type { CollaborationState };
export function getProjectForCollaboration(projectId: string) {
  return getProject(projectId);
}
