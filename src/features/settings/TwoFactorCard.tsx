import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, ShieldCheck } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  disableTwoFactor,
  enableTwoFactor,
  getTwoFactorStatus,
  setupTwoFactor,
  type TwoFactorStatus,
} from "../../lib/two-factor-api";

/**
 * Блок второго фактора в настройках безопасности. Ключ и коды восстановления
 * показываются один раз; после закрытия остаются только статус и число кодов.
 */
export function TwoFactorCard() {
  const { t } = useI18n();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState("");

  async function reload() {
    setLoading(true);
    setError("");
    try {
      setStatus(await getTwoFactorStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: status is loaded once on mount
  useEffect(() => { void reload(); }, []);

  async function beginSetup() {
    setBusy(true); setError(""); setNotice("");
    try {
      setSetup(await setupTwoFactor());
      setCode("");
      setRecoveryCodes([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function submitEnable(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await enableTwoFactor(code.trim());
      setRecoveryCodes(result.recoveryCodes);
      setSetup(null);
      setCode("");
      setNotice(t("account.twofa.done"));
      setStatus({ enabled: true, pending: false, recoveryCodesLeft: result.recoveryCodes.length });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("account.twofa.invalid"));
    } finally { setBusy(false); }
  }

  async function submitDisable(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      await disableTwoFactor(code.trim());
      setCode("");
      setRecoveryCodes([]);
      setNotice(t("account.twofa.disabled"));
      setStatus({ enabled: false, pending: false, recoveryCodesLeft: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("account.twofa.invalid"));
    } finally { setBusy(false); }
  }

  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(current => current === key ? "" : current), 1600);
    } catch {}
  }

  return <div className="account-section twofa-card">
    <span className="eyebrow">{t("account.twofa.eyebrow")}</span>
    <h3><KeyRound size={15}/> {t("account.twofa.title")}</h3>
    <p className="account-muted">{t("account.twofa.desc")}</p>
    {loading ? <div className="account-muted">{t("settings.loading")}</div> : status && <>
      <div className="account-note">
        <ShieldCheck size={14}/>
        {status.enabled ? t("account.twofa.statusOn", { count: status.recoveryCodesLeft }) : t("account.twofa.statusOff")}
      </div>
      {status.required && <p className="account-muted">{t("account.twofa.required")}</p>}

      {recoveryCodes.length > 0 && <div className="twofa-recovery">
        <strong>{t("account.twofa.recoveryTitle")}</strong>
        <p className="account-muted">{t("account.twofa.recoveryHint")}</p>
        <div className="twofa-recovery-grid">{recoveryCodes.map(item => <code key={item}>{item}</code>)}</div>
        <div className="account-pref-actions">
          <button type="button" className="ghost-button" onClick={() => void copy(recoveryCodes.join("\n"), "all")}>
            {copied === "all" ? <Check size={13}/> : <Copy size={13}/>} {t("account.twofa.copy")}
          </button>
          <button type="button" className="ghost-button" onClick={() => { setRecoveryCodes([]); setNotice(""); }}>{t("account.twofa.savedCodes")}</button>
        </div>
      </div>}

      {!status.enabled && !setup && <div className="account-pref-actions">
        <button type="button" className="send-button account-save" disabled={busy} onClick={() => void beginSetup()}>{t("account.twofa.setup")}</button>
      </div>}

      {setup && <form className="twofa-form" onSubmit={submitEnable}>
        <p className="account-muted">{t("account.twofa.scanHint")}</p>
        <label>{t("account.twofa.secret")}
          <span className="twofa-secret-row">
            <input value={setup.secret} readOnly aria-label={t("account.twofa.secret")}/>
            <button type="button" className="ghost-button" onClick={() => void copy(setup.secret, "secret")}>
              {copied === "secret" ? <Check size={13}/> : <Copy size={13}/>}
            </button>
          </span>
        </label>
        <label>{t("account.twofa.link")}<input value={setup.otpauthUri} readOnly/></label>
        <label>{t("account.twofa.code")}<input value={code} onChange={event => setCode(event.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" maxLength={32} required/></label>
        <div className="account-pref-actions">
          <button type="submit" className="send-button account-save" disabled={busy || code.trim().length < 6}>{t("account.twofa.enable")}</button>
          <button type="button" className="ghost-button" disabled={busy} onClick={() => { setSetup(null); setCode(""); setError(""); }}>{t("account.twofa.cancel")}</button>
        </div>
      </form>}

      {status.enabled && !status.required && <form className="twofa-form" onSubmit={submitDisable}>
        <label>{t("account.twofa.code")}<input value={code} onChange={event => setCode(event.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" maxLength={32} required/></label>
        <div className="account-pref-actions">
          <button type="submit" className="ghost-button" disabled={busy || code.trim().length < 6}>{t("account.twofa.disable")}</button>
        </div>
      </form>}
    </>}
    {notice && <p className="account-subscribe-note account-subscribe-done">{notice}</p>}
    {error && <div className="account-subscribe-error" role="alert">{error}</div>}
  </div>;
}
