import { Loader2, MousePointerClick, Send, SquareDashed, X } from "lucide-react";
import type { CanvasSelection } from "../../lib/canvas-types";
import { useI18n } from "../../lib/i18n/use-i18n";
import "./canvas.css";

/**
 * Карточка выделения из канваса: что выбрано, поле комментария и кнопка «Передать агенту».
 * Одна и та же в панели предпросмотра и в отдельной вкладке канваса.
 */
export function CanvasDraftPanel({
  selection,
  comment,
  onComment,
  sending,
  error,
  onSend,
  onCancel,
  floating,
}: {
  selection: CanvasSelection;
  comment: string;
  onComment: (value: string) => void;
  sending: boolean;
  error: string;
  onSend: () => void;
  onCancel: () => void;
  floating?: boolean;
}) {
  const { t } = useI18n();
  const isArea = selection.kind === "area";
  const title = isArea
    ? t("canvas.areaLabel", { width: selection.rect.width, height: selection.rect.height })
    : selection.label || selection.selector || t("canvas.selectedElement");
  return (
    <div className={"canvas-card" + (floating ? " canvas-card-floating" : "")} role="dialog" aria-label={t("canvas.cardAria")}>
      <div className="canvas-card-head">
        <span className="canvas-card-icon">{isArea ? <SquareDashed size={13} /> : <MousePointerClick size={13} />}</span>
        <div className="canvas-card-meta">
          <span className="canvas-card-title" title={title}>{title}</span>
          <span className="canvas-card-path">{selection.page.path + selection.page.search}</span>
        </div>
        <button className="icon-button" onClick={onCancel} title={t("canvas.cancel")} aria-label={t("canvas.cancel")}>
          <X size={13} />
        </button>
      </div>
      {!isArea && selection.selector && (
        <code className="canvas-card-selector" title={selection.selector}>{selection.selector}</code>
      )}
      <textarea
        className="canvas-card-comment"
        value={comment}
        onChange={event => onComment(event.target.value)}
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !sending) {
            event.preventDefault();
            onSend();
          }
        }}
        placeholder={t("canvas.commentPlaceholder")}
        rows={2}
        maxLength={2000}
        disabled={sending}
        autoFocus
      />
      {error && <div className="canvas-card-error" role="alert">{error}</div>}
      <div className="canvas-card-actions">
        <button className="canvas-card-send" onClick={onSend} disabled={sending}>
          {sending ? <Loader2 size={12} className="preview-spin" /> : <Send size={12} />}{" "}
          {sending ? t("canvas.sending") : t("canvas.send")}
        </button>
        <span className="canvas-card-tip">{t("canvas.sendHint")}</span>
      </div>
    </div>
  );
}
