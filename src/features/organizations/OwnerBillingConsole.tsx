import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Building2, RefreshCw, Settings2, ShieldAlert } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  getPlatformCompanyBilling,
  type OwnerConsoleData,
  type PlatformBillingResponse,
} from "../../lib/organizations-api";
import { EnterpriseAccessPanel } from "./EnterpriseAccessPanel";
import { OwnerCompaniesList } from "./OwnerCompaniesList";
import { OwnerSettingsPanel } from "./OwnerSettingsPanel";

type OwnerTab = "companies" | "settings";

/**
 * Кабинет владельца платформы: реквизиты продавца, тарифы и контроль оплат
 * компаний. Открывается из «Компаний и отделов», если пользователь — админ.
 */
export function OwnerBillingConsole({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<PlatformBillingResponse | null>(null);
  const [tab, setTab] = useState<OwnerTab | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getPlatformCompanyBilling());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!data?.admin || tab !== null) return;
    setTab(!data.sellerReady || data.publicPlans.length === 0 ? "settings" : "companies");
  }, [data, tab]);

  const stats = useMemo(() => {
    if (!data?.admin) return null;
    const orgs = data.organizations;
    const active = orgs.filter(org => org.billing.status === "active" || org.billing.status === "expiring").length;
    const pending = orgs.reduce((sum, org) => sum + org.invoices.filter(item => item.status === "issued" && item.paymentClaimedAt).length, 0);
    const problem = orgs.filter(org => ["overdue", "blocked", "unpaid"].includes(org.billing.status)).length;
    return { total: orgs.length, active, pending, problem };
  }, [data]);

  const setupIncomplete = Boolean(data?.admin && (!data.sellerReady || data.publicPlans.length === 0));
  const activeTab: OwnerTab = tab ?? (setupIncomplete ? "settings" : "companies");

  function onSaved(next: OwnerConsoleData) {
    setData({ admin: true, ...next });
    setError("");
  }

  function onNotice(message: string) {
    setNotice(message);
    setError("");
  }

  function onError(message: string) {
    setError(message);
    setNotice("");
  }

  return <main className="org-page owner-page">
    <header className="org-top">
      <button type="button" className="ghost-button" onClick={onBack}><ArrowLeft size={14}/> {t("org.owner.back")}</button>
      <span className="plan-pill"><Building2 size={12}/> {t("org.owner.eyebrow")}</span>
    </header>

    <section className="owner-head">
      <span className="eyebrow">{t("org.owner.eyebrow")}</span>
      <h1>{t("org.owner.title")}</h1>
      <p>{t("org.owner.lead")}</p>
    </section>

    {error && <div className="org-alert org-alert-error" role="alert">{error}</div>}
    {notice && <div className="org-alert org-alert-ok" role="status">{notice}</div>}

    {loading && <p className="org-muted owner-loading"><RefreshCw size={13} className="spin"/> {t("org.owner.loading")}</p>}

    {!loading && data && !data.admin && <section className="org-card owner-denied">
      <div className="org-card-head"><h2><ShieldAlert size={15}/> {t("org.owner.adminOnlyTitle")}</h2></div>
      <p className="org-muted">{t("org.owner.adminOnlyText")}</p>
      <p className="org-muted">{data.guide}</p>
    </section>}

    {!loading && data?.admin && <>
      {stats && <section className="owner-stats">
        <div className="owner-stat"><span>{t("org.owner.summaryTotal")}</span><strong>{stats.total}</strong></div>
        <div className="owner-stat owner-stat-ok"><span>{t("org.owner.summaryActive")}</span><strong>{stats.active}</strong></div>
        <div className="owner-stat owner-stat-warn"><span>{t("org.owner.summaryPending")}</span><strong>{stats.pending}</strong></div>
        <div className="owner-stat owner-stat-bad"><span>{t("org.owner.summaryProblem")}</span><strong>{stats.problem}</strong></div>
      </section>}

      <div className="owner-toolbar">
        <div className="bill-seg owner-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={activeTab === "companies"} className={activeTab === "companies" ? "active" : ""} onClick={() => setTab("companies")}>
            <Building2 size={13}/> {t("org.owner.tabCompanies")} <em>{data.organizations.length}</em>
          </button>
          <button type="button" role="tab" aria-selected={activeTab === "settings"} className={activeTab === "settings" ? "active" : ""} onClick={() => setTab("settings")}>
            <Settings2 size={13}/> {t("org.owner.tabSettings")}{setupIncomplete && <span className="owner-dot"/>}
          </button>
        </div>
      </div>

      {activeTab === "companies" && <>
        {setupIncomplete && <section className="owner-setup">
          <div>
            <strong>{t("org.owner.setupTitle")}</strong>
            <p>{t("org.owner.setupText")}</p>
          </div>
          <button type="button" className="send-button account-save" onClick={() => setTab("settings")}>{t("org.owner.setupButton")}</button>
        </section>}
        <EnterpriseAccessPanel onNotice={onNotice}/>
        <section className="owner-companies-wrap">
          <OwnerCompaniesList data={data} onData={onSaved} onNotice={onNotice} onError={onError}/>
        </section>
      </>}

      {activeTab === "settings" && <OwnerSettingsPanel data={data} onSaved={onSaved} onError={onError} onNotice={onNotice}/>}
    </>}
  </main>;
}
