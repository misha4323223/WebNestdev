import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery, type YdbQueryTag } from "../storage/pg.js";
import type { MemberRole, ProjectInvite, ProjectMember } from "./types.js";

/**
 * Хранилище совместного доступа. Модуль намеренно не импортирует project-store:
 * project-store сам вызывает очистку при удалении и переносе проекта, поэтому
 * обратная зависимость создала бы цикл.
 */

export const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COLLAB_DIR_NAME = "collaboration";

function rootDir(): string {
  return process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
}

function membersFile(): string {
  return path.join(rootDir(), COLLAB_DIR_NAME, "members.json");
}

function invitesFile(): string {
  return path.join(rootDir(), COLLAB_DIR_NAME, "invites.json");
}

async function readJsonArray<T>(file: string): Promise<T[]> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[collaboration] не удалось прочитать файл хранилища", file, error);
    return [];
  }
}

async function writeJsonArray(file: string, value: unknown[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

type MemberRow = {
  project_id: string;
  user_id: string;
  role: string;
  added_at: unknown;
  added_by: string;
};

type InviteRow = {
  id: string;
  project_id: string;
  role: string;
  email: string | null;
  token_hash: string;
  created_by: string;
  created_at: unknown;
  expires_at: unknown;
  accepted_at: unknown;
  accepted_by: string | null;
};

function memberFromRow(row: MemberRow): ProjectMember {
  return {
    projectId: row.project_id,
    userId: row.user_id,
    role: row.role === "viewer" ? "viewer" : "editor",
    addedAt: iso(row.added_at),
    addedBy: row.added_by,
  };
}

function inviteFromRow(row: InviteRow): ProjectInvite {
  return {
    id: row.id,
    projectId: row.project_id,
    role: row.role === "viewer" ? "viewer" : "editor",
    email: row.email ?? null,
    tokenHash: row.token_hash,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    acceptedAt: row.accepted_at ? iso(row.accepted_at) : null,
    acceptedBy: row.accepted_by ?? null,
  };
}

export function hashInviteToken(token: string): string {
  return `sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

export function createInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export function inviteTtlMs(): number {
  const hours = Number(process.env.WEBNESTDEV_COLLAB_INVITE_TTL_HOURS);
  if (Number.isFinite(hours) && hours > 0) return hours * 60 * 60 * 1000;
  return DEFAULT_INVITE_TTL_MS;
}

/** Все участия пользователя в чужих проектах (для общего списка проектов). */
export async function listMembershipsForUser(userId: string): Promise<ProjectMember[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      SELECT project_id, user_id, role, added_at, added_by
      FROM ${sql.identifier(getTable("project_members"))}
      WHERE user_id = ${userId}
      ORDER BY added_at DESC
    `;
    return rows.map(memberFromRow);
  }
  const all = await readJsonArray<ProjectMember>(membersFile());
  return all.filter(member => member.userId === userId).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export async function listMembers(projectId: string): Promise<ProjectMember[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      SELECT project_id, user_id, role, added_at, added_by
      FROM ${sql.identifier(getTable("project_members"))}
      WHERE project_id = ${projectId}
      ORDER BY added_at ASC
    `;
    return rows.map(memberFromRow);
  }
  const all = await readJsonArray<ProjectMember>(membersFile());
  return all.filter(member => member.projectId === projectId).sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

export async function getMember(projectId: string, userId: string): Promise<ProjectMember | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      SELECT project_id, user_id, role, added_at, added_by
      FROM ${sql.identifier(getTable("project_members"))}
      WHERE project_id = ${projectId} AND user_id = ${userId}
      LIMIT 1
    `;
    return rows[0] ? memberFromRow(rows[0]) : null;
  }
  const all = await readJsonArray<ProjectMember>(membersFile());
  return all.find(member => member.projectId === projectId && member.userId === userId) ?? null;
}

/**
 * Добавляет участника или меняет его роль. Владелец в таблицу не попадает — он
 * определяется по project.userId, поэтому сменить владельца через эту функцию нельзя.
 */
export async function upsertMember(input: {
  projectId: string;
  userId: string;
  role: MemberRole;
  addedBy: string;
  now?: string;
}): Promise<ProjectMember> {
  const now = input.now ?? new Date().toISOString();
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      INSERT INTO ${sql.identifier(getTable("project_members"))} (project_id, user_id, role, added_at, added_by)
      VALUES (${input.projectId}, ${input.userId}, ${input.role}, ${now}, ${input.addedBy})
      ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
      RETURNING project_id, user_id, role, added_at, added_by
    `;
    return memberFromRow(rows[0]!);
  }
  const all = await readJsonArray<ProjectMember>(membersFile());
  const index = all.findIndex(member => member.projectId === input.projectId && member.userId === input.userId);
  let saved: ProjectMember;
  if (index >= 0) {
    saved = { ...all[index]!, role: input.role };
    all[index] = saved;
  } else {
    saved = { projectId: input.projectId, userId: input.userId, role: input.role, addedAt: now, addedBy: input.addedBy };
    all.push(saved);
  }
  await writeJsonArray(membersFile(), all);
  return saved;
}

export async function removeMember(projectId: string, userId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ user_id: string }>>`
      DELETE FROM ${sql.identifier(getTable("project_members"))}
      WHERE project_id = ${projectId} AND user_id = ${userId}
      RETURNING user_id
    `;
    return rows.length > 0;
  }
  const all = await readJsonArray<ProjectMember>(membersFile());
  const next = all.filter(member => !(member.projectId === projectId && member.userId === userId));
  if (next.length === all.length) return false;
  await writeJsonArray(membersFile(), next);
  return true;
}

export async function listProjectInvites(projectId: string): Promise<ProjectInvite[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<InviteRow[]>`
      SELECT id, project_id, role, email, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by
      FROM ${sql.identifier(getTable("project_invites"))}
      WHERE project_id = ${projectId}
      ORDER BY created_at DESC
    `;
    return rows.map(inviteFromRow);
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  return all.filter(invite => invite.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createProjectInvite(input: {
  projectId: string;
  role: MemberRole;
  email: string | null;
  createdBy: string;
  tokenHash: string;
  now?: number;
  ttlMs?: number;
}): Promise<ProjectInvite> {
  const now = input.now ?? Date.now();
  const invite: ProjectInvite = {
    id: randomUUID(),
    projectId: input.projectId,
    role: input.role,
    email: input.email,
    tokenHash: input.tokenHash,
    createdBy: input.createdBy,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (input.ttlMs ?? inviteTtlMs())).toISOString(),
    acceptedAt: null,
    acceptedBy: null,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("project_invites"))}
        (id, project_id, role, email, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by)
      VALUES (${invite.id}, ${invite.projectId}, ${invite.role}, ${invite.email}, ${invite.tokenHash},
        ${invite.createdBy}, ${invite.createdAt}, ${invite.expiresAt}, NULL, NULL)
    `;
    return invite;
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  all.push(invite);
  await writeJsonArray(invitesFile(), all);
  return invite;
}

export async function getInviteByTokenHash(tokenHash: string): Promise<ProjectInvite | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<InviteRow[]>`
      SELECT id, project_id, role, email, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by
      FROM ${sql.identifier(getTable("project_invites"))}
      WHERE token_hash = ${tokenHash}
      LIMIT 1
    `;
    return rows[0] ? inviteFromRow(rows[0]) : null;
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  return all.find(invite => invite.tokenHash === tokenHash) ?? null;
}

