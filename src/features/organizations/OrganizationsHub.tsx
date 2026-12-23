import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, Building2, CreditCard, FolderGit2, History, LayoutGrid, Link2, Plus, RefreshCw, Rocket, ShieldCheck, Trash2, Users } from "lucide-react";
import "./organizations.css";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";
import { dateLabel } from "../../lib/billing-api";
import { createProject, listProjects, type Project } from "../../lib/project-api";
import {
  addOrganizationMember,
  attachOrganizationProject,
  changeOrganizationMemberRole,
  createOrganization,
  detachOrganizationProject,
  getOrganizationDetail,
  getPlatformCompanyBilling,
  listOrganizations,
  removeOrganizationMember,
  renameOrganization,
  startOrganizationPilot,
  type OrgAuditEntry,
  type OrganizationDetail,
  type OrganizationSummary,
} from "../../lib/organizations-api";
import { CompanyBillingSection } from "./CompanyBillingSection";
import { OwnerBillingConsole } from "./OwnerBillingConsole";

function dateTime(value: string | null, locale: string) {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(parsed);
}

function shortDate(value: string | null | undefined, locale: string) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", year: "numeric" }).format(parsed);
}

type OrgTab = "overview" | "billing" | "audit";

/**
 * Экран «Компании и отделы» (этап 2). Отдельный модуль, не меняет главную
 * и рабочий кабинет: открывается из настроек аккаунта и возвращает обратно.
 */
