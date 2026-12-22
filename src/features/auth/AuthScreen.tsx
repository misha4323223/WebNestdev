import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import { confirmPasswordReset, getVkAuthStatus, getYandexAuthStatus, login as loginByEmail, loginTwoFactor, register as registerByEmail, requestPasswordReset, resendVerification, verifyEmail as confirmEmail, type VkAuthStatus, type YandexAuthStatus } from "../../lib/auth-api";
import { BrandWordmark } from "../../components/BrandWordmark";
import { openCookieSettings } from "../legal/CookieConsent";
import { legalPath } from "../../lib/legal";
import { reachGoal } from "../../lib/analytics";
import { useI18n } from "../../lib/i18n/use-i18n";
import { applyLanguage } from "../../lib/preferences";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import type { MessageKey } from "../../lib/i18n/messages";

/** Арт для правой половины десктопного входа. */
const AUTH_ART = "/brand/nestdev-login-right.webp";
/** Портретный арт для мобильного входа: лежит под стеклянной формой на весь экран. */
const AUTH_MOBILE_ART = "/brand/nestdev-login-mobile.webp";

/**
 * What an OAuth provider puts in `?yandex_login=…` / `?vk_login=…`. A successful return never
 * shows this screen (the session already exists), so every status here is a failure with a next
 * step: "не удалось" without a reason is exactly what makes an OAuth setup hard.
 *
 * В состоянии хранится код статуса, а не готовый текст: при смене языка подсказка переводится
 * вместе с остальным экраном.
 */
const NOTICE_STATUSES: readonly string[] = ["ok", "denied", "not_configured", "state_expired", "token_error", "profile_error", "error", "blocked"];

/**
 * Код из реферальной ссылки `?ref=…`. Он сохраняется в sessionStorage, потому что после
 * регистрации человек уходит на экран «проверьте почту», и параметр из адреса уже теряется.
 */
function referralCodeFromLink(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("ref") ?? "";
    if (fromUrl.trim()) {
      window.sessionStorage.setItem("nestdev.referral", fromUrl.trim());
      return fromUrl.trim();
    }
    return window.sessionStorage.getItem("nestdev.referral") ?? "";
  } catch {
    return "";
  }
}

function noticeKey(provider: "vk" | "yandex", status: string): MessageKey {
  const safe = NOTICE_STATUSES.includes(status) ? status : "error";
  return `auth.notice.${provider}.${safe}` as MessageKey;
}

