import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Check, ChevronDown, CloudDownload, CloudOff, CloudUpload, ExternalLink, FileCode,
  GitBranch, History, Loader2, Plus, RefreshCw, RotateCcw, Send,
} from "lucide-react";
import {
  commitProjectWorktree, createProjectBranch, getProjectChanges, getProjectDiff, getProjectWorktree,
  listProjectBranches, pullProjectChanges, pushProjectChanges, rollbackProjectChanges, switchProjectBranch,
  type ChangeCheckpoint, type ProjectBranches, type ProjectChanges, type ProjectFileDiff, type ProjectWorktree,
} from "../../lib/project-api";
import { apiUrl } from "../../lib/api";
import { createProjectRepository, getGitHubStatus } from "../../lib/github-api";
import { Hint } from "../../components/Hint";
import { getLocale, localeTags } from "../../lib/i18n/locale";
import { t as translate, tp } from "../../lib/i18n/translate";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Git-панель проекта: ветка и синхронизация сверху, рабочие
 * изменения с выбором файлов и сообщением коммита, ниже — история.
 *
 * Главное отличие от прежних «Изменений»: здесь можно закоммитить правку, сделанную руками в
 * «Файлах» или в терминале, не дожидаясь задачи агента. Пуш по-прежнему никогда не происходит
 * сам: его включает человек галочкой «Отправить» — это действие меняет чужой репозиторий.
 */

type Busy = "" | "push" | "pull" | "commit" | "rollback" | "repository" | "branch" | "switch";

function filesLabel(count: number) { return tp("changes.files", count); }
function pointsLabel(count: number) { return tp("changes.points", count); }

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const tag = localeTags[getLocale()];
  const time = new Intl.DateTimeFormat(tag, { hour: "2-digit", minute: "2-digit" }).format(date);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return translate("changes.time.today", { time });
  return new Intl.DateTimeFormat(tag, { day: "numeric", month: "short" }).format(date) + ", " + time;
}

const kindLabel = {
  task: "changes.kind.task",
  rollback: "changes.kind.rollback",
  imported: "changes.kind.imported",
  manual: "changes.kind.manual",
} as const;

const fileMark: Record<"added" | "modified" | "deleted", string> = {
  added: "+",
  modified: "±",
  deleted: "−",
};

const statusLabel = {
  added: "changes.fileStatus.added",
  modified: "changes.fileStatus.modified",
  deleted: "changes.fileStatus.deleted",
} as const;

type DiffState = { loading: boolean; patch: string; additions?: number; deletions?: number; error?: string; binary?: boolean; truncated?: boolean };

type DiffRow = { tone: "add" | "del" | "ctx" | "hunk"; oldNo: string; newNo: string; text: string };

/**
 * Разбирает unified diff в строки для ревью. В отличие от простой раскраски, здесь считаются
 * номера строк обеих версий и итог `+N/−M`; заголовки `---`/`+++` не показываются — имя файла
 * уже стоит в шапке diff, и дублировать его в каждой строке незачем.
 */
function patchRows(patch: string): { rows: DiffRow[]; additions: number; deletions: number } {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let additions = 0;
  let deletions = 0;
  const lines = patch.endsWith("\n") ? patch.slice(0, -1).split("\n") : patch.split("\n");
  for (const line of lines) {
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    if (line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldNo = Number(match[1]);
        newNo = Number(match[2]);
      }
      rows.push({ tone: "hunk", oldNo: "", newNo: "", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ tone: "add", oldNo: "", newNo: String(newNo++), text: line.slice(1) });
      additions += 1;
    } else if (line.startsWith("-")) {
      rows.push({ tone: "del", oldNo: String(oldNo++), newNo: "", text: line.slice(1) });
      deletions += 1;
    } else {
      rows.push({ tone: "ctx", oldNo: String(oldNo++), newNo: String(newNo++), text: line.startsWith(" ") ? line.slice(1) : line });
    }
  }
  return { rows, additions, deletions };
}

/**
 * Diff файла в стиле ревью: имя, `+N −M`, номера строк и подсветка добавленного/удалённого.
 * Патч приходит текстом и в HTML не вставляется — React экранирует содержимое строк.
 */
