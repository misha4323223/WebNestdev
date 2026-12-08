import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Bug, Check, ImagePlus, Lightbulb, RefreshCw, Send, X } from "lucide-react";
import { apiJson } from "../../lib/api";
import { realAccountEmail } from "../../lib/account-contact";
import { sendSupportTicket, type SupportCategory } from "../../lib/support-api";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";
import { bytesLabel } from "../../lib/billing-api";

/**
 * Знак поддержки — спасательный круг, а не ещё одна служебная иконка: у него мятная обводка,
 * косые перекладины и точка-искра. Рисуется здесь, потому что lucide даёт симметричный круг,
 * который в узкой колонке не отличить от «помощи».
 */
export function SupportIcon({ size = 15 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true" focusable="false">
    <circle cx="8" cy="8" r="5.9"/>
    <circle cx="8" cy="8" r="2.1"/>
    <path d="M3.6 3.6 5.9 5.9M12.4 3.6 10.1 5.9M3.6 12.4l2.3-2.3M12.4 12.4l-2.3-2.3"/>
    <circle cx="12.9" cy="3.1" r="0.9" fill="currentColor" stroke="none"/>
  </svg>;
}

const severityLevels: { upTo: number; label: MessageKey; tone: string }[] = [
  { upTo: 2, label: "support.severity.trivial", tone: "low" },
  { upTo: 4, label: "support.severity.notUrgent", tone: "low" },
  { upTo: 6, label: "support.severity.noticeable", tone: "mid" },
  { upTo: 8, label: "support.severity.serious", tone: "high" },
  { upTo: 10, label: "support.severity.critical", tone: "high" },
];

function severityInfo(value: number) {
  return severityLevels.find(level => value <= level.upTo) ?? severityLevels[severityLevels.length - 1];
}

/** Проверка та же, что на сервере: без домена адрес не годится для ответа. */
function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

/**
 * Скриншот уменьшается и пережимается в браузере: полноразмерный снимок 4K весит больше лимита
 * запроса, а для разбора хватает 1600 px по ширине. Белая подложка нужна JPEG-у, иначе прозрачные
 * места становятся чёрными.
 */
async function fileToScreenshot(file: File, copy: {
  notImage: string; tooBig: string; noCanvas: string; noRead: string; tooBigAfter: string; fallbackName: string;
}) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(copy.notImage);
  if (file.size > 12 * 1024 * 1024) throw new Error(copy.tooBig);
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, 1600 / Math.max(1, bitmap.width));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(copy.noCanvas);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
  const bytes = Math.round((dataUrl.split(",")[1]?.length ?? 0) * 0.75);
  if (!bytes) throw new Error(copy.noRead);
  if (bytes > 4 * 1024 * 1024) throw new Error(copy.tooBigAfter);
  return { dataUrl, name: file.name.replace(/\.(png|jpe?g|webp)$/i, "") || copy.fallbackName, bytes };
}