export function AuthScreen({ onAuthenticated, initialMode = "login", onBack }: {
  onAuthenticated: () => void;
  /** Какую вкладку открыть сразу: лендинг ведёт на регистрацию, ссылка `?auth=login` — на вход. */
  initialMode?: "login" | "register";
  /** Возврат на лендинг; без обработчика ссылка не показывается. */
  onBack?: () => void;
}) {
  const { t, locale } = useI18n();
  const [emailMode, setEmailMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // Адрес, на который отправлено письмо. Пока он задан, форма заменена экраном ожидания.
  const [pendingEmail, setPendingEmail] = useState<string|null>(null);
  const [resendBusy, setResendBusy] = useState(false);
  const [resendNotice, setResendNotice] = useState("");
  const [verificationNotice, setVerificationNotice] = useState("");
  // Токен из письма. Он открывает форму, но аккаунт подтверждается только вместе с паролем.
  const [verificationToken, setVerificationToken] = useState<string|null>(null);
  const [verificationPassword, setVerificationPassword] = useState("");
  // Восстановление пароля: запрос письма и форма нового пароля по ссылке из него.
  const [forgotMode, setForgotMode] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string|null>(null);
  const [resetToken, setResetToken] = useState<string|null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetRepeat, setResetRepeat] = useState("");
  // Яндекс ID и VK ID — отдельные способы входа: их состояние и ошибки не должны
  // смешиваться с формой почты.
  const [yandex, setYandex] = useState<YandexAuthStatus | null>(null);
  const [yandexNotice, setYandexNotice] = useState("");
  const [vk, setVk] = useState<VkAuthStatus | null>(null);
  const [vkNotice, setVkNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // Вторая ступень входа: короткоживущий челлендж, если у аккаунта включён TOTP.
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<string | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState("");

  useEffect(() => {
    let alive = true;
    void getYandexAuthStatus().then(status => { if (alive) setYandex(status); }).catch(() => {});
    void getVkAuthStatus().then(status => { if (alive) setVk(status); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // Read the OAuth/email result in an effect: a state initializer runs twice under StrictMode.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const yandexStatus = params.get("yandex_login");
    const vkStatus = params.get("vk_login");
    const verifyToken = params.get("verify_email");
    const resetValue = params.get("reset_password");
    if (!yandexStatus && !vkStatus && !verifyToken && !resetValue) return;
    for (const name of ["yandex_login", "vk_login", "verify_email", "reset_password"]) params.delete(name);
    const query = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : ""));
    if (yandexStatus) setYandexNotice(yandexStatus);
    if (vkStatus) setVkNotice(vkStatus);
    if (verifyToken) { setVerificationToken(verifyToken); setPendingEmail(null); setResetToken(null); }
    if (resetValue) { setResetToken(resetValue); setPendingEmail(null); setVerificationToken(null); setForgotMode(false); setResetSentTo(null); }
  }, []);

  function signInWithYandex() {
    setError("");
    setYandexNotice("");
    setVkNotice("");
    const path = yandex?.loginPath ?? "/api/auth/yandex/start";
    window.location.href = path + "?origin=" + encodeURIComponent(window.location.origin);
  }

  function signInWithVk() {
    setError("");
    setYandexNotice("");
    setVkNotice("");
    const path = vk?.loginPath ?? "/api/auth/vk/start";
    window.location.href = path + "?origin=" + encodeURIComponent(window.location.origin);
  }

  async function submitEmail(event: FormEvent) {
    event.preventDefault();
    setError("");
    setResendNotice("");
    setVerificationNotice("");
    setBusy(true);
    try {
      if (emailMode === "register") {
        const result = await registerByEmail(email.trim(), password, referralCodeFromLink() || undefined);
        reachGoal("signup");
        // Сессии ещё нет: сервер выдаст её только после перехода по ссылке из письма.
        setPendingEmail(result.email);
        setPassword("");
        return;
      }
      const result = await loginByEmail(email.trim(), password);
      if ("twoFactorRequired" in result && result.twoFactorRequired) {
        setTwoFactorChallenge(result.challenge);
        setTwoFactorCode("");
        setPassword("");
        return;
      }
      reachGoal("login");
      onAuthenticated();
    } catch (e) {
      if (e instanceof ApiError && e.code === "EMAIL_NOT_VERIFIED") {
        setPendingEmail(email.trim());
        setVerificationNotice(t("auth.verify.notYet"));
        setError("");
        return;
      }
      if (e instanceof ApiError && e.code === "EMAIL_SEND_FAILED") {
        // Аккаунт уже создан; экран ожидания позволяет отправить письмо повторно.
        setPendingEmail(email.trim());
        setError(e.message);
        return;
      }
      setError(e instanceof Error ? e.message : emailMode === "register" ? t("auth.error.createFailed") : t("auth.error.loginFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitTwoFactor(event: FormEvent) {
    event.preventDefault();
    if (!twoFactorChallenge) return;
    setError("");
    setBusy(true);
    try {
      await loginTwoFactor(twoFactorChallenge, twoFactorCode.trim());
      reachGoal("login");
      onAuthenticated();
    } catch (e) {
      if (e instanceof ApiError && e.code === "TOTP_CHALLENGE_EXPIRED") {
        setTwoFactorChallenge(null);
        setTwoFactorCode("");
      }
      setError(e instanceof Error ? e.message : t("auth.error.loginFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitVerification(event: FormEvent) {
    event.preventDefault();
    if (!verificationToken) return;
    setError("");
    setVerificationNotice("");
    setBusy(true);
    try {
      await confirmEmail(verificationToken, verificationPassword);
      reachGoal("login");
      onAuthenticated();
    } catch (e) {
      if (e instanceof ApiError && e.code === "VERIFICATION_EXPIRED") {
        setVerificationNotice(t("auth.error.verifyExpired"));
      } else {
        setError(e instanceof Error ? e.message : t("auth.error.verifyFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  function cancelVerification() {
    setVerificationToken(null);
    setVerificationPassword("");
    setError("");
    setVerificationNotice("");
    setEmailMode("login");
  }

  /** «Забыли пароль?»: письмо уходит только на настоящий адрес, но ответ экрана всегда один. */
  async function submitForgot(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setResetSentTo(email.trim());
      setForgotMode(false);
      setPassword("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("auth.error.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  /** Новый пароль по ссылке. Сервер сам отзывает старые сессии и открывает эту. */
  async function submitReset(event: FormEvent) {
    event.preventDefault();
    if (!resetToken) return;
    setError("");
    if (resetPassword.length < 8) { setError(t("auth.error.passwordShort")); return; }
    if (resetPassword !== resetRepeat) { setError(t("auth.error.passwordMismatch")); return; }
    setBusy(true);
    try {
      await confirmPasswordReset(resetToken, resetPassword);
      reachGoal("login");
      onAuthenticated();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "PASSWORD_RESET_EXPIRED"
        ? t("auth.error.resetExpired")
        : e instanceof Error ? e.message : t("auth.error.resetFailed"));
    } finally {
      setBusy(false);
    }
  }

  function startForgot() {
    setForgotMode(true);
    setResetSentTo(null);
    setError("");
    setResendNotice("");
    setVerificationNotice("");
    setYandexNotice("");
    setVkNotice("");
  }

  function cancelReset() {
    setResetToken(null);
    setResetPassword("");
    setResetRepeat("");
    setForgotMode(false);
    setResetSentTo(null);
    setError("");
    setResendNotice("");
    setVerificationNotice("");
    setEmailMode("login");
  }

  async function resendEmail() {
    if (!pendingEmail) return;
    setResendBusy(true);
    setError("");
    setResendNotice("");
    try {
      const result = await resendVerification(pendingEmail);
      setResendNotice(result.retryAfter
        ? t("auth.resend.wait", { seconds: result.retryAfter })
        : t("auth.resend.sent"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("auth.error.sendFailed"));
    } finally {
      setResendBusy(false);
    }
  }

  function changeEmail() {
    setPendingEmail(null);
    setVerificationToken(null);
    setEmailMode("register");
    setPassword("");
    setError("");
    setResendNotice("");
    setVerificationNotice("");
  }

  /** Переключатель «Войти / Создать аккаунт»: смена вкладки не должна тащить старые ошибки. */
  function chooseEmailMode(next: "login" | "register") {
    if (next === emailMode) return;
    setEmailMode(next);
    setVerificationToken(null);
    setError("");
    setResendNotice("");
    setVerificationNotice("");
  }

  const yandexUnavailable = yandex?.configured === false;
  const vkUnavailable = vk?.configured === false;
  // Над заголовком нет технической подписи «АККАУНТ»: обычный вход и регистрация говорят сами
  // за себя, а служебные экраны (почта, подтверждение, восстановление) остаются подписанными.
  const headingLabel = resetToken ? t("auth.eyebrow.recovery") : verificationToken ? t("auth.eyebrow.verify") : resetSentTo || pendingEmail || forgotMode ? t("auth.eyebrow.email") : "";
  // Код статуса из адреса переводится при рендере: смена языка не оставляет старую подсказку.
  const yandexNoticeText = yandexNotice ? t(noticeKey("yandex", yandexNotice)) : "";
  const vkNoticeText = vkNotice ? t(noticeKey("vk", vkNotice)) : "";

  return <main className="auth-screen">
    <section className="auth-card">
      <div className="auth-card-inner">
        {onBack&&<button type="button" className="auth-back" onClick={onBack}>← {t("auth.back")}</button>}
        <div className="brand auth-brand"><BrandWordmark size="lg"/></div>
        <div className="auth-heading">
          {headingLabel && <span className="eyebrow">{headingLabel}</span>}
          <h1>{resetToken ? t("auth.title.newPassword") : verificationToken ? t("auth.title.verifyEmail") : resetSentTo || pendingEmail ? t("auth.title.checkEmail") : forgotMode ? t("auth.title.recovery") : emailMode === "register" ? t("auth.title.register") : t("auth.title.login")}</h1>
          {resetToken
            ? <p>{t("auth.desc.newPassword")}</p>
            : verificationToken
              ? <p>{t("auth.desc.verifyEmail")}</p>
              : resetSentTo
                ? <p>{t("auth.desc.resetSent.before")}<strong>{resetSentTo}</strong>{t("auth.desc.resetSent.after")}</p>
                : pendingEmail
                  ? <p>{t("auth.desc.pendingEmail.before")}<strong>{pendingEmail}</strong>{t("auth.desc.pendingEmail.after")}</p>
                  : forgotMode
                    ? <p>{t("auth.desc.forgot")}</p>
                    : null}
        </div>

        {resetToken ? (
          <form onSubmit={submitReset} className="auth-form">
            {error && <div className="auth-error">{error}</div>}
            <label><span>{t("auth.field.newPassword")}</span><input type="password" value={resetPassword} onChange={event => setResetPassword(event.target.value)} placeholder={t("auth.field.passwordPlaceholder")} autoComplete="new-password" minLength={8} title={t("auth.field.newPassword")} autoFocus required /></label>
            <label><span>{t("auth.field.repeatPassword")}</span><input type="password" value={resetRepeat} onChange={event => setResetRepeat(event.target.value)} placeholder={t("auth.field.repeatPlaceholder")} autoComplete="new-password" minLength={8} title={t("auth.field.repeatTitle")} required /></label>
            <div className="auth-hint">{t("auth.reset.hint")}</div>
            <button className="send-button auth-submit" disabled={busy || resetPassword.length < 8 || resetRepeat.length < 8}>
              {busy ? t("auth.reset.submitting") : t("auth.reset.submit")}
            </button>
            <div className="auth-switch">
              <span>{t("auth.link.wrong")}</span>
              <button type="button" className="ghost-button" onClick={cancelReset}>{t("auth.link.back")}</button>
            </div>
          </form>
        ) : verificationToken ? (
          <form onSubmit={submitVerification} className="auth-form">
            {verificationNotice && <div className="auth-error">{verificationNotice}</div>}
            {error && <div className="auth-error">{error}</div>}
            <label><span>{t("auth.field.password")}</span><input type="password" value={verificationPassword} onChange={event => setVerificationPassword(event.target.value)} placeholder={t("auth.field.passwordTitle")} autoComplete="current-password" title={t("auth.field.passwordTitle")} autoFocus required /></label>
            <div className="auth-hint">{t("auth.verify.hint")}</div>
            <button className="send-button auth-submit" disabled={busy || !verificationPassword}>
              {busy ? t("auth.verify.submitting") : t("auth.verify.submit")}
            </button>
            <div className="auth-switch">
              <span>{t("auth.link.wrong")}</span>
              <button type="button" className="ghost-button" onClick={cancelVerification}>{t("auth.link.back")}</button>
            </div>
          </form>
        ) : resetSentTo ? (
          <div className="auth-verification">
            <div className="auth-success">{t("auth.check.success")}</div>
            <div className="auth-hint">{t("auth.check.hint")}</div>
            <button type="button" className="send-button auth-submit" onClick={cancelReset}>{t("auth.link.back")}</button>
            <div className="auth-switch">
              <span>{t("auth.link.otherEmail")}</span>
              <button type="button" className="ghost-button" onClick={() => { setResetSentTo(null); startForgot(); }}>{t("auth.link.changeEmail")}</button>
            </div>
          </div>
        ) : pendingEmail ? (
          <div className="auth-verification">
            {verificationNotice && <div className="auth-error">{verificationNotice}</div>}
            {resendNotice && <div className="auth-success">{resendNotice}</div>}
            {error && <div className="auth-error">{error}</div>}
            <div className="auth-hint">{t("auth.resend.hint")}</div>
            <button type="button" className="send-button auth-submit" onClick={() => void resendEmail()} disabled={resendBusy}>
              {resendBusy ? t("auth.resend.submitting") : t("auth.resend.submit")}
            </button>
            <div className="auth-switch">
              <span>{t("auth.link.otherEmail")}</span>
              <button type="button" className="ghost-button" onClick={changeEmail}>{t("auth.link.changeEmail")}</button>
            </div>
          </div>
        ) : forgotMode ? (
          <form onSubmit={submitForgot} className="auth-form">
            {error && <div className="auth-error">{error}</div>}
            <label><span>{t("auth.field.email")}</span><input type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" title={t("auth.field.emailTitle")} autoFocus required /></label>
            <div className="auth-hint">{t("auth.forgot.hint")}</div>
            <button className="send-button auth-submit" disabled={busy || !email.trim()}>
              {busy ? t("auth.forgot.submitting") : t("auth.forgot.submit")}
            </button>
            <div className="auth-switch">
              <span>{t("auth.forgot.remember")}</span>
              <button type="button" className="ghost-button" onClick={cancelReset}>{t("auth.link.back")}</button>
            </div>
          </form>
        ) : (
          <>
            {verificationNotice && <div className="auth-error auth-verification-notice">{verificationNotice}</div>}
            <div className="auth-mode-toggle" role="group" aria-label={t("auth.mode.aria")}>
              <button type="button" className={emailMode === "login" ? "active" : ""} aria-pressed={emailMode === "login"} onClick={() => chooseEmailMode("login")}>{t("auth.mode.login")}</button>
              <button type="button" className={emailMode === "register" ? "active" : ""} aria-pressed={emailMode === "register"} onClick={() => chooseEmailMode("register")}>{t("auth.mode.register")}</button>
            </div>
            <div className="auth-oauth-buttons">
              <button type="button" className="auth-yandex" onClick={signInWithYandex} disabled={yandexUnavailable}>
                <span className="auth-yandex-mark" aria-hidden="true">Я</span>
                {t("auth.oauth.yandex")}
              </button>
              <button type="button" className="auth-vk" onClick={signInWithVk} disabled={vkUnavailable}>
                <span className="auth-vk-mark" aria-hidden="true"><img src="/brand/logos/vk.svg" alt=""/></span>
                {t("auth.oauth.vk")}
              </button>
            </div>
            {yandexUnavailable && <div className="auth-oauth-hint">{t("auth.oauth.yandexUnavailable")}</div>}
            {vkUnavailable && <div className="auth-oauth-hint">{t("auth.oauth.vkUnavailable")}</div>}
            {yandexNoticeText && <div className="auth-error auth-yandex-error">{yandexNoticeText}</div>}
            {vkNoticeText && <div className="auth-error auth-oauth-error">{vkNoticeText}</div>}
            <div className="auth-divider">{t("auth.oauth.divider")}</div>

            {twoFactorChallenge ? <form onSubmit={submitTwoFactor} className="auth-form">
              <div className="auth-2fa-title"><strong>{t("auth.2fa.title")}</strong><span>{t("auth.2fa.hint")}</span></div>
              <label><span>{t("auth.2fa.code")}</span><input value={twoFactorCode} onChange={event => setTwoFactorCode(event.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" maxLength={32} autoFocus required /></label>
              {error && <div className="auth-error">{error}</div>}
              <button className="send-button auth-submit" disabled={busy || twoFactorCode.trim().length < 6}>
                {busy ? t("auth.2fa.submitting") : t("auth.2fa.submit")}
              </button>
              <div className="auth-switch">
                <button type="button" className="ghost-button" onClick={() => { setTwoFactorChallenge(null); setTwoFactorCode(""); setError(""); }}>{t("auth.2fa.back")}</button>
              </div>
            </form> : <form onSubmit={submitEmail} className="auth-form">
              <label><span>{t("auth.field.email")}</span><input type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" title={t("auth.field.emailTitle")} required /></label>
              <label><span>{t("auth.field.password")}</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder={t("auth.field.passwordPlaceholder")} autoComplete={emailMode === "register" ? "new-password" : "current-password"} minLength={8} title={t("auth.field.passwordTitle")} required /></label>
              {emailMode === "register" && <div className="auth-hint">{t("auth.form.registerHint")}</div>}
              {error && <div className="auth-error">{error}</div>}
              <button className="send-button auth-submit" disabled={busy || !email.trim() || password.length < 8}>
                {busy ? (emailMode === "register" ? t("auth.submit.creating") : t("auth.submit.loggingIn")) : emailMode === "register" ? t("auth.submit.register") : t("auth.submit.login")}
              </button>
              {emailMode === "login" && <div className="auth-switch">
                <span>{t("auth.forgot.link")}</span>
                <button type="button" className="ghost-button" onClick={startForgot}>{t("auth.forgot.action")}</button>
              </div>}
            </form>}
          </>
        )}

        {/* Подвал входа: то, что человек вправе прочитать до регистрации. Ссылки открываются в
            новой вкладке, чтобы введённые данные не потерялись. */}
        <div className="auth-legal">
          <a href="/blog" target="_blank" rel="noopener noreferrer">{t("auth.legal.about")}</a>
          <a href={legalPath("offer")} target="_blank" rel="noopener noreferrer">{t("auth.legal.offer")}</a>
          <a href={legalPath("terms")} target="_blank" rel="noopener noreferrer">{t("auth.legal.terms")}</a>
          <a href={legalPath("privacy")} target="_blank" rel="noopener noreferrer">{t("auth.legal.privacy")}</a>
          <button type="button" className="ghost-button" onClick={openCookieSettings}>{t("auth.legal.cookies")}</button>
          {/* Язык выбирается до входа: гость, который не читает по-русски, должен понять форму. */}
          <LocaleSwitch value={locale} onChange={applyLanguage} />
        </div>
      </div>
    </section>
    <aside className="auth-visual" aria-hidden="true">
      <picture>
        <source media="(max-width: 900px)" srcSet={AUTH_MOBILE_ART}/>
        <img src={AUTH_ART} alt="" loading="eager" decoding="async"/>
      </picture>
    </aside>
  </main>;
}