function DiffView({ diff, path }: { diff: DiffState; path?: string }) {
  if (diff.loading) return <div className="git-diff-state"><Loader2 size={13} className="spin"/> {translate("changes.diff.loading")}</div>;
  if (diff.error) return <div className="git-diff-state warn">{diff.error}</div>;
  if (diff.binary) return <div className="git-diff-state">{translate("changes.diff.binary")}</div>;
  if (diff.truncated) return <div className="git-diff-state">{translate("changes.diff.truncated")}</div>;
  if (!diff.patch) return <div className="git-diff-state">{translate("changes.diff.empty")}</div>;
  const parsed = patchRows(diff.patch);
  const additions = diff.additions ?? parsed.additions;
  const deletions = diff.deletions ?? parsed.deletions;
  return <div className="git-diff-card">
    <div className="git-diff-head">
      {path && <span className="git-diff-file" title={path}>{path}</span>}
      <span className="git-diff-count add">+{additions}</span>
      <span className="git-diff-count del">−{deletions}</span>
    </div>
    <div className="git-diff" aria-label={translate("changes.diff.aria")}>
      {parsed.rows.map((row, index) => row.tone === "hunk"
        ? <div className="git-diff-hunk" key={index}>{row.text}</div>
        : <div className={"git-diff-row " + row.tone} key={index}>
            <span className="git-diff-no" aria-hidden="true">{row.oldNo}</span>
            <span className="git-diff-no" aria-hidden="true">{row.newNo}</span>
            <span className="git-diff-mark" aria-hidden="true">{row.tone === "add" ? "+" : row.tone === "del" ? "−" : " "}</span>
            <span className="git-diff-code">{row.text || " "}</span>
          </div>,
      )}
    </div>
  </div>;
}

