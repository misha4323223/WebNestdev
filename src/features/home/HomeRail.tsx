import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowRightLeft, CreditCard, Database, FolderGit2, Globe2, Pencil, Plug, Settings, Trash2, X } from "lucide-react";
import { IntegrationsList } from "../integrations/IntegrationsList";
import { ProjectRenameForm } from "./ProjectRename";
import { ProjectIcon } from "../../components/ProjectIcon";
import { type Project } from "../../lib/project-api";
import { getAccountClientDatabase, type ClientDatabaseStatus } from "../../lib/client-database-api";
import { balanceLabel, bytesLabel, creditsLabel, getBilling, paymentNotice, type BillingData, type PlanId } from "../../lib/billing-api";
import { getAccountHosts, type AccountHost, type AccountHosts } from "../../lib/hosting-api";
import { demoHosts } from "./demo-projects";
import { AUTO_RENEW_UI } from "../../lib/billing-ui";
import { activePlanId, chosenPlanId, isPendingChoice, planName, usePlanChoice } from "../../lib/plan-choice";
import { isInvoicePlan } from "../../lib/plan-price";
import { SupportButton } from "../support/SupportDialog";
import { PlanIncludes } from "../billing/PlanIncludes";
import { startPlanIncludes } from "../../lib/plan-includes";
import { NotificationsBell } from "../notifications/NotificationsBell";
import { RailAppDownload } from "../mobile-app/AppDownload";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

export type RailSection = "integrations" | "projects" | "account" | "billing";

export type HomeRailProps = {
  projects: Project[];
  activeProjectId: string | null;
  /** Раздел колонки: на ПК переключается здесь, на телефоне — вкладками над главной.
   *  `null` — все категории свёрнуты, видно только оглавление. */
  section: RailSection | null;
  onSection: (section: RailSection) => void;
  onOpen: (project: Project) => void;
  onRename: (project: Project, name: string, icon?: string) => Promise<boolean>;
  onTransfer: (project: Project) => void;
  onDelete: (project: Project) => void;
  onOpenPlans: () => void;
  onOpenSubscriptions: () => void;
  /** Раздел раскрыт в основной области, а не только в выезжающей панели (сейчас — «Аккаунт»).
   *  Клики по такой области — работа с разделом, а не клик мимо колонки. */
  sectionInMain?: boolean;
};

const nav: Array<{ id: RailSection; labelKey: MessageKey; icon: typeof Plug }> = [
  { id: "integrations", labelKey: "home.rail.nav.integrations", icon: Plug },
  { id: "projects", labelKey: "home.rail.nav.projects", icon: FolderGit2 },
  { id: "billing", labelKey: "home.rail.nav.billing", icon: CreditCard },
];

