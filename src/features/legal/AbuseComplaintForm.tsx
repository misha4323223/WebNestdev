import { useEffect, useState, type FormEvent } from "react";
import { SELLER } from "../../lib/legal";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

/**
 * Форма жалобы на нарушения на странице `/legal/abuse` (секция `#complaint`).
 *
 * Форма живёт на сайте платформы и работает для любых адресов: поддоменов
 * `*.host.nestdev.ru`, своих доменов пользователей и чужих страниц. На страницах,
 * опубликованных на поддомене платформы, ссылка «Пожаловаться» ведёт сюда с адресом
 * страницы в `?url=`. На своём домене пользователя такая ссылка не показывается.
 *
 * Отправка идёт на `POST /api/abuse/complaints`; ответ с номером жалобы показывается здесь
 * же. Поля и тексты ошибок проверяет и сервер — форма не единственная дверь.
 */

const CATEGORY_OPTIONS: Array<{ value: string; key: MessageKey }> = [
  { value: "illegal-content", key: "legal.abuseForm.category.illegal" },
  { value: "fraud-phishing", key: "legal.abuseForm.category.fraud" },
  { value: "copyright", key: "legal.abuseForm.category.copyright" },
  { value: "trademark", key: "legal.abuseForm.category.trademark" },
  { value: "privacy", key: "legal.abuseForm.category.privacy" },
  { value: "malware", key: "legal.abuseForm.category.malware" },
  { value: "spam", key: "legal.abuseForm.category.spam" },
  { value: "other", key: "legal.abuseForm.category.other" },
];

type SubmitError = { ok?: boolean; error?: string; complaint?: { id?: string } };

