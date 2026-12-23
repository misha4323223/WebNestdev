import { apiJson } from "./api";

/** Статус записи доступа к «Интерпрайзу»: ждёт входа, активирован или отозван. */
export type EnterpriseAccessStatus = "pending" | "accepted" | "revoked";

export type EnterpriseAccessItem = {
  id: string;
  email: string;
  status: EnterpriseAccessStatus;
  note: string;
  createdAt: string;
  createdBy: string;
  createdByEmail: string;
  sentAt: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string;
  accessUntil: string | null;
  revokedAt: string | null;
  revokedBy: string;
  inviteExpired: boolean;
  active: boolean;
};

export type EnterpriseAccessState = { active: boolean; until: string | null };
export type EnterpriseAccessList = { items: EnterpriseAccessItem[] };
export type EnterpriseAccessInviteResult = EnterpriseAccessList & {
  ok: true;
  item: EnterpriseAccessItem;
  link: string;
  emailSent: boolean;
};
export type EnterpriseAccessRevokeResult = EnterpriseAccessList & { ok: true; item: EnterpriseAccessItem };
export type EnterpriseAccessMine = { access: EnterpriseAccessState; items: EnterpriseAccessItem[] };
export type AcceptEnterpriseAccessResult = {
  ok: true;
  already: boolean;
  item: EnterpriseAccessItem;
  access: EnterpriseAccessState;
};

const jsonHeaders = { "content-type": "application/json" };

/** Кабинет владельца платформы: список выданных доступов. */
export const listPlatformEnterpriseAccess = () => apiJson<EnterpriseAccessList>("/api/platform/enterprise/access");

/** Кабинет владельца: отправить доступ на почту (тариф при этом не подключается). */
export const invitePlatformEnterpriseAccess = (email: string, note?: string) =>
  apiJson<EnterpriseAccessInviteResult>("/api/platform/enterprise/access", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ email, ...(note?.trim() ? { note: note.trim() } : {}) }),
  });

export const resendPlatformEnterpriseAccess = (id: string) =>
  apiJson<EnterpriseAccessInviteResult>(`/api/platform/enterprise/access/${encodeURIComponent(id)}/resend`, { method: "POST" });

export const revokePlatformEnterpriseAccess = (id: string) =>
  apiJson<EnterpriseAccessRevokeResult>(`/api/platform/enterprise/access/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Страница `/enterprise`: мой доступ и записи, выданные на мою почту. */
export const getMyEnterpriseAccess = () => apiJson<EnterpriseAccessMine>("/api/enterprise-access/me");

export const acceptEnterpriseAccess = (token: string) =>
  apiJson<AcceptEnterpriseAccessResult>("/api/enterprise-access/accept", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ token }),
  });

/**
 * Достаёт код из ссылки из письма или принимает сам код. Ссылку можно вставить
 * целиком (`https://nestdev.ru/enterprise?token=...`) или её часть с `token=`.
 */
export function parseEnterpriseAccessToken(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("/") || raw.includes("?")) {
    try {
      const url = new URL(raw, "https://nestdev.ru");
      return (url.searchParams.get("token") ?? "").trim();
    } catch {
      return "";
    }
  }
  return raw;
}
