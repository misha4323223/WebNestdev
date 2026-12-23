import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import {
  confirmPasswordReset,
  getVkAuthStatus,
  getYandexAuthStatus,
  login as loginByEmail,
  register as registerByEmail,
  requestPasswordReset,
  resendVerification,
  verifyEmail as confirmEmail,
  type LoginResult,
  type VkAuthStatus,
  type YandexAuthStatus,
} from "../../lib/auth-api";
import { TwoFactorLogin, type TwoFactorPendingState } from "../auth/TwoFactorLogin";
import { legalPath } from "../../lib/legal";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";
import "./auth-modal.css";

export type AuthModalNotice = { provider: "yandex" | "vk"; status: string };

export type AuthModalRequest = {
  mode: "login" | "register";
  promptReady?: boolean;
  notice?: AuthModalNotice;
  verifyToken?: string | null;
  resetToken?: string | null;
};

const NOTICE_STATUSES: readonly string[] = ["ok", "denied", "not_configured", "state_expired", "token_error", "profile_error", "error", "blocked", "two_factor_required"];

function noticeKey(provider: "yandex" | "vk", status: string): MessageKey {
  const safe = NOTICE_STATUSES.includes(status) ? status : "error";
  return `auth.notice.${provider}.${safe}` as MessageKey;
}

type View = "main" | "email" | "pending" | "forgot" | "forgotSent" | "verify" | "reset" | "twoFactor";