export function HomeRail(props: HomeRailProps) {
  const { projects, activeProjectId, section, onSection, onOpen, onRename, onTransfer, onDelete, onOpenPlans, onOpenSubscriptions, sectionInMain } = props;
  const { t, formatDate } = useI18n();
  const [renaming, setRenaming] = useState("");
  const railRef = useRef<HTMLElement>(null);
  // One billing request for the rail: the billing section and the footer call to action
  // both show the plan the user actually has (or would get next).
  const [billing, setBilling] = useState<BillingData | null>(null);
  const [billingError, setBillingError] = useState("");
  // Публикации аккаунта для раздела «Проекты»: статус и адрес сайта каждого проекта.
  const [projectHosts, setProjectHosts] = useState<AccountHosts | null>(null);
  const [projectHostsLoading, setProjectHostsLoading] = useState(false);
  const [projectHostsError, setProjectHostsError] = useState(false);
  // The chosen plan is shared state, so the footer button and the billing section
  // name the same plan the user selected on the pricing screen.
  const planChoice = usePlanChoice();

  useEffect(() => {
    let active = true;
    void getBilling()
      .then(data => { if (active) setBilling(data); })
      .catch(e => { if (active) setBillingError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (section !== "projects") return;
    let active = true;
    setProjectHostsLoading(true);
    setProjectHostsError(false);
    void getAccountHosts()
      .then(value => { if (!active) return; setProjectHosts(value); setProjectHostsLoading(false); })
      .catch(() => {
        if (!active) return;
        setProjectHostsLoading(false);
        if (import.meta.env.DEV) setProjectHosts(demoHosts);
        else setProjectHostsError(true);
      });
    return () => { active = false; };
  }, [section]);

  // A blocked-popup OAuth return asks for the integrations rail from the address bar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the OAuth return flag is consumed once on mount
  useEffect(() => {
    if (!localStorage.getItem("webnestdev.openIntegrations")) return;
    localStorage.removeItem("webnestdev.openIntegrations");
    onSection("integrations");
  }, []);

  // На ПК раздел раскрывается панелью поверх страницы, поэтому клик мимо колонки или
  // Escape её закрывают: иначе панель висела бы над контентом до повторного клика.
  useEffect(() => {
    if (!section) return;
    const isDesktop = () => window.matchMedia("(min-width:901px)").matches;
    const close = () => { if (isDesktop()) onSection(section); };
    const onPointer = (event: PointerEvent) => {
      // У раздела, который раскрыт в основной области («Аккаунт»), клики по этой области —
      // обычная работа с формой, а не клик мимо панели: закрывать его здесь нельзя, иначе
      // первое же нажатие в поле или на кнопку прячет раздел.
      if (sectionInMain) return;
      const root = railRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    // Capture: карточки шаблонов гасят всплытие своего pointerdown, а панель должна
    // закрываться от любого клика мимо колонки.
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [section, onSection, sectionInMain]);

  const flyoutMeta = section === "integrations"
    ? { icon: Plug, eyebrow: t("home.rail.section.integrations.eyebrow"), title: t("home.rail.section.integrations.title") }
    : section === "projects"
      ? { icon: FolderGit2, eyebrow: t("home.rail.section.projects.eyebrow"), title: t("home.rail.section.projects.title", { count: projects.length }) }
      : section === "billing"
        ? { icon: CreditCard, eyebrow: t("home.billing.eyebrow"), title: t("home.billing.title") }
        : null;
  const FlyoutIcon = flyoutMeta?.icon;

  return <aside className="home-rail" ref={railRef}>
    <nav className="rail-nav" aria-label={t("home.rail.aria")}>
      {nav.map(item => {
        const Icon = item.icon;
        const label = t(item.labelKey);
        return <button key={item.id} className={"rail-nav-item" + (section === item.id ? " active" : "")} aria-expanded={section === item.id} aria-label={label + (section === item.id ? t("home.rail.collapse") : t("home.rail.expand"))} onClick={() => { onSection(item.id); setRenaming(""); }}>
          <Icon size={14}/> <span>{label}</span><ArrowRight size={12} className="rail-nav-chevron"/>
        </button>;
      })}
    </nav>

    {/* «Настройки» открываются в основной области, поэтому отдельное окошко в колонке
        для них не показываем — иначе оно висит поверх страницы без пользы. */}
    {section && section !== "account" && <>
      {/* Затемнение и широкая выезжающая панель — только для ПК: на телефоне раздел
          остаётся обычной страницей во вкладке. */}
      <div className="rail-flyout-scrim" aria-hidden="true" onClick={() => onSection(section)}/>
      <div className="rail-content" role="dialog" aria-label={flyoutMeta?.title}>
      {flyoutMeta && FlyoutIcon && <div className="rail-flyout-head">
        <span className="rail-flyout-icon"><FlyoutIcon size={18}/></span>
        <div className="rail-flyout-titles">
          <span className="eyebrow">{flyoutMeta.eyebrow}</span>
          <strong>{flyoutMeta.title}</strong>
        </div>
        <button type="button" className="rail-flyout-close" onClick={() => onSection(section)} aria-label={t("home.rail.close")} title={t("home.rail.close")}><X size={16}/></button>
      </div>}
      <div className="rail-flyout-body">
      {section === "integrations" && <section className="rail-section">
        <div className="rail-section-head"><span className="eyebrow">{t("home.rail.section.integrations.eyebrow")}</span><strong>{t("home.rail.section.integrations.title")}</strong></div>
        <IntegrationsList surface="home" planId={activePlanId(billing)}/>
      </section>}

      {section === "projects" && <section className="rail-section">
        <div className="rail-section-head"><span className="eyebrow">{t("home.rail.section.projects.eyebrow")}</span><strong>{t("home.rail.section.projects.title", { count: projects.length })}</strong></div>
        {projects.length === 0
          ? <p className="account-muted">{t("home.rail.section.projects.empty")}</p>
          : <ul className="rail-projects">{projects.map(project => {
              const host = projectHosts?.hosts.find(item => item.projectId === project.id);
              const address = hostAddress(host, projectHosts?.domain ?? "");
              const publication = projectHostsLoading && !projectHosts
                ? t("home.rail.project.checking")
                : projectHostsError
                  ? t("home.rail.project.unknown")
                  : host ? t(hostStatusKey[host.status]) : t("home.rail.project.notPublished");
              const addressState = address.url ? "" : projectHostsLoading && !projectHosts
                ? t("home.rail.project.checking")
                : projectHostsError
                  ? t("home.rail.project.unknown")
                  : t("home.rail.project.notPublished");
              const typeLabel = project.icon && projectTypeKeys[project.icon]
                ? t(projectTypeKeys[project.icon])
                : t("home.rail.project.typeFallback");
              return <li key={project.id} className={project.id === activeProjectId ? "active" : ""}>
                <div className="rail-project-head">
                  {renaming === project.id && (!project.shared || (project.organizationId && project.accessRole === "owner"))
                    ? <ProjectRenameForm initial={project.name} initialIcon={project.icon} onSubmit={(name, icon) => { void onRename(project, name, icon).then(saved => { if (saved) setRenaming(""); }); }} onCancel={() => setRenaming("")}/>
                    : <>
                      <button className="rail-project-open" onClick={() => onOpen(project)} title={t("home.projects.open", { name: project.name })}>
                        <span className="rail-project-icon"><ProjectIcon icon={project.icon} size={12}/></span>
                        <strong>{project.name}</strong>
                        {project.organizationId && <span className="collaboration-home-badge">{t("org.projects.companyBadge", { name: project.organizationName ?? "" })}</span>}
                        {project.shared && !project.organizationId && <span className="collaboration-home-badge">{t("collaboration.home.shared", { role: t(project.accessRole === "viewer" ? "collaboration.role.viewer" : "collaboration.role.editor") })}</span>}
                      </button>
                      {(!project.shared || (project.organizationId && project.accessRole === "owner")) && <div className="rail-project-tools">
                        <button className="icon-button" onClick={() => setRenaming(project.id)} title={t("home.projects.rename")} aria-label={t("home.projects.renameNamed", { name: project.name })}><Pencil size={13}/></button>
                        {!project.organizationId && <button className="icon-button" onClick={() => onTransfer(project)} title={t("home.projects.transfer")} aria-label={t("home.projects.transferNamed", { name: project.name })}><ArrowRightLeft size={13}/></button>}
                        <button className="icon-button danger" onClick={() => onDelete(project)} title={t("home.projects.delete")} aria-label={t("home.projects.deleteNamed", { name: project.name })}><Trash2 size={13}/></button>
                      </div>}
                    </>}
                </div>
                {!(renaming === project.id && (!project.shared || (project.organizationId && project.accessRole === "owner"))) && <dl className="rail-project-info">
                  {project.organizationId
                    ? <><dt>{t("org.projects.companyBadge", { name: project.organizationName ?? "" })}</dt><dd className="rail-project-muted">{t(project.accessRole === "viewer" ? "collaboration.role.viewer" : project.accessRole === "owner" ? "collaboration.role.owner" : "collaboration.role.editor")}</dd></>
                    : project.shared && <><dt>{t("collaboration.role.owner")}</dt><dd className="rail-project-muted">{t(project.accessRole === "viewer" ? "collaboration.role.viewer" : "collaboration.role.editor")}</dd></>}
                  <dt>{t("home.rail.project.type")}</dt>
                  <dd title={typeLabel}>{typeLabel}</dd>
                  <dt>{t("home.rail.project.updated")}</dt>
                  <dd>{formatDate(project.updatedAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</dd>
                  <dt>{t("home.rail.project.publication")}</dt>
                  <dd className={host ? "is-" + host.status : undefined}>{publication}</dd>
                  <dt>{t("home.rail.project.address")}</dt>
                  <dd>{address.url
                    ? <a href={address.url} target="_blank" rel="noopener noreferrer" title={address.url}>{address.label}</a>
                    : <span className="rail-project-muted">{addressState}</span>}</dd>
                </dl>}
              </li>;
            })}
          </ul>}
      </section>}

      {section === "billing" && <RailBilling billing={billing} choice={planChoice} error={billingError} onOpenPlans={onOpenPlans} onOpenSubscriptions={onOpenSubscriptions}/>}
      </div>
      </div>
    </>}

    <div className="rail-foot">
      <button className="rail-upsell" onClick={onOpenPlans} aria-label={t("home.rail.upsell.aria")}>
        <span className="rail-upsell-icon"><CreditCard size={14}/></span>
        <span className="rail-upsell-copy">
          <small>{t("home.rail.upsell.label")}</small>
          <span className="rail-upsell-line">
            <strong>{planName(billing, activePlanId(billing))}</strong>
            {isPendingChoice(planChoice, billing) && <><span className="rail-upsell-arrow" aria-hidden="true">→</span><em>{planName(billing, chosenPlanId(planChoice))}</em></>}
          </span>
        </span>
        <ArrowRight size={13} className="rail-upsell-go"/>
      </button>
      {/* Поддержка — действие аккаунта; выход теперь в разделе «Настройки». */}
      <SupportButton variant="rail"/>
      {/* Настройки — третья иконка снизу, под поддержкой. Кнопка выше из оглавления убрана:
          в доке она всегда на одном месте и не спорит за место с разделами аккаунта. */}
      <button
        type="button"
        className={"rail-nav-item rail-account-entry" + (section === "account" ? " active" : "")}
        aria-expanded={section === "account"}
        aria-label={t("home.rail.settings.aria")}
        title={t("home.rail.settings.title")}
        onClick={() => { onSection("account"); setRenaming(""); }}
      >
        <Settings size={18}/> <span>{t("home.rail.settings.label")}</span>
      </button>
      {/* Колокольчик — последний пункт панели: уведомления не разрывают список разделов. */}
      <NotificationsBell variant="rail"/>
      {/* Приложение — ниже колокольчика, последней иконкой дока: скачать APK для Android. */}
      <RailAppDownload/>
    </div>
  </aside>;
}

function RailBilling({ billing, choice, error, onOpenPlans, onOpenSubscriptions }: { billing: BillingData | null; choice: PlanId | null; error: string; onOpenPlans: () => void; onOpenSubscriptions: () => void }) {
  const { t, formatDate } = useI18n();
  // Действующий тариф — с сервера; выбор пользователя только показывается рядом как пожелание.
  const plan = billing?.plans.find(item => item.id === activePlanId(billing));
  const subscription = billing?.subscription;
  const paid = Boolean(subscription?.renewsAt) && (subscription?.plan ?? "free") !== "free";
  const storageLimit = billing?.limits.storageBytes ?? 0;
  const storageUsed = billing?.storage?.usedBytes ?? 0;
  const runsLimit = billing?.limits.agentRunsPerDay ?? null;
  const runsUsed = billing?.usage.agentRuns ?? 0;
  const creditPlan = Boolean(billing?.credits && billing.credits.limit > 0);
  const todayCredits = billing?.history?.days?.[billing.history.days.length - 1]?.credits ?? 0;
  // The plan the user selected is what they want to move to, so it is written next
  // to the current plan here as well, not only inside the pricing screens.
  const chosen = billing && choice ? billing.plans.find(item => item.id === choice) : undefined;
  // Ресурсы аккаунта грузятся отдельно от тарифа: база и сайты принадлежат аккаунту, а не
  // выбранному проекту. Запросы идут только когда открыт раздел «Оплата и подписка».
  const [database, setDatabase] = useState<ClientDatabaseStatus | null>(null);
  const [databaseError, setDatabaseError] = useState("");
  const [accountHosts, setAccountHosts] = useState<AccountHosts | null>(null);
  const [hostsError, setHostsError] = useState("");
  useEffect(() => {
    let active = true;
    void getAccountClientDatabase()
      .then(value => { if (active) setDatabase(value); })
      .catch(() => { if (active) setDatabaseError("failed"); });
    void getAccountHosts()
      .then(value => { if (active) setAccountHosts(value); })
      .catch(() => { if (active) setHostsError("failed"); });
    return () => { active = false; };
  }, []);
  const activeDatabase = database?.available === true ? database : null;
  const databaseIncluded = activeDatabase ? activeDatabase.limitBytes > 0 : false;
  const databasePercent = activeDatabase && activeDatabase.limitBytes > 0
    ? Math.min(100, Math.round(activeDatabase.usedBytes / activeDatabase.limitBytes * 100))
    : 0;
  const databaseConnected = Boolean(activeDatabase?.provisioned && activeDatabase.reachable && databaseIncluded);
  const databaseState = databaseError
    ? t("home.db.state.error")
    : !database
      ? t("home.db.state.checking")
      : !activeDatabase
        ? t("home.db.state.none")
        : !databaseIncluded
          ? t("home.db.state.none")
          : !activeDatabase.provisioned
            ? t("home.db.state.none")
            : !activeDatabase.reachable
              ? t("home.db.state.unreachable")
              : activeDatabase.readOnly
                ? t("home.db.state.readonly")
                : t("home.db.state.connected");
  const databaseHint = databaseError
    ? t("home.db.hint.error")
    : !database
      ? t("home.db.hint.checking")
      : !activeDatabase
        ? t("home.db.hint.disabled")
        : !databaseIncluded
          ? t("home.db.hint.plan")
          : !activeDatabase.provisioned
            ? t("home.db.hint.connect")
            : !activeDatabase.reachable
              ? t("home.db.hint.unreachable")
              : activeDatabase.readOnly
                ? t("home.db.hint.readonly")
                : t("home.db.hint.ok");
  const hosts = accountHosts?.hosts ?? [];
  const hostsDomain = accountHosts?.domain ?? "";

  return <section className="rail-section">
    <div className="rail-section-head"><span className="eyebrow">{t("home.billing.eyebrow")}</span><strong>{t("home.billing.title")}</strong></div>
    {error && <div className="settings-error">{error}</div>}
    {!billing && !error && <div className="modal-state">{t("home.billing.loading")}</div>}
    {billing && <>
      <div className={"rail-plan" + (activePlanId(billing) === "free" ? " has-includes" : "")}>
        <div><span>{t("home.billing.plan")}</span><strong>{plan?.name ?? t("home.tier.free")}</strong></div>
        <span className="plan-pill">{plan ? (isInvoicePlan(plan.id) ? t("billing.price.byInvoice") : plan.priceLabel) : t("home.billing.price")}</span>
        {activePlanId(billing) === "free" && <div className="rail-plan-includes">
          <span>{t("billing.page.startIncludes")}</span>
          <PlanIncludes features={startPlanIncludes(billing)} compact/>
        </div>}
      </div>
      <div className="rail-money">
        <div><span>{t("home.billing.balance")}</span><strong>{balanceLabel(billing.balance)}</strong></div>
        <div><span>{creditPlan ? t("home.billing.creditsToday") : t("home.billing.runsToday")}</span><strong>{creditPlan ? creditsLabel(todayCredits) : billing.usage.agentRuns}</strong></div>
      </div>
      {subscription?.renewsAt && <div className="rail-chosen">
        <span>{paid && AUTO_RENEW_UI ? (subscription.autoRenew ? t("home.billing.autoRenew") : t("home.billing.noAutoRenew")) : t("home.billing.plan")}</span>
        <strong>{paid ? t("home.billing.until", { date: formatDate(subscription.renewsAt) }) : t("home.tier.free")}</strong>
      </div>}
      {chosen && !billing.paymentsEnabled && <div className="rail-chosen">
        <span>{t("home.billing.chosen")}</span>
        <strong>{chosen.name} · {isInvoicePlan(chosen.id) ? t("billing.price.byInvoice") : chosen.priceLabel}</strong>
      </div>}
      <p className="account-muted">{paymentNotice(billing)}</p>
      <div className="rail-usage">
        {runsLimit != null && <>
          <div><span>{t("home.billing.runsDay")}</span><strong>{runsUsed} / {runsLimit}</strong></div>
          <div className="usage-meter-track"><span style={{ width: `${Math.min(100, runsUsed / Math.max(1, runsLimit) * 100)}%` }}/></div>
        </>}
        {billing.credits && billing.credits.limit > 0 && <>
          <div><span>{t("home.billing.agentCredits")}</span><strong>{creditsLabel(billing.credits.used)} / {creditsLabel(billing.credits.limit)}</strong></div>
          <div className="usage-meter-track"><span style={{ width: `${Math.min(100, billing.credits.used / Math.max(1, billing.credits.limit) * 100)}%` }}/></div>
          {billing.credits.purchased > 0 && <small className="account-muted">{t("home.billing.creditsKeep", { credits: creditsLabel(billing.credits.purchased) })}</small>}
        </>}
        {storageLimit > 0 && <>
          <div><span>{t("home.billing.storage")}</span><strong>{t("home.billing.storageValue", { used: (storageUsed / 1024 / 1024).toFixed(1), limit: (storageLimit / 1024 / 1024 / 1024).toFixed(1) })}</strong></div>
          <div className="usage-meter-track"><span style={{ width: `${Math.min(100, storageUsed / storageLimit * 100)}%` }}/></div>
        </>}
      </div>
      <div className={"rail-database" + (databaseConnected ? " is-connected" : "")}>
        <div className="rail-database-head">
          <span><Database size={11}/> {t("home.billing.database")}</span>
          <strong>{databaseState}</strong>
        </div>
        {databaseConnected && activeDatabase && <>
          <div className="rail-database-meta">
            <span>{bytesLabel(activeDatabase.usedBytes)} / {bytesLabel(activeDatabase.limitBytes)}</span>
            <span>{databasePercent}%</span>
          </div>
          <div className="usage-meter-track"><span style={{ width: `${Math.max(2, databasePercent)}%` }}/></div>
          <small className="rail-database-endpoint" title={activeDatabase.maskedUrl}>{activeDatabase.maskedUrl}</small>
        </>}
        <p className="rail-database-note">{databaseHint}</p>
      </div>
      <div className="rail-hosts">
        <div className="rail-hosts-head">
          <span><Globe2 size={11}/> {t("home.billing.hosts")}</span>
          <strong>{accountHosts ? hosts.length : "—"}</strong>
        </div>
        {hostsError && <p className="rail-hosts-empty">{t("home.billing.hostsFailed")}</p>}
        {!accountHosts && !hostsError && <p className="rail-hosts-empty">{t("home.billing.hostsLoading")}</p>}
        {accountHosts && hosts.length === 0 && <p className="rail-hosts-empty">{t("home.billing.hostsEmpty")}</p>}
        {hosts.length > 0 && <ul className="rail-hosts-list">{hosts.map(host => <HostRow key={host.siteId} host={host} domain={hostsDomain}/>)}</ul>}
      </div>
      <p className="account-muted">{t("home.billing.freeNote")}</p>
      <div className="rail-plan-actions">
        <button className="plan-action" onClick={onOpenPlans}>{billing.paymentsEnabled ? (paid ? t("home.billing.action.credits") : t("home.billing.action.pay")) : t("home.billing.action.change")}</button>
        {paid && billing.credits && billing.credits.limit > 0 && <button className="ghost-button" onClick={() => {
          try { localStorage.setItem("webnestdev.openCreditTopUp", "1"); } catch {}
          onOpenSubscriptions();
        }}>{t("home.billing.action.topUp")} <ArrowRight size={12}/></button>}
        <button className="ghost-button" onClick={onOpenSubscriptions}>{t("home.billing.action.details")} <ArrowRight size={12}/></button>
      </div>
    </>}
  </section>;
}

const projectTypeKeys: Record<string, MessageKey> = {
  globe: "projectIcon.globe",
  "shopping-bag": "projectIcon.shop",
  briefcase: "projectIcon.briefcase",
  "layout-dashboard": "projectIcon.saas",
  smartphone: "projectIcon.mobile",
  "gamepad-2": "projectIcon.game",
  bot: "projectIcon.ai",
};

/** Основной адрес сайта проекта: свой домен важнее платформенного адреса. */
function hostAddress(host: AccountHost | undefined, domain: string) {
  if (!host || host.status === "draft") return { url: null, label: "" };
  const canonical = host.customDomains.find(item => item.isCanonical && item.status === "active")?.hostname;
  if (canonical) return { url: "https://" + canonical, label: canonical };
  if (host.url) return { url: host.url, label: host.url.replace(/^https?:\/\//, "") };
  if (host.slug && domain) {
    const address = host.slug + "." + domain;
    return { url: "https://" + address, label: address };
  }
  return { url: null, label: "" };
}

const hostStatusKey: Record<AccountHost["status"], MessageKey> = {
  draft: "home.host.status.draft",
  live: "home.host.status.live",
  unpublished: "home.host.status.unpublished",
  suspended: "home.host.status.suspended",
};

const customDomainStatusKey: Record<AccountHost["customDomains"][number]["status"], MessageKey> = {
  pending_dns: "home.host.domain.pending_dns",
  verified: "home.host.domain.verified",
  configuring: "home.host.domain.configuring",
  issuing_certificate: "home.host.domain.issuing_certificate",
  active: "home.host.domain.active",
  error: "home.host.domain.error",
};

/** Один сайт аккаунта: основной адрес платформы и подключённые к нему домены. */
function HostRow({ host, domain }: { host: AccountHost; domain: string }) {
  const { t } = useI18n();
  const hostname = host.url
    ? host.url.replace(/^https?:\/\//, "")
    : host.slug + (domain ? "." + domain : "");
  return <li className="rail-host">
    <div className="rail-host-top">
      <Globe2 size={10}/>
      {host.url
        ? <a href={host.url} target="_blank" rel="noopener noreferrer" title={host.url}>{hostname}</a>
        : <span title={hostname}>{hostname}</span>}
      <em className={"rail-host-status " + host.status}>{t(hostStatusKey[host.status])}</em>
    </div>
    <small className="rail-host-project">{host.projectName}</small>
    {host.customDomains.length > 0 && <div className="rail-host-domains">{host.customDomains.map(item =>
      <span key={item.hostname} className={"rail-host-domain " + item.status} title={item.hostname}>
        {item.hostname}<em>{t(customDomainStatusKey[item.status])}</em>{item.isCanonical && <b>{t("home.host.canonical")}</b>}
      </span>,
    )}</div>}
  </li>;
}
