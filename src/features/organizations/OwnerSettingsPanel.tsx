import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, CreditCard, Info, Plus, Save, Trash2, UserRound } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  savePlatformCompanyBillingSettings,
  type OrgPlan,
  type OrgPlanLevel,
  type OrgSeller,
  type OwnerConsoleData,
} from "../../lib/organizations-api";

/** Пул кредитов по умолчанию для каждого уровня тарифа компании. */
const LEVEL_CREDITS: Record<OrgPlanLevel, number> = { pro: 8000, team: 16000, enterprise: 32000 };

type SellerField = { key: keyof OrgSeller; label: MessageKey; type?: string; wide?: boolean };

const knownFields: SellerField[] = [
  { key: "fullName", label: "org.owner.fullName" },
  { key: "inn", label: "org.owner.inn" },
  { key: "statusText", label: "org.owner.statusText" },
  { key: "address", label: "org.owner.address", wide: true },
  { key: "email", label: "org.owner.email", type: "email" },
  { key: "phone", label: "org.owner.phone", type: "tel" },
  { key: "vatNote", label: "org.owner.vatNote", wide: true },
];

const bankFields: SellerField[] = [
  { key: "bankName", label: "org.owner.bankName", wide: true },
  { key: "bik", label: "org.owner.bik" },
  { key: "correspondentAccount", label: "org.owner.corrAccount" },
  { key: "settlementAccount", label: "org.owner.settleAccount", wide: true },
];

function planIdFrom(name: string, existing: OrgPlan[]): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "plan";
  let id = base;
  let counter = 2;
  while (id === "pilot" || id === "manual" || existing.some(plan => plan.id === id)) {
    id = `${base}-${counter++}`;
  }
  return id;
}

