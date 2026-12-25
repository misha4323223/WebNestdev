import { Download, FilePlus2, FolderPlus, Loader2, Lock, RefreshCw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api";
import { downloadProjectZip, getProjectFile, listProjectFiles, saveProjectFile } from "../../lib/project-api";
import {
  createProjectEntry,
  deleteProjectEntry,
  downloadProjectFile,
  renameProjectEntry,
  uploadProjectEntry,
} from "../../lib/project-files-api";
import { Hint } from "../../components/Hint";
import { FileTree, type TreeEntry } from "./FileTree";
import { FileEditor, type OpenedFile } from "./FileEditor";
import { FileEntryDialog, type FileDialogState } from "./FileEntryDialog";
import { useFileChanges } from "./useFileChanges";
import { fileFolder, isSecretEnvName } from "./file-types";
import { fileToBase64, MAX_UPLOAD_BYTES } from "./upload-utils";
import { useI18n } from "../../lib/i18n/use-i18n";

function treeEntries(files: { name: string; type: "file" | "directory" }[], folder: string): TreeEntry[] {
  return files
    .filter(file => !isSecretEnvName(file.name))
    .map(file => ({ ...file, path: folder === "." ? file.name : folder + "/" + file.name }));
}

/**
 * Файлы проекта: дерево, прямое редактирование и операции с узлами. Панель не запускает агента —
 * программист сам создаёт папки, загружает материалы, переименовывает и удаляет файлы, а агент
 * видит те же изменения в следующем запуске.
 */
export function FilePanel({
  projectId,
  projectName,
  running,
  onSaved,
  readOnly,
}: {
  projectId: string;
  projectName: string;
  running?: boolean;
  onSaved?: () => void;
  readOnly?: boolean;
}) {
  const { t } = useI18n();
  const [currentPath, setCurrentPath] = useState(".");
  const [files, setFiles] = useState<TreeEntry[]>([]);
  const [opened, setOpened] = useState<OpenedFile | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Конфликт версии: файл изменился, пока он был открыт. Показываем кнопку загрузки
  // новой версии, а не перезаписываем чужие правки молча.
  const [conflict, setConflict] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState("");
  const [filter, setFilter] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [mobileFocus, setMobileFocus] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<FileDialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const lastChangeRevision = useRef(0);
  const changes = useFileChanges(projectId, Boolean(running));

  const dirty = Boolean(opened && !opened.binary && draft !== opened.content);

  /** Несохранённую правку нельзя потерять молча: уход из файла спрашивает подтверждение. */
  function keepDraft() {
    if (!dirty) return true;
    return window.confirm(t("workspace.files.discard", { path: (opened as OpenedFile).path }));
  }

  async function load(target = currentPath, options: { keepOpen?: boolean; silent?: boolean; force?: boolean } = {}) {
    if (!options.force && !options.keepOpen && !keepDraft()) return;
    if (!options.silent) setLoading(true);
    setError("");
    try {
      const data = await listProjectFiles(projectId, target);
      const folder = data.path || target;
      setCurrentPath(folder);
      setFiles(treeEntries(data.files, folder));
      if (!options.keepOpen) {
        setOpened(null);
        setDraft("");
        setSaved(false);
        setMobileFocus(false);
        setFilter("");
        setOnlyChanged(false);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.readFolderFailed"));
    } finally {
      setLoading(false);
    }
  }

  // Смена проекта — другой набор файлов: старый черновик к нему не относится.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only when the project changes
  useEffect(() => {
    setOpened(null);
    setDraft("");
    setSaved(false);
    setMobileFocus(false);
    void load(".", { keepOpen: false, force: true });
  }, [projectId]);

  // Агент пишет файлы, пока человек смотрит панель: обновляем список без закрытия редактора,
  // но никогда поверх несохранённой правки.
  useEffect(() => {
    if (!changes.revision || changes.revision === lastChangeRevision.current) return;
    lastChangeRevision.current = changes.revision;
    if (dirty) return;
    let alive = true;
    void listProjectFiles(projectId, currentPath)
      .then(data => { if (alive) setFiles(treeEntries(data.files, data.path || currentPath)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [changes.revision, projectId, currentPath, dirty]);

  async function open(entry: TreeEntry) {
    if (entry.type === "directory") {
      await load(entry.path);
      return;
    }
    if (!keepDraft()) return;
    setError("");
    setNotice("");
    try {
      const file = await getProjectFile(projectId, entry.path);
      setOpened({ path: file.path, content: file.content, binary: file.binary === true, version: file.version });
      setDraft(file.content);
      setSaved(false);
      setConflict(false);
      // На телефоне открытый файл занимает всю панель: дерево прячется, даже если это картинка.
      setMobileFocus(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.readFileFailed"));
    }
  }

  async function save() {
    if (!opened || opened.binary || saving || readOnly) return;
    setSaving(true);
    setError("");
    try {
      const result = await saveProjectFile(projectId, opened.path, draft, opened.version);
      setOpened({ ...opened, content: draft, version: result.version ?? opened.version });
      setSaved(true);
      setConflict(false);
      // Сохранение могло совпасть с правками агента: список перечитываем, черновик не трогаем.
      void load(currentPath, { keepOpen: true, silent: true });
      onSaved?.();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "FILE_CHANGED") {
        setConflict(true);
        setError(t("collaboration.files.conflict"));
      } else {
        setError(failure instanceof Error ? failure.message : t("workspace.files.saveFailed"));
      }
    } finally {
      setSaving(false);
    }
  }

  /** Загрузка свежей версии после конфликта: черновик заменяется содержимым с сервера. */
  async function reloadConflict() {
    if (!opened) return;
    setError("");
    try {
      const file = await getProjectFile(projectId, opened.path);
      setOpened({ path: file.path, content: file.content, binary: file.binary === true, version: file.version });
      setDraft(file.content);
      setSaved(false);
      setConflict(false);
      setNotice(t("collaboration.files.reload"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.readFileFailed"));
    }
  }

  async function downloadZip() {
    if (downloading) return;
    setDownloading(true);
    setError("");
    try {
      await downloadProjectZip(projectId, projectName);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.zipFailed"));
    } finally {
      setDownloading(false);
    }
  }

  async function downloadFile(entry: TreeEntry) {
    setError("");
    try {
      await downloadProjectFile(projectId, entry.path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.downloadFailed"));
    }
  }

  /** Скачивание открытого бинарного файла из шапки редактора. */
  async function downloadOpened() {
    if (!opened) return;
    setError("");
    try {
      await downloadProjectFile(projectId, opened.path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.downloadFailed"));
    }
  }

  async function upload(filesToUpload: FileList | null) {
    if (readOnly || !filesToUpload?.length) return;
    const list = [...filesToUpload];
    const tooBig = list.find(file => file.size > MAX_UPLOAD_BYTES);
    if (tooBig) {
      setError(t("workspace.files.tooBig", { name: tooBig.name, size: Math.round(MAX_UPLOAD_BYTES / 1000) }));
      return;
    }
    setError("");
    setNotice("");
    let uploaded = 0;
    const failures: string[] = [];
    try {
      for (const [index, file] of list.entries()) {
        setUploading(list.length === 1 ? file.name : t("workspace.files.uploadProgress", { index: index + 1, total: list.length }));
        try {
          await uploadProjectEntry(projectId, {
            path: currentPath,
            name: file.name,
            data: await fileToBase64(file),
          });
          uploaded += 1;
        } catch (failure) {
          failures.push("«" + file.name + "»: " + (failure instanceof Error ? failure.message : String(failure)));
        }
      }
      if (uploaded) {
        await load(currentPath, { keepOpen: true, silent: true });
        setNotice(uploaded === 1 ? t("workspace.files.uploadedOne", { folder: currentPath === "." ? t("workspace.files.projectRoot") : currentPath }) : t("workspace.files.uploadedMany", { count: uploaded }));
        onSaved?.();
      }
      if (failures.length) setError(failures.join(" "));
    } finally {
      setUploading("");
      if (uploadRef.current) uploadRef.current.value = "";
    }
  }

  async function confirmDialog(value: string) {
    if (readOnly || !dialog || busy) return;
    setBusy(true);
    setError("");
    try {
      if (dialog.kind === "file" || dialog.kind === "directory") {
        const path = currentPath === "." ? value : currentPath + "/" + value;
        const created = await createProjectEntry(projectId, { path, type: dialog.kind });
        await load(currentPath, { keepOpen: true, silent: true });
        if (created.type === "file") {
          const file = await getProjectFile(projectId, created.path);
          setOpened({ path: file.path, content: file.content, binary: file.binary === true, version: file.version });
          setDraft(file.content);
          setSaved(false);
          setConflict(false);
          setMobileFocus(true);
        }
        setNotice(created.type === "directory" ? t("workspace.files.folderCreated") : t("workspace.files.fileCreated"));
      } else if (dialog.kind === "rename") {
        const target = fileFolder(dialog.path) === "." ? value : fileFolder(dialog.path) + "/" + value;
        await renameProjectEntry(projectId, { from: dialog.path, to: target });
        if (opened && (opened.path === dialog.path || opened.path.startsWith(dialog.path + "/"))) {
          setOpened(null);
          setDraft("");
          setSaved(false);
          setMobileFocus(false);
        }
        await load(currentPath, { keepOpen: true, silent: true });
        setNotice(t("workspace.files.renamed", { name: value }));
      } else if (dialog.kind === "delete") {
        await deleteProjectEntry(projectId, dialog.path);
        if (opened && (opened.path === dialog.path || opened.path.startsWith(dialog.path + "/"))) {
          setOpened(null);
          setDraft("");
          setSaved(false);
          setMobileFocus(false);
        }
        await load(currentPath, { keepOpen: true, silent: true });
        setNotice(t("workspace.files.deleted"));
      }
      setDialog(null);
      onSaved?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.files.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  function leaveEditor() {
    if (!keepDraft()) return;
    setOpened(null);
    setDraft("");
    setSaved(false);
    setMobileFocus(false);
  }

  const parent = currentPath === "." ? null : currentPath.split("/").slice(0, -1).join("/") || ".";

  return <section className="files-panel">
    <div className="panel-title">
      <div>
        <span className="eyebrow">{t("workspace.files.eyebrow")}</span>
        <span className="panel-title-strong">
          <strong>{currentPath === "." ? t("workspace.files.root") : currentPath}</strong>
          {readOnly && <span className="collaboration-readonly-badge"><Lock size={11}/>{t("collaboration.files.readOnly")}</span>}
          <Hint label={t("workspace.files.hintLabel")}>{t("workspace.files.hint")}</Hint>
        </span>
      </div>
      <div className="files-head-actions">
        {!readOnly && <button className="ghost-button file-tool" onClick={() => setDialog({ kind: "file", folder: currentPath })} title={t("workspace.files.newFileTitle")}>
          <FilePlus2 size={14}/><span>{t("workspace.files.newFile")}</span>
        </button>}
        {!readOnly && <button className="ghost-button file-tool" onClick={() => setDialog({ kind: "directory", folder: currentPath })} title={t("workspace.files.newFolderTitle")}>
          <FolderPlus size={14}/><span>{t("workspace.files.newFolder")}</span>
        </button>}
        {!readOnly && <button className="ghost-button file-tool" onClick={() => uploadRef.current?.click()} disabled={Boolean(uploading)} title={t("workspace.files.uploadTitle")}>
          {uploading ? <Loader2 size={14} className="spin"/> : <Upload size={14}/>}<span>{uploading || t("workspace.files.upload")}</span>
        </button>}
        <button className="ghost-button file-tool" onClick={() => void downloadZip()} disabled={downloading} title={t("workspace.files.zipTitle")} aria-label={t("workspace.files.zipAria")}>
          {downloading ? <Loader2 size={14} className="spin"/> : <Download size={14}/>}<span>{t("workspace.files.zip")}</span>
        </button>
        <button className="ghost-button file-tool" onClick={() => void load()} disabled={loading} title={t("workspace.files.refreshTitle")} aria-label={t("workspace.files.refreshAria")}>
          <RefreshCw size={14}/><span>{t("workspace.files.refresh")}</span>
        </button>
        <input
          ref={uploadRef}
          type="file"
          multiple
          className="file-upload-input"
          onChange={event => void upload(event.target.files)}
          aria-hidden="true"
          tabIndex={-1}
        />
      </div>
    </div>
    {error && <div className="file-error" role="alert">{error}</div>}
    {notice && <div className="file-notice" role="status">{notice}<button type="button" onClick={() => setNotice("")} aria-label={t("workspace.files.closeNotice")}>×</button></div>}
    {changes.total > 0 && <div className="file-change-summary">
      <span><i className="file-change-mark modified"/>{changes.total === 1 ? t("workspace.files.changedOne", { count: changes.total }) : t("workspace.files.changedMany", { count: changes.total })}</span>
      <button type="button" onClick={() => setOnlyChanged(!onlyChanged)}>{onlyChanged ? t("workspace.files.showAll") : t("workspace.files.onlyChanged")}</button>
    </div>}
    <div className={"file-browser" + (opened ? " has-file" : " is-browsing") + (mobileFocus ? " editing" : "")}>
      <div className="file-tree">
        <FileTree
          currentPath={currentPath}
          entries={files}
          openedPath={opened?.path}
          dirty={dirty}
          filter={filter}
          onFilter={setFilter}
          changes={changes.changes}
          onlyChanged={onlyChanged}
          onOnlyChanged={setOnlyChanged}
          onOpen={entry => void open(entry)}
          onParent={() => parent && void load(parent)}
          onRename={entry => setDialog({ kind: "rename", path: entry.path, directory: entry.type === "directory" })}
          onDelete={entry => setDialog({ kind: "delete", path: entry.path, directory: entry.type === "directory" })}
          onDownload={entry => void downloadFile(entry)}
          loading={loading}
          disabled={busy}
          readOnly={readOnly}
        />
      </div>
      <div className="file-editor-pane">
        {opened
          ? <FileEditor
              projectId={projectId}
              opened={opened}
              draft={draft}
              dirty={dirty}
              saved={saved}
              saving={saving}
              onDraft={setDraft}
              onSave={() => void save()}
              onRevert={() => { setDraft(opened.content); setSaved(false); }}
              onClose={leaveEditor}
              onSavedChange={setSaved}
              onDownload={() => void downloadOpened()}
              readOnly={readOnly}
              conflict={conflict}
              onReloadConflict={() => void reloadConflict()}
            />
          : <div className="file-placeholder">
              <FilePlus2 size={20}/>
              <strong>{t("workspace.files.placeholderTitle")}</strong>
              <span>{t("workspace.files.placeholderText")}</span>
            </div>}
      </div>
    </div>
    {dialog && <FileEntryDialog state={dialog} busy={busy} onClose={() => setDialog(null)} onConfirm={value => void confirmDialog(value)}/>}
  </section>;
}
