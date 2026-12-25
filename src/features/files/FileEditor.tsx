import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, Check, Copy, Download, ExternalLink, FileCode, Link2, Loader2, Pencil, Sparkles, WrapText } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { projectAssetUrl } from "../../lib/project-api";
import { baseName, isImageFile, isJsonFile } from "./file-types";
import { formatJsonText, nextEditorValue } from "./editor-aids";
import { copyPlainText } from "./clipboard";
import { downloadTextFile } from "./download-text";

export type OpenedFile = { path: string; content: string; binary: boolean; version?: string };

/** На узком экране длинные строки по умолчанию переносятся, чтобы читать код без горизонтальной прокрутки. */
function prefersWrappedLines() {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 650px)").matches;
}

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
  onDownload,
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
  onDownload: () => void;
  readOnly?: boolean;
  conflict?: boolean;
  onReloadConflict?: () => void;
}) {
  const { t, tp } = useI18n();
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [formatError, setFormatError] = useState("");
  const [wrap, setWrap] = useState(prefersWrappedLines);
  const [copied, setCopied] = useState<"content" | "path" | null>(null);
  const [copyError, setCopyError] = useState("");
  const sourceRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const lines = useMemo(() => draft.split("\n").length, [draft]);

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);

  useEffect(() => {
    setCursor({ line: 1, column: 1 });
    setFormatError("");
    setCopied(null);
    setCopyError("");
    if (!opened.path || opened.binary) return;
    window.requestAnimationFrame(() => {
      const element = sourceRef.current;
      if (!element) return;
      element.scrollTop = 0;
      element.scrollLeft = 0;
      if (gutterRef.current) gutterRef.current.scrollTop = 0;
      element.setSelectionRange(0, 0);
      // На телефоне не фокусируем поле при открытии: иначе экранная клавиатура сразу закрывает код.
      if (window.matchMedia("(min-width: 651px) and (pointer: fine)").matches) {
        element.focus({ preventScroll: true });
      }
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

  async function copyValue(kind: "content" | "path", value: string) {
    setCopyError("");
    const ok = await copyPlainText(value);
    if (!ok) {
      setCopyError(t("files.editor.copyFailed"));
      return;
    }
    setCopied(kind);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      setCopied(null);
      copiedTimerRef.current = null;
    }, 1800);
  }

  function download() {
    if (opened.binary) {
      onDownload();
      return;
    }
    downloadTextFile(baseName(opened.path), draft);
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
        {dirty && <button className="ghost-button editor-revert" onClick={onRevert} disabled={saving} title={t("files.editor.revertTitle")}>{t("files.editor.revert")}</button>}
        <button className="editor-save" onClick={onSave} disabled={!dirty || saving} title={t("files.editor.saveTitle")}>
          {saving ? <><Loader2 size={11} className="spin"/> {t("files.editor.saving")}</> : t("files.editor.save")}
        </button>
      </div>}
    </div>
    <div className="editor-toolbar" role="toolbar" aria-label={t("files.editor.toolbarAria")}>
      {!opened.binary && <button
        type="button"
        className={"editor-tool" + (copied === "content" ? " is-done" : "")}
        onClick={() => void copyValue("content", draft)}
        title={t("files.editor.copyTitle")}
      >
        {copied === "content" ? <Check size={13}/> : <Copy size={13}/>}
        <span>{copied === "content" ? t("files.editor.copied") : t("files.editor.copy")}</span>
      </button>}
      <button type="button" className="editor-tool" onClick={download} title={t("files.editor.downloadTitle")}>
        <Download size={13}/>
        <span>{t("files.editor.download")}</span>
      </button>
      <button
        type="button"
        className={"editor-tool" + (copied === "path" ? " is-done" : "")}
        onClick={() => void copyValue("path", opened.path)}
        title={t("files.editor.copyPathTitle")}
      >
        {copied === "path" ? <Check size={13}/> : <Link2 size={13}/>}
        <span>{copied === "path" ? t("files.editor.copiedPath") : t("files.editor.copyPath")}</span>
      </button>
      {!opened.binary && <button
        type="button"
        className={"editor-tool" + (wrap ? " is-active" : "")}
        onClick={() => setWrap(current => !current)}
        aria-pressed={wrap}
        title={wrap ? t("files.editor.wrapOffTitle") : t("files.editor.wrapTitle")}
      >
        <WrapText size={13}/>
        <span>{t("files.editor.wrap")}</span>
      </button>}
      {!opened.binary && !readOnly && isJsonFile(opened.path) && <button
        type="button"
        className="editor-tool"
        onClick={formatJson}
        title={t("files.editor.formatTitle")}
      >
        <Sparkles size={13}/>
        <span>JSON</span>
      </button>}
      {copyError && <span className="editor-tool-error" role="alert">{copyError}</span>}
      <span className="editor-copy-live" role="status" aria-live="polite">
        {copied === "content" ? t("files.editor.copiedContent") : copied === "path" ? t("files.editor.copiedPath") : ""}
      </span>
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
          <div className={"file-editor-body" + (wrap ? " is-wrap" : "")}>
            <div className="file-gutter" ref={gutterRef} aria-hidden="true">
              {Array.from({ length: Math.min(lines, 20000) }, (_, index) => <span key={index}>{index + 1}</span>)}
            </div>
            <textarea
              ref={sourceRef}
              className="file-source"
              value={draft}
              wrap={wrap ? "soft" : "off"}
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
