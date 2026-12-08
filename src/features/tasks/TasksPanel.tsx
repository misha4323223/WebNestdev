import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, ListChecks, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { addProjectTasks, getProjectTasks, removeProjectTask, toggleProjectTask, type ProjectTask, type ProjectTasks } from "../../lib/project-api";
import { copyText } from "../../lib/clipboard";
import { Hint } from "../../components/Hint";
import { NestLoader } from "../../components/NestLoader";
import { useI18n } from "../../lib/i18n/use-i18n";

type TaskGroup = { key: string; title: string; tasks: ProjectTask[] };

export function TasksPanel({ projectId, reloadToken = 0 }: { projectId: string; reloadToken?: number }) {
  const { t } = useI18n();
  const [data, setData] = useState<ProjectTasks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyLine, setBusyLine] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [undo, setUndo] = useState<ProjectTask | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const copiedTimer = useRef<number | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const undoTimer = useRef<number | null>(null);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3200);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getProjectTasks(projectId));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.tasks.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [projectId, t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken is a trigger: a manual refresh re-reads the same project
  useEffect(() => { void load(); }, [load, reloadToken]);

  useEffect(() => () => {
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
  }, []);

  const groups = useMemo(() => {
    const order: TaskGroup[] = [];
    const byKey = new Map<string, TaskGroup>();
    for (const task of data?.tasks ?? []) {
      const key = task.section ?? "";
      let group = byKey.get(key);
      if (!group) {
        group = { key, title: task.section ?? t("workspace.tasks.noSection"), tasks: [] };
        byKey.set(key, group);
        order.push(group);
      }
      group.tasks.push(task);
    }
    return order;
  }, [data, t]);

  const progress = data && data.total > 0 ? Math.round(data.done / data.total * 100) : 0;
  const left = data ? data.total - data.done : 0;
  const showGroupHead = groups.length > 1 || Boolean(groups[0]?.key);

  function update(next: ProjectTasks) {
    setData(next);
    setError("");
  }

  async function toggle(task: ProjectTask) {
    if (!data || busyLine !== null) return;
    const done = !task.done;
    const optimistic: ProjectTasks = {
      ...data,
      tasks: data.tasks.map(item => item.line === task.line ? { ...item, done } : item),
      done: data.done + (done ? 1 : -1),
    };
    update(optimistic);
    setBusyLine(task.line);
    try {
      update(await toggleProjectTask(projectId, { line: task.line, done, revision: data.revision }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.tasks.toggleFailed"));
      await load();
    } finally {
      setBusyLine(null);
    }
  }

  async function remove(task: ProjectTask) {
    if (!data || busyLine !== null) return;
    setBusyLine(task.line);
    setError("");
    try {
      update(await removeProjectTask(projectId, { line: task.line, revision: data.revision }));
      setUndo(task);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      undoTimer.current = window.setTimeout(() => setUndo(null), 9000);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.tasks.deleteFailed"));
      await load();
    } finally {
      setBusyLine(null);
    }
  }

  async function undoRemove() {
    if (!undo || !data) return;
    const task = undo;
    setUndo(null);
    setBusyLine(task.line);
    setError("");
    try {
      update(await addProjectTasks(projectId, {
        items: [{ title: task.title, section: task.section ?? undefined, done: task.done }],
        revision: data.revision,
      }));
      showNotice(t("workspace.tasks.restored"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.tasks.restoreFailed"));
      await load();
    } finally {
      setBusyLine(null);
    }
  }

  async function add() {
    const title = draft.trim();
    if (!title || !data && loading || adding) return;
    setAdding(true);
    setError("");
    try {
      const next = await addProjectTasks(projectId, {
        items: [{ title }],
        ...(data?.revision ? { revision: data.revision } : {}),
      });
      update(next);
      setDraft("");
      if (!next.added) showNotice(t("workspace.tasks.existsNotice"));
      else showNotice(t("workspace.tasks.addedNotice"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("workspace.tasks.addFailed"));
    } finally {
      setAdding(false);
    }
  }

  async function copy() {
    if (!data) return;
    const copiedOk = await copyText(data.markdown);
    if (!copiedOk) {
      setError(t("workspace.tasks.copyFailed"));
      return;
    }
    setCopied(true);
    showNotice(t("workspace.tasks.copiedNotice"));
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1800);
  }

  return <section className="tasks-panel">
    <div className="panel-title tasks-head">
      <div className="tasks-title">
        <span className="eyebrow">{t("workspace.tasks.eyebrow")}</span>
        <span className="panel-title-strong">
          <strong>{t("workspace.tasks.title")}</strong>
          <Hint label={t("workspace.tasks.hintLabel")}>{t("workspace.tasks.hint")}</Hint>
        </span>
      </div>
      <div className="tasks-actions">
        <button className="icon-button" onClick={() => void load()} disabled={loading} title={t("workspace.tasks.refresh")} aria-label={t("workspace.tasks.refresh")}>
          <RefreshCw size={14} className={loading ? "spin" : ""}/>
        </button>
        <button className="ghost-button tasks-copy" onClick={() => void copy()} disabled={!data?.exists} title={t("workspace.tasks.copyTitle")}>
          <Copy size={13}/><span>{copied ? t("workspace.tasks.copied") : t("workspace.tasks.copy")}</span>
        </button>
      </div>
    </div>

    {error && <div className="tasks-error" role="alert">
      <span>{error}</span>
      <button className="ghost-button" onClick={() => void load()}>{t("workspace.tasks.refresh")}</button>
    </div>}
    {notice && <div className="tasks-notice" role="status">{notice}</div>}

    <div className="tasks-scroll">
      <div className="tasks-inner">
        {loading && !data
          ? <div className="tasks-loading"><NestLoader size={32} label={t("workspace.tasks.loading")}/><span>{t("workspace.tasks.loadingText")}</span></div>
          : data
            ? <>
                {data.total > 0 && <div className={"tasks-summary" + (left === 0 ? " complete" : "")}>
                  <div className="tasks-summary-head"><span>{t("workspace.tasks.done")}</span><strong>{t("workspace.tasks.doneOf", { done: data.done, total: data.total })}</strong></div>
                  <div className="tasks-progress" role="progressbar" aria-valuemin={0} aria-valuemax={data.total} aria-valuenow={data.done} aria-label={t("workspace.tasks.progress")}>
                    <span style={{ width: progress + "%" }}/>
                  </div>
                  <div className="tasks-summary-foot">
                    <span>{left === 0 ? t("workspace.tasks.allDone") : t("workspace.tasks.left", { count: left })}</span>
                    <code>{data.file}</code>
                  </div>
                </div>}

                {data.total === 0
                  ? <div className="tasks-empty">
                      <div className="tasks-empty-icon"><ListChecks size={25}/></div>
                      <strong>{t("workspace.tasks.emptyTitle")}</strong>
                      <span>{t("workspace.tasks.emptyText")}</span>
                    </div>
                  : groups.map(group => <div className="tasks-group" key={group.key || "root"}>
                      {showGroupHead && <div className="tasks-group-head">
                        <span>{group.title}</span>
                        <small>{t("workspace.tasks.groupCount", { done: group.tasks.filter(task => task.done).length, total: group.tasks.length })}</small>
                      </div>}
                      <ul className="tasks-list">
                        {group.tasks.map(task => <li className={"task-row" + (task.done ? " done" : "")} key={task.line}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={task.done}
                            className={"task-check" + (task.done ? " checked" : "")}
                            disabled={busyLine !== null}
                            onClick={() => void toggle(task)}
                            title={task.done ? t("workspace.tasks.markUndone") : t("workspace.tasks.markDone")}
                            aria-label={task.done ? t("workspace.tasks.markUndoneNamed", { title: task.title }) : t("workspace.tasks.markDoneNamed", { title: task.title })}
                          >
                            {busyLine === task.line
                              ? <Loader2 size={11} className="spin"/>
                              : task.done ? <Check size={11}/> : null}
                          </button>
                          <span className="task-text" style={{ paddingLeft: (task.depth ?? 0) * 14 }}>{task.title}</span>
                          <button className="icon-button task-delete" onClick={() => void remove(task)} disabled={busyLine !== null} title={t("workspace.tasks.delete")} aria-label={t("workspace.tasks.deleteNamed", { title: task.title })}>
                            <Trash2 size={12}/>
                          </button>
                        </li>)}
                      </ul>
                    </div>)}

                <p className="tasks-source">
                  {t("workspace.tasks.sourceLead")} <code>TASKS.md</code> {t("workspace.tasks.sourceTail")}
                </p>
              </>
            : <div className="tasks-empty">
                <div className="tasks-empty-icon"><ListChecks size={25}/></div>
                <strong>{t("workspace.tasks.loadFailed")}</strong>
                <span>{t("workspace.tasks.retryHint")}</span>
              </div>}
      </div>
    </div>

    {undo && <div className="tasks-undo" role="status">
      <span>{t("workspace.tasks.removedNotice")}</span>
      <button className="ghost-button" onClick={() => void undoRemove()}>{t("workspace.tasks.restore")}</button>
      <button className="icon-button" onClick={() => setUndo(null)} title={t("workspace.tasks.hide")} aria-label={t("workspace.tasks.hide")}><X size={12}/></button>
    </div>}

    <div className="tasks-compose">
      <input
        ref={inputRef}
        value={draft}
        onChange={event => { setDraft(event.target.value); setError(""); }}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void add(); } }}
        placeholder={t("workspace.tasks.newPlaceholder")}
        aria-label={t("workspace.tasks.newPlaceholder")}
        maxLength={500}
        spellCheck={false}
      />
      <button className="send-button tasks-add" onClick={() => void add()} disabled={!draft.trim() || adding || (loading && !data)} title={adding ? t("workspace.tasks.adding") : t("workspace.tasks.add")} aria-label={adding ? t("workspace.tasks.adding") : t("workspace.tasks.add")}>
        {adding ? <Loader2 size={15} className="spin"/> : <Plus size={16}/>}
      </button>
    </div>
  </section>;
}
