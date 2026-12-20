import { useEffect, useState } from "react";
import { Check, Copy, Link2, LogOut, RefreshCw, Shield, UserMinus, UserPlus, Users } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  addCollaborationMember,
  createCollaborationInvite,
  leaveProject,
  removeCollaborationMember,
  revokeCollaborationInvite,
  updateCollaborationMember,
  type MemberRole,
} from "../../lib/collaboration-api";
import type { CollaborationController } from "./useCollaboration";

function roleKey(role: string) {
  if (role === "owner") return "collaboration.role.owner" as const;
  if (role === "editor") return "collaboration.role.editor" as const;
  return "collaboration.role.viewer" as const;
}

function shortEmail(email: string) {
  return email.split("@")[0] || email;
}

/**
 * Вкладка «Участники»: роли, приглашения, кто онлайн и кто запустил агента или терминал.
 * Управление доступно владельцу; редактор видит список и может выйти из проекта;
 * наблюдатель только смотрит. Сервер повторяет каждое правило, панель лишь не показывает
 * лишних кнопок.
 */
export function CollaborationPanel({
  projectId,
  projectName,
  collaboration,
  onLeft,
}: {
  projectId: string;
  projectName: string;
  collaboration: CollaborationController;
  onLeft: () => void;
}) {
  const { t, formatDate } = useI18n();
  const { state, isOwner, refresh } = collaboration;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("editor");
  const [inviteRole, setInviteRole] = useState<MemberRole>("editor");
  const [inviteEmail, setInviteEmail] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [generated, setGenerated] = useState<{ url: string; role: MemberRole; email: string | null } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setError("");
    setNotice("");
  }, [projectId]);

  if (!state) {
    return <section className="panel collaboration-panel">
      <div className="panel-title"><div><span className="eyebrow">{t("collaboration.panel.eyebrow")}</span><strong>{t("collaboration.panel.title")}</strong></div></div>
      <div className="collaboration-empty"><Users size={20}/><span>{t("collaboration.loading")}</span></div>
    </section>;
  }

  async function run(label: string, action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(label);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  }

  async function addMember() {
    const trimmed = email.trim();
    if (!trimmed) {
      setError(t("collaboration.error.email"));
      return;
    }
    await run("add", async () => {
      await addCollaborationMember(projectId, { email: trimmed, role });
      setEmail("");
      setNotice(t("collaboration.notice.memberAdded"));
    });
  }

  async function createInvite() {
    await run("invite", async () => {
      const created = await createCollaborationInvite(projectId, {
        role: inviteRole,
        ...(inviteEmail.trim() ? { email: inviteEmail.trim() } : {}),
      });
      setGenerated({
        url: window.location.origin + created.url,
        role: inviteRole,
        email: inviteEmail.trim() ? inviteEmail.trim().toLowerCase() : null,
      });
      setInviteEmail("");
      setCopied(false);
    });
  }

  async function copyLink() {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(t("collaboration.invite.copyFailed"));
    }
  }

  function leave() {
    if (!window.confirm(t("collaboration.leaveConfirm", { name: projectName }))) return;
    void run("leave", async () => {
      await leaveProject(projectId);
      onLeft();
    });
  }

  const operation = state.operation;
  const operationMine = Boolean(operation && operation.userId === state.me.userId);

  return <section className="panel collaboration-panel">
    <div className="panel-title">
      <div>
        <span className="eyebrow">{t("collaboration.panel.eyebrow")}</span>
        <span className="panel-title-strong">
          <strong>{t("collaboration.panel.title")}</strong>
          <span className={"collaboration-role-badge role-" + state.role}><Shield size={11}/>{t(roleKey(state.role))}</span>
          {!isOwner && <span className="collaboration-owner-note">{t("collaboration.panel.ownerIs", { email: state.owner.email || shortEmail(state.owner.id) })}</span>}
        </span>
      </div>
      <button className="ghost-button file-tool" onClick={() => void refresh()} title={t("collaboration.panel.refresh")} aria-label={t("collaboration.panel.refresh")}><RefreshCw size={14}/></button>
    </div>

    {error && <div className="file-error" role="alert">{error}</div>}
    {notice && <div className="file-notice" role="status">{notice}<button type="button" onClick={() => setNotice("")} aria-label={t("collaboration.close")}>×</button></div>}

    {operation && <div className={"collaboration-operation" + (operationMine ? " is-mine" : "")} role="status">
      <strong>{t(operation.kind === "agent" ? "collaboration.operation.agent" : "collaboration.operation.terminal")}</strong>
      <span>{operationMine ? t("collaboration.operation.you") : t("collaboration.operation.other", { email: operation.email || shortEmail(operation.userId) })}</span>
    </div>}

    <div className="collaboration-grid">
      <div className="collaboration-card">
        <h3><span className="collaboration-dot online"/>{t("collaboration.online.title")} <small>{state.online.length}</small></h3>
        {state.online.length === 0
          ? <p className="collaboration-muted">{t("collaboration.online.empty")}</p>
          : <ul className="collaboration-list">
              {state.online.map(person => <li key={person.userId}>
                <span className="collaboration-avatar">{shortEmail(person.email).slice(0, 1).toUpperCase()}</span>
                <span className="collaboration-person">
                  <strong>{person.userId === state.me.userId ? t("collaboration.you") : (person.email || shortEmail(person.userId))}</strong>
                  <small>{t(roleKey(person.role))}{person.activity === "editing" ? " · " + t("collaboration.online.editing") : ""}{person.file ? " · " + person.file : ""}</small>
                </span>
              </li>)}
            </ul>}
      </div>

      <div className="collaboration-card">
        <h3><Users size={14}/>{t("collaboration.members.title")} <small>{state.members.length}</small></h3>
        <ul className="collaboration-list">
          {state.members.map(member => <li key={member.userId}>
            <span className="collaboration-avatar">{shortEmail(member.email || member.userId).slice(0, 1).toUpperCase()}</span>
            <span className="collaboration-person">
              <strong>{member.email || shortEmail(member.userId)}{member.userId === state.me.userId ? " · " + t("collaboration.you") : ""}</strong>
              <small>{member.isOwner ? t("collaboration.members.owner") : t("collaboration.members.since", { date: formatDate(member.addedAt) })}</small>
            </span>
            {member.isOwner
              ? <span className="collaboration-role-badge role-owner">{t("collaboration.role.owner")}</span>
              : isOwner
                ? <span className="collaboration-member-actions">
                    <select
                      className="collaboration-select"
                      value={member.role}
                      disabled={busy !== ""}
                      aria-label={t("collaboration.members.roleAria", { email: member.email })}
                      onChange={event => void run("role-" + member.userId, async () => {
                        await updateCollaborationMember(projectId, member.userId, event.target.value as MemberRole);
                        setNotice(t("collaboration.notice.roleUpdated"));
                      })}
                    >
                      <option value="editor">{t("collaboration.role.editor")}</option>
                      <option value="viewer">{t("collaboration.role.viewer")}</option>
                    </select>
                    <button
                      className="icon-button collaboration-remove"
                      disabled={busy !== ""}
                      title={t("collaboration.members.remove")}
                      aria-label={t("collaboration.members.removeAria", { email: member.email })}
                      onClick={() => {
                        if (!window.confirm(t("collaboration.members.removeConfirm", { email: member.email }))) return;
                        void run("remove-" + member.userId, async () => {
                          await removeCollaborationMember(projectId, member.userId);
                          setNotice(t("collaboration.notice.memberRemoved"));
                        });
                      }}
                    ><UserMinus size={13}/></button>
                  </span>
                : <span className={"collaboration-role-badge role-"+member.role}>{t(roleKey(member.role))}</span>}
          </li>)}
        </ul>
        {isOwner && <div className="collaboration-inline-form">
          <input
            type="email"
            value={email}
            onChange={event => setEmail(event.target.value)}
            placeholder={t("collaboration.add.emailPlaceholder")}
            aria-label={t("collaboration.add.email")}
          />
          <select value={role} onChange={event => setRole(event.target.value as MemberRole)} aria-label={t("collaboration.invite.role")}>
            <option value="editor">{t("collaboration.role.editor")}</option>
            <option value="viewer">{t("collaboration.role.viewer")}</option>
          </select>
          <button className="send-button" onClick={() => void addMember()} disabled={busy !== "" || !email.trim()}><UserPlus size={13}/>{t("collaboration.add.button")}</button>
        </div>}
      </div>

      {isOwner && <div className="collaboration-card collaboration-card-wide">
        <h3><Link2 size={14}/>{t("collaboration.invite.title")}</h3>
        <p className="collaboration-muted">{t("collaboration.invite.hint")}</p>
        <div className="collaboration-inline-form">
          <input
            type="email"
            value={inviteEmail}
            onChange={event => setInviteEmail(event.target.value)}
            placeholder={t("collaboration.invite.emailPlaceholder")}
            aria-label={t("collaboration.invite.email")}
          />
          <select value={inviteRole} onChange={event => setInviteRole(event.target.value as MemberRole)} aria-label={t("collaboration.invite.role")}>
            <option value="editor">{t("collaboration.role.editor")}</option>
            <option value="viewer">{t("collaboration.role.viewer")}</option>
          </select>
          <button className="send-button" onClick={() => void createInvite()} disabled={busy !== ""}><Link2 size={13}/>{t("collaboration.invite.create")}</button>
        </div>
        {generated && <div className="collaboration-generated">
          <label>{t("collaboration.invite.linkTitle")}</label>
          <div className="collaboration-link-row">
            <input readOnly value={generated.url} onFocus={event => event.currentTarget.select()} aria-label={t("collaboration.invite.linkTitle")}/>
            <button className="ghost-button" onClick={() => void copyLink()}>{copied ? <><Check size={13}/>{t("collaboration.invite.copied")}</> : <><Copy size={13}/>{t("collaboration.invite.copy")}</>}</button>
          </div>
          <small>{t("collaboration.invite.generatedNote", { role: t(roleKey(generated.role)), email: generated.email ?? t("collaboration.invite.anyEmail") })}</small>
          <small>{t("collaboration.invite.shownOnce")}</small>
        </div>}
        {state.invites.length > 0 && <div className="collaboration-invites">
          <h4>{t("collaboration.invite.active")}</h4>
          <ul className="collaboration-list">
            {state.invites.map(invite => <li key={invite.id}>
              <span className="collaboration-avatar"><Link2 size={12}/></span>
              <span className="collaboration-person">
                <strong>{invite.email ?? t("collaboration.invite.anyEmail")}</strong>
                <small>{t(roleKey(invite.role))} · {t("collaboration.invite.until", { date: formatDate(invite.expiresAt) })}</small>
              </span>
              <button className="ghost-button" disabled={busy !== ""} onClick={() => void run("revoke-" + invite.id, async () => {
                await revokeCollaborationInvite(projectId, invite.id);
                setNotice(t("collaboration.notice.inviteRevoked"));
              })}>{t("collaboration.invite.revoke")}</button>
            </li>)}
          </ul>
        </div>}
      </div>}

      {!isOwner && <div className="collaboration-card collaboration-card-wide">
        <h3><LogOut size={14}/>{t("collaboration.leave.title")}</h3>
        <p className="collaboration-muted">{t("collaboration.leave.hint", { name: projectName })}</p>
        <button className="ghost-button collaboration-leave" onClick={leave} disabled={busy !== ""}><LogOut size={13}/>{t("collaboration.leave.button")}</button>
      </div>}
    </div>
  </section>;
}
