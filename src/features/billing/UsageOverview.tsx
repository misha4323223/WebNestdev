import { useI18n } from "../../lib/i18n/use-i18n";
import { useEffect, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import {
  bytesLabel,
  creditsLabel,
  type BillingData,
} from "../../lib/billing-api";
import { getAccountClientDatabase, type ClientDatabaseStatus } from "../../lib/client-database-api";

/**
 * Один блок вместо отдельных карточек: кредиты агента, хранилище аккаунта и встроенная база.
 * Так в кабинете видно, что именно закончится раньше, без переключения между шкалами.
 * Токены здесь не показываются: пользователь считает кредиты.
 */
export function UsageOverview({ billing, paid, onTopUp, onRefreshStorage, refreshingStorage = false }: {
  billing: BillingData;
  paid: boolean;
  onTopUp?: () => void;
  onRefreshStorage?: () => void;
  refreshingStorage?: boolean;
}) {
  const { t } = useI18n();
  const credits = billing.credits;
  const creditLimit = credits?.limit ?? 0;
  const creditUsed = credits?.used ?? 0;
  const creditRemaining = credits?.remaining ?? 0;
  const purchased = credits?.purchased ?? 0;
  const creditState = creditLimit > 0
    ? (creditRemaining <= 0 ? "full" : creditUsed >= creditLimit * 0.8 ? "warning" : "ok")
    : "ok";
  const runsLimit = billing.limits.agentRunsPerWeek ?? null;
  const runsUsed = billing.usage.agentRunsWeek ?? 0;

  const storageLimit = billing.limits.storageBytes ?? 0;
  const storageUsed = billing.storage?.usedBytes ?? 0;
  const storagePercent = storageLimit > 0 ? Math.min(100, Math.round(storageUsed / storageLimit * 100)) : 0;
  const storageState = billing.storage?.state ?? (storageLimit > 0
    ? (storageUsed >= storageLimit ? "full" : storageUsed >= storageLimit * 0.8 ? "warning" : "ok")
    : "ok");
  const storageProjects = billing.storage?.projects ?? [];
  const storageMeasuredAt = billing.storage?.measuredAt
    ? new Date(billing.storage.measuredAt).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "";

  const databaseLimit = billing.limits.databaseBytes ?? 0;
  const [database, setDatabase] = useState<ClientDatabaseStatus | null>(null);
  const [databaseError, setDatabaseError] = useState("");
  useEffect(() => {
    if (databaseLimit <= 0) {
      setDatabase(null);
      setDatabaseError("");
      return;
    }
    let cancelled = false;
    setDatabaseError("");
    getAccountClientDatabase()
      .then(status => { if (!cancelled) setDatabase(status); })
      .catch(() => { if (!cancelled) setDatabaseError(t("billing.usage.databaseFailed")); });
    return () => { cancelled = true; };
  }, [databaseLimit, t]);

  const activeDatabase = database?.available === true ? database : null;
  const databaseCapacity = activeDatabase?.limitBytes ?? databaseLimit;
  const databaseUsed = activeDatabase?.usedBytes ?? 0;
  const databasePercent = databaseCapacity > 0
    ? Math.min(100, Math.round(databaseUsed / databaseCapacity * 100))
    : 0;
  const databaseOverQuota = Boolean(activeDatabase && databaseCapacity > 0 && databaseUsed >= databaseCapacity);
  const databaseState = activeDatabase && databaseOverQuota
    ? "full"
    : activeDatabase && (activeDatabase.readOnly || databaseUsed >= databaseCapacity * 0.8) ? "warning" : "ok";
  const databaseNote = databaseError
    ? databaseError
    : !database
      ? t("billing.usage.dbChecking")
      : database.available === false
        ? t("billing.usage.dbDisabled")
        : !database.reachable
          ? t("billing.usage.dbUnreachable")
          : !database.provisioned
            ? t("billing.usage.dbMissing")
            : database.readOnly
              ? databaseOverQuota
                ? t("billing.usage.dbQuota")
                : t("billing.usage.dbReadOnly")
              : t("billing.usage.dbNormal");

  return <section className="usage-overview">
    <div className="usage-overview-head">
      <div>
        <span className="eyebrow">{t("billing.usage.eyebrow")}</span>
        <h2>{t("billing.usage.title")}</h2>
      </div>
      <small>{t("billing.usage.today", { date: billing.usage.date, week: billing.usage.weekStart })}</small>
    </div>

    <div className="usage-overview-grid">
      <article className={"usage-resource" + (creditState === "ok" ? "" : " is-" + creditState)}>
        <header>
          <span>{creditLimit > 0 ? t("billing.usage.agentCredits") : t("billing.usage.weekRuns")}</span>
          <strong>{creditLimit > 0
            ? creditsLabel(creditUsed) + " / " + creditsLabel(creditLimit)
            : runsLimit != null
              ? runsUsed + " / " + runsLimit
              : "—"}</strong>
        </header>
        {creditLimit > 0
          ? <div className="usage-meter-track"><span style={{ width: `${Math.min(100, creditUsed / Math.max(1, creditLimit) * 100)}%` }}/></div>
          : runsLimit != null
            ? <div className="usage-meter-track"><span style={{ width: `${Math.min(100, runsUsed / Math.max(1, runsLimit) * 100)}%` }}/></div>
            : null}
        <div className="usage-resource-meta">
          {creditLimit > 0
            ? <>
                <span><em>{t("billing.usage.left")}</em><b>{creditsLabel(creditRemaining)}</b></span>
                <span><em>{t("billing.usage.bought")}</em><b>{creditsLabel(purchased)}</b></span>
              </>
            : runsLimit != null
              ? <>
                  <span><em>{t("billing.usage.left")}</em><b>{Math.max(0, runsLimit - runsUsed)}</b></span>
                  <span><em>{t("billing.usage.limit")}</em><b>{t("billing.usage.perWeek", { count: runsLimit })}</b></span>
                </>
              : <span><em>{t("billing.usage.credits")}</em><b>{t("billing.usage.notConnected")}</b></span>}
        </div>
        <p className="usage-resource-note">{creditLimit > 0
          ? t("billing.usage.monthReset")
          : runsLimit != null
            ? t("billing.usage.weekReset")
            : t("billing.usage.noCredits")}</p>
        {paid && onTopUp && <button type="button" className="ghost-button usage-resource-action" onClick={onTopUp}>
          <Plus size={12}/> {t("billing.page.topUp")}
        </button>}
      </article>

      <article className={"usage-resource" + (storageState === "ok" ? "" : " is-" + storageState)}>
        <header>
          <span>{t("billing.usage.storage")}</span>
          <strong>{storageLimit > 0 ? bytesLabel(storageUsed) + " / " + bytesLabel(storageLimit) : "—"}</strong>
        </header>
        <div className="usage-meter-track"><span style={{ width: `${storagePercent}%` }}/></div>
        <div className="usage-resource-meta">
          <span><em>{t("billing.usage.used")}</em><b>{storagePercent}%</b></span>
          <span><em>{t("billing.usage.free")}</em><b>{bytesLabel(Math.max(0, storageLimit - storageUsed))}</b></span>
        </div>
        {storageState !== "ok" && <p className={"usage-resource-note " + storageState}>{storageState === "full"
          ? t("billing.usage.storageFull")
          : t("billing.usage.storageLow")}</p>}
        {(storageProjects.length > 0 || onRefreshStorage) && <details className="usage-storage-details">
          <summary>{t("billing.usage.projects")} <span>{storageProjects.length}</span></summary>
          <div className="storage-projects">
            <div className="storage-projects-head">
              <strong>{t("billing.usage.byProject")}</strong>
              {onRefreshStorage && <button type="button" className="ghost-button storage-refresh" onClick={onRefreshStorage} disabled={refreshingStorage}>
                <RefreshCw size={11} className={refreshingStorage ? "spin" : ""}/> {refreshingStorage ? t("billing.usage.counting") : t("billing.usage.recount")}
              </button>}
            </div>
            {storageProjects.length === 0
              ? <p className="storage-empty">{t("billing.usage.noProjects")}</p>
              : storageProjects.slice(0, 6).map(project => <div className="storage-project" key={project.id}>
                  <span className="storage-project-name" title={project.name}>{project.name}</span>
                  <span className="storage-project-size">{bytesLabel(project.sizeBytes)}</span>
                  <span className="storage-project-share" title={t("billing.usage.shareTitle")}>{storageLimit > 0 ? Math.round(project.sizeBytes / storageLimit * 100) : 0}%</span>
                </div>)}
            {storageProjects.length > 6 && <p className="storage-empty">{t("billing.usage.more", { count: storageProjects.length - 6 })}</p>}
          </div>
          <p className="storage-hint">{t("billing.usage.storageHint", { measured: storageMeasuredAt ? t("billing.usage.measured", { date: storageMeasuredAt }) : "" })}</p>
        </details>}
      </article>

      {databaseLimit > 0 && <article className={"usage-resource" + (databaseState === "ok" ? "" : " is-" + databaseState)}>
        <header>
          <span>{t("billing.usage.builtinDb")}</span>
          <strong>{activeDatabase ? bytesLabel(databaseUsed) + " / " + bytesLabel(databaseCapacity) : "—"}</strong>
        </header>
        <div className="usage-meter-track"><span style={{ width: `${databasePercent}%` }}/></div>
        <div className="usage-resource-meta">
          <span><em>{t("billing.usage.used")}</em><b>{activeDatabase ? databasePercent + "%" : "—"}</b></span>
          <span><em>{t("billing.usage.free")}</em><b>{activeDatabase ? bytesLabel(Math.max(0, databaseCapacity - databaseUsed)) : "—"}</b></span>
        </div>
        <p className={"usage-resource-note" + (databaseState === "ok" ? "" : " " + (databaseState === "warning" ? "warning" : "full"))}>{databaseNote}</p>
      </article>}
    </div>

    <p className="usage-overview-hint">{t("billing.usage.hint")}</p>
  </section>;
}