export function SupportDialog({ open, onClose, projectId }: { open: boolean; onClose: () => void; projectId?: string }) {
  const { t } = useI18n();
  const [category, setCategory] = useState<SupportCategory>("bug");
  const [severity, setSeverity] = useState(3);
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState("");
  const [context, setContext] = useState("");
  const [screenshot, setScreenshot] = useState<{ dataUrl: string; name: string; bytes: number } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  // Почта для ответа: сначала подставляется известная, но поле можно исправить — ответ уйдёт
  // ровно на тот адрес, который человек оставит здесь.
  const [replyEmail, setReplyEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  // Чем закончилась доставка письма: обещать «ответим на почту», когда почта не настроена, нельзя.
  const [delivery, setDelivery] = useState<{ notified: boolean; configured: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setSent(false);
    setError("");
    let alive = true;
    // Адрес берётся с сервера, а не из localStorage: профиль мог быть изменён на другом устройстве.
    // Служебный логин телефонного входа не подставляется — отвечать на него нельзя.
    void apiJson<{ email: string; loginEmail: string }>("/api/account/contact")
      .then(data => {
        if (!alive) return;
        const known = data.email?.trim() || realAccountEmail(data.loginEmail);
        setReplyEmail(current => current.trim() ? current : known);
      })
      .catch(() => { /* без сессии и при сбое поле остаётся пустым — человек введёт адрес сам */ });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeRef.current(); };
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!open) return null;

  const level = severityInfo(severity);
  const levelLabel = t(level.label);
  const fill = ((severity - 1) / 9) * 100;

  function close() {
    if (sending) return;
    // После отправленного обращения форма начинается с чистого листа; закрытый черновик
    // сохраняется, чтобы случайное закрытие не стирало уже написанное.
    if (sent) {
      setCategory("bug");
      setSeverity(3);
      setDescription("");
      setSteps("");
      setContext("");
      setScreenshot(null);
      setError("");
      setDelivery(null);
      setReplyEmail("");
      setSentTo("");
    }
    closeRef.current();
  }

  async function acceptFile(file: File | null | undefined) {
    if (!file) return;
    setError("");
    try {
      setScreenshot(await fileToScreenshot(file, {
        notImage: t("support.errNotImage"),
        tooBig: t("support.errImageTooBig"),
        noCanvas: t("support.errNoCanvas"),
        noRead: t("support.errNoRead"),
        tooBigAfter: t("support.errAfterCompress"),
        fallbackName: t("support.screenshotName"),
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("support.errAttach"));
    }
  }

  async function submit() {
    const text = description.trim();
    const contactEmail = replyEmail.trim();
    if (!validEmail(contactEmail)) { setError(t("support.errEmail")); return; }
    if (text.length < 10) { setError(t("support.errShort")); return; }
    if (category === "bug" && steps.trim().length < 10) { setError(t("support.errSteps")); return; }
    if (!screenshot) { setError(t("support.errScreenshot")); return; }
    setSending(true);
    setError("");
    try {
      const storedProject = projectId || (() => { try { return localStorage.getItem("webnestdev.projectId") ?? undefined; } catch { return undefined; } })();
      const result = await sendSupportTicket({
        category,
        severity,
        description: text,
        steps: steps.trim() || undefined,
        context: context.trim() || undefined,
        page: window.location.href.slice(0, 480),
        projectId: storedProject,
        contactEmail,
        screenshot: screenshot.dataUrl,
      });
      setDelivery({ notified: Boolean(result.notified), configured: Boolean(result.mailConfigured) });
      setSentTo(contactEmail);
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("support.errSend"));
    } finally {
      setSending(false);
    }
  }

  // Диалог монтируется в body: кнопка живёт в колонке (а на телефоне — в выезжающей шторке),
  // и внутри её контекста наложения окно оказывалось под плашкой cookie. Портал ставит его
  // на верхний уровень страницы независимо от того, откуда его открыли.
  return createPortal(<div className="modal-backdrop support-backdrop" role="presentation" onMouseDown={close}>
    <section className="modal support-modal" role="dialog" aria-modal="true" aria-labelledby="support-title"
      onMouseDown={event => event.stopPropagation()}
      onPaste={event => {
        const item = Array.from(event.clipboardData.items).find(entry => entry.type.startsWith("image/"));
        if (!item) return;
        event.preventDefault();
        void acceptFile(item.getAsFile());
      }}>
      <header className="modal-head">
        <div>
          <span className="eyebrow">{t("support.eyebrow")}</span>
          <h2 id="support-title">{sent ? t("support.title.sent") : category === "bug" ? t("support.title.bug") : t("support.title.idea")}</h2>
        </div>
        <button type="button" className="icon-button" onClick={close} aria-label={t("support.close")} title={t("support.close")}><X size={16}/></button>
      </header>

      {sent
        ? <div className="modal-body support-success">
            <span className="support-success-icon"><Check size={20}/></span>
            <strong>{t("support.success.title")}</strong>
            <p>{delivery?.notified
              ? t("support.success.notified", { email: sentTo })
              : delivery?.configured
                ? t("support.success.mailFailed")
                : t("support.success.noMail")}</p>
            <button type="button" className="send-button" onClick={close}><Check size={13}/> {t("support.done")}</button>
          </div>
        : <div className="modal-body support-body">
            <p className="modal-lead">{t("support.lead")}</p>

            <div className="support-cats" role="group" aria-label={t("support.catsAria")}>
              <button type="button" className={"support-cat" + (category === "bug" ? " active" : "")} aria-pressed={category === "bug"} onClick={() => setCategory("bug")}>
                <span className="support-cat-icon"><Bug size={15}/></span>
                <span><strong>{t("support.cat.bug")}</strong><small>{t("support.cat.bugNote")}</small></span>
              </button>
              <button type="button" className={"support-cat" + (category === "idea" ? " active" : "")} aria-pressed={category === "idea"} onClick={() => setCategory("idea")}>
                <span className="support-cat-icon"><Lightbulb size={15}/></span>
                <span><strong>{t("support.cat.idea")}</strong><small>{t("support.cat.ideaNote")}</small></span>
              </button>
            </div>

            <div className={"support-severity " + level.tone}>
              <div className="support-severity-head"><span>{t("support.severity")}</span><strong>{t("support.severityValue", { value: severity, label: levelLabel })}</strong></div>
              <input type="range" min={1} max={10} step={1} value={severity} aria-label={t("support.severityAria")}
                style={{ "--fill": fill + "%" } as CSSProperties}
                onChange={event => setSeverity(Number(event.target.value))}/>
              <div className="support-severity-scale"><span>{t("support.severityLow")}</span><span>{t("support.severityHigh")}</span></div>
            </div>

            <div className="support-fields">
              <label className="support-field">
                <span>{t("support.email")}</span>
                <input type="email" value={replyEmail} maxLength={200} inputMode="email" autoComplete="email"
                  onChange={event => { setReplyEmail(event.target.value); setError(""); }}
                  placeholder="you@example.com" />
                <small>{t("support.emailNote")}</small>
              </label>

              <label className="support-field">
                <span>{category === "bug" ? t("support.steps.bug") : t("support.steps.idea")}</span>
                <textarea value={steps} maxLength={4000} rows={3} onChange={event => setSteps(event.target.value)}
                  placeholder={category === "bug" ? t("support.stepsPlaceholder.bug") : t("support.stepsPlaceholder.idea")} />
                <small>{category === "bug" ? t("support.stepsNote.bug") : t("support.stepsNote.idea")}</small>
              </label>

              <label className="support-field">
                <span>{t("support.context")} <i>{t("support.optional")}</i></span>
                <textarea value={context} maxLength={4000} rows={2} onChange={event => setContext(event.target.value)}
                  placeholder={t("support.contextPlaceholder")} />
              </label>
            </div>

            {error && <div className="settings-error support-error" role="alert">{error}</div>}

            {/* Нижний блок устроен как поле ввода агента: описание, вложения и отправка в одной рамке. */}
            <div className={"support-compose" + (dragActive ? " dragging" : "")}
              onDragOver={event => { if (!event.dataTransfer?.types.includes("Files")) return; event.preventDefault(); setDragActive(true); }}
              onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false); }}
              onDrop={event => { event.preventDefault(); setDragActive(false); void acceptFile(event.dataTransfer.files?.[0]); }}>
              {screenshot && <div className="support-shot">
                <img src={screenshot.dataUrl} alt={t("support.shotAlt")}/>
                <div className="support-shot-copy"><strong>{screenshot.name}</strong><small>{bytesLabel(screenshot.bytes)}</small></div>
                <button type="button" className="icon-button" onClick={() => setScreenshot(null)} title={t("support.removeShot")} aria-label={t("support.removeShot")}><X size={12}/></button>
              </div>}
              <textarea value={description} maxLength={4000} rows={3} onChange={event => setDescription(event.target.value)}
                placeholder={category === "bug" ? t("support.descPlaceholder.bug") : t("support.descPlaceholder.idea")}/>
              <div className="support-compose-foot">
                <button type="button" className="icon-button support-attach" onClick={() => fileRef.current?.click()} title={t("support.attach")} aria-label={t("support.attach")}><ImagePlus size={15}/></button>
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => { void acceptFile(event.target.files?.[0]); event.target.value = ""; }}/>
                <span className="support-compose-hint">{screenshot ? t("support.hint.attached") : dragActive ? t("support.hint.drop") : t("support.hint.required")}</span>
                <button type="button" className="send-button support-send" disabled={sending} onClick={() => void submit()} title={t("support.send")} aria-label={t("support.send")}>
                  {sending ? <RefreshCw size={14} className="spin"/> : <Send size={14}/>}
                </button>
              </div>
            </div>
          </div>}
    </section>
  </div>, document.body);
}

/**
 * Кнопка-вход в поддержку. Живёт в колонке рабочей области и на главной, поэтому сама держит
 * диалог: обе поверхности получают одно и то же поведение без общего провайдера.
 */
export function SupportButton({ variant = "sidebar", projectId }: { variant?: "sidebar" | "rail" | "composer"; projectId?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={"support-entry support-entry-" + variant} onClick={() => setOpen(true)} aria-haspopup="dialog"
      title={variant === "rail" ? undefined : t("support.entry.title")} aria-label={t("support.entry.label")}>
      <span className="support-entry-icon"><SupportIcon size={variant === "composer" ? 15 : 14}/></span>
      {variant !== "composer" && <span className="support-entry-text">{t("support.entry.label")}</span>}
    </button>
    <SupportDialog open={open} onClose={() => setOpen(false)} projectId={projectId}/>
  </>;
}
