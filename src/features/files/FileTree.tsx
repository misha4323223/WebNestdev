import { ChevronRight, Download, File, FileCode, FileImage, Folder, Pencil, Search, Trash2 } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { FileEntry } from "../../lib/types";
import { baseName, changeLabels, changedInside, isImageFile, isTextFile, type FileChangeState } from "./file-types";
import { fileGroup } from "./file-groups";

export type TreeEntry = FileEntry & { path: string };

export function FileTree({
  currentPath,
  entries,
  openedPath,
  dirty,
  filter,
  onFilter,
  changes,
  onlyChanged,
  onOnlyChanged,
  onOpen,
  onParent,
  onRename,
  onDelete,
  onDownload,
  loading,
  disabled,
  readOnly,
}: {
  currentPath: string;
  entries: TreeEntry[];
  openedPath?: string;
  dirty?: boolean;
  filter: string;
  onFilter: (value: string) => void;
  changes: Map<string, FileChangeState>;
  onlyChanged: boolean;
  onOnlyChanged: (value: boolean) => void;
  onOpen: (entry: TreeEntry) => void;
  onParent: () => void;
  onRename: (entry: TreeEntry) => void;
  onDelete: (entry: TreeEntry) => void;
  onDownload: (entry: TreeEntry) => void;
  loading: boolean;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const { t } = useI18n();
  const query = filter.trim().toLowerCase();
  const visible = entries.filter(entry => {
    const status = changes.get(entry.path);
    const changedInsideFolder = entry.type === "directory" && changedInside(entry.path, changes) > 0;
    if (onlyChanged && !status && !changedInsideFolder) return false;
    return !query || entry.type === "directory" || entry.name.toLowerCase().includes(query);
  });

  // В корне проекта файлы пакетов и конфигурации показываются отдельными секциями, как в Replit.
  const isRoot = currentPath === ".";
  const regular = visible.filter(entry => !isRoot || !fileGroup(entry.name));
  const packager = isRoot ? visible.filter(entry => fileGroup(entry.name) === "packager") : [];
  const config = isRoot ? visible.filter(entry => fileGroup(entry.name) === "config") : [];

  function renderRow(entry: TreeEntry) {
    const status = changes.get(entry.path);
    const folderCount = entry.type === "directory" ? changedInside(entry.path, changes) : 0;
    const Icon = entry.type === "directory" ? Folder : isImageFile(entry.name) ? FileImage : isTextFile(entry.name) ? FileCode : File;
    return <div
      className={"file-row" + (openedPath === entry.path ? " selected" : "") + (status ? " is-changed" : "") + (folderCount ? " has-changes" : "")}
      key={entry.path}
      role="listitem"
    >
      <button
        className={"file-item " + (entry.type === "directory" ? "folder" : "file")}
        onClick={() => onOpen(entry)}
        title={entry.type === "directory" ? t("files.openFolder") : t("files.openInEditor")}
        aria-current={openedPath === entry.path ? true : undefined}
      >
        <Icon size={15}/>
        <span className="file-name">{entry.name}</span>
        {status && <i className={"file-change-mark " + status} title={t(changeLabels[status])} aria-label={t(changeLabels[status])}/>}
        {folderCount > 0 && <span className="file-change-count" title={t("files.changedInside", { count: folderCount })}>{folderCount}</span>}
        {dirty && openedPath === entry.path && <i className="file-dirty-dot" title={t("files.unsavedDot")}/>}
        {entry.type === "directory" && <ChevronRight size={13} className="file-folder-arrow"/>}
      </button>
      <div className="file-actions">
        {entry.type === "file" && <button
          type="button"
          onClick={() => onDownload(entry)}
          disabled={disabled}
          title={t("files.download", { name: entry.name })}
          aria-label={t("files.downloadAria", { name: entry.name })}
        ><Download size={12}/></button>}
        {!readOnly && <button
          type="button"
          onClick={() => onRename(entry)}
          disabled={disabled}
          title={t("files.rename", { name: baseName(entry.name) })}
          aria-label={t("files.renameAria", { name: entry.name })}
        ><Pencil size={12}/></button>}
        {!readOnly && <button
          type="button"
          className="danger"
          onClick={() => onDelete(entry)}
          disabled={disabled}
          title={t("files.delete", { name: entry.name })}
          aria-label={t("files.deleteAria", { name: entry.name })}
        ><Trash2 size={12}/></button>}
      </div>
    </div>;
  }

  return <>
    <div className="file-tree-tools">
      <label className="file-filter">
        <Search size={12}/>
        <input
          value={filter}
          onChange={event => onFilter(event.target.value)}
          placeholder={t("files.search.placeholder")}
          aria-label={t("files.search.aria")}
          title={t("files.search.title")}
          spellCheck={false}
        />
      </label>
      {changes.size > 0 && <button
        type="button"
        className={"file-change-filter" + (onlyChanged ? " active" : "")}
        onClick={() => onOnlyChanged(!onlyChanged)}
        aria-pressed={onlyChanged}
        title={onlyChanged ? t("files.changedOnly.showAll") : t("files.changedOnly.showChanged")}
      >{changes.size}</button>}
    </div>
    <div className="file-tree-list" role="list">
      {currentPath !== "." && <div className="file-row">
        <button className="file-item file-parent" onClick={onParent} title={t("files.up")}>
          <ChevronRight size={14}/><span>..</span>
        </button>
      </div>}
      {regular.map(renderRow)}
      {packager.length > 0 && <div className="file-group">
        <div className="file-group-title">{t("files.group.packager")}</div>
        {packager.map(renderRow)}
      </div>}
      {config.length > 0 && <div className="file-group">
        <div className="file-group-title">{t("files.group.config")}</div>
        {config.map(renderRow)}
      </div>}
      {!visible.length && !loading && <div className="file-empty">{filter || onlyChanged ? t("files.emptyFiltered") : t("files.empty")}</div>}
    </div>
  </>;
}
