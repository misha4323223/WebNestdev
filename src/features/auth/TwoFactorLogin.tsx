import { useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import { loginTwoFactor, loginTwoFactorEnable, loginTwoFactorSetup } from "../../lib/auth-api";
import { reachGoal } from "../../lib/analytics";
import { useI18n } from "../../lib/i18n/use-i18n";
import "../settings/two-factor.css";

/** Челлендж после верного пароля: либо код, либо обязательная настройка TOTP для «Интерпрайза». */
export type TwoFactorPendingState = { challenge: string; mode: "code" | "setup" };

/**
 * Общий экран второй ступени входа для страницы входа и модального окна лендинга.
 * Пока TOTP не подтверждён (или не включён на «Интерпрайзе»), сессии на сервере нет.
 * Резервные коды показываются один раз — после подтверждения кода и до перехода в кабинет.
 */
export function TwoFactorLogin({ pending, variant, onDone, onCancel }: {
  pending: TwoFactorPendingState;
  variant: "screen" | "modal";
  onDone: () => void;
  /** Назад ко входу; сообщение нужно показать, если челлендж истёк или код уже включён. */
  onCancel: (message?: string) => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const modal = variant === "modal";
  const formClass = modal ? "auth-modal-form twofa-login-form" : "auth-form twofa-login-form";
  const blockClass = modal ? "auth-modal-block twofa-login-form" : "auth-form twofa-login-form";
  const alertClass = modal ? "auth-modal-error" : "auth-error";
  const submitClass = modal ? "auth-modal-submit" : "send-button auth-submit";
  const backClass = modal ? "auth-modal-back" : "ghost-button";

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await loginTwoFactor(pending.challenge, code.trim());
      reachGoal("login");
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.code === "TOTP_CHALLENGE_EXPIRED" || e.code === "TOTP_NOT_ENABLED")) {
        onCancel(e.message);
        return;
      }
      setError(e instanceof Error ? e.message : t("auth.error.loginFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function beginSetup() {
    setError("");
    setBusy(true);
    try {
      setSetup(await loginTwoFactorSetup(pending.challenge));
      setCode("");
    } catch (e) {
      if (e instanceof ApiError && (e.code === "TOTP_CHALLENGE_EXPIRED" || e.code === "TOTP_ALREADY_ENABLED")) {
        onCancel(e.message);
        return;
      }
      setError(e instanceof Error ? e.message : t("auth.error.loginFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitEnable(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = await loginTwoFactorEnable(pending.challenge, code.trim());
      setRecoveryCodes(result.recoveryCodes);
      setSetup(null);
      setCode("");
    } catch (e) {
      if (e instanceof ApiError && (e.code === "TOTP_CHALLENGE_EXPIRED" || e.code === "TOTP_ALREADY_ENABLED")) {
        onCancel(e.message);
        return;
      }
      setError(e instanceof Error ? e.message : t("auth.2fa.invalid"));
    } finally {
      setBusy(false);
    }
  }

  function finishRecovery() {
    reachGoal("login");
    onDone();
  }

  function back() {
    onCancel();
  }

  if (pending.mode === "code") {
    return <form onSubmit={submitCode} className={formClass}>
      <div className="auth-2fa-title"><strong>{t("auth.2fa.title")}</strong><span>{t("auth.2fa.hint")}</span></div>
      <label><span>{t("auth.2fa.code")}</span><input value={code} onChange={event => setCode(event.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" maxLength={32} autoFocus required /></label>
      {error && <div className={alertClass}>{error}</div>}
      <button className={submitClass} disabled={busy || code.trim().length < 6}>
        {busy ? t("auth.2fa.submitting") : t("auth.2fa.submit")}
      </button>
      <div className={modal ? "twofa-back" : "auth-switch"}>
        <button type="button" className={backClass} onClick={back}>{t("auth.2fa.back")}</button>
      </div>
    </form>;
  }

  if (recoveryCodes.length > 0) {
    return <div className={blockClass}>
      <div className="twofa-recovery">
        <strong>{t("auth.2fa.recoveryTitle")}</strong>
        <p>{t("auth.2fa.recoveryHint")}</p>
        <div className="twofa-recovery-grid">{recoveryCodes.map(item => <code key={item}>{item}</code>)}</div>
      </div>
      <button type="button" className={submitClass} onClick={finishRecovery}>{t("auth.2fa.recoverySaved")}</button>
    </div>;
  }

  if (!setup) {
    return <div className={blockClass}>
      <div className="auth-2fa-title"><strong>{t("auth.2fa.setupTitle")}</strong><span>{t("auth.2fa.setupHint")}</span></div>
      {error && <div className={alertClass}>{error}</div>}
      <button type="button" className={submitClass} disabled={busy} onClick={() => void beginSetup()}>
        {busy ? t("auth.2fa.setupStarting") : t("auth.2fa.setupStart")}
      </button>
      <div className={modal ? "twofa-back" : "auth-switch"}>
        <button type="button" className={backClass} onClick={back}>{t("auth.2fa.back")}</button>
      </div>
    </div>;
  }

  return <form onSubmit={submitEnable} className={formClass}>
    <div className="auth-2fa-title"><strong>{t("auth.2fa.setupTitle")}</strong><span>{t("auth.2fa.setupScan")}</span></div>
    <label><span>{t("auth.2fa.setupSecret")}</span><input value={setup.secret} readOnly /></label>
    <label><span>{t("auth.2fa.setupLink")}</span><input value={setup.otpauthUri} readOnly /></label>
    <label><span>{t("auth.2fa.code")}</span><input value={code} onChange={event => setCode(event.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" maxLength={32} autoFocus required /></label>
    {error && <div className={alertClass}>{error}</div>}
    <button className={submitClass} disabled={busy || code.trim().length < 6}>
      {busy ? t("auth.2fa.setupEnabling") : t("auth.2fa.setupEnable")}
    </button>
    <div className={modal ? "twofa-back" : "auth-switch"}>
      <button type="button" className={backClass} onClick={back}>{t("auth.2fa.back")}</button>
    </div>
  </form>;
}