export function AbuseComplaintForm() {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState("illegal-content");
  const [description, setDescription] = useState("");
  const [evidence, setEvidence] = useState("");
  const [name, setName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [goodFaith, setGoodFaith] = useState(false);
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sentId, setSentId] = useState("");

  // Адрес страницы приходит из ссылки «Пожаловаться» на поддомене (`?url=`) или из
  // параметра `?site=`. Читаем после монтирования: при серверном рендере `window` нет.
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("url")?.trim() ?? "";
      const fromSite = params.get("site")?.trim() ?? "";
      const initial = fromUrl || (fromSite ? "https://" + fromSite + "/" : "");
      if (initial) setUrl(initial.slice(0, 500));
    } catch {
      // Битый query не должен ломать страницу: поле просто останется пустым.
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (description.trim().length < 10) {
      setError(t("legal.abuseForm.errorDescription"));
      return;
    }
    if (!goodFaith || !consent) {
      setError(t("legal.abuseForm.errorConsent"));
      return;
    }
    setSending(true);
    try {
      const response = await fetch("/api/abuse/complaints", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          category,
          description: description.trim(),
          evidence: evidence.trim(),
          name: name.trim(),
          contactEmail: contactEmail.trim(),
          goodFaith,
          personalDataConsent: consent,
          website,
        }),
      });
      const payload = await response.json().catch(() => ({})) as SubmitError;
      if (!response.ok || !payload.ok) {
        setError(payload.error || t("legal.abuseForm.errorGeneric"));
        return;
      }
      setSentId(payload.complaint?.id ?? "");
    } catch {
      setError(t("legal.abuseForm.errorNetwork"));
    } finally {
      setSending(false);
    }
  }

  function resetForm() {
    setSentId("");
    setDescription("");
    setEvidence("");
    setError("");
  }

  return <section id="complaint" className="abuse-form" aria-labelledby="abuse-form-title">
    <div className="abuse-form-head">
      <span className="eyebrow">{t("legal.abuseForm.eyebrow")}</span>
      <h2 id="abuse-form-title">{t("legal.abuseForm.title")}</h2>
      <p>{t("legal.abuseForm.lead")}</p>
    </div>

    {sentId !== "" ? <div className="abuse-form-success" role="status">
      <strong>{t("legal.abuseForm.successTitle")}</strong>
      <p>{t("legal.abuseForm.successText", { id: sentId })}</p>
      <button type="button" className="ghost-button" onClick={resetForm}>{t("legal.abuseForm.successAgain")}</button>
    </div> : <form onSubmit={submit}>
      <div className="abuse-form-grid">
        <div className="abuse-form-field">
          <label htmlFor="abuse-url">{t("legal.abuseForm.url")}</label>
          <input
            id="abuse-url"
            name="url"
            type="text"
            inputMode="url"
            required
            maxLength={500}
            placeholder={t("legal.abuseForm.urlPlaceholder")}
            value={url}
            onChange={event => setUrl(event.target.value)}
          />
        </div>

        <div className="abuse-form-field">
          <label htmlFor="abuse-category">{t("legal.abuseForm.category")}</label>
          <select id="abuse-category" name="category" value={category} onChange={event => setCategory(event.target.value)}>
            {CATEGORY_OPTIONS.map(option => <option key={option.value} value={option.value}>{t(option.key)}</option>)}
          </select>
        </div>

        <div className="abuse-form-field">
          <label htmlFor="abuse-description">{t("legal.abuseForm.description")}</label>
          <textarea
            id="abuse-description"
            name="description"
            rows={5}
            required
            minLength={10}
            maxLength={4000}
            placeholder={t("legal.abuseForm.descriptionPlaceholder")}
            value={description}
            onChange={event => setDescription(event.target.value)}
          />
        </div>

        <div className="abuse-form-field">
          <label htmlFor="abuse-evidence">{t("legal.abuseForm.evidence")}</label>
          <textarea
            id="abuse-evidence"
            name="evidence"
            rows={2}
            maxLength={1000}
            placeholder={t("legal.abuseForm.evidencePlaceholder")}
            value={evidence}
            onChange={event => setEvidence(event.target.value)}
          />
        </div>

        <div className="abuse-form-row">
          <div className="abuse-form-field">
            <label htmlFor="abuse-name">{t("legal.abuseForm.name")}</label>
            <input id="abuse-name" name="name" type="text" maxLength={120} value={name} onChange={event => setName(event.target.value)} />
          </div>
          <div className="abuse-form-field">
            <label htmlFor="abuse-email">{t("legal.abuseForm.email")}</label>
            <input
              id="abuse-email"
              name="contactEmail"
              type="email"
              maxLength={200}
              value={contactEmail}
              onChange={event => setContactEmail(event.target.value)}
            />
            <p className="abuse-form-hint">{t("legal.abuseForm.emailHint")}</p>
          </div>
        </div>

        <div className="abuse-form-trap" aria-hidden="true">
          <label htmlFor="abuse-website">{t("legal.abuseForm.honeypot")}</label>
          <input
            id="abuse-website"
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={event => setWebsite(event.target.value)}
          />
        </div>

        <div className="abuse-form-checks">
          <label className="abuse-form-check">
            <input type="checkbox" checked={goodFaith} onChange={event => setGoodFaith(event.target.checked)} />
            <span>{t("legal.abuseForm.goodFaith")}</span>
          </label>
          <label className="abuse-form-check">
            <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
            <span>{t("legal.abuseForm.consent")}</span>
          </label>
          <p className="abuse-form-note">
            {t("legal.abuseForm.consentNote")}
            <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">{t("legal.abuseForm.privacyLink")}</a>.
          </p>
        </div>
      </div>

      {error && <p className="abuse-form-error" role="alert">{error}</p>}

      <div className="abuse-form-actions">
        <button type="submit" className="abuse-form-submit" disabled={sending}>
          {sending ? t("legal.abuseForm.sending") : t("legal.abuseForm.submit")}
        </button>
        <p className="abuse-form-fallback">
          {t("legal.abuseForm.fallbackPrefix")}
          <a href={"mailto:" + SELLER.email}>{SELLER.email}</a>
          {t("legal.abuseForm.fallbackSuffix")}
        </p>
      </div>
    </form>}
  </section>;
}
