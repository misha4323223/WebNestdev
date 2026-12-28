import { useEffect, useState, type FormEvent } from "react";
import { apiJson } from "../../lib/api";
import { changePassword, logoutAll } from "../../lib/auth-api";
import { applyPreferences, type UserPreferences } from "../../lib/preferences";
import { useI18n } from "../../lib/i18n/use-i18n";
import { translateFor } from "../../lib/i18n/translate";
import type { Locale } from "../../lib/i18n/locale";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import {
  balanceLabel,
  bytesLabel,
  creditsLabel,
  dateLabel,
  getBilling,
  paymentNotice,
  refreshStorage,
  rubLabel,
  shortDayLabel,
  type BillingData,
  type PlanId,
} from "../../lib/billing-api";
import { activePlanId, usePlanChoice } from "../../lib/plan-choice";
import { isInvoicePlan } from "../../lib/plan-price";
import { contactEmailOf } from "../../lib/account-contact";
import { updateOnboardingProfile, type OnboardingProfile } from "../../lib/onboarding";
import { AUTO_RENEW_UI } from "../../lib/billing-ui";
import { PlanDetail } from "../billing/PlanDetail";
import { PlanIncludes } from "../billing/PlanIncludes";
import { startPlanIncludes } from "../../lib/plan-includes";
import { CreditTopUpDialog } from "../billing/CreditTopUpDialog";
import { PaymentHistory } from "../billing/PaymentHistory";
import { ReferralCard } from "./ReferralCard";
import { UsageOverview } from "../billing/UsageOverview";
import { openCookieSettings } from "../legal/CookieConsent";
import { ArrowLeft, ArrowRight, Building2, Check, CreditCard, Database, LogOut, Receipt, Settings2, ShieldCheck, UserRound, Wallet } from "lucide-react";
import { ClientDatabaseCard } from "../database/ClientDatabaseCard";
import { TwoFactorCard } from "./TwoFactorCard";
import "./two-factor.css";

type Preferences = UserPreferences;
type AccountData = {
  user: { id: string; email: string; phone?: string; createdAt: string; hasPassword?: boolean; yandex?: { login: string; email: string | null }; vk?: { name: string; email: string | null } };
  profile: OnboardingProfile | null;
  preferences: Preferences;
};

const initialPreferences: Preferences = { language: "ru", compactMode: false, emailNotifications: true, productUpdates: false };
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());

/**
 * Подписка на рассылку в настройках: пока человек не подписан — одна кнопка, по ней раскрываются
 * почта, согласие и «Подписать». У подписанных на том же месте стоит «Отписаться», чтобы не искать
 * отмену в другом разделе или только в письме.
 */
