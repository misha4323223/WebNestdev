import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, Check, ExternalLink, FileCode, Loader2, Pencil, Sparkles } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { projectAssetUrl } from "../../lib/project-api";
import { baseName, isImageFile, isJsonFile } from "./file-types";
import { formatJsonText, nextEditorValue } from "./editor-aids";

export type OpenedFile = { path: string; content: string; binary: boolean; version?: string };

/**
 * Редактор панели «Файлы». Он остаётся обычным textarea с номерами строк, но получает
 * автопомощь при наборе: отступ после Enter, закрытие скобок и кавычек, Tab и Shift+Tab.
 * Это не линтер и не подсказки языка — только то, что не требует тяжёлой библиотеки.
 */
export function FileEditor({
  projectId,
  opened,
  draft,
  dirty,
  saved,
  saving,
  onDraft,
  onSave,
  onRevert,
  onClose,
  onSavedChange,
  readOnly,
  conflict,
  onReloadConflict,
}: {
  projectId: string;
  opened: OpenedFile;
  draft: string;
  dirty: boolean;
  saved: boolean;
  saving: boolean;
  onDraft: (value: string) => void;
  onSave: () => void;
  onRevert: () => void;
  onClose: () => void;
  onSavedChange: (saved: boolean) => void;
  readOnly?: boolean;
  conflict?: boolean;
  onReloadConflict?: () => void;
}) {
  const { t, tp } = useI18n();
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [formatError, setFormatError] = useState("");
  const sourceRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const lines = useMemo(() => draft.split("\n").length, [draft]);

  useEffect(() => {
    setCursor({ line: 1, column: 1 });
    setFormatError("");
    if (!opened.path || opened.binary) return;
    window.requestAnimationFrame(() => {
      const element = sourceRef.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(0, 0);
    });
  }, [opened.path, opened.binary]);

  function updateCursor(element: HTMLTextAreaElement) {
    const upto = element.value.slice(0, element.selectionStart ?? 0);
    const lastBreak = upto.lastIndexOf("\n");
    setCursor({ line: upto.split("\n").length, column: upto.length - lastBreak });
  }

  function applyEdit(edit: { value: string; start: number; end: number }, element: HTMLTextAreaElement) {
    onDraft(edit.value);
    onSavedChange(false);
    window.requestAnimationFrame(() => {
      element.setSelectionRange(edit.start, edit.end);
      updateCursor(element);
    });
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (readOnly) return;
    const element = event.currentTarget;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const edit = nextEditorValue(draft, element.selectionStart ?? 0, element.selectionEnd ?? 0, event.key, event.shiftKey);
    if (!edit) return;
    event.preventDefault();
    applyEdit(edit, element);
  }

  function formatJson() {
    try {
      const next = formatJsonText(draft);
      onDraft(next);
      onSavedChange(false);
      setFormatError("");
    } catch (error) {
      setFormatError(error instanceof Error ? error.message : t("files.editor.jsonParseError"));
    }
  }

  return <div className="file-editor">
    <div className="editor-head">
      <button className="editor-back" onClick={onClose} title={t("files.editor.backToList")} aria-label={t("files.editor.backToList")}><ArrowLeft size={13}/></button>
      <span className="editor-mode" title={t("files.editor.modeTitle")}><Pencil size={11}/> {t("files.editor.mode")}</span>
      <span className="editor-path" title={opened.path}>{baseName(opened.path)}</span>
      {readOnly && <span className="collaboration-readonly-badge">{t("collaboration.files.readOnly")}</span>}
      {!opened.binary && !readOnly && <div className="editor-actions">
        {dirty ? <span className="editor-dirty">{t("files.editor.unsaved")}</span>
          : saved ? <span className="editor-saved"><Check size={11}/> {t("files.editor.saved")}</span> : null}
        {isJsonFile(opened.path) && <button
          type="button"
          className="editor-format"
          onClick={formatJson}
          title={t("files.editor.formatTitle")}
        ><Sparkles size={11}/> JSON</button>}
        {dirty && <button className="ghost-button editor-revert" onClick={onRevert} disabled={saving} title={t("files.editor.revertTitle")}>{t("files.editor.revert")}</button>}
        <button className="editor-save" onClick={onSave} disabled={!dirty || saving} title={t("files.editor.saveTitle")}>
          {saving ? <><Loader2 size={11} className="spin"/> {t("files.editor.saving")}</> : t("files.editor.save")}
        </button>
      </div>}
    </div>
    {!readOnly && conflict && <div className="file-conflict" role="alert">
      <span>{t("collaboration.files.conflict")}</span>
      {onReloadConflict && <button type="button" className="send-button" onClick={onReloadConflict}>{t("collaboration.files.reload")}</button>}
    </div>}
    {opened.binary
      ? isImageFile(opened.path)
        ? <div className="file-image">
            <img src={projectAssetUrl(projectId, opened.path)} alt={baseName(opened.path)} loading="lazy"/>
            <a href={projectAssetUrl(projectId, opened.path)} target="_blank" rel="noreferrer" title={t("files.editor.openImageTitle")}>
              <ExternalLink size={12}/> {t("files.editor.openInTab")}
            </a>
          </div>
        : <div className="file-placeholder"><FileCode size={20}/><span>{t("files.editor.binary")}</span></div>
      : <>
          <div className="file-editor-body">
            <div className="file-gutter" ref={gutterRef} aria-hidden="true">
              {Array.from({ length: Math.min(lines, 20000) }, (_, index) => <span key={index}>{index + 1}</span>)}
            </div>
            <textarea
              ref={sourceRef}
              className="file-source"
              value={draft}
              wrap="off"
              spellCheck={false}
              autoComplete="off"
              readOnly={readOnly}
              onChange={event => { if (readOnly) return; onDraft(event.target.value); onSavedChange(false); updateCursor(event.target); }}
              onKeyDown={handleKeyDown}
              onKeyUp={event => updateCursor(event.currentTarget)}
              onClick={event => updateCursor(event.currentTarget)}
              onScroll={event => { if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop; }}
              aria-label={t("files.editor.contentAria", { path: opened.path })}
            />
          </div>
          <div className="file-statusbar">
            <span>{t("files.editor.cursor", { line: cursor.line, column: cursor.column })}</span>
            <span>{tp("files.lines", lines)}</span>
            {formatError && <span className="file-format-error" title={formatError}>{t("files.editor.jsonBroken")}</span>}
            <span className="file-status-note">{readOnly ? t("collaboration.files.readOnlyHint") : t("files.editor.hint")}</span>
          </div>
        </>}
  </div>;
}