export function OrganizationsHub({ onBack }: { onBack: () => void }) {
  const { t, locale } = useI18n();
  const [orgs, setOrgs] = useState<OrganizationSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<OrganizationDetail | null>(null);
  const [tab, setTab] = useState<OrgTab>("overview");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createName, setCreateName] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<"member" | "admin">("member");
  const [ownedProjects, setOwnedProjects] = useState<Project[]>([]);
  const [projectToAttach, setProjectToAttach] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [department, setDepartment] = useState("");
  const [ownerAdmin, setOwnerAdmin] = useState(false);
  const [ownerConsole, setOwnerConsole] = useState(false);

  const loadList = useCallback(async (preferId?: string) => {
    setError("");
    try {
      const data = await listOrganizations();
      setOrgs(data.organizations);
      setSelectedId(current => {
        const wanted = preferId ?? current;
        if (wanted && data.organizations.some(org => org.id === wanted)) return wanted;
        return data.organizations[0]?.id ?? "";
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (orgId: string) => {
    if (!orgId) { setDetail(null); return; }
    setDetailLoading(true);
    try {
      const value = await getOrganizationDetail(orgId);
      setDetail(value);
      setRenameValue(value.organization.name);
      setDepartment(value.pilot?.department ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { void loadList(); }, [loadList]);

  useEffect(() => { void loadDetail(selectedId); }, [selectedId, loadDetail]);

  useEffect(() => {
    void getPlatformCompanyBilling()
      .then(data => setOwnerAdmin(data.admin))
      .catch(() => setOwnerAdmin(false));
  }, []);

  const loadOwnedProjects = useCallback(async () => {
    try {
      const data = await listProjects();
      // В компанию можно привязать только личные проекты: проекты компаний в этот список не входят.
      const mine = data.projects.filter(project => {
        if (project.organizationId) return false;
        const extra = project as Project & { accessRole?: string; shared?: boolean };
        return !extra.shared && (!extra.accessRole || extra.accessRole === "owner");
      });
      setOwnedProjects(mine);
    } catch {
      setOwnedProjects([]);
    }
  }, []);

  useEffect(() => { void loadOwnedProjects(); }, [loadOwnedProjects]);

  const attachableProjects = useMemo(() => {
    const attached = new Set(detail?.projects.map(project => project.projectId) ?? []);
    return ownedProjects.filter(project => !attached.has(project.id));
  }, [detail, ownedProjects]);

  function flash(message: string) {
    setNotice(message);
    setError("");
  }

  function fail(e: unknown, fallback: string) {
    setError(e instanceof Error ? e.message : fallback);
    setNotice("");
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault();
    if (createName.trim().length < 2) return;
    setBusy("create"); setError(""); setNotice("");
    try {
      const created = await createOrganization(createName.trim());
      setCreateName("");
      setTab("overview");
      await loadList(created.organization.id);
      flash(t("org.create.submit"));
    } catch (e) { fail(e, t("org.create.submit")); }
    finally { setBusy(""); }
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault();
    if (!detail || renameValue.trim().length < 2) return;
    setBusy("rename");
    try {
      await renameOrganization(detail.organization.id, renameValue.trim());
      await loadList(detail.organization.id);
      await loadDetail(detail.organization.id);
      flash(t("org.audit.action.organization.renamed"));
    } catch (e) { fail(e, t("org.audit.action.organization.renamed")); }
    finally { setBusy(""); }
  }

  async function submitMember(event: FormEvent) {
    event.preventDefault();
    if (!detail || !memberEmail.trim()) return;
    setBusy("member");
    try {
      const next = await addOrganizationMember(detail.organization.id, memberEmail.trim(), memberRole);
      setDetail({ ...next, me: detail.me } as OrganizationDetail);
      setMemberEmail("");
      await loadList(detail.organization.id);
      flash(t("org.members.add"));
    } catch (e) { fail(e, t("org.members.addFailed")); }
    finally { setBusy(""); }
  }

  async function changeRole(userId: string, role: "admin" | "member") {
    if (!detail) return;
    setBusy("role:" + userId);
    try {
      const next = await changeOrganizationMemberRole(detail.organization.id, userId, role);
      setDetail({ ...next, me: detail.me } as OrganizationDetail);
      flash(t("org.audit.action.member.role_changed"));
    } catch (e) { fail(e, t("org.audit.action.member.role_changed")); }
    finally { setBusy(""); }
  }

  async function removeMember(userId: string) {
    if (!detail) return;
    setBusy("remove:" + userId);
    try {
      const result = await removeOrganizationMember(detail.organization.id, userId);
      if ("left" in result && result.left) {
        await loadList();
        return;
      }
      setDetail({ ...(result as OrganizationDetail), me: detail.me } as OrganizationDetail);
      await loadList(detail.organization.id);
      flash(t("org.audit.action.member.removed"));
    } catch (e) { fail(e, t("org.audit.action.member.removed")); }
    finally { setBusy(""); }
  }

  async function attachProject(event: FormEvent) {
    event.preventDefault();
    if (!detail || !projectToAttach) return;
    setBusy("attach");
    try {
      const next = await attachOrganizationProject(detail.organization.id, projectToAttach);
      setDetail({ ...next, me: detail.me } as OrganizationDetail);
      setProjectToAttach("");
      await loadList(detail.organization.id);
      await loadOwnedProjects();
      flash(t("org.audit.action.project.attached"));
    } catch (e) { fail(e, t("org.projects.attachFailed")); }
    finally { setBusy(""); }
  }

  async function detachProject(projectId: string) {
    if (!detail) return;
    setBusy("detach:" + projectId);
    try {
      const next = await detachOrganizationProject(detail.organization.id, projectId);
      setDetail({ ...next, me: detail.me } as OrganizationDetail);
      await loadList(detail.organization.id);
      await loadOwnedProjects();
      flash(t("org.audit.action.project.detached"));
    } catch (e) { fail(e, t("org.audit.action.project.detached")); }
    finally { setBusy(""); }
  }

  async function submitCreateProject(event: FormEvent) {
    event.preventDefault();
    if (!detail || newProjectName.trim().length < 2) return;
    setBusy("createProject"); setError(""); setNotice("");
    try {
      await createProject(newProjectName.trim(), detail.organization.id);
      setNewProjectName("");
      await loadDetail(detail.organization.id);
      await loadList(detail.organization.id);
      await loadOwnedProjects();
      flash(t("org.audit.action.project.created"));
    } catch (e) { fail(e, t("org.projects.createFailed")); }
    finally { setBusy(""); }
  }

  async function submitPilot(event: FormEvent) {
    event.preventDefault();
    if (!detail || department.trim().length < 2) return;
    setBusy("pilot");
    try {
      const result = await startOrganizationPilot(detail.organization.id, department.trim());
      await loadDetail(detail.organization.id);
      flash(t("org.pilot.done", { department: result.pilot.department, date: dateLabel(result.pilot.endsAt) }));
    } catch (e) { fail(e, t("org.pilot.failed")); }
    finally { setBusy(""); }
  }

  const roleLabel = (role: OrganizationDetail["role"]) => t(`org.role.${role}` as MessageKey);
  const auditLabel = (action: string) => t(`org.audit.action.${action}` as MessageKey);
  const auditTarget = (entry: OrgAuditEntry) => {
    const details = entry.details ?? {};
    const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
    if (entry.action.startsWith("invoice.")) {
      const number = text(details.number);
      return number ? `№ ${number}` : entry.target;
    }
    if (entry.action.startsWith("member.")) return text(details.email) || entry.target;
    return text(details.name) || entry.target;
  };
  const auditDetail = (entry: OrgAuditEntry) => {
    const details = entry.details ?? {};
    const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
    const parts: string[] = [];
    const repository = text(details.repository);
    if (repository) parts.push(repository);
    const branch = text(details.branch);
    if (branch) parts.push(t("org.audit.branch", { branch }));
    const message = text(details.message);
    if (message) parts.push(`«${message}»`);
    const slug = text(details.slug);
    if (slug) parts.push(slug);
    const releaseId = text(details.releaseId);
    if (releaseId && entry.action === "project.release.rollback") parts.push(releaseId.length > 18 ? releaseId.slice(0, 18) + "…" : releaseId);
    const sha = text(details.sha);
    if (sha) parts.push(sha.slice(0, 7));
    return parts.join(" · ");
  };
  const restricted = Boolean(detail?.billing && detail.billing.accessMode !== "full");
  const activeTab: OrgTab = detail?.canBill ? tab : "overview";

  if (ownerConsole) {
    return <OwnerBillingConsole onBack={() => {
      setOwnerConsole(false);
      if (selectedId) void loadDetail(selectedId);
      void loadList(selectedId);
    }}/>;
  }

  return <main className="org-page">
    <header className="org-top">
      <button type="button" className="ghost-button" onClick={onBack}><ArrowLeft size={14}/> {t("org.page.back")}</button>
      <div className="org-top-actions">
        {ownerAdmin && <button type="button" className="ghost-button org-owner-open" onClick={() => setOwnerConsole(true)}><ShieldCheck size={14}/> {t("org.owner.open")}</button>}
        <span className="plan-pill"><Building2 size={12}/> {t("org.page.eyebrow")}</span>
      </div>
    </header>

    <section className="org-hero org-hero-compact">
      <span className="eyebrow">{t("org.page.eyebrow")}</span>
      <h1>{t("org.page.title")}</h1>
      <p>{t("org.page.lead")}</p>
    </section>

    {error && <div className="org-alert org-alert-error" role="alert">{error}</div>}
    {notice && <div className="org-alert org-alert-ok" role="status">{notice}</div>}
    {restricted && detail && <div className="org-alert org-alert-error" role="alert">
      {detail.billing?.accessMode === "readonly" ? t("org.billing.warning.bannerReadonly") : t("org.billing.warning.bannerBlocked")}
      <button type="button" className="org-link-button" onClick={() => setTab("billing")}>{t("org.billing.warning.link")}</button>
    </div>}

    <section className="org-hub-bar">
      <div className="org-hub-bar-head">
        <div className="org-hub-label"><Building2 size={14}/> {t("org.list.title")}</div>
        <form className="org-create-inline" onSubmit={submitCreate}>
          <input
            value={createName}
            onChange={event => setCreateName(event.target.value)}
            placeholder={t("org.create.placeholder")}
            aria-label={t("org.create.name")}
            maxLength={120}
            minLength={2}
            required
          />
          <button type="submit" className="send-button account-save" disabled={busy === "create" || createName.trim().length < 2}>
            <Plus size={13}/> {busy === "create" ? t("org.create.busy") : t("org.create.submit")}
          </button>
        </form>
      </div>
      {loading ? <p className="org-muted"><RefreshCw size={13} className="spin"/> {t("org.page.loading")}</p>
        : orgs.length === 0 ? <p className="org-muted">{t("org.list.empty")}</p>
        : <div className="org-chip-row">{orgs.map(org => (
          <button
            type="button"
            key={org.id}
            className={"org-chip" + (org.id === selectedId ? " active" : "")}
            onClick={() => { setSelectedId(org.id); setTab("overview"); setNotice(""); setError(""); }}
          >
            <strong>{org.name}</strong>
            <span className="org-chip-meta">
              {roleLabel(org.role)}
              <span><Users size={10}/>{org.membersCount}</span>
              <span><FolderGit2 size={10}/>{org.projectsCount}</span>
            </span>
          </button>
        ))}</div>}
    </section>

    {detailLoading && <p className="org-muted"><RefreshCw size={13} className="spin"/> {t("org.page.loading")}</p>}

    {detail && !detailLoading && <>
      <section className="org-company-bar">
        <div className="org-company-main">
          <div className="org-company-title">
            <span className="org-company-icon"><Building2 size={16}/></span>
            <div>
              <h2>{detail.organization.name}</h2>
              <p>{roleLabel(detail.role)} · {t("org.members.count", { count: detail.members.length })} · {t("org.projects.title")}: {detail.projects.length}</p>
            </div>
          </div>
          <div className="org-company-side">
            {detail.billing && <span className={"org-badge org-billing-badge-" + detail.billing.status}>{t(`org.billing.status.${detail.billing.status}` as MessageKey)}</span>}
            {detail.canBill && detail.billing && (
              <span className="org-company-until">{t("org.billing.until")}: <strong>{shortDate(detail.billing.paidUntil, locale)}</strong></span>
            )}
          </div>
        </div>
        {detail.canManage && !restricted && (
          <details className="org-rename">
            <summary>{t("org.company.rename")}</summary>
            <form onSubmit={submitRename}>
              <input value={renameValue} onChange={event => setRenameValue(event.target.value)} aria-label={t("org.create.name")} maxLength={120} minLength={2} required/>
              <button type="submit" className="ghost-button" disabled={busy === "rename" || renameValue.trim().length < 2}>{t("org.audit.action.organization.renamed")}</button>
            </form>
          </details>
        )}
        <nav className="org-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={activeTab === "overview"} className={"org-tab" + (activeTab === "overview" ? " active" : "")} onClick={() => setTab("overview")}>
            <LayoutGrid size={13}/> {t("org.tabs.overview")}
          </button>
          {detail.canBill && (
            <button type="button" role="tab" aria-selected={activeTab === "billing"} className={"org-tab" + (activeTab === "billing" ? " active" : "")} onClick={() => setTab("billing")}>
              <CreditCard size={13}/> {t("org.tabs.billing")}
            </button>
          )}
          {detail.canBill && (
            <button type="button" role="tab" aria-selected={activeTab === "audit"} className={"org-tab" + (activeTab === "audit" ? " active" : "")} onClick={() => setTab("audit")}>
              <History size={13}/> {t("org.tabs.audit")}{detail.audit.length > 0 && <em>{detail.audit.length}</em>}
            </button>
          )}
        </nav>
      </section>

      {activeTab === "overview" && <div className="org-grid org-tab-panel">
        <section className="org-card">
          <div className="org-card-head">
            <h2><Users size={15}/> {t("org.members.title")}</h2>
            <span className="org-muted">{t("org.members.count", { count: detail.members.length })}</span>
          </div>
          <ul className="org-list">
            {detail.members.map(member => {
              const isSelf = member.userId === detail.me;
              const canChangeRole = detail.role === "owner" && member.role !== "owner";
              const canRemove = member.role !== "owner" && (isSelf || (!restricted && (detail.role === "owner" || (detail.role === "admin" && member.role === "member"))));
              return <li key={member.userId} className="org-row">
                <div className="org-row-main">
                  <strong>{member.email || member.userId}{isSelf && <em> · {t("org.members.you")}</em>}</strong>
                  <span>{dateTime(member.addedAt, locale)}</span>
                </div>
                <div className="org-row-actions">
                  {canChangeRole && !restricted
                    ? <select value={member.role === "admin" ? "admin" : "member"} disabled={busy === "role:" + member.userId} onChange={event => void changeRole(member.userId, event.target.value as "admin" | "member")} aria-label={t("org.members.title")}>
                        <option value="member">{t("org.role.member")}</option>
                        <option value="admin">{t("org.role.admin")}</option>
                      </select>
                    : <span className={"org-badge org-badge-" + member.role}>{roleLabel(member.role)}</span>}
                  {canRemove && <button type="button" className="org-icon-danger" disabled={busy === "remove:" + member.userId} onClick={() => void removeMember(member.userId)} title={isSelf ? t("org.members.leave") : t("org.members.remove")} aria-label={isSelf ? t("org.members.leave") : t("org.members.remove")}>
                    {isSelf ? <ArrowLeft size={13}/> : <Trash2 size={13}/>}
                  </button>}
                </div>
              </li>;
            })}
          </ul>
          {detail.canManage && !restricted && <form className="org-inline-form org-member-form" onSubmit={submitMember}>
            <label>{t("org.members.addEmail")}
              <input type="email" value={memberEmail} onChange={event => setMemberEmail(event.target.value)} placeholder="name@company.ru" required/>
            </label>
            <label>{t("org.members.title")}
              <select value={memberRole} onChange={event => setMemberRole(event.target.value as "member" | "admin")}>
                <option value="member">{t("org.role.member")}</option>
                {detail.role === "owner" && <option value="admin">{t("org.role.admin")}</option>}
              </select>
            </label>
            <button type="submit" className="send-button account-save" disabled={busy === "member" || !memberEmail.trim()}>
              <Plus size={13}/> {t("org.members.add")}
            </button>
          </form>}
          <p className="org-muted org-hint">{detail.role === "owner" ? t("org.members.addEmailHint") : t("org.membersRole.adminOnly")}</p>
        </section>

        <section className="org-card">
          <div className="org-card-head"><h2><FolderGit2 size={15}/> {t("org.projects.title")}</h2></div>
          {detail.projects.length === 0
            ? <p className="org-muted">{t("org.projects.empty")}</p>
            : <ul className="org-list">{detail.projects.map(project => <li key={project.projectId} className="org-row">
                <div className="org-row-main">
                  <strong>{project.name}</strong>
                  <span>{t("org.projects.owner", { email: project.ownerEmail ?? project.ownerId })}</span>
                </div>
                {project.canDetach && !restricted && <div className="org-row-actions">
                  <button type="button" className="ghost-button org-small" disabled={busy === "detach:" + project.projectId} onClick={() => void detachProject(project.projectId)}>
                    <Link2 size={12}/> {t("org.projects.detach")}
                  </button>
                </div>}
              </li>)}</ul>}
          {!restricted && <form className="org-inline-form" onSubmit={submitCreateProject}>
            <label>{t("org.projects.createName")}
              <input value={newProjectName} onChange={event => setNewProjectName(event.target.value)} placeholder={t("org.projects.createPlaceholder")} maxLength={120} minLength={2} required/>
            </label>
            <button type="submit" className="send-button account-save" disabled={busy === "createProject" || newProjectName.trim().length < 2}><Plus size={13}/> {t("org.projects.createSubmit")}</button>
          </form>}
          {!restricted && attachableProjects.length > 0
            ? <form className="org-inline-form" onSubmit={attachProject}>
                <label>{t("org.projects.attach")}
                  <select value={projectToAttach} onChange={event => setProjectToAttach(event.target.value)} required>
                    <option value="">{t("org.projects.choose")}</option>
                    {attachableProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <button type="submit" className="ghost-button" disabled={busy === "attach" || !projectToAttach}><Link2 size={13}/> {t("org.projects.attach")}</button>
              </form>
            : !restricted && ownedProjects.length === 0 && <p className="org-muted org-hint">{t("org.projects.noneOwned")}</p>}
        </section>

        <section className="org-card org-span-all org-pilot-card">
          <div className="org-card-head">
            <h2><Rocket size={15}/> {t("org.pilot.title")}</h2>
            {detail.pilot && <span className={"org-badge " + (detail.pilot.status === "active" ? "org-invoice-paid" : "")}>{t(detail.pilot.status === "active" ? "org.pilot.active" : "org.pilot.finished", { date: dateLabel(detail.pilot.endsAt) })}</span>}
          </div>
          <p className="org-muted">{t("org.pilot.hint")} {t("org.pilot.templates")}</p>
          {detail.pilot && <div className={"org-pilot " + detail.pilot.status}>
            <strong>{detail.pilot.department}</strong>
            <span>{t(detail.pilot.status === "active" ? "org.pilot.active" : "org.pilot.finished", { date: dateLabel(detail.pilot.endsAt) })}</span>
          </div>}
          {detail.canManage && !restricted && (!detail.pilot || detail.pilot.status === "finished") && <form className="org-inline-form org-pilot-inline" onSubmit={submitPilot}>
            <label>{t("org.pilot.department")}
              <input value={department} onChange={event => setDepartment(event.target.value)} placeholder={t("org.pilot.departmentPlaceholder")} minLength={2} maxLength={120} required/>
            </label>
            <button type="submit" className="send-button account-save" disabled={busy === "pilot" || department.trim().length < 2}>
              <Rocket size={13}/> {detail.pilot ? t("org.pilot.restart") : t("org.pilot.start")}
            </button>
          </form>}
        </section>
      </div>}

      {activeTab === "billing" && detail.canBill && detail.billing && <div className="org-tab-panel">
        <CompanyBillingSection
          orgId={detail.organization.id}
          billing={detail.billing}
          invoices={detail.invoices}
          canManage={detail.canBill}
          onChanged={() => loadDetail(detail.organization.id)}
          onNotice={flash}
          onError={message => { setError(message); setNotice(""); }}
        />
      </div>}

      {activeTab === "audit" && detail.canBill && <div className="org-tab-panel">
        <section className="org-audit-panel">
          <div className="org-card-head">
            <h2><History size={15}/> {t("org.audit.title")}</h2>
            <button type="button" className="ghost-button org-small" onClick={() => void loadDetail(detail.organization.id)} title={t("org.audit.title")} aria-label={t("org.audit.title")}><RefreshCw size={12}/></button>
          </div>
          {detail.audit.length === 0
            ? <p className="org-muted">{t("org.audit.empty")}</p>
            : <ul className="org-list org-audit-list">{detail.audit.map(entry => {
                const target = auditTarget(entry);
                const extra = auditDetail(entry);
                return <li key={entry.id} className="org-audit-row">
                  <span className="org-audit-time">{dateTime(entry.at, locale)}</span>
                  <div className="org-row-main">
                    <strong>{auditLabel(entry.action)}</strong>
                    <span>{entry.actorEmail}{target ? ` · ${target}` : ""}</span>
                    {extra && <span className="org-audit-detail">{extra}</span>}
                  </div>
                </li>;
              })}</ul>}
        </section>
      </div>}
    </>}
  </main>;
}