function NewsletterCard({ profile, knownEmail, onProfile }: {
  profile: OnboardingProfile | null;
  knownEmail: string;
  onProfile: (profile: OnboardingProfile) => void;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"subscribe" | "unsubscribe" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { t } = useI18n();
  const subscribed = Boolean(profile?.productUpdates);
  const address = profile?.email?.trim() || knownEmail;

  function start() {
    setEmail(address);
    setConsent(false);
    setError("");
    setNotice("");
    setOpen(true);
  }

  async function subscribe(event: FormEvent) {
    event.preventDefault();
    const value = email.trim();
    if (!validEmail(value)) { setError(t("settings.newsletter.emailInvalid")); return; }
    if (!consent) { setError(t("settings.newsletter.consentRequired")); return; }
    setBusy("subscribe"); setError(""); setNotice("");
    try {
      onProfile(await updateOnboardingProfile({ email: value, productUpdates: true }));
      setOpen(false);
      setConsent(false);
      setNotice(t("settings.newsletter.done", { email: value }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.newsletter.failed"));
    } finally { setBusy(null); }
  }

  async function unsubscribe() {
    setBusy("unsubscribe"); setError(""); setNotice("");
    try {
      onProfile(await updateOnboardingProfile({ productUpdates: false }));
      setNotice(t("settings.newsletter.unsubscribed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.newsletter.unsubscribeFailed"));
    } finally { setBusy(null); }
  }

  return <div className="account-subscribe">
    <div className="account-subscribe-head">
      <div>
        <strong>{t("settings.newsletter.title")}</strong>
        <small>{t("settings.newsletter.desc")}</small>
      </div>
      {subscribed
        ? <span className="account-subscribe-state"><Check size={10}/> {t("settings.newsletter.subscribed")}</span>
        : open
          ? null
          : <button type="button" className="send-button account-subscribe-open" disabled={!profile || busy !== null} onClick={start}>{t("settings.newsletter.subscribe")}</button>}
    </div>

    {subscribed
      ? <div className="account-subscribe-actions">
          <span className="account-subscribe-note">{t("settings.newsletter.sentHint", { address: address || t("settings.newsletter.yourEmail") })}</span>
          <button type="button" className="ghost-button" disabled={busy !== null} onClick={() => void unsubscribe()}>
            {busy === "unsubscribe" ? t("settings.newsletter.unsubscribing") : t("settings.newsletter.unsubscribe")}
          </button>
          {!address && <span className="account-subscribe-error">{t("settings.newsletter.noEmail")}</span>}
        </div>
      : open
        ? <form className="account-subscribe-form" onSubmit={event => void subscribe(event)}>
            <label className="account-subscribe-field">
              <span>{t("settings.newsletter.fieldLabel")}</span>
              <input type="email" value={email} maxLength={200} inputMode="email" autoComplete="email"
                onChange={event => { setEmail(event.target.value); setError(""); }} placeholder="you@example.com" />
            </label>
            <label className="account-subscribe-check">
              <input type="checkbox" checked={consent} onChange={event => { setConsent(event.target.checked); setError(""); }}/>
              <span>{t("settings.newsletter.consent")} <a href="/legal/marketing" target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()}>{t("settings.newsletter.consentLink")}</a>.</span>
            </label>
            {error && <div className="account-subscribe-error" role="alert">{error}</div>}
            <div className="account-subscribe-actions">
              <button type="submit" className="send-button account-subscribe-submit" disabled={busy !== null || !consent || !email.trim()}>
                {busy === "subscribe" ? t("settings.newsletter.subscribing") : t("settings.newsletter.submit")}
              </button>
              <button type="button" className="ghost-button" disabled={busy !== null} onClick={() => { setOpen(false); setError(""); }}>{t("settings.newsletter.cancel")}</button>
            </div>
          </form>
        : null}

    {!profile && <p className="account-subscribe-note">{t("settings.newsletter.profileNeeded")}</p>}
    {subscribed && error && <div className="account-subscribe-error" role="alert">{error}</div>}
    {notice && <p className="account-subscribe-note account-subscribe-done">{notice}</p>}
  </div>;
}

export function AccountSettingsPanel({ projectId, projectName, onLogout, onOpenOrganizations }: { projectId?: string; projectName?: string; onLogout?: () => void; onOpenOrganizations?: () => void }) {
  const { t } = useI18n();
  const [section, setSection] = useState<"account" | "database" | "preferences" | "security" | "subscription">("account");
  const [account, setAccount] = useState<AccountData | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences>(initialPreferences);
  const [billing, setBilling] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Язык сохраняется отдельным запросом: переключение не должно ждать кнопки «Сохранить настройки».
  const [savingLanguage, setSavingLanguage] = useState(false);
  // Контакты и согласие сохраняются отдельно от настроек интерфейса: это профиль, а не тема.
  const [profileDraft, setProfileDraft] = useState({ name: "", email: "" });
  const [savingProfile, setSavingProfile] = useState(false);
  // Выбор карточки в настройках открывает тот же компактный экран тарифа, что и на главной.
  const [planDetailId, setPlanDetailId] = useState<PlanId | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  // The chosen plan is shared state: it is the plan the user wants to move to, so the
  // settings screen names it exactly like the home rail and the top bar do.
  const planChoice = usePlanChoice();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshingStorage, setRefreshingStorage] = useState(false);
  const [signingOutEverywhere, setSigningOutEverywhere] = useState(false);
  // Смена пароля: три поля живут вместе, чтобы ошибка не сбрасывала уже введённое.
  const [passwordDraft, setPasswordDraft] = useState({ current: "", next: "", repeat: "" });
  const [savingPassword, setSavingPassword] = useState(false);

  async function reload() {
    setLoading(true); setError("");
    try {
      const [accountData, billingData] = await Promise.all([apiJson<AccountData>("/api/account/settings"), getBilling()]);
      setAccount(accountData); setPreferences(accountData.preferences); setBilling(billingData); applyPreferences(accountData.preferences);
      setProfileDraft({
        name: accountData.profile?.name ?? "",
        email: accountData.profile?.email || contactEmailOf({
          accountEmail: accountData.user.email,
          yandexEmail: accountData.user.yandex?.email,
        }),
      });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: account settings are loaded once on mount
  useEffect(() => { void reload(); }, []);
  // Кнопка «Докупить кредиты» в лимите агента просит сразу открыть тариф, а не профиль.
  // Для кредитов дополнительно открываем окно докупки: человек уже нажал именно эту кнопку.
  useEffect(() => {
    try {
      const billingTab = localStorage.getItem("webnestdev.openBillingTab");
      const creditTopUp = localStorage.getItem("webnestdev.openCreditTopUp");
      if (!billingTab && !creditTopUp) return;
      localStorage.removeItem("webnestdev.openBillingTab");
      localStorage.removeItem("webnestdev.openCreditTopUp");
      setSection("subscription");
      if (creditTopUp) setTopUpOpen(true);
    } catch {}
  }, []);

  async function savePreferences() {
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await apiJson<{ preferences: UserPreferences }>("/api/account/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(preferences) });
      setPreferences(result.preferences); applyPreferences(result.preferences); setNotice(t("settings.preferences.saved"));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }

  /**
   * Смена языка: применяется сразу и сохраняется отдельно от кнопки «Сохранить настройки» —
   * иначе выбранный язык терялся бы при перезагрузке, а человек уже видел английский интерфейс.
   * Если сеть отказала, возвращаем прежний язык: на сервере остался именно он.
   */
  async function changeLanguage(language: Locale) {
    if (language === preferences.language || savingLanguage) return;
    const previous = preferences;
    const next = { ...preferences, language };
    setPreferences(next); applyPreferences(next);
    setSavingLanguage(true); setError(""); setNotice("");
    try {
      const result = await apiJson<{ preferences: UserPreferences }>("/api/account/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
      setPreferences(result.preferences); applyPreferences(result.preferences);
      // Сообщение показываем уже на новом языке: старый t() заморожен на момент вызова.
      setNotice(translateFor(language, "common.languageSaved"));
    } catch (e) {
      setPreferences(previous); applyPreferences(previous);
      setError(e instanceof Error ? e.message : t("common.languageFailed"));
    } finally { setSavingLanguage(false); }
  }

  /** Один источник правды после любой правки профиля: карточка настроек и черновик полей. */
  function applyProfile(profile: OnboardingProfile) {
    setAccount(current => current ? { ...current, profile } : current);
    setProfileDraft({ name: profile.name, email: profile.email });
  }

  /** Имя и почта — те же поля, что в знакомстве; правка не сдвигает дату знакомства. */
  async function saveProfile() {
    if (!account?.profile) { setError(t("account.errProfileEmpty")); return; }
    const name = profileDraft.name.trim();
    const email = profileDraft.email.trim();
    if (name.length < 2) { setError(t("account.errName")); return; }
    if (email && !validEmail(email)) { setError(t("account.errEmail")); return; }
    setSavingProfile(true); setError(""); setNotice("");
    try {
      applyProfile(await updateOnboardingProfile({ name, email }));
      setNotice(t("account.savedContacts"));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSavingProfile(false); }
  }

  /**
   * Отзыв всех сессий. После ответа текущая cookie уже недействительна, поэтому уходим на
   * публичную главную: перезагрузка на `/app` оставляла человека на домашней странице.
   */
  async function signOutEverywhere() {
    setSigningOutEverywhere(true); setError(""); setNotice("");
    try {
      await logoutAll();
      setNotice(t("account.signOutEverywhereDone"));
      window.setTimeout(() => window.location.assign("/"), 500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSigningOutEverywhere(false);
    }
  }

  /**
   * Смена пароля. Сервер проверяет текущий пароль и меняет cookie на новую сессию, поэтому
   * эта вкладка остаётся в аккаунте, а остальные устройства выходят.
   */
  async function savePassword() {
    const { current, next, repeat } = passwordDraft;
    if (next.length < 8) { setError(t("account.errNewPasswordShort")); return; }
    if (next !== repeat) { setError(t("account.errPasswordsDiffer")); return; }
    setSavingPassword(true); setError(""); setNotice("");
    try {
      const result = await changePassword(current, next);
      setPasswordDraft({ current: "", next: "", repeat: "" });
      setNotice(result.signedIn === false
        ? t("account.passwordChangedSignedOut")
        : t("account.passwordChanged"));
      if (result.signedIn === false) window.setTimeout(() => window.location.reload(), 800);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSavingPassword(false); }
  }

  const currentPlanId = activePlanId(billing);
  const nav: Array<{ id: "account" | "companies" | "database" | "security" | "preferences" | "subscription"; label: string; icon: typeof UserRound }> = [
    { id: "account", label: t("settings.nav.account"), icon: UserRound },
    // Компании и отделы — в «Премиуме», «Бизнесе» или при активном доступе к «Бизнесу» по почте.
    ...(onOpenOrganizations && (currentPlanId === "team" || currentPlanId === "enterprise" || billing?.enterpriseAccess?.active) ? [{ id: "companies" as const, label: t("settings.nav.companies"), icon: Building2 }] : []),
    { id: "database", label: t("settings.nav.database"), icon: Database },
    { id: "security", label: t("settings.nav.security"), icon: ShieldCheck },
    { id: "preferences", label: t("settings.nav.preferences"), icon: Settings2 },
    { id: "subscription", label: t("settings.nav.subscription"), icon: CreditCard },
  ];
  const activePlan = billing?.plans.find(plan => plan.id === currentPlanId);
  const subscription = billing?.subscription;
  const paymentsEnabled = Boolean(billing?.paymentsEnabled);
  const paid = currentPlanId !== "free" && Boolean(subscription?.renewsAt);
  const chosenPlan = planChoice && billing ? billing.plans.find(plan => plan.id === planChoice) : undefined;
  const selectedPlan = planDetailId ? billing?.plans.find(plan => plan.id === planDetailId) : undefined;
  const refreshStorageSize = async () => {
    setRefreshingStorage(true);
    setError("");
    setNotice("");
    try {
      const result = await refreshStorage();
      setBilling(current => current ? { ...current, storage: result.storage } : current);
      setNotice(t("account.storageRecalculated", { size: bytesLabel(result.storage.usedBytes) }));
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : String(refreshError));
    } finally {
      setRefreshingStorage(false);
    }
  };
  const historyDays = billing?.history?.days ?? [];
  // На платных тарифах график считает кредиты, на «Старте» — запуски: это то, что видит человек.
  const creditChart = Boolean(billing?.credits && billing.credits.limit > 0);
  const chartValue = (day: { credits: number; agentRuns: number }) => creditChart ? (day.credits ?? 0) : day.agentRuns;
  // Высота столбика — вся активность дня; шкала общая, иначе график сравнивал бы дни между собой нечестно.
  const historyMax = Math.max(1, ...historyDays.map(chartValue));
  const todayCredits = historyDays[historyDays.length - 1]?.credits ?? 0;
  const weekCredits = historyDays.reduce((sum, day) => sum + (day.credits ?? 0), 0);
  // Картинки и видео списываются кредитами, но токенов не тратят: в графике это отдельные
  // доли того же столбика, чтобы было видно, куда уходит бюджет.
  const weekImageCredits = historyDays.reduce((sum, day) => sum + (day.imageCredits ?? 0), 0);
  const weekVideoCredits = historyDays.reduce((sum, day) => sum + (day.videoCredits ?? 0), 0);
  const weekRuns = historyDays.reduce((sum, day) => sum + day.agentRuns, 0);
  const payments = billing?.payments ?? [];
  const profile = account?.profile ?? null;
  // Телефон и почта — разные строки: служебный адрес …@phone.webnestdev.local не показывается,
  // почта берётся из контактов знакомства (или настоящего адреса входа / Яндекс ID).
  const accountPhone = account?.user.phone ?? "";
  const contactEmail = contactEmailOf({
    profileEmail: profile?.email,
    accountEmail: account?.user.email,
    yandexEmail: account?.user.yandex?.email,
  });
  return <section className="account-settings settings-panel">
    <div className="panel-title"><div><span className="eyebrow">{t("settings.eyebrow")}</span><strong>{t("settings.title")}</strong></div></div>
    {loading ? <div className="settings-body">{t("settings.loading")}</div> : <>
      <div className="account-settings-layout">
        <nav className="account-settings-nav">{nav.map(item => { const Icon = item.icon; return <button key={item.id} className={item.id !== "companies" && section === item.id ? "active" : ""} onClick={() => { if (item.id === "companies") { setError(""); setNotice(""); onOpenOrganizations?.(); return; } setSection(item.id); setPlanDetailId(null); setTopUpOpen(false); setError(""); setNotice(""); }}><Icon size={14}/>{item.label}</button>; })}
        </nav>
        <div className="account-settings-content">
          {section === "account" && <div className="account-section">
            <span className="eyebrow">{t("account.eyebrow.profile")}</span><h3>{t("account.title.profile")}</h3><p className="account-muted">{t("account.profile.desc")}</p>
            <label>{t("account.name")}<input value={profileDraft.name} placeholder={t("account.namePlaceholder")} maxLength={80} onChange={event => setProfileDraft(current => ({ ...current, name: event.target.value }))}/></label>
            <label>{t("account.email")}<input type="email" value={profileDraft.email} placeholder={t("account.emailPlaceholder")} maxLength={200} inputMode="email" autoComplete="email" onChange={event => setProfileDraft(current => ({ ...current, email: event.target.value }))}/></label>
            <div className="account-pref-actions account-profile-actions">
              <button className="send-button account-save" disabled={savingProfile || !profile} onClick={() => void saveProfile()}>{savingProfile ? t("account.savingProfile") : t("account.saveProfile")}</button>
            </div>
            {!profile && <p className="account-muted">{t("account.profileMissing")}</p>}
            {accountPhone && <label>{t("account.phone")}<input value={accountPhone} readOnly/></label>}
            {account?.user.yandex && <label>{t("account.yandexLogin")}<input value={"@" + account.user.yandex.login} readOnly/></label>}
            {account?.user.vk && <label>{t("account.vkLogin")}<input value={account.user.vk.name} readOnly/></label>}
            <label>{t("account.id")}<input value={account?.user.id ?? ""} readOnly/></label>
            <label>{t("account.registered")}<input value={dateLabel(account?.user.createdAt ?? null)} readOnly/></label>
            <div className="account-note"><ShieldCheck size={14}/> {account?.user.yandex || account?.user.vk ? t("account.verifiedExternal") : t("account.protected")}</div>
            {/* Документы в личном кабинете: их ищут здесь, а не только в подвале сайта. */}
            <div className="account-legal">
              <span className="eyebrow">{t("account.docs.eyebrow")}</span>
              <div>
                <a href="/legal/offer" target="_blank" rel="noopener noreferrer">{t("billing.legal.offer")}</a>
                <a href="/legal/terms" target="_blank" rel="noopener noreferrer">{t("billing.legal.terms")}</a>
                <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">{t("billing.legal.privacy")}</a>
                <a href="/legal/payments" target="_blank" rel="noopener noreferrer">{t("billing.legal.payments")}</a>
                <a href="/legal/cookies" target="_blank" rel="noopener noreferrer">{t("account.legal.cookies")}</a>
                <a href="/legal/contacts" target="_blank" rel="noopener noreferrer">{t("billing.legal.contacts")}</a>
              </div>
            </div>
            {onLogout && <div className="account-logout">
              <button type="button" className="ghost-button" onClick={onLogout}><LogOut size={13}/> {t("account.logout")}</button>
            </div>}
          </div>}
          {section === "database" && <div className="account-section">
            <span className="eyebrow">{t("account.eyebrow.data")}</span><h3>{t("account.title.database")}</h3>
            <p className="account-muted">{t("account.database.desc")}</p>
            <ClientDatabaseCard projectId={projectId} projectName={projectName} onUpgrade={() => setSection("subscription")}/>
          </div>}
          {section === "security" && <div className="account-section">
            <span className="eyebrow">{t("account.eyebrow.security")}</span><h3>{t("account.title.password")}</h3>
            {account?.user.hasPassword ? <>
              <p className="account-muted">{t("account.password.desc")}</p>
              <label>{t("account.currentPassword")}<input type="password" value={passwordDraft.current} autoComplete="current-password" maxLength={200} title={t("account.currentPassword")} onChange={event => setPasswordDraft(current => ({ ...current, current: event.target.value }))}/></label>
              <label>{t("account.newPassword")}<input type="password" value={passwordDraft.next} autoComplete="new-password" minLength={8} maxLength={200} title={t("account.newPassword")} onChange={event => setPasswordDraft(current => ({ ...current, next: event.target.value }))}/></label>
              <label>{t("account.repeatPassword")}<input type="password" value={passwordDraft.repeat} autoComplete="new-password" minLength={8} maxLength={200} title={t("account.repeatPassword")} onChange={event => setPasswordDraft(current => ({ ...current, repeat: event.target.value }))}/></label>
              <div className="account-pref-actions">
                <button type="button" className="send-button account-save" disabled={savingPassword || !passwordDraft.current || passwordDraft.next.length < 8 || passwordDraft.repeat.length < 8} onClick={() => void savePassword()}>
                  {savingPassword ? t("account.changing") : t("account.changePassword")}
                </button>
              </div>
              <p className="account-muted account-legal-note">{t("account.forgotPassword")}</p>
            </> : <p className="account-muted">{t("account.noPassword")}</p>}
            <hr className="account-divider"/>
            <span className="eyebrow">{t("account.eyebrow.sessions")}</span><h3>{t("account.title.sessions")}</h3>
            <p className="account-muted">{t("account.sessions.desc")}</p>
            <div className="account-note"><ShieldCheck size={14}/> {t("account.sessions.note")}</div>
            <div className="account-pref-actions">
              <button type="button" className="ghost-button" disabled={signingOutEverywhere} onClick={() => void signOutEverywhere()}>
                <LogOut size={13}/> {signingOutEverywhere ? t("account.signingOutAll") : t("account.signOutAll")}
              </button>
            </div>
            <p className="account-muted account-legal-note">{t("account.signOutAllNote")}</p>
            <TwoFactorCard/>
          </div>}
          {section === "preferences" && <div className="account-section">
            <span className="eyebrow">{t("settings.preferences.eyebrow")}</span><h3>{t("settings.preferences.title")}</h3><p className="account-muted">{t("settings.preferences.desc")}</p>
            {/* Язык вынесен в строку предпочтения, как в GitHub: выбор виден сразу и не требует сохранения. */}
            <div className="pref-row">
              <span className="pref-label">{t("common.language")}</span>
              <span className="pref-value">
                <LocaleSwitch value={preferences.language} onChange={language => void changeLanguage(language)} disabled={savingLanguage}/>
                {savingLanguage && <span className="pref-note">{t("common.languageNote")}</span>}
              </span>
            </div>
            <label className="account-toggle"><span><strong>{t("settings.preferences.compact")}</strong><small>{t("settings.preferences.compactHint")}</small></span><span className="switch"><input type="checkbox" checked={preferences.compactMode} onChange={e => { const next = { ...preferences, compactMode: e.target.checked }; setPreferences(next); applyPreferences(next); }}/><span className="switch-track"><span className="switch-thumb"/></span></span></label>
            <NewsletterCard profile={profile} knownEmail={profileDraft.email || contactEmail} onProfile={applyProfile}/>
            <p className="account-muted account-legal-note">{t("settings.preferences.serviceNote")} <a href="/legal/marketing" target="_blank" rel="noopener noreferrer">{t("settings.preferences.serviceNoteLink")}</a>.</p>
            <div className="account-pref-actions">
              <button type="button" className="ghost-button" onClick={openCookieSettings}>{t("settings.preferences.cookies")}</button>
              <button className="send-button account-save" disabled={saving} onClick={() => void savePreferences()}>{saving ? t("settings.preferences.saving") : t("settings.preferences.save")}</button>
            </div>
          </div>}
          {section === "subscription" && (planDetailId && billing && selectedPlan
            ? <div className="account-section billing-section">
                <button type="button" className="ghost-button plan-detail-back" onClick={() => setPlanDetailId(null)}><ArrowLeft size={13}/> {t("account.allPlans")}</button>
                <div className="plan-detail-shell account-plan-detail">
                  <PlanDetail key={selectedPlan.id} plan={selectedPlan} billing={billing} active={selectedPlan.id === currentPlanId} onTopUp={() => setTopUpOpen(true)}/>
                </div>
              </div>
            : <div className="account-section billing-section">
            <span className="eyebrow">{t("account.eyebrow.billing")}</span><h3>{t("account.title.billing")}</h3>
            <p className="account-muted">{paymentNotice(billing)}</p>
            <div className="billing-cards">
              <article className="billing-card">
                <span className="billing-card-top"><CreditCard size={12}/> {t("account.plan")}</span>
                <strong>{subscription?.planName ?? activePlan?.name ?? "Старт"}</strong>
                <small>{paid ? t("account.planUntil", { date: dateLabel(subscription?.renewsAt ?? null) }) : t("account.planFree")}</small>
                {currentPlanId === "free" && <PlanIncludes features={startPlanIncludes(billing)} compact/>}
              </article>
              {AUTO_RENEW_UI && <article className="billing-card">
                <span className="billing-card-top"><Wallet size={12}/> {paid ? t("account.renew") : t("account.balance")}</span>
                <strong>{paid ? (subscription?.autoRenew ? t("account.renewEnabled") : t("account.renewDisabled")) : balanceLabel(billing?.balance)}</strong>
                <small>{paid
                  ? subscription?.autoRenew ? t("account.renewCharges", { amount: rubLabel(subscription.amountRub), date: dateLabel(subscription.renewsAt) }) : subscription?.recurringAvailable ? t("account.renewAnyTime") : t("account.renewAfterEnd")
                  : t("account.balanceNoTopUp")}</small>
              </article>}
              <article className="billing-card">
                <span className="billing-card-top"><Receipt size={12}/> {creditChart ? t("account.creditsToday") : t("account.runsToday")}</span>
                <strong>{billing ? (creditChart ? creditsLabel(todayCredits) : billing.usage.agentRuns) : "—"}</strong>
                <small>{billing ? (creditChart
                  ? t("account.runsMonth", { runs: billing.cost.runs, used: creditsLabel(billing.credits?.used ?? 0), limit: creditsLabel(billing.credits?.limit ?? 0) })
                  : t("account.runsDay", { used: billing.usage.agentRuns, limit: billing.limits.agentRunsPerDay ?? 10 })) : "—"}</small>
              </article>
            </div>

            {chosenPlan && !paymentsEnabled && <div className="plan-choice-note">
              <span>{t("account.chosenPlan")}</span>
              <strong>{chosenPlan.name} · {isInvoicePlan(chosenPlan.id) ? t("billing.price.byInvoice") : chosenPlan.priceLabel}</strong>
            </div>}
            {billing && <UsageOverview billing={billing} paid={paid} onTopUp={() => setTopUpOpen(true)} onRefreshStorage={() => void refreshStorageSize()} refreshingStorage={refreshingStorage}/>}
            <p className="account-muted">{t("account.freeNote")}</p>
            <div className="usage-meter-list"><div className="usage-meter-title"><strong>{t("account.last7")}</strong><small>{billing ? (creditChart ? t("account.credits7", { credits: creditsLabel(weekCredits) }) : t("account.runs7", { runs: weekRuns })) : "—"}</small></div>
              <div className="billing-bars">{historyDays.map(day => {
                const value = chartValue(day);
                const imageCredits = creditChart ? (day.imageCredits ?? 0) : 0;
                const videoCredits = creditChart ? (day.videoCredits ?? 0) : 0;
                // Остаток столбика — работа агента: картинки и видео только доли общей суммы.
                const agentCredits = creditChart ? Math.max(0, value - imageCredits - videoCredits) : 0;
                const segments: Array<{ kind: string; amount: number }> = creditChart
                  ? [{ kind: "credits", amount: agentCredits }, { kind: "images", amount: imageCredits }, { kind: "video", amount: videoCredits }]
                  : [{ kind: "runs", amount: value }];
                const detail = creditChart
                  ? t("account.barCredits", { value }) + (imageCredits ? t("account.barImages", { count: imageCredits }) : "") + (videoCredits ? t("account.barVideo", { count: videoCredits }) : "")
                  : t("account.barRuns", { value });
                return <div className="billing-bar" key={day.date} title={t("account.barTitle", { day: shortDayLabel(day.date), detail, runs: day.agentRuns })}>
                  <b className={"billing-bar-value" + (value === 0 ? " is-zero" : "")}>{value}</b>
                  <span className="billing-bar-track">
                    <span className="billing-bar-stack">
                      {segments.filter(segment => segment.amount > 0).map(segment =>
                        <span key={segment.kind} className={"billing-seg " + segment.kind} style={{ height: `${segment.amount / historyMax * 100}%` }}/>)}
                    </span>
                  </span>
                  <small>{shortDayLabel(day.date)}</small>
                </div>;
              })}</div>
              <div className="billing-legend">
                <span><i className={"billing-dot " + (creditChart ? "credits" : "runs")}/>{creditChart ? t("account.legend.agent") : t("account.legend.runs")}</span>
                {creditChart && weekImageCredits > 0 && <span><i className="billing-dot images"/>{t("account.legend.images", { count: weekImageCredits })}</span>}
                {creditChart && weekVideoCredits > 0 && <span><i className="billing-dot video"/>{t("account.legend.video", { count: weekVideoCredits })}</span>}
              </div>
            </div>

            <PaymentHistory payments={payments}/>

            <ReferralCard/>

            <div className="plan-grid">{billing?.plans.filter(plan => plan.id !== "free").map(plan => <div key={plan.id} className="plan-card-wrap">
              <button
                type="button"
                className={"plan-card plan-card-select plan-card-compact" + (plan.id === currentPlanId ? " selected" : "") + (planChoice === plan.id && plan.id !== currentPlanId ? " chosen" : "")}
                onClick={() => setPlanDetailId(plan.id)}
                aria-label={t("account.openPlanAria", { plan: plan.name })}
              >
                <div className="plan-card-head"><div><strong>{plan.name}</strong><small>{plan.description}</small></div><span className="plan-card-price">{isInvoicePlan(plan.id) ? <b>{t("billing.price.byInvoice")}</b> : <>{Boolean(plan.discountPercent)&&<s>{plan.basePriceLabel}</s>}<b>{plan.priceLabel}</b></>}</span></div>
                <ul>{plan.features.slice(0, 2).map(feature => <li key={feature}><Check size={12}/>{feature}</li>)}</ul>
                <span className="plan-card-open">{plan.id === currentPlanId ? t("account.currentPlan") : t("billing.card.open")} <ArrowRight size={12}/></span>
              </button>
              {plan.id === "enterprise" && <a className="plan-card-contact" href={`mailto:nestdev@mail.ru?subject=${encodeURIComponent(t("billing.plan.salesSubject", { plan: plan.name }))}`}>{t("billing.plan.salesContact")}</a>}
            </div>)}</div>
            <p className="billing-disclaimer">{t("account.paymentsNote")}</p>
          </div>)}
        </div>
      </div>
    </>}
    <CreditTopUpDialog open={topUpOpen} onClose={() => setTopUpOpen(false)} billing={billing} paid={paid}/>
    {(error || notice) && <div className={error ? "settings-error account-feedback" : "settings-status account-feedback"}>{error || notice}</div>}
  </section>;
}
