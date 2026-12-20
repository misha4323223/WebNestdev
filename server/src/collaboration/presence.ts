import { randomUUID } from "node:crypto";
import type { OnlineParticipant, ProjectOperationKind, ProjectRole, PublicProjectOperation } from "./types.js";

/**
 * Присутствие и блокировка операций живут в памяти процесса ноды-владельца.
 * owner-router направляет все `/api/projects/:id/...` и `/ws?projectId=` по
 * project.node, поэтому один проект всегда обслуживает один процесс.
 */

const DEFAULT_PRESENCE_TTL_MS = 45_000;
const DEFAULT_OPERATION_TTL_MS = 4 * 60 * 60 * 1000;

function presenceTtlMs(): number {
  const value = Number(process.env.WEBNESTDEV_COLLAB_PRESENCE_TTL_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_PRESENCE_TTL_MS;
}

function operationTtlMs(): number {
  const value = Number(process.env.WEBNESTDEV_COLLAB_OPERATION_TTL_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_OPERATION_TTL_MS;
}

type PresenceRecord = {
  userId: string;
  email: string;
  role: ProjectRole;
  activity: "viewing" | "editing";
  file: string | null;
  lastSeenAt: number;
  expiresAt: number;
};

type OperationRecord = {
  id: string;
  kind: ProjectOperationKind;
  userId: string;
  email: string;
  role: ProjectRole;
  startedAt: number;
  expiresAt: number;
};

const presenceByProject = new Map<string, Map<string, PresenceRecord>>();
const operationsByProject = new Map<string, OperationRecord>();

export class ProjectOperationBusyError extends Error {
  readonly code = "PROJECT_OPERATION_BUSY";
  readonly operation: PublicProjectOperation;

  constructor(operation: PublicProjectOperation) {
    super(operationBusyMessage(operation));
    this.name = "ProjectOperationBusyError";
    this.operation = operation;
  }
}

export function operationBusyMessage(operation: Pick<PublicProjectOperation, "kind" | "email" | "userId">): string {
  const who = operation.email || "другой участник";
  if (operation.kind === "agent") {
    return `Сейчас агент уже запущен у ${who}. Дождитесь окончания запуска.`;
  }
  return `Сейчас в терминале работает ${who}. Дождитесь завершения команды.`;
}

function publicOperation(record: OperationRecord): PublicProjectOperation {
  return {
    kind: record.kind,
    userId: record.userId,
    email: record.email,
    role: record.role,
    startedAt: new Date(record.startedAt).toISOString(),
  };
}

function activeOperation(projectId: string, now = Date.now()): OperationRecord | null {
  const record = operationsByProject.get(projectId);
  if (!record) return null;
  if (record.expiresAt <= now) {
    operationsByProject.delete(projectId);
    return null;
  }
  return record;
}

export function touchPresence(
  projectId: string,
  input: { userId: string; email: string; role: ProjectRole; activity?: "viewing" | "editing"; file?: string | null },
  now = Date.now(),
): OnlineParticipant {
  let projectPresence = presenceByProject.get(projectId);
  if (!projectPresence) {
    projectPresence = new Map();
    presenceByProject.set(projectId, projectPresence);
  }
  for (const [userId, record] of projectPresence) {
    if (record.expiresAt <= now) projectPresence.delete(userId);
  }
  const record: PresenceRecord = {
    userId: input.userId,
    email: input.email,
    role: input.role,
    activity: input.activity ?? "viewing",
    file: input.file ?? null,
    lastSeenAt: now,
    expiresAt: now + presenceTtlMs(),
  };
  projectPresence.set(input.userId, record);
  return toPublicPresence(record);
}

function toPublicPresence(record: PresenceRecord): OnlineParticipant {
  return {
    userId: record.userId,
    email: record.email,
    role: record.role,
    activity: record.activity,
    file: record.file,
    lastSeenAt: new Date(record.lastSeenAt).toISOString(),
  };
}

export function listPresence(projectId: string, now = Date.now()): OnlineParticipant[] {
  const projectPresence = presenceByProject.get(projectId);
  if (!projectPresence) return [];
  const online: OnlineParticipant[] = [];
  for (const [userId, record] of projectPresence) {
    if (record.expiresAt <= now) {
      projectPresence.delete(userId);
      continue;
    }
    online.push(toPublicPresence(record));
  }
  online.sort((a, b) => a.email.localeCompare(b.email));
  return online;
}

export function removePresence(projectId: string, userId: string): void {
  const projectPresence = presenceByProject.get(projectId);
  if (!projectPresence) return;
  projectPresence.delete(userId);
  if (!projectPresence.size) presenceByProject.delete(projectId);
}

export function getProjectOperation(projectId: string, now = Date.now()): PublicProjectOperation | null {
  const record = activeOperation(projectId, now);
  return record ? publicOperation(record) : null;
}

export type OperationLease = {
  operation: PublicProjectOperation;
  release: () => void;
};

/**
 * Захватывает единственный слот операции (агент или терминал) на проект.
 * Возвращает null, если слот уже занят другим участником (или этим же — повторный
 * запуск тоже блокируется до завершения предыдущего).
 */
export function tryAcquireProjectOperation(
  projectId: string,
  kind: ProjectOperationKind,
  holder: { userId: string; email: string; role: ProjectRole },
  now = Date.now(),
): OperationLease | null {
  const current = activeOperation(projectId, now);
  if (current) return null;
  const record: OperationRecord = {
    id: randomUUID(),
    kind,
    userId: holder.userId,
    email: holder.email,
    role: holder.role,
    startedAt: now,
    expiresAt: now + operationTtlMs(),
  };
  operationsByProject.set(projectId, record);
  return {
    operation: publicOperation(record),
    release: () => {
      if (operationsByProject.get(projectId)?.id === record.id) operationsByProject.delete(projectId);
    },
  };
}

export function clearProjectRuntimeState(projectId: string): void {
  presenceByProject.delete(projectId);
  operationsByProject.delete(projectId);
}

/** Только для тестов: сбрасывает всё состояние процесса. */
export function resetCollaborationRuntimeForTests(): void {
  presenceByProject.clear();
  operationsByProject.clear();
}