export function OwnerSettingsPanel({
  data,
  onSaved,
  onError,
  onNotice,
}: {
  data: OwnerConsoleData;
  onSaved: (next: OwnerConsoleData) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = useI18n();
  const [seller, setSeller] = useState<OrgSeller>(data.settings.seller);
  const [plans, setPlans] = useState<OrgPlan[]>(data.settings.plans);
  const [graceDays, setGraceDays] = useState(String(data.settings.graceDays));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSeller(data.settings.seller);
    setPlans(data.settings.plans);
    setGraceDays(String(data.settings.graceDays));
  }, [data.settings.seller, data.settings.plans, data.settings.graceDays]);

  function updatePlan(index: number, patch: Partial<OrgPlan>) {
    setPlans(current => current.map((plan, i) => i === index ? { ...plan, ...patch } : plan));
  }

  /** Смена уровня: если пул кредитов был значением по умолчанию, подставляем новый дефолт. */
  function changePlanLevel(index: number, plan: OrgPlan, level: OrgPlanLevel) {
    const current = plan.level ?? "pro";
    const credits = plan.creditsPerMonth ?? LEVEL_CREDITS[current];
    updatePlan(index, { level, creditsPerMonth: credits === LEVEL_CREDITS[current] ? LEVEL_CREDITS[level] : credits });
  }

  function addPlan() {
    setPlans(current => [...current, {
      id: planIdFrom("", current),
      name: "",
      description: "",
      monthlyPriceRub: 0,
      yearlyPriceRub: 0,
      seats: 5,
      projects: 3,
      level: "pro",
      creditsPerMonth: 8000,
      active: true,
    }]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      // Пустой ID заполняем из названия по очереди: иначе два новых тарифа получили бы один ID.
      const normalized: OrgPlan[] = [];
      for (const plan of plans) {
        normalized.push({ ...plan, id: plan.id.trim() || planIdFrom(plan.name, normalized) });
      }
      setPlans(normalized);
      const saved = await savePlatformCompanyBillingSettings({
        seller,
        plans: normalized,
        graceDays: Number(graceDays),
      });
      onSaved({
        settings: saved.settings,
        sellerReady: saved.sellerReady,
        sellerMissingFields: saved.sellerMissingFields,
        sellerDefaults: saved.sellerDefaults,
        sellerSourceNote: saved.sellerSourceNote,
        organizations: saved.organizations,
        publicPlans: saved.publicPlans,
      });
      onNotice(t("org.owner.saved"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.owner.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  function renderField(field: SellerField, withDocsTag: boolean) {
    return (
      <label key={field.key} className={field.wide ? "span-2" : undefined}>
        <span className="owner-label">{t(field.label)}{withDocsTag && <em>{t("org.owner.fromDocs")}</em>}</span>
        <input
          type={field.type ?? "text"}
          value={seller[field.key]}
          onChange={event => setSeller(current => ({ ...current, [field.key]: event.target.value }))}
          maxLength={300}
          inputMode={["inn", "bik", "correspondentAccount", "settlementAccount"].includes(field.key) ? "numeric" : undefined}
        />
      </label>
    );
  }

  return (
    <form className="owner-settings" onSubmit={submit}>
      <section className="owner-block">
        <div className="owner-block-head">
          <h2><UserRound size={15}/> {t("org.owner.sellerTitle")}</h2>
          {data.sellerReady
            ? <span className="owner-ready"><CheckCircle2 size={13}/> {t("org.owner.sellerReady")}</span>
            : <span className="owner-missing"><AlertTriangle size={13}/> {t("org.owner.sellerMissing", { fields: data.sellerMissingFields.join(", ") })}</span>}
        </div>

        <div className="owner-source">
          <Info size={14}/>
          <div>
            <strong>{t("org.owner.sourceTitle")}</strong>
            <p>{t("org.owner.sourceText")}</p>
          </div>
        </div>

        <div className="owner-seller-grid">
          {knownFields.map(field => renderField(field, true))}
          <div className="owner-bank-divider">{t("org.owner.bankGroup")}</div>
          {bankFields.map(field => renderField(field, false))}
        </div>

        <div className="owner-grace-row">
          <label>{t("org.owner.graceDays")}
            <input type="number" min={0} max={30} step={1} value={graceDays} onChange={event => setGraceDays(event.target.value)} required/>
          </label>
          <p>{t("org.owner.graceHint")}</p>
        </div>
      </section>

      <section className="owner-block">
        <div className="owner-block-head">
          <h2><CreditCard size={15}/> {t("org.owner.plansTitle")} <span className="bill-count">{plans.length}</span></h2>
          <button type="button" className="ghost-button org-small" onClick={addPlan}><Plus size={12}/> {t("org.owner.addPlan")}</button>
        </div>
        {plans.length === 0 && <p className="org-muted">{t("org.owner.plansEmpty")}</p>}
        <div className="owner-plans">
          {plans.map((plan, index) => (
            <div key={index} className={"owner-plan" + (plan.active ? "" : " inactive")}>
              <div className="owner-plan-head">
                <span className="owner-plan-num">{index + 1}</span>
                <strong>{plan.name.trim() || t("org.owner.addPlan")}</strong>
                <label className="owner-check"><input type="checkbox" checked={plan.active} onChange={event => updatePlan(index, { active: event.target.checked })}/> {t("org.owner.planActive")}</label>
                <button type="button" className="org-icon-danger" onClick={() => setPlans(current => current.filter((_, i) => i !== index))} title={t("org.owner.removePlan")} aria-label={t("org.owner.removePlan")}><Trash2 size={13}/></button>
              </div>
              <div className="owner-plan-grid">
                <label className="owner-plan-name">{t("org.owner.planName")}
                  <input value={plan.name} onChange={event => updatePlan(index, { name: event.target.value })} maxLength={80} required/>
                </label>
                <label>{t("org.owner.planId")}
                  <input value={plan.id} onChange={event => updatePlan(index, { id: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })} maxLength={32} placeholder={planIdFrom(plan.name, plans.filter((_, i) => i !== index))}/>
                </label>
                <label>{t("org.owner.planMonthly")}
                  <input type="number" min={0} step={1} value={plan.monthlyPriceRub} onChange={event => updatePlan(index, { monthlyPriceRub: Math.max(0, Math.round(Number(event.target.value) || 0)) })} required/>
                </label>
                <label>{t("org.owner.planYearly")}
                  <input type="number" min={0} step={1} value={plan.yearlyPriceRub} onChange={event => updatePlan(index, { yearlyPriceRub: Math.max(0, Math.round(Number(event.target.value) || 0)) })} title={t("org.owner.planYearlyHint")}/>
                </label>
                <label title={plan.level === "enterprise" ? t("org.billing.seatsUnlimited") : undefined}>{t("org.owner.planSeats")}
                  <input type="number" min={1} step={1} value={plan.seats} disabled={plan.level === "enterprise"} onChange={event => updatePlan(index, { seats: Math.max(1, Math.round(Number(event.target.value) || 1)) })} required/>
                </label>
                <label>{t("org.owner.planProjects")}
                  <input type="number" min={0} step={1} value={plan.projects} onChange={event => updatePlan(index, { projects: Math.max(0, Math.round(Number(event.target.value) || 0)) })}/>
                </label>
                <label title={t("org.owner.planLevelHint")}>{t("org.owner.planLevel")}
                  <select value={plan.level ?? "pro"} onChange={event => changePlanLevel(index, plan, event.target.value as OrgPlanLevel)}>
                    <option value="pro">{t("org.usage.level.pro")}</option>
                    <option value="team">{t("org.usage.level.team")}</option>
                    <option value="enterprise">{t("org.usage.level.enterprise")}</option>
                  </select>
                </label>
                <label title={t("org.owner.planLevelHint")}>{t("org.owner.planCredits")}
                  <input type="number" min={0} step={100} value={plan.creditsPerMonth ?? LEVEL_CREDITS[plan.level ?? "pro"]} onChange={event => updatePlan(index, { creditsPerMonth: Math.max(0, Math.round(Number(event.target.value) || 0)) })} required/>
                </label>
                <label className="owner-plan-desc">{t("org.owner.planDescription")}
                  <input value={plan.description} onChange={event => updatePlan(index, { description: event.target.value })} maxLength={300}/>
                </label>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="owner-savebar">
        <span className="org-muted">{t("org.owner.saveHint")}</span>
        <button type="submit" className="send-button account-save" disabled={busy}><Save size={13}/> {busy ? t("org.owner.saving") : t("org.owner.save")}</button>
      </div>
    </form>
  );
}
