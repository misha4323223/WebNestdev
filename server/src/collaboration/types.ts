export type ProjectRole = "owner" | "editor" | "viewer";

export type MemberRole = Exclude<ProjectRole, "owner">;

export type ProjectMember = {
  projectId: string;
  userId: string;
  role: MemberRole;
  addedAt: string;
  addedBy: string;
};

export type ProjectInvite = {
  id: string;
  projectId: string;
  role: MemberRole;
  /** Если задана почта, принять приглашение может только аккаунт с этой почтой. */
  email: string | null;
  tokenHash: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string | null;
};

export type PublicInvite = {
  id: string;
  role: MemberRole;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
};

export type PublicMember = {
  userId: string;
  email: string;
  role: ProjectRole;
  isOwner: boolean;
  addedAt: string;
};

export type OnlineParticipant = {
  userId: string;
  email: string;
  role: ProjectRole;
  activity: "viewing" | "editing";
  file: string | null;
  lastSeenAt: string;
};

export type ProjectOperationKind = "agent" | "terminal";

export type PublicProjectOperation = {
  kind: ProjectOperationKind;
  userId: string;
  email: string;
  role: ProjectRole;
  startedAt: string;
};

export type CollaborationState = {
  me: { userId: string; email: string; role: ProjectRole };
  owner: { id: string; email: string };
  role: ProjectRole;
  members: PublicMember[];
  invites: Array<PublicInvite & { note?: string }>;
  online: OnlineParticipant[];
  operation: PublicProjectOperation | null;
  capabilities: {
    canEdit: boolean;
    canManage: boolean;
    canManageInvites: boolean;
  };
  serverTime: number;
};