export async function revokeProjectInvite(projectId: string, inviteId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ id: string }>>`
      DELETE FROM ${sql.identifier(getTable("project_invites"))}
      WHERE project_id = ${projectId} AND id = ${inviteId}
      RETURNING id
    `;
    return rows.length > 0;
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  const next = all.filter(invite => !(invite.projectId === projectId && invite.id === inviteId));
  if (next.length === all.length) return false;
  await writeJsonArray(invitesFile(), next);
  return true;
}

/** Отмечает приглашение использованным ровно один раз. */
export async function markInviteAccepted(inviteId: string, userId: string, now = new Date().toISOString()): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ id: string }>>`
      UPDATE ${sql.identifier(getTable("project_invites"))}
      SET accepted_at = ${now}, accepted_by = ${userId}
      WHERE id = ${inviteId} AND accepted_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  const invite = all.find(item => item.id === inviteId);
  if (!invite || invite.acceptedAt) return false;
  invite.acceptedAt = now;
  invite.acceptedBy = userId;
  await writeJsonArray(invitesFile(), all);
  return true;
}

/**
 * Убирает всех участников и приглашения проекта. Вызывается при удалении и переносе
 * владения: старые участники не должны сохранить доступ к проекту нового владельца.
 */
export async function removeProjectCollaboration(projectId: string, tx?: YdbQueryTag): Promise<void> {
  if (isPostgresEnabled()) {
    const sql = tx ?? ydbQuery();
    await sql`DELETE FROM ${sql.identifier(getTable("project_members"))} WHERE project_id = ${projectId}`;
    await sql`DELETE FROM ${sql.identifier(getTable("project_invites"))} WHERE project_id = ${projectId}`;
    return;
  }
  const members = await readJsonArray<ProjectMember>(membersFile());
  const nextMembers = members.filter(member => member.projectId !== projectId);
  if (nextMembers.length !== members.length) await writeJsonArray(membersFile(), nextMembers);
  const invites = await readJsonArray<ProjectInvite>(invitesFile());
  const nextInvites = invites.filter(invite => invite.projectId !== projectId);
  if (nextInvites.length !== invites.length) await writeJsonArray(invitesFile(), nextInvites);
}

/** Чистит истёкшие и уже использованные приглашения, чтобы файл не рос бесконечно. */
export async function pruneProjectInvites(projectId: string, now = Date.now()): Promise<void> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const nowIso = new Date(now).toISOString();
    await sql`
      DELETE FROM ${sql.identifier(getTable("project_invites"))}
      WHERE project_id = ${projectId}
        AND (accepted_at IS NOT NULL OR expires_at <= ${nowIso})
    `;
    return;
  }
  const all = await readJsonArray<ProjectInvite>(invitesFile());
  const next = all.filter(invite => {
    if (invite.projectId !== projectId) return true;
    if (invite.acceptedAt) return false;
    return Date.parse(invite.expiresAt) > now;
  });
  if (next.length !== all.length) await writeJsonArray(invitesFile(), next);
}
