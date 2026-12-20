import { ArrowLeft, Eye, Loader2, Pencil, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createCanvasTask } from "../../lib/canvas-api";
import type { CanvasSelection } from "../../lib/canvas-types";
import { getPreviewStatus, getProject, requestPreviewTicket, startPreview, touchPreview } from "../../lib/project-api";
import type { PreviewState } from "../../lib/types";
import { useI18n } from "../../lib/i18n/use-i18n";
import { crossOriginAddress, originOfAddress, previewAddress } from "../preview/preview-urls";
import { CanvasDraftPanel } from "./CanvasDraftPanel";
import { useCanvasSelection } from "./useCanvasSelection";
import "./canvas.css";

/**
 * Отдельная вкладка канваса. Открывается на домене панели (нужна сессия) по адресу
 * `/canvas/<projectId>`; предпросмотр внутри — по временному билету, а в разработке по пути
 * панели. Обычные клики работают сразу: режим «Редактировать» включается кнопкой, а
 * «Просмотр» или Esc возвращают страницу к обычному поведению.
 */
export function CanvasEditorPage({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [projectName, setProjectName] = useState("");
  const [preview, setPreview] = useState<PreviewState>({ running: false });
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [publicLink, setPublicLink] = useState("");
  const [linkPending, setLinkPending] = useState(false);
  const [frameToken, setFrameToken] = useState(0);
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<CanvasSelection | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sent, setSent] = useState(false);
  const [frameEl, setFrameEl] = useState<HTMLIFrameElement | null>(null);
  const frameRef = useCallback((node: HTMLIFrameElement | null) => setFrameEl(node), []);

  useEffect(() => {
    let live = true;
    void getProject(projectId)
      .then(project => { if (live) setProjectName(project.name); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [projectId]);

  const refreshStatus = useCallback(async (reload: boolean) => {
    try {
      const next = await getPreviewStatus(projectId);
      setPreview(next);
      setError("");
      if (reload && next.running && !next.ownerUnavailable) setFrameToken(value => value + 1);
      if (next.running && next.ready !== false) setStarting(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("preview.statusFailed"));
    } finally {
      setStatusLoaded(true);
    }
  }, [projectId, t]);

  // Первое чтение статуса и повтор при возврате во вкладку: без перезагрузки кадра, чтобы
  // выделение не пропадало от простого переключения окон.
  useEffect(() => { void refreshStatus(false); }, [refreshStatus]);
  useEffect(() => {
    const onFocus = () => { void refreshStatus(false); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshStatus]);

  const startingNow = starting || Boolean(preview.starting);
  useEffect(() => {
    if (!startingNow) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void getPreviewStatus(projectId)
        .then(next => {
          if (cancelled) return;
          setPreview(next);
          if (next.running && !next.ownerUnavailable && next.ready !== false) {
            setStarting(false);
            setFrameToken(value => value + 1);
          } else if (!next.running && !next.starting) {
            setStarting(false);
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [projectId, startingNow]);

  // Билет на публичный адрес — это и есть временный ключ предпросмотра внутри вкладки.
  useEffect(() => {
    if (!preview.running || !preview.publicUrl) {
      setPublicLink("");
      setLinkPending(false);
      return;
    }
    let cancelled = false;
    setLinkPending(true);
    requestPreviewTicket(projectId)
      .then(result => { if (!cancelled) setPublicLink(result.url); })
      .catch(() => { if (!cancelled) setPublicLink(""); })
      .finally(() => { if (!cancelled) setLinkPending(false); });
    return () => { cancelled = true; };
  }, [projectId, preview.running, preview.publicUrl]);

  // Вкладка открыта — предпросмотр считается используемым; закрыли или скрыли — heartbeat молчит,
  // и превью останавливается по существующему таймеру простоя.
  useEffect(() => {
    if (!preview.running) return;
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      void touchPreview(projectId).catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, 60000);
    return () => window.clearInterval(timer);
  }, [projectId, preview.running]);

  const ownerUnavailable = Boolean(preview.running && preview.ownerUnavailable);
  const unavailable = import.meta.env.PROD && preview.running && !preview.publicUrl;
  const waitLink = Boolean(preview.publicUrl) && linkPending && !publicLink;
  const canShowFrame = Boolean(preview.running) && !ownerUnavailable && !unavailable && !waitLink;
  const address = previewAddress(projectId, publicLink);
  const crossOrigin = crossOriginAddress(address);
  const targetOrigin = useMemo(() => originOfAddress(address), [address]);
  const canvasActive = editing && canShowFrame;

  const handleCanvasCancel = () => {
    if (selection) {
      setSelection(null);
      setComment("");
      setSendError("");
      return;
    }
    setEditing(false);
  };

  useCanvasSelection({
    frame: frameEl,
    active: canvasActive,
    crossOrigin,
    targetOrigin,
    projectId,
    onSelect: next => {
      setSelection(next);
      setComment("");
      setSendError("");
      setSent(false);
    },
    onCancel: handleCanvasCancel,
  });

  // Смена кадра (обновление после правок агента, новая ссылка) делает выделение устаревшим.
  // biome-ignore lint/correctness/useExhaustiveDependencies: frameToken and publicLink are triggers: a new frame invalidates the selection
  useEffect(() => {
    setSelection(null);
    setComment("");
    setSendError("");
    setSent(false);
  }, [frameToken, publicLink]);

  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), 6000);
    return () => window.clearTimeout(timer);
  }, [sent]);

  // Esc в самой вкладке (фокус вне кадра). Внутри кадра Esc ловит хук канваса или мост.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (selection) {
        setSelection(null);
        setComment("");
        setSendError("");
      } else if (editing) {
        setEditing(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, editing]);

  async function start() {
    if (starting) return;
    setError("");
    setStarting(true);
    try {
      const next = await startPreview(projectId);
      setPreview(next);
      if (next.running && !next.starting) {
        setStarting(false);
        setFrameToken(value => value + 1);
      }
    } catch (e) {
      setStarting(false);
      setError(e instanceof Error ? e.message : t("canvas.editor.startFailed"));
    }
  }

  async function send() {
    if (!selection || sending) return;
    setSending(true);
    setSendError("");
    setSent(false);
    try {
      await createCanvasTask(projectId, { comment, selection });
      setSelection(null);
      setComment("");
      setSent(true);
    } catch (e) {
      setSendError(e instanceof Error ? e.message : t("canvas.sendFailed"));
    } finally {
      setSending(false);
    }
  }

  function toggleEditing() {
    if (editing) {
      setEditing(false);
      setSelection(null);
      setComment("");
      setSendError("");
      return;
    }
    setSent(false);
    setEditing(true);
  }

  const reloadFrame = () => {
    setSelection(null);
    setComment("");
    setSendError("");
    setFrameToken(value => value + 1);
  };

  return (
    <div className="canvas-editor">
      <header className="canvas-editor-bar">
        <div className="canvas-editor-title">
          <span className="eyebrow">{t("canvas.editor.eyebrow")}</span>
          <strong>{projectName || t("canvas.editor.title")}</strong>
        </div>
        <div className="canvas-editor-actions">
          {canShowFrame && (
            <button
              className={"canvas-editor-mode" + (editing ? " active" : "")}
              onClick={toggleEditing}
              aria-pressed={editing}
              title={editing ? t("canvas.mode.exit") : t("canvas.mode.enter")}
            >
              {editing ? <Eye size={14} /> : <Pencil size={14} />}{" "}
              {editing ? t("canvas.mode.view") : t("canvas.mode.edit")}
            </button>
          )}
          {canShowFrame && (
            <button className="icon-button" onClick={reloadFrame} title={t("canvas.editor.refresh")} aria-label={t("canvas.editor.refresh")}>
              <RefreshCw size={14} />
            </button>
          )}
          <a className="canvas-editor-home" href="/home"><ArrowLeft size={14} /> {t("canvas.editor.home")}</a>
        </div>
      </header>
      {error && <div className="canvas-editor-error" role="alert">{error}</div>}
      <div className="canvas-editor-body">
        {!statusLoaded ? (
          <div className="canvas-editor-empty">
            <Loader2 size={20} className="preview-spin" />
            <span>{t("canvas.editor.loading")}</span>
          </div>
        ) : ownerUnavailable ? (
          <div className="canvas-editor-empty">
            <strong>{t("canvas.editor.ownerUnavailable")}</strong>
            <span>{preview.hint ?? t("canvas.editor.unavailableText")}</span>
            <button className="ghost-button" onClick={() => void refreshStatus(false)}>{t("canvas.editor.checkAgain")}</button>
          </div>
        ) : unavailable ? (
          <div className="canvas-editor-empty">
            <strong>{t("canvas.editor.unavailable")}</strong>
            <span>{t("canvas.editor.unavailableText")}</span>
          </div>
        ) : waitLink ? (
          <div className="canvas-editor-empty">
            <Loader2 size={20} className="preview-spin" />
            <span>{t("canvas.editor.preparing")}</span>
          </div>
        ) : canShowFrame ? (
          <div className="canvas-editor-stage">
            <iframe
              key={frameToken + "-" + address}
              ref={frameRef}
              className="canvas-editor-frame"
              title={t("canvas.editor.frameTitle")}
              src={address}
            />
            {canvasActive && !selection && (
              <div className="canvas-editor-hint" role="status"><Pencil size={12} /> {t("canvas.hint")}</div>
            )}
            {sent && !selection && (
              <div className="canvas-editor-sent" role="status">{t("canvas.sent")}</div>
            )}
            {selection && (
              <CanvasDraftPanel
                floating
                selection={selection}
                comment={comment}
                onComment={setComment}
                sending={sending}
                error={sendError}
                onSend={() => void send()}
                onCancel={() => {
                  setSelection(null);
                  setComment("");
                  setSendError("");
                }}
              />
            )}
          </div>
        ) : startingNow ? (
          <div className="canvas-editor-empty">
            <Loader2 size={20} className="preview-spin" />
            <span>{t("canvas.editor.starting")}</span>
          </div>
        ) : (
          <div className="canvas-editor-empty">
            <strong>{t("canvas.editor.notRunning")}</strong>
            <span>{t("canvas.editor.notRunningText")}</span>
            <button className="ghost-button" onClick={() => void start()} disabled={startingNow}>
              {startingNow ? t("canvas.editor.starting") : t("canvas.editor.start")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