export function ChangesPanel({ projectId, projectName, onRolledBack }: { projectId: string; projectName?: string; onRolledBack?: () => void }) {
  const [data, setData] = useState<ProjectChanges | null>(null);
  const [worktree, setWorktree] = useState<ProjectWorktree | null>(null);
  const [branches, setBranches] = useState<ProjectBranches | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Busy>("");
  const [gitHub, setGitHub] = useState<{ connected: boolean } | null>(null);
  const [repoName, setRepoName] = useState(projectName ?? "");
  const [notice, setNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [pushAfter, setPushAfter] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [expanded, setExpanded] = useState<string>("");
  const [openDiff, setOpenDiff] = useState<string>("");
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({});
  const [confirming, setConfirming] = useState("");
  const { t } = useI18n();
  const branchDetails = useRef<HTMLDetailsElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [overview, tree, branchList] = await Promise.all([
        getProjectChanges(projectId),
        getProjectWorktree(projectId).catch(() => null),
        listProjectBranches(projectId).catch(() => null),
      ]);
      setData(overview);
      setWorktree(tree);
      setBranches(branchList);
      setSelected(new Set(tree?.files.map(file => file.path) ?? []));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let active = true;
    void getGitHubStatus()
      .then(status => { if (active) setGitHub({ connected: Boolean(status.connected) }); })
      .catch(() => { if (active) setGitHub({ connected: false }); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(""), 6000);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const checkpoints = data?.checkpoints ?? [];
  const currentSha = checkpoints[0]?.sha;
  const repository = data?.repository;
  const providerName = repository?.provider === "gitlab" ? "GitLab" : repository?.provider === "gitverse" ? "GitVerse" : repository?.provider === "sourcecraft" ? "SourceCraft" : "GitHub";
  // Старый сервер мог не присылать поле: считаем отправку разрешённой, пока она явно не закрыта.
  const pushAllowed = repository?.pushAllowed !== false;
  const pushBlockedReason = repository?.pushBlockedReason ?? t("changes.pushBlockedReason");
  const changedFiles = worktree?.files ?? [];
  const selectedFiles = changedFiles.filter(file => selected.has(file.path));
  const canCommit = Boolean(message.trim()) && selectedFiles.length > 0 && !busy;
  // Итог берётся из ответа сервера, но старый сервер без цифр не должен давать «+0 −0».
  const statsReady = changedFiles.some(file => typeof file.additions === "number");
  const totalAdditions = worktree?.additions ?? changedFiles.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const totalDeletions = worktree?.deletions ?? changedFiles.reduce((sum, file) => sum + (file.deletions ?? 0), 0);

  const push = async () => {
    if (!pushAllowed) { setNotice({ kind: "warn", text: pushBlockedReason }); return; }
    setBusy("push"); setNotice(null);
    try {
      const result = await pushProjectChanges(projectId);
      setNotice({ kind: "ok", text: t("changes.pushed", { branch: result.branch, provider: providerName }) });
      await load();
    } catch (pushError) {
      setNotice({ kind: "warn", text: pushError instanceof Error ? pushError.message : String(pushError) });
    } finally { setBusy(""); }
  };

  const pull = async () => {
    setBusy("pull"); setNotice(null);
    try {
      const result = await pullProjectChanges(projectId);
      setData(result.overview);
      if (!result.pulled) {
        setNotice({ kind: "warn", text: result.error ?? t("changes.pullFailed", { provider: providerName }) });
        return;
      }
      setNotice({
        kind: "ok",
        text: result.changed
          ? t("changes.pulled", { branch: result.branch, provider: providerName, files: filesLabel(result.changed) })
          : t("changes.pullUpToDate", { branch: result.branch, provider: providerName }),
      });
      setDiffs({}); setOpenDiff("");
      await load();
      onRolledBack?.();
    } catch (pullError) {
      setNotice({ kind: "warn", text: pullError instanceof Error ? pullError.message : String(pullError) });
    } finally { setBusy(""); }
  };

  const commit = async () => {
    if (!canCommit) return;
    setBusy("commit"); setNotice(null);
    try {
      const pushRequested = pushAfter && repository?.connected && pushAllowed;
      const result = await commitProjectWorktree(projectId, {
        message: message.trim(),
        paths: selectedFiles.map(file => file.path),
        ...(pushRequested ? { push: true } : {}),
      });
      setData(result.overview);
      setMessage("");
      setPushAfter(false);
      setOpenDiff("");
      setDiffs({});
      await load();
      const pushedText = result.pushed
        ? t("changes.committedAndPushed", { branch: result.branch, provider: providerName })
        : pushRequested && result.pushError ? t("changes.committedNotPushed", { error: result.pushError }) : "";
      setNotice({
        kind: result.pushError ? "warn" : "ok",
        text: t("changes.committed", { files: filesLabel(result.checkpoint.filesChanged), pushed: pushedText }),
      });
      onRolledBack?.();
    } catch (commitError) {
      setNotice({ kind: "warn", text: commitError instanceof Error ? commitError.message : String(commitError) });
    } finally { setBusy(""); }
  };

  const createRepository = async () => {
    if (!pushAllowed) { setNotice({ kind: "warn", text: pushBlockedReason }); return; }
    setBusy("repository"); setNotice(null);
    try {
      const result = await createProjectRepository(projectId, repoName.trim() || projectName || "");
      setData(result.overview);
      setNotice({
        kind: result.pushed ? "ok" : "warn",
        text: result.pushed
          ? t("changes.repoCreatedPushed", { branch: result.branch })
          : t("changes.repoCreatedNotPushed", { error: result.pushError ?? t("changes.unknownReason") }),
      });
      await load();
    } catch (repositoryError) {
      setNotice({ kind: "warn", text: repositoryError instanceof Error ? repositoryError.message : String(repositoryError) });
    } finally { setBusy(""); }
  };

  const switchTo = async (branch: string) => {
    branchDetails.current?.removeAttribute("open");
    if (branch === repository?.branch) return;
    setBusy("switch"); setNotice(null);
    try {
      const result = await switchProjectBranch(projectId, branch);
      if (!result.switched) {
        setNotice({ kind: "warn", text: result.error ?? t("changes.switchFailed") });
        return;
      }
      setData(result.overview);
      setNotice({ kind: "ok", text: t("changes.switched", { branch: result.branch }) });
      setDiffs({}); setOpenDiff("");
      await load();
      onRolledBack?.();
    } catch (switchError) {
      setNotice({ kind: "warn", text: switchError instanceof Error ? switchError.message : String(switchError) });
    } finally { setBusy(""); }
  };

  const addBranch = async () => {
    const name = newBranch.trim();
    if (!name) return;
    setBusy("branch"); setNotice(null);
    try {
      const result = await createProjectBranch(projectId, name);
      setNewBranch("");
      setData(result.overview);
      setNotice({ kind: "ok", text: t("changes.branchCreated", { branch: result.branch }) });
      await load();
    } catch (branchError) {
      setNotice({ kind: "warn", text: branchError instanceof Error ? branchError.message : String(branchError) });
    } finally { setBusy(""); }
  };

  const rollback = async (checkpoint: ChangeCheckpoint) => {
    if (confirming !== checkpoint.sha) { setConfirming(checkpoint.sha); return; }
    setConfirming("");
    setBusy("rollback"); setNotice(null);
    try {
      const result = await rollbackProjectChanges(projectId, checkpoint.sha);
      setNotice({
        kind: "ok",
        text: !pushAllowed
          ? t("changes.rollbackFree", { sha: checkpoint.shortSha, provider: providerName })
          : repository?.connected
            ? t("changes.rollbackConnected", { sha: checkpoint.shortSha, provider: providerName })
            : t("changes.rollbackLocal", { sha: checkpoint.shortSha, provider: providerName }),
      });
      setData(result.overview);
      setDiffs({}); setOpenDiff("");
      await load();
      onRolledBack?.();
    } catch (rollbackError) {
      setNotice({ kind: "warn", text: rollbackError instanceof Error ? rollbackError.message : String(rollbackError) });
    } finally { setBusy(""); }
  };

  function toggleSelected(path: string) {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function showDiff(key: string, file: string, sha?: string) {
    if (openDiff === key) { setOpenDiff(""); return; }
    setOpenDiff(key);
    if (diffs[key] && !diffs[key].error) return;
    setDiffs(current => ({ ...current, [key]: { loading: true, patch: "" } }));
    try {
      const result: ProjectFileDiff = await getProjectDiff(projectId, file, sha);
      const parsed = patchRows(result.patch);
      setDiffs(current => ({
        ...current,
        [key]: {
          loading: false,
          patch: result.patch,
          additions: result.additions ?? parsed.additions,
          deletions: result.deletions ?? parsed.deletions,
          ...(result.binary ? { binary: true } : {}),
          ...(result.truncated ? { truncated: true } : {}),
        },
      }));
    } catch (diffError) {
      setDiffs(current => ({ ...current, [key]: { loading: false, patch: "", error: diffError instanceof Error ? diffError.message : String(diffError) } }));
    }
  }

  const headline = useMemo(() => {
    if (!data?.initialized) return t("changes.headlineEmpty");
    if (!checkpoints.length) return t("changes.headlineNone");
    return t("changes.headlinePoints", { points: pointsLabel(checkpoints.length) });
  }, [data, checkpoints.length, t]);

  const pushState = repository?.lastPushError
    ? { tone: "warn" as const, text: repository.lastPushError }
    : repository?.lastPushAt
      ? { tone: "ok" as const, text: t("changes.lastPush", { time: formatTime(repository.lastPushAt) }) }
      : null;

  return <section className="changes-panel git-panel">
    <div className="panel-title">
      <div><span className="eyebrow">GIT</span><span className="panel-title-strong"><strong>{t("changes.title")}</strong><Hint label={t("changes.hintLabel")}>{t("changes.hint")}</Hint></span></div>
      <div className="changes-actions">
        {repository?.connected && <button className="ghost-button changes-sync" onClick={() => void pull()} disabled={Boolean(busy)} title={t("changes.pullTitle", { provider: providerName })}>
          <CloudDownload size={14}/> {busy === "pull" ? t("changes.pulling") : <><span className="changes-label-full">{t("changes.pull")}</span><span className="changes-label-short">{t("changes.pullShort")}</span></>}
        </button>}
        {repository?.connected && <button className="ghost-button changes-sync" onClick={() => void push()} disabled={Boolean(busy) || !pushAllowed} title={pushAllowed ? t("changes.pushTitle", { provider: providerName }) : pushBlockedReason}>
          {pushAllowed ? <CloudUpload size={14}/> : <CloudOff size={14}/>} {busy === "push" ? t("changes.pushing") : <><span className="changes-label-full">{pushAllowed ? t("changes.push") : t("changes.pushClosed")}</span><span className="changes-label-short">{pushAllowed ? t("changes.pushShort") : t("changes.tariffShort")}</span></>}
        </button>}
        <button className="ghost-button" onClick={() => void load()} disabled={loading} title={t("changes.refreshTitle")}><RefreshCw size={14}/> {t("changes.refresh")}</button>
      </div>
    </div>

    <div className="changes-scroll">
      <div className="changes-repo git-repo">
        <div className="changes-repo-main">
          <details className="git-branch" ref={branchDetails}>
            <summary title={t("changes.branchesTitle")}><GitBranch size={14}/><span className="changes-branch">{repository?.branch ?? "main"}</span><ChevronDown size={12}/></summary>
            <div className="git-branch-menu" role="menu" aria-label={t("changes.branchesTitle")}>
              <div className="git-branch-menu-head">{t("changes.branches")}</div>
              {(branches?.branches ?? []).map(branch => <button
                key={branch.name}
                className={"git-branch-item" + (branch.name === repository?.branch ? " current" : "")}
                onClick={() => void switchTo(branch.name)}
                disabled={Boolean(busy)}
                role="menuitem"
              >
                <span>{branch.name}</span>
                {branch.name === repository?.branch ? <Check size={12}/> : branch.remote ? <CloudUpload size={11}/> : null}
              </button>)}
              {!branches?.branches.length && <span className="git-branch-empty">{t("changes.noBranches")}</span>}
              <div className="git-branch-new">
                <input
                  value={newBranch}
                  onChange={event => setNewBranch(event.target.value)}
                  onKeyDown={event => { if (event.key === "Enter") void addBranch(); }}
                  placeholder={t("changes.newBranchPlaceholder")}
                  aria-label={t("changes.newBranchAria")}
                  spellCheck={false}
                />
                <button onClick={() => void addBranch()} disabled={!newBranch.trim() || Boolean(busy)} title={t("changes.createBranchTitle")} aria-label={t("changes.createBranch")}>
                  {busy === "branch" ? <Loader2 size={12} className="spin"/> : <Plus size={12}/>}
                </button>
              </div>
            </div>
          </details>
          {repository?.remoteUrl
            ? <a className="changes-repo-link" href={repository.remoteUrl.replace(/\.git$/, "")} target="_blank" rel="noreferrer">{repository.remoteUrl.replace(/^https?:\/\//, "").replace(/\.git$/, "")}</a>
            : <span className="changes-repo-hint">{t("changes.localHistoryHint")}</span>}
        </div>
        <div className="changes-repo-state">
          {repository?.connected
            ? <span className={"changes-state " + (!pushAllowed || repository.lastPushError ? "warn" : "ok")} title={pushAllowed ? undefined : pushBlockedReason}>
                {!pushAllowed || repository.lastPushError ? <CloudOff size={12}/> : <CloudUpload size={12}/>}
                {!pushAllowed ? t("changes.pushClosedState") : pushState?.text ?? t("changes.readyToPush")}
              </span>
            : <span className="changes-state muted">{t("changes.localHistory")}</span>}
        </div>
      </div>

      {repository && !repository.connected && <div className="changes-connect">
        <div className="changes-connect-text">
          <strong>{t("changes.notConnected", { provider: providerName })}</strong>
          <span>{pushAllowed
            ? t("changes.connectHintPush", { branch: repository.branch })
            : t("changes.connectHintFree")}</span>
        </div>
        {!pushAllowed
          ? <span className="changes-tariff-note">{t("changes.tariffNote")}</span>
          : gitHub?.connected
            ? <div className="changes-connect-form">
                <input value={repoName} onChange={event => setRepoName(event.target.value)} placeholder={t("changes.repoNamePlaceholder")} maxLength={100} aria-label={t("changes.repoNameAria", { provider: providerName })}/>
                <button className="send-button" onClick={() => void createRepository()} disabled={Boolean(busy)}>{busy === "repository" ? t("changes.creating") : t("changes.createAndPush")}</button>
              </div>
            : <button className="ghost-button changes-connect-button" onClick={() => { window.location.href = apiUrl("/api/github/connect?origin=" + encodeURIComponent(window.location.origin)); }}>{t("changes.connectGithub")}</button>}
      </div>}

      {notice && <div className={"changes-notice " + notice.kind} role="status">{notice.text}</div>}
      {error && <div className="changes-notice warn" role="alert">{error}</div>}
      {loading && !data && <div className="changes-empty">{t("changes.loading")}</div>}

      {!loading && data && <div className="git-card">
        <div className="git-card-head">
          <div className="git-card-title"><FileCode size={13}/> {t("changes.worktree")} <b>{changedFiles.length}</b>{statsReady && <span className="git-review-total" title={t("changes.linesAddedTitle")}><span className="add">+{totalAdditions}</span><span className="del">−{totalDeletions}</span></span>}<Hint label={t("changes.worktreeHintLabel")}>{t("changes.worktreeHint")}</Hint></div>
          {changedFiles.length > 0 && <div className="git-card-tools">
            <button className="git-link-button" onClick={() => setSelected(new Set(changedFiles.map(file => file.path)))}>{t("changes.selectAll")}</button>
            {selected.size > 0 && <button className="git-link-button" onClick={() => setSelected(new Set())}>{t("changes.clearSelection")}</button>}
          </div>}
        </div>
        {!changedFiles.length
          ? <div className="git-clean"><Check size={13}/> {t("changes.clean")}</div>
          : <>
              <ul className="git-change-list">
                {changedFiles.map(file => {
                  const key = "worktree:" + file.path;
                  const open = openDiff === key;
                  return <li className="git-change" key={file.path}>
                    <label className="git-check" title={t("changes.includeTitle")}>
                      <input type="checkbox" checked={selected.has(file.path)} onChange={() => toggleSelected(file.path)} aria-label={t("changes.includeNamed", { path: file.path })}/>
                      <span className={"git-status " + file.status} title={t(statusLabel[file.status])}>{fileMark[file.status]}</span>
                    </label>
                    <button className="git-change-path" onClick={() => void showDiff(key, file.path)} title={t("changes.showDiff")}>
                      <span>{file.path}</span>
                      <span className={"git-status-text " + file.status}>{t(statusLabel[file.status])}</span>
                      {typeof file.additions === "number" && <span className="git-file-stats" title={t("changes.linesAddedTitle")}>
                        <span className="add">+{file.additions}</span><span className="del">−{file.deletions ?? 0}</span>
                      </span>}
                    </button>
                    <button className="git-diff-toggle" onClick={() => void showDiff(key, file.path)} aria-expanded={open} title={open ? t("changes.hideDiff") : t("changes.showDiff")}>
                      {open ? <ChevronDown size={13}/> : <ChevronDown size={13} className="git-chevron-right"/>}
                    </button>
                    {open && <div className="git-diff-wrap"><DiffView diff={diffs[key] ?? { loading: true, patch: "" }} path={file.path}/></div>}
                  </li>;
                })}
              </ul>
              <div className="git-commit">
                <textarea
                  value={message}
                  onChange={event => setMessage(event.target.value)}
                  placeholder={t("changes.commitPlaceholder")}
                  maxLength={500}
                  rows={2}
                  aria-label={t("changes.commitAria")}
                />
                <div className="git-commit-actions">
                  {pushAllowed
                    ? <label className={"git-push-choice" + (repository?.connected ? "" : " disabled")} title={repository?.connected ? t("changes.pushAfterTitle") : t("changes.pushAfterNoRepo")}>
                        <input type="checkbox" checked={pushAfter} onChange={event => setPushAfter(event.target.checked)} disabled={!repository?.connected}/>
                        <Send size={11}/> {t("changes.pushAfter")}
                      </label>
                    : <span className="git-push-locked" title={pushBlockedReason}><CloudOff size={11}/> {t("changes.pushLocked")}</span>}
                  <span className="git-selected">{t("changes.selectedCount", { selected: selectedFiles.length, total: changedFiles.length, files: filesLabel(changedFiles.length) })}</span>
                  <button className="git-commit-btn" onClick={() => void commit()} disabled={!canCommit}>
                    {busy === "commit" ? <><Loader2 size={12} className="spin"/> {t("changes.committing")}</> : pushAllowed && pushAfter && repository?.connected ? t("changes.commitAndPush") : t("changes.commit")}
                  </button>
                </div>
              </div>
            </>}
      </div>}

      <div className="git-card git-history-card">
        <div className="git-card-head">
          <div className="git-card-title"><History size={13}/> {t("changes.history")} <b>{checkpoints.length}</b><Hint label={t("changes.historyHintLabel")}>{t("changes.historyHint")}</Hint></div>
          <span className="git-card-hint">{headline}</span>
        </div>

        {!loading && data && !data.initialized && <div className="changes-empty">
          <History size={22}/>
          <strong>{t("changes.historyEmptyTitle")}</strong>
          <span>{t("changes.historyEmptyText")}</span>
        </div>}

        {data?.initialized && !checkpoints.length && <div className="changes-empty"><History size={22}/><strong>{t("changes.noPointsTitle")}</strong><span>{t("changes.noPointsText")}</span></div>}

        {checkpoints.length > 0 && <ol className="changes-list">
          {checkpoints.map(checkpoint => {
            const isCurrent = checkpoint.sha === currentSha;
            const open = expanded === checkpoint.sha;
            return <li className={"change-item" + (isCurrent ? " current" : "")} key={checkpoint.sha}>
              <span className={"change-dot " + checkpoint.kind} aria-hidden="true"/>
              <div className="change-body">
                <div className="change-head">
                  <span className="change-subject" title={checkpoint.subject}>{checkpoint.subject}</span>
                  <span className={"change-kind " + checkpoint.kind}>{t(kindLabel[checkpoint.kind])}</span>
                  {isCurrent && <span className="change-kind current">{t("changes.current")}</span>}
                  {checkpoint.pushed
                    ? <span className="change-push ok" title={t("changes.pushedTitle", { provider: providerName })}><CloudUpload size={11}/> {t("changes.inProvider", { provider: providerName })}</span>
                    : repository?.connected
                      ? <span className="change-push pending" title={t("changes.notPushedTitle")}><CloudOff size={11}/> {t("changes.notPushed")}</span>
                      : null}
                </div>
                <div className="change-meta">
                  <code>{checkpoint.shortSha}</code>
                  <span>{formatTime(checkpoint.createdAt)}</span>
                  <span>{filesLabel(checkpoint.filesChanged)}</span>
                  {checkpoint.revertedTo && <span className="change-reverted">{t("changes.reverted", { sha: checkpoint.revertedTo.slice(0, 7) })}</span>}
                </div>
                {checkpoint.files.length > 0 && open && <ul className="change-files git-history-files">
                  {checkpoint.files.map(file => {
                    const key = checkpoint.sha + ":" + file.path;
                    const fileOpen = openDiff === key;
                    const loaded = diffs[key];
                    return <li className="git-history-file" key={file.status + file.path}>
                      <button className="change-file git-history-file-button" onClick={() => void showDiff(key, file.path, checkpoint.sha)} aria-expanded={fileOpen}>
                        <span className={"change-file-mark " + file.status}>{fileMark[file.status]}</span>
                        <span className="change-file-path">{file.path}</span>
                        {typeof loaded?.additions === "number" && <span className="git-file-stats" title={t("changes.linesAddedTitle")}>
                          <span className="add">+{loaded.additions}</span><span className="del">−{loaded.deletions ?? 0}</span>
                        </span>}
                        <ChevronDown size={11} className={fileOpen ? "" : "git-chevron-right"}/>
                      </button>
                      {fileOpen && <div className="git-diff-wrap"><DiffView diff={loaded ?? { loading: true, patch: "" }} path={file.path}/></div>}
                    </li>;
                  })}
                  {checkpoint.filesChanged > checkpoint.files.length && <li className="change-file more">{t("changes.moreFiles", { count: checkpoint.filesChanged - checkpoint.files.length })}</li>}
                </ul>}
                <div className="change-actions">
                  {checkpoint.files.length > 0 && <button className="ghost-button change-toggle" onClick={() => setExpanded(open ? "" : checkpoint.sha)}>
                    <FileCode size={13}/> {open ? t("changes.hideFiles") : t("changes.filesNamed", { count: checkpoint.filesChanged })}
                  </button>}
                  {!isCurrent && <button
                    className={"ghost-button change-rollback" + (confirming === checkpoint.sha ? " confirming" : "")}
                    onClick={() => void rollback(checkpoint)}
                    disabled={Boolean(busy)}
                    title={t("changes.rollbackTitle", { sha: checkpoint.shortSha })}
                  >
                    <RotateCcw size={13}/> {confirming === checkpoint.sha ? t("changes.rollbackConfirm") : t("changes.rollback")}
                  </button>}
                  {checkpoint.url && <a className="change-link" href={checkpoint.url} target="_blank" rel="noreferrer">{t("changes.commitLink")} <ExternalLink size={11}/></a>}
                </div>
                {confirming === checkpoint.sha && <div className="change-confirm-hint">
                  <AlertTriangle size={12}/> {t("changes.rollbackHint", { provider: providerName })}
                </div>}
              </div>
            </li>;
          })}
        </ol>}

        {data?.initialized && checkpoints.length > 0 && <p className="changes-footnote">{t("changes.footnote", { headline })}</p>}
      </div>
    </div>
  </section>;
}