export function AuthModal({
  initialMode,
  promptReady = false,
  notice,
  verifyToken = null,
  resetToken = null,
  onClose,
  onAuthenticated,
}: {
  initialMode: "login" | "register";
  promptReady?: boolean;
  notice?: AuthModalNotice;
  verifyToken?: string | null;
  resetToken?: string | null;
  onClose: () => void;
  onAuthenticated: () => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [view, setView] = useState<View>(() => (verifyToken ? "verify" : resetToken ? "reset" : "main"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [yandex, setYandex] = useState<YandexAuthStatus | null>(null);
  const [vk, setVk] = useState<VkAuthStatus | null>(null);
  const [twoFactor, setTwoFactor] = useState<TwoFactorPendingState | null>(null);

  useEffect(() => {
    let alive = true;
    void getYandexAuthStatus().then(status => { if (alive) setYandex(status); }).catch(() => {});
    void getVkAuthStatus().then(status => { if (alive) setVk(status); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  function chooseMode(next: "login" | "register") {
    if (next === mode) return;
    setMode(next);
    setError("");
    setInfo("");
  }

  function goTo(next: View) {
    setError("");
    setInfo("");
    setView(next);
  }

  function signInWithYandex() {
    setError("");
    const path = yandex?.loginPath ?? "/api/auth/yandex/start";
    window.location.href = path + "?origin=" + encodeURIComponent(window.location.origin);
  }

  function signInWithVk() {
    setError("");
    const path = vk?.loginPath ?? "/api/auth/vk/start";
    window.location.href = path + "?origin=" + encodeURIComponent(window.location.origin);
  }

  function startTwoFactor(result: LoginResult): boolean {
    if ("twoFactorSetupRequired" in result && result.twoFactorSetupRequired) {
      setTwoFactor({ challenge: result.challenge, mode: "setup" });
      setPassword("");
      setError("");
      setInfo("");
      setView("twoFactor");
      return true;
    }
    if ("twoFactorRequired" in result && result.twoFactorRequired) {
      setTwoFactor({ challenge: result.challenge, mode: "code" });
      setPassword("");
      setError("");
      setInfo("");
      setView("twoFactor");
      return true;
    }
    return false;
  }

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      if (mode === "register") {
        const result = await registerByEmail(email.trim(), password);
        setPendingEmail(result.email);
        setPassword("");
        setView("pending");
        return;
      }
      const result = await loginByEmail(email.trim(), password);
      if (startTwoFactor(result)) return;
      onAuthenticated();
    } catch (e) {
      if (e instanceof ApiError && e.code === "EMAIL_NOT_VERIFIED") {
        setPendingEmail(email.trim());
        setInfo(t("auth.verify.notYet"));
        setPassword("");
        setView("pending");
        return;
      }
      if (e instanceof ApiError && e.code === "EMAIL_SEND_FAILED") {
        setPendingEmail(email.trim());
        setError(e.message);
        setPassword("");
        setView("pending");
        return;
      }
      setError(e instanceof Error ? e.message : mode === "register" ? t("auth.error.createFailed") : t("auth.error.loginFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function resendEmail() {
    if (!pendingEmail) return;
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const result = await resendVerification(pendingEmail);
      setInfo(result.retryAfter ? t("auth.resend.wait", { seconds: result.retryAfter }) : t("auth.resend.sent"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("auth.error.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitForgot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setPassword("");
      setView("forgotSent");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("auth.error.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verifyToken) return;
    setError("");
    setInfo("");
    setBusy(true);
    try {
      const result = await confirmEmail(verifyToken, password);
      if (startTwoFactor(result)) return;
      onAuthenticated();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "VERIFICATION_EXPIRED"
        ? t("auth.error.verifyExpired")
        : e instanceof Error ? e.message : t("auth.error.verifyFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetToken) return;
    setError("");
    if (password.length < 8) { setError(t("auth.error.passwordShort")); return; }
    if (password !== repeat) { setError(t("auth.error.passwordMismatch")); return; }
    setBusy(true);
    try {
      const result = await confirmPasswordReset(resetToken, password);
      if (startTwoFactor(result)) return;
      onAuthenticated();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "PASSWORD_RESET_EXPIRED"
        ? t("auth.error.resetExpired")
        : e instanceof Error ? e.message : t("auth.error.resetFailed"));
    } finally {
      setBusy(false);
    }
  }

  const showPromptNote = promptReady && mode === "register" && (view === "main" || view === "email" || view === "pending");
  const noticeText = notice ? t(noticeKey(notice.provider, notice.status)) : "";
  const yandexUnavailable = yandex?.configured === false;
  const vkUnavailable = vk?.configured === false;
  const title = view === "twoFactor"
    ? (twoFactor?.mode === "setup" ? t("auth.2fa.setupTitle") : t("auth.2fa.title"))
    : view === "verify"
    ? t("auth.title.verifyEmail")
    : view === "reset"
      ? t("auth.title.newPassword")
      : view === "pending"
        ? t("auth.title.checkEmail")
        : view === "forgot" || view === "forgotSent"
          ? t("auth.title.recovery")
          : mode === "register" ? t("auth.modal.titleRegister") : t("auth.modal.titleLogin");

  return <div
    className="auth-modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="landingAuthTitle"
    onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="auth-modal-card">
      <button type="button" className="auth-modal-close" aria-label={t("auth.modal.close")} onClick={onClose}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      {showPromptNote && <div className="auth-modal-note">
        <span className="auth-modal-check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
        <span>{t("auth.modal.promptReady")}</span>
      </div>}
      <img alt="NestDev" className="auth-modal-logo" src="/landing/nestdev-logo.webp"/>
      <h2 id="landingAuthTitle">{title}</h2>

      {view === "main" && <>
        <div className="auth-modal-actions">
          <button type="button" className="auth-modal-btn" onClick={signInWithYandex} disabled={yandexUnavailable}>
            <span className="auth-modal-yandex-mark" aria-hidden="true">Я</span>
            <span>{t("auth.modal.continueYandex")}</span>
          </button>
          <button type="button" className="auth-modal-btn" onClick={signInWithVk} disabled={vkUnavailable}>
            <span className="auth-modal-vk-mark" aria-hidden="true"><img src="/brand/logos/vk.svg" alt=""/></span>
            <span>{t("auth.modal.continueVk")}</span>
          </button>
          <button type="button" className="auth-modal-btn" onClick={() => goTo("email")}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/></svg>
            <span>{t("auth.modal.continueEmail")}</span>
          </button>
        </div>
        {yandexUnavailable && <p className="auth-modal-hint">{t("auth.oauth.yandexUnavailable")}</p>}
        {vkUnavailable && <p className="auth-modal-hint">{t("auth.oauth.vkUnavailable")}</p>}
        {noticeText && <div className="auth-modal-error">{noticeText}</div>}
        <p className="auth-modal-switch">
          {mode === "register" ? t("auth.modal.alreadyHave") : t("auth.modal.noAccount")}{" "}
          <button type="button" onClick={() => chooseMode(mode === "register" ? "login" : "register")}>
            {mode === "register" ? t("auth.modal.signIn") : t("auth.modal.signUp")}
          </button>
        </p>
      </>}

      {view === "twoFactor" && twoFactor && <TwoFactorLogin pending={twoFactor} variant="modal" onDone={onAuthenticated} onCancel={(message) => { setTwoFactor(null); goTo("email"); if (message) setError(message); }}/>}

      {view === "email" && <>
        <div className="auth-modal-tabs" role="group" aria-label={t("auth.mode.aria")}>
          <button type="button" className={mode === "login" ? "active" : ""} aria-pressed={mode === "login"} onClick={() => chooseMode("login")}>{t("auth.mode.login")}</button>
          <button type="button" className={mode === "register" ? "active" : ""} aria-pressed={mode === "register"} onClick={() => chooseMode("register")}>{t("auth.mode.register")}</button>
        </div>
        <form className="auth-modal-form" onSubmit={submitEmail}>
          {error && <div className="auth-modal-error">{error}</div>}
          <label><span>{t("auth.field.email")}</span><input type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" title={t("auth.field.emailTitle")} autoFocus required/></label>
          <label><span>{t("auth.field.password")}</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder={t("auth.field.passwordPlaceholder")} autoComplete={mode === "register" ? "new-password" : "current-password"} minLength={8} title={t("auth.field.passwordTitle")} required/></label>
          {mode === "register" && <p className="auth-modal-hint">{t("auth.form.registerHint")}</p>}
          {mode === "login" && <button type="button" className="auth-modal-link" onClick={() => goTo("forgot")}>{t("auth.forgot.link")} {t("auth.forgot.action")}</button>}
          <button className="auth-modal-submit" type="submit" disabled={busy || !email.trim() || password.length < 8}>
            {busy ? (mode === "register" ? t("auth.submit.creating") : t("auth.submit.loggingIn")) : mode === "register" ? t("auth.submit.register") : t("auth.submit.login")}
          </button>
          <button type="button" className="auth-modal-back" onClick={() => goTo("main")}>← {t("auth.modal.otherMethods")}</button>
        </form>
      </>}

      {view === "pending" && <div className="auth-modal-block">
        {info && <div className="auth-modal-info">{info}</div>}
        {error && <div className="auth-modal-error">{error}</div>}
        <p className="auth-modal-text">{t("auth.desc.pendingEmail.before")}<strong>{pendingEmail}</strong>{t("auth.desc.pendingEmail.after")}</p>
        <p className="auth-modal-hint">{t("auth.resend.hint")}</p>
        <button type="button" className="auth-modal-submit" disabled={busy} onClick={() => void resendEmail()}>
          {busy ? t("auth.resend.submitting") : t("auth.resend.submit")}
        </button>
        <button type="button" className="auth-modal-back" onClick={() => { setPendingEmail(null); goTo("email"); }}>{t("auth.link.otherEmail")} {t("auth.link.changeEmail")}</button>
      </div>}

      {view === "forgot" && <form className="auth-modal-form" onSubmit={submitForgot}>
        {error && <div className="auth-modal-error">{error}</div>}
        <p className="auth-modal-text">{t("auth.desc.forgot")}</p>
        <label><span>{t("auth.field.email")}</span><input type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" title={t("auth.field.emailTitle")} autoFocus required/></label>
        <p className="auth-modal-hint">{t("auth.forgot.hint")}</p>
        <button className="auth-modal-submit" type="submit" disabled={busy || !email.trim()}>
          {busy ? t("auth.forgot.submitting") : t("auth.forgot.submit")}
        </button>
        <button type="button" className="auth-modal-back" onClick={() => { setMode("login"); goTo("email"); }}>← {t("auth.link.back")}</button>
      </form>}

      {view === "forgotSent" && <div className="auth-modal-block">
        <p className="auth-modal-text">{t("auth.desc.resetSent.before")}<strong>{email.trim()}</strong>{t("auth.desc.resetSent.after")}</p>
        <button type="button" className="auth-modal-submit" onClick={() => { setMode("login"); goTo("email"); }}>{t("auth.link.back")}</button>
      </div>}

      {view === "verify" && <form className="auth-modal-form" onSubmit={submitVerify}>
        {error && <div className="auth-modal-error">{error}</div>}
        <p className="auth-modal-text">{t("auth.desc.verifyEmail")}</p>
        <label><span>{t("auth.field.password")}</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder={t("auth.field.passwordTitle")} autoComplete="current-password" title={t("auth.field.passwordTitle")} autoFocus required/></label>
        <p className="auth-modal-hint">{t("auth.verify.hint")}</p>
        <button className="auth-modal-submit" type="submit" disabled={busy || !password}>
          {busy ? t("auth.verify.submitting") : t("auth.verify.submit")}
        </button>
        <button type="button" className="auth-modal-back" onClick={() => { setPassword(""); goTo("main"); }}>{t("auth.link.wrong")} {t("auth.link.back")}</button>
      </form>}

      {view === "reset" && <form className="auth-modal-form" onSubmit={submitReset}>
        {error && <div className="auth-modal-error">{error}</div>}
        <p className="auth-modal-text">{t("auth.desc.newPassword")}</p>
        <label><span>{t("auth.field.newPassword")}</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder={t("auth.field.passwordPlaceholder")} autoComplete="new-password" minLength={8} title={t("auth.field.newPassword")} autoFocus required/></label>
        <label><span>{t("auth.field.repeatPassword")}</span><input type="password" value={repeat} onChange={event => setRepeat(event.target.value)} placeholder={t("auth.field.repeatPlaceholder")} autoComplete="new-password" minLength={8} title={t("auth.field.repeatTitle")} required/></label>
        <p className="auth-modal-hint">{t("auth.reset.hint")}</p>
        <button className="auth-modal-submit" type="submit" disabled={busy || password.length < 8 || repeat.length < 8}>
          {busy ? t("auth.reset.submitting") : t("auth.reset.submit")}
        </button>
        <button type="button" className="auth-modal-back" onClick={() => { setPassword(""); setRepeat(""); goTo("main"); }}>← {t("auth.link.back")}</button>
      </form>}

      <div className="auth-modal-divider"/>
      <p className="auth-modal-legal">{t("auth.modal.legal.before")}<a href={legalPath("privacy")} target="_blank" rel="noopener noreferrer">{t("auth.modal.legal.privacy")}</a>{t("auth.modal.legal.and")}<a href={legalPath("terms")} target="_blank" rel="noopener noreferrer">{t("auth.modal.legal.terms")}</a>{t("auth.modal.legal.after")}</p>
    </div>
  </div>;
}
