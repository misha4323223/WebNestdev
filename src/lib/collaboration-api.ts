import { apiJson } from "./api";

export type ProjectRole = "owner" | "editor" | "viewer";
export type MemberRole = "editor" | "viewer";

export type CollaborationMember = {
  userId: string;
  email: string;
  role: ProjectRole;
  isOwner: boolean;
  addedAt: string;
};

export type CollaborationInvite = {
  id: string;
  role: MemberRole;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  note?: string;
};

export type OnlineParticipant = {
  userId: string;
  email: string;
  role: ProjectRole;
  activity: "viewing" | "editing";
  file: string | null;
  lastSeenAt: string;
};

export type ProjectOperation = {
  kind: "agent" | "terminal";
  userId: string;
  email: string;
  role: ProjectRole;
  startedAt: string;
};

export type CollaborationState = {
  me: { userId: string; email: string; role: ProjectRole };
  owner: { id: string; email: string };
  role: ProjectRole;
  members: CollaborationMember[];
  invites: CollaborationInvite[];
  online: OnlineParticipant[];
  operation: ProjectOperation | null;
  capabilities: { canEdit: boolean; canManage: boolean; canManageInvites: boolean };
  serverTime: number;
};

export const getCollaboration = (projectId: string) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration");

export const sendPresence = (projectId: string, body: { activity?: "viewing" | "editing"; file?: string | null }) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/presence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const addCollaborationMember = (projectId: string, body: { email: string; role: MemberRole }) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/members", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const updateCollaborationMember = (projectId: string, userId: string, role: MemberRole) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/members/" + encodeURIComponent(userId), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });

export const removeCollaborationMember = (projectId: string, userId: string) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/members/" + encodeURIComponent(userId), {
    method: "DELETE",
  });

export const leaveProject = (projectId: string) =>
  apiJson<{ left: boolean; projectId: string }>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/leave", {
    method: "POST",
  });

export const createCollaborationInvite = (projectId: string, body: { role: MemberRole; email?: string }) =>
  apiJson<{ invite: CollaborationInvite; token: string; url: string; roleLabel: string; note: string }>(
    "/api/projects/" + encodeURIComponent(projectId) + "/collaboration/invites",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );

export const revokeCollaborationInvite = (projectId: string, inviteId: string) =>
  apiJson<CollaborationState>("/api/projects/" + encodeURIComponent(projectId) + "/collaboration/invites/" + encodeURIComponent(inviteId), {
    method: "DELETE",
  });

export const acceptCollaborationInvite = (token: string) =>
  apiJson<{ ok: boolean; projectId: string; project: { id: string; name: string }; role: ProjectRole; roleLabel: string }>(
    "/api/collaboration/invites/" + encodeURIComponent(token) + "/accept",
    { method: "POST" },
  );
