import { useEffect, useRef, useState, type UIEvent } from "react";
import { stepParts } from "./step-parts";
import { useStickToBottom } from "./use-stick-to-bottom";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Copy,
  Download,
  Eye,
  FileSymlink,
  FileText,
  Film,
  FlaskConical,
  ImagePlus,
  FolderOpen,
  FolderTree,
  Gauge,
  GitBranch,
  Globe,
  KeyRound,
  LayoutPanelTop,
  ListChecks,
  ListTree,
  LoaderCircle,
  MonitorCheck,
  MousePointerClick,
  Newspaper,
  Package,
  PowerOff,
  Rocket,
  ScanSearch,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench,
} from "lucide-react";
import type { AgentAction, ChatMessage, PlanState } from "../../lib/types";
import { NestLoader } from "../../components/NestLoader";
import { PulseTrace } from "../../components/PulseTrace";
import { commandLines, diffLines, fileLines, previewToText, readLines, textLines, type CodePreview } from "./agent-diff";
import { t as tr, tp as trp, formatNumber } from "../../lib/i18n/translate";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

type IconComponent = typeof Globe;
type ActionEntry = { icon: IconComponent; labelKey: MessageKey };
type ActionDescriptor = { icon: IconComponent; label: string };

/**
 * What the user sees for each tool: a planet for browsing the web, a wrench for writing
 * code, a file for reading one, a terminal for commands. Unmapped tools still get an
 * icon from the prefix rules, so a row never renders empty.
 */
const TOOL_ICONS: Record<string, ActionEntry> = {
  "fs.list": { icon: FolderTree, labelKey: "agent.tool.fs.list" },
  "fs.read": { icon: FileText, labelKey: "agent.tool.fs.read" },
  "fs.grep": { icon: Search, labelKey: "agent.tool.fs.grep" },
  "fs.outline": { icon: ListTree, labelKey: "agent.tool.fs.outline" },
  "fs.write": { icon: Wrench, labelKey: "agent.tool.fs.write" },
  "fs.edit": { icon: Wrench, labelKey: "agent.tool.fs.edit" },
  "fs.rename": { icon: FileSymlink, labelKey: "agent.tool.fs.rename" },
  "fs.delete": { icon: Trash2, labelKey: "agent.tool.fs.delete" },
  "terminal.exec": { icon: SquareTerminal, labelKey: "agent.tool.terminal.exec" },
  "npm.install": { icon: Package, labelKey: "agent.tool.npm.install" },
  "pip.install": { icon: Package, labelKey: "agent.tool.pip.install" },
  "net.request": { icon: Send, labelKey: "agent.tool.net.request" },
  "net.download": { icon: Download, labelKey: "agent.tool.net.download" },
  "image.generate": { icon: ImagePlus, labelKey: "agent.tool.image.generate" },
  "video.generate": { icon: Film, labelKey: "agent.tool.video.generate" },
  "image.inspect": { icon: Eye, labelKey: "agent.tool.image.inspect" },
  "project.check": { icon: ShieldCheck, labelKey: "agent.tool.project.check" },
  "project.test": { icon: FlaskConical, labelKey: "agent.tool.project.test" },
  "project.assets": { icon: FolderTree, labelKey: "agent.tool.project.assets" },
  "browser.perf": { icon: Gauge, labelKey: "agent.tool.browser.perf" },
  "preview.start": { icon: Rocket, labelKey: "agent.tool.preview.start" },
  "preview.stop": { icon: PowerOff, labelKey: "agent.tool.preview.stop" },
  "project.verify": { icon: ShieldCheck, labelKey: "agent.tool.project.verify" },
  "verification.waive": { icon: ShieldCheck, labelKey: "agent.tool.verification.waive" },
  "browser.open": { icon: Globe, labelKey: "agent.tool.browser.open" },
  "browser.inspect": { icon: ScanSearch, labelKey: "agent.tool.browser.inspect" },
  "browser.runtime": { icon: MonitorCheck, labelKey: "agent.tool.browser.runtime" },
  "browser.scenario": { icon: MousePointerClick, labelKey: "agent.tool.browser.scenario" },
  // Поиск и чтение страниц — тот же интернет, но разные действия: лупа и газета, как у остальных
  // инструментов, чтобы в списке было видно, что агент искал, а что читал найденное.
  "web.search": { icon: Search, labelKey: "agent.tool.web.search" },
  "web.read": { icon: Newspaper, labelKey: "agent.tool.web.read" },
  "agent.scout": { icon: ScanSearch, labelKey: "agent.tool.agent.scout" },
  "plan.update": { icon: ListChecks, labelKey: "agent.tool.plan.update" },
  "ui.render": { icon: LayoutPanelTop, labelKey: "agent.tool.ui.render" },
  "secrets.request": { icon: KeyRound, labelKey: "agent.tool.secrets.request" },
};

const PREFIX_ICONS: Array<[string, ActionEntry]> = [
  ["git.", { icon: GitBranch, labelKey: "agent.tool.prefix.git" }],
  ["browser.", { icon: Globe, labelKey: "agent.tool.prefix.browser" }],
  ["preview.", { icon: Rocket, labelKey: "agent.tool.prefix.preview" }],
  ["project.", { icon: FolderOpen, labelKey: "agent.tool.prefix.project" }],
  ["web.", { icon: Search, labelKey: "agent.tool.prefix.web" }],
  ["net.", { icon: Globe, labelKey: "agent.tool.prefix.net" }],
  ["fs.", { icon: FileText, labelKey: "agent.tool.prefix.fs" }],
];

const FALLBACK_ICON: ActionEntry = { icon: Sparkles, labelKey: "agent.tool.fallback" };

export function describeAction(name: string): ActionDescriptor {
  const entry = TOOL_ICONS[name] ?? PREFIX_ICONS.find(([prefix]) => name.startsWith(prefix))?.[1] ?? FALLBACK_ICON;
  return { icon: entry.icon, label: tr(entry.labelKey) };
}

/** One short line describing what the action touched: a path, a command, a url, a package. */
export function actionTarget(name: string, input: unknown): string {
  const value = (input ?? {}) as Record<string, unknown>;
  const text = (candidate: unknown) => (typeof candidate === "string" ? candidate.trim() : "");

  if (name === "fs.rename") {
    const from = text(value.from);
    const to = text(value.to);
    if (from || to) return [from, to].filter(Boolean).join(" → ");
  }
  // В строке поиска важнее сам шаблон, а путь — только место, где искали.
  if (name === "fs.grep") {
    const pattern = text(value.pattern);
    if (pattern) return tr("agent.action.grep", { pattern, path: text(value.path) || tr("agent.action.projectFallback") });
  }
  if (name === "ui.render") return tr("agent.action.uiRender");
  // У тестов нет одного пути: в строке видно, сколько изменённых файлов они затрагивают,
  // иначе человек читал бы имя служебного ключа `changed`.
  if (name === "project.test") {
    const changed = Array.isArray(value.changed) ? value.changed.map(text).filter(Boolean) : [];
    if (changed.length) return tr("agent.action.changedFiles", { count: changed.length });
    const script = text(value.script);
    if (script) return script;
  }
  if (name === "npm.install") {
    const packages = [value.packages, value.dependencies].find(Array.isArray) as unknown[] | undefined;
    const list = (packages ?? []).map(text).filter(Boolean);
    if (list.length) return list.join(", ");
  }
  // `question` — строка инструмента question.ask: в списке действий видно, о чём агент спросил,
  // а не безымянный набор ключей.
  for (const key of ["command", "path", "url", "query", "prompt", "task", "question", "message", "branch", "name", "title", "variable"]) {
    const candidate = text(value[key]);
    if (candidate) return candidate;
  }
  const keys = Object.keys(value);
  return keys.length ? "{" + keys.slice(0, 4).join(", ") + "}" : "";
}

/**
 * The actions of a past run are rebuilt from the conversation itself: every assistant
 * turn keeps the tool calls it made, and every tool call keeps its result as a separate
 * message. That is why the action list survives a reload instead of living only in the
 * browser tab that watched the run.
 */
export function deriveActions(messages: ChatMessage[]): AgentAction[] {
  const results = new Map<string, { status: "done" | "failed" | "skipped"; output: unknown }>();
  for (const message of messages) {
    // A tool result is its own `tool` turn, keyed by the call it answers. Reading it from an
    // assistant turn left every restored action without a result — and therefore without the
    // content or the diff its expanded row is supposed to show.
    if (message.role !== "tool" || !message.tool_call_id) continue;
    const parsed = parseToolResult(message.content);
    results.set(message.tool_call_id, { status: actionStatusOf(parsed), output: parsed });
  }
  const actions: AgentAction[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      if (call.name === "plan.update") continue;
      const result = results.get(call.id);
      const before = call.name === "fs.write" || call.name === "fs.edit" || call.name === "fs.delete"
        ? knownFileContent(actions, filePathOf(call.arguments))
        : undefined;
      actions.push({
        id: call.id,
        name: call.name,
        target: actionTarget(call.name, call.arguments).slice(0, 200),
        // A call without a stored result was interrupted: it is not reported as done.
        status: !result ? "running" : result.status,
        startedAt: 0,
        input: call.arguments,
        ...(result ? { output: result.output } : {}),
        ...(before !== undefined ? { before } : {}),
      });
    }
  }
  return actions;
}

function parseToolResult(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return content;
  }
}

/** Картинка, ролик или финальный снимок страницы, который агент показал в переписке. */
export type ChatImage={url:string;path:string;prompt:string;pageUrl?:string;kind?:"image"|"screenshot"|"video"};

/** Картинка из бакета приходит абсолютным URL, старые сохранённые картинки — маршрутом проекта. */
function isOwnImageUrl(url:string){return url.startsWith("/api/projects/")||/^https?:\/\//i.test(url);}

/**
 * Картинки, показанные в чате: инструмент `image.generate` получает их адрес и пометку
 * `shownInChat`, и только тогда человек видит изображение под ответом. Источник — сохранённые
 * результаты вызовов, поэтому картинка остаётся в истории и после перезагрузки, а не живёт
 * только в событии текущего запуска. Картинки, нарисованные для самого проекта, сюда не попадают.
 */
export function chatImagesByMessage(messages: ChatMessage[]): Map<ChatMessage, ChatImage[]> {
  const results = new Map<string, unknown>();
  for (const message of messages) {
    if (message.role !== "tool" || !message.tool_call_id) continue;
    results.set(message.tool_call_id, parseToolResult(message.content));
  }
  const images = new Map<ChatMessage, ChatImage[]>();
  /** Ход с вызовом инструмента часто без текста: картинка принадлежит следующему ответу модели. */
  const answerAfter = (index: number) => {
    for (let next = index + 1; next < messages.length; next++) {
      const candidate = messages[next];
      if (candidate.role === "user") break;
      if (candidate.role === "assistant" && candidate.content.trim() && !candidate.tool_calls?.length) return next;
    }
    return index;
  };
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role !== "assistant" || !message.tool_calls?.length) continue;
    for (const call of message.tool_calls) {
      const output = asRecord(results.get(call.id));
      if (output.shownInChat !== true) continue;
      const owner = messages[answerAfter(index)];
      const shown = images.get(owner) ?? [];
      if (call.name === "image.generate") {
        const url = stringValue(output.url);
        if (!isOwnImageUrl(url)) continue;
        shown.push({ url, path: stringValue(output.name)||stringValue(output.path), prompt: stringValue(asRecord(call.arguments).prompt) });
        images.set(owner, shown);
        continue;
      }
      // Ролик показывается тем же списком, что и картинки: под ответом появляется плеер.
      if (call.name === "video.generate") {
        const url = stringValue(output.url);
        if (!isOwnImageUrl(url)) continue;
        shown.push({
          url,
          path: stringValue(output.name)||stringValue(output.path),
          prompt: stringValue(asRecord(call.arguments).prompt),
          kind: "video" as const,
        });
        images.set(owner, shown);
      }
      // browser.screenshot сохраняет путь и загружает PNG в бакет; в чат попадает только
      // кадр с явной пометкой show:true, а не каждый диагностический снимок.
      if (call.name === "browser.screenshot") {
        const screenshot = asRecord(output.screenshot);
        const url = stringValue(screenshot.bucketUrl)||stringValue(output.bucketUrl)||stringValue(screenshot.url);
        if (!isOwnImageUrl(url)) continue;
        const pageUrl = stringValue(output.pageUrl);
        shown.push({
          url,
          path: stringValue(screenshot.path)||stringValue(output.path),
          prompt: tr("agent.image.screenshot", { viewport: stringValue(output.viewport)||"desktop" }),
          ...(isOwnImageUrl(pageUrl) ? { pageUrl } : {}),
          kind: "screenshot" as const,
        });
        images.set(owner, shown);
      }
    }
  }
  return images;
}

/** A tool result is a JSON payload; an `error` key means the call itself failed. */
/**
 * How a finished call is shown. `ok: false` with `status: "not_configured"` is a skip: the tool
 * looked and found nothing to run (no test script, no lint config), so the work is not broken.
 * Marking it as a failure painted a normal answer red and hid real errors among them.
 */
export function actionStatusOf(output: unknown): "done" | "failed" | "skipped" {
  if (!output || typeof output !== "object") return "done";
  const value = output as { error?: unknown; ok?: unknown; status?: unknown };
  const bad = ("error" in value && Boolean(value.error)) || value.ok === false;
  if (!bad) return "done";
  return value.status === "not_configured" ? "skipped" : "failed";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function filePathOf(input: unknown) {
  return stringValue(asRecord(input).path).replace(/^\.\//, "");
}

/**
 * The last full content of a file from earlier actions. A read window that starts at zero
 * and is not truncated is complete; a write carries the full new file.
 */
export function knownFileContent(actions: AgentAction[], path: string): string | undefined {
  const normalized = path.replace(/^\.\//, "");
  if (!normalized) return undefined;
  for (let index = actions.length - 1; index >= 0; index--) {
    const action = actions[index];
    if (action.status === "failed" || filePathOf(action.input) !== normalized) continue;
    if (action.name === "fs.write") {
      const content = asRecord(action.input).content;
      if (typeof content === "string") return content;
    }
    if (action.name === "fs.edit") {
      const base = knownFileContent(actions.slice(0, index), normalized);
      return base === undefined ? undefined : applyTextEdit(base, action.input);
    }
    if (action.name === "fs.read") {
      const output = asRecord(action.output);
      // A cached read is deliberately only the beginning of the window; it must not be used as
      // the previous full version when the panel builds a diff for the next write or edit.
      if (output.cached === true) continue;
      if (output.offset === 0 && output.truncated === false && typeof output.content === "string") return output.content;
    }
    // A later deletion means the file did not exist when the current action started: the
    // next write creates it again, so its previous content is known to be empty.
    if (action.name === "fs.delete") return "";
  }
  return undefined;
}

/** Apply the exact fragment of an `fs.edit` to a known earlier version, for the diff preview. */
function applyTextEdit(content: string, input: unknown) {
  const value = asRecord(input);
  const oldText = stringValue(value.oldText);
  const newText = stringValue(value.newText);
  if (!oldText) return undefined;
  if (value.replaceAll === true) return content.split(oldText).join(newText);
  const at = content.indexOf(oldText);
  return at < 0 ? undefined : content.slice(0, at) + newText + content.slice(at + oldText.length);
}

/** Content the action is about to replace, change or remove, when an earlier action read it. */
export function contentBefore(actions: AgentAction[], name: string, input: unknown): string | undefined {
  if (name !== "fs.write" && name !== "fs.edit" && name !== "fs.delete") return undefined;
  return knownFileContent(actions, filePathOf(input));
}

/**
 * Plans persist in localStorage per conversation, so the panel still shows something
 * when the server plan is missing (an old conversation, or an offline API).
 */
function planKey(conversationId: string) {
  return "webnestdev.plan." + conversationId;
}

export function readPlan(conversationId: string): PlanState | null {
  try {
    const raw = localStorage.getItem(planKey(conversationId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PlanState;
    if (Array.isArray(parsed.items) && parsed.items.length) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function writePlan(conversationId: string, plan: PlanState) {
  try {
    localStorage.setItem(planKey(conversationId), JSON.stringify(plan));
  } catch {
    // storage full or unavailable — plan still shows in-memory for this session
  }
}

/**
 * The two windows of a run that sit next to the composer: the plan and the actions. The model's
 * thinking is not one of them — it belongs to the answer it produced and lives in the message itself.
 */
export type PanelId = "plan" | "actions";
export type PanelState = Record<PanelId, boolean>;
export type PanelToggles = { collapsed: PanelState; onToggle: (id: PanelId) => void };

function RunPanel({ id, icon, title, meta, status, collapsed, onToggle, children }: {
  id: PanelId;
  icon: React.ReactNode;
  title: string;
  meta?: React.ReactNode;
  status?: React.ReactNode;
  children: React.ReactNode;
} & PanelToggles) {
  const open = !collapsed[id];
  return <section className={"run-panel run-panel-" + id + (open ? " run-panel-open" : "")}>
    <button type="button" className="run-panel-head" onClick={() => onToggle(id)} aria-expanded={open}>
      {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
      {icon}
      <strong>{title}</strong>
      {status}
      {meta && <span className="run-panel-meta">{meta}</span>}
    </button>
    {open && <div className="run-panel-body">{children}</div>}
  </section>;
}

export function PlanPanel({ plan, collapsed, onToggle }: { plan: PlanState } & PanelToggles) {
  const { t } = useI18n();
  const done = plan.items.filter(item => item.status === "done").length;
  const total = plan.items.length;
  return <RunPanel
    id="plan"
    icon={<ListChecks size={13}/>}
    title={t("agent.plan.title")}
    meta={t("agent.plan.progress", { done, total })}
    collapsed={collapsed}
    onToggle={onToggle}
  >
    <div className="agent-plan-bar" role="presentation"><span style={{ width: Math.round((done / total) * 100) + "%" }}/></div>
    <ul>
      {plan.items.map((item, index) => <li key={index} className={"plan-item plan-" + item.status}>
        <span className="plan-icon">
          {item.status === "done"
            ? <CircleCheck size={14}/>
            : item.status === "in_progress"
              ? <LoaderCircle size={14} className="agent-spin"/>
              : <CircleDashed size={14}/>}
        </span>
        <span className="plan-text">
          <span className="plan-title">{item.title}</span>
          {item.note && <small className="plan-note">{item.note}</small>}
        </span>
        {item.status === "in_progress" && <span className="plan-now">{t("agent.plan.now")}</span>}
      </li>)}
    </ul>
  </RunPanel>;
}

type ActionDetailData = {
  title: string;
  note?: string;
  preview?: CodePreview;
  copyText?: string;
  empty?: string;
  /** PNG проверки или картинка проекта: тот же адрес, по которому снимок открывает панель «Файлы». */
  imageUrl?: string;
  imageAlt?: string;
  /** Ролик из результата video.generate: показывается плеером, а не картинкой. */
  videoUrl?: string;
};

/**
 * Снимок из результата browser.screenshot / browser.runtime.
 *
 * Сначала берётся копия в бакете, если инструмент её загрузил: она живёт вместе с чатом. Адрес
 * `/api/projects/…/screenshot` читает файл из `.webnestdev/screenshots`, а эта папка намеренно не
 * едет в архив проекта — после пробуждения проекта старые снимки отвечают 404.
 */
function screenshotUrlOf(output: Record<string, unknown> | null) {
  const screenshot = asRecord(output?.screenshot);
  const stored = stringValue(screenshot?.bucketUrl);
  if (stored.startsWith("https://")) return stored;
  const url = stringValue(screenshot?.url);
  return url.startsWith("/api/projects/") ? url : "";
}

/** Картинка из результата image.generate: бакет или старый адрес проекта, не произвольный внешний. */
function generatedImageUrlOf(output: Record<string, unknown> | null) {
  const url = stringValue(output?.url);
  return isOwnImageUrl(url) ? url : "";
}

function prettyValue(value: unknown) {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function changeNote(added: number, removed: number) {
  if (!added && !removed) return tr("agent.detail.unchanged");
  return "+" + added + " · −" + removed;
}

/** What the expanded row shows: a read window, a line diff, a command result or a call payload. */
function actionDetail(action: AgentAction): ActionDetailData {
  const input = asRecord(action.input);
  const output = asRecord(action.output);
  const error = stringValue(output.error);
  if (error) return {
    title: tr("agent.detail.toolError"),
    note: error,
    preview: textLines(error, "error"),
    copyText: error,
  };

  if (action.name === "fs.read") {
    const content = stringValue(output.content);
    if (!content) return {
      title: tr("agent.detail.reading"),
      note: action.status === "running" ? tr("agent.detail.waitingContent") : tr("agent.detail.fileEmpty"),
      empty: action.status === "running" ? tr("agent.detail.readingBody") : tr("agent.detail.emptyBody"),
    };
    const offset = typeof output.offset === "number" ? output.offset : 0;
    const total = typeof output.totalChars === "number" ? output.totalChars : content.length;
    return {
      title: tr("agent.detail.fileContent"),
      note: output.cached === true
        ? tr("agent.detail.cachedNote", { total: formatNumber(total) })
        : tr("agent.detail.windowNote", { offset: formatNumber(offset), total: formatNumber(total) }),
      preview: readLines(content),
      copyText: content,
    };
  }

  if (action.name === "fs.edit") {
    const oldText = stringValue(input.oldText);
    const newText = stringValue(input.newText);
    const diff = diffLines(oldText, newText);
    return {
      title: tr("agent.detail.edit"),
      note: changeNote(diff.added, diff.removed),
      preview: diff,
      copyText: previewToText(diff),
      empty: tr("agent.detail.textUnchanged"),
    };
  }

  if (action.name === "fs.write") {
    const content = stringValue(input.content);
    if (typeof action.before === "string") {
      const diff = diffLines(action.before, content);
      return {
        title: tr("agent.detail.changes"),
        note: changeNote(diff.added, diff.removed),
        preview: diff,
        copyText: previewToText(diff),
        empty: tr("agent.detail.contentUnchanged"),
      };
    }
    return {
      title: tr("agent.detail.newVersion"),
      note: tr("agent.detail.noPrevious"),
      preview: fileLines(content, "add"),
      copyText: content,
    };
  }

  if (action.name === "fs.delete") {
    if (typeof action.before === "string") {
      if (!action.before) return {
        title: tr("agent.detail.deletedContent"),
        note: tr("agent.detail.wasEmpty"),
        empty: tr("agent.detail.wasEmptyBody"),
      };
      const preview = fileLines(action.before, "remove");
      return {
        title: tr("agent.detail.deletedContent"),
        note: "−" + trp("agent.unit.lines", preview.removed),
        preview,
        copyText: action.before,
      };
    }
    return {
      title: tr("agent.detail.fileDeleted"),
      note: tr("agent.detail.deleteNoContent"),
      empty: tr("agent.detail.deleteBody"),
    };
  }

  if (action.name === "fs.rename") {
    const from = stringValue(input.from);
    const to = stringValue(input.to);
    return {
      title: tr("agent.detail.rename"),
      note: from && to ? from + " → " + to : undefined,
      empty: tr(from && to ? "agent.detail.renameNote" : "agent.detail.noPath"),
    };
  }

  if (action.name === "terminal.exec" || action.name === "npm.install") {
    const command = stringValue(input.command) || "npm install";
    const stdout = stringValue(output.stdout);
    const stderr = stringValue(output.stderr);
    if (action.output === undefined) return {
      title: tr("agent.detail.command"),
      note: command,
      empty: tr("agent.detail.waitingCommand"),
      copyText: command,
    };
    const exit = typeof output.exitCode === "number" ? output.exitCode : null;
    return {
      title: tr("agent.detail.command"),
      note: [command, exit !== null ? tr("agent.detail.exitCode", { exit }) : ""].filter(Boolean).join(" · "),
      preview: commandLines(stdout, stderr),
      copyText: [stdout, stderr].filter(Boolean).join("\n"),
      empty: tr("agent.detail.noOutput"),
    };
  }

  if (action.name === "image.generate") {
    const url = generatedImageUrlOf(output);
    if (url) return {
      title: tr("agent.detail.image"),
      note: stringValue(output.name) || stringValue(output.path) || undefined,
      imageUrl: url,
      imageAlt: tr("agent.detail.imageAlt"),
      copyText: url,
    };
  }

  if (action.name === "video.generate") {
    const url = generatedImageUrlOf(output);
    if (url) return {
      title: tr("agent.detail.video"),
      note: stringValue(output.name) || stringValue(output.path) || undefined,
      videoUrl: url,
      copyText: url,
    };
  }

  if (action.name === "fs.list" && Array.isArray(action.output)) {
    const text = action.output.map(item => {
      const entry = asRecord(item);
      const name = stringValue(entry.name);
      return (entry.type === "directory" ? "📁 " : "📄 ") + name;
    }).join("\n");
    return { title: tr("agent.detail.directory"), note: trp("agent.unit.items", action.output.length), preview: textLines(text), copyText: text };
  }

  const payload = action.output !== undefined ? action.output : action.input;
  const text = prettyValue(payload);
  const imageUrl = screenshotUrlOf(output);
  return {
    title: tr(action.output !== undefined ? "agent.detail.result" : "agent.detail.arguments"),
    note: action.status === "running" ? tr("agent.detail.waitingResult") : imageUrl ? tr("agent.detail.screenshot") : undefined,
    preview: text ? textLines(text) : undefined,
    copyText: text || undefined,
    empty: tr("agent.detail.noText"),
    ...(imageUrl ? { imageUrl } : {}),
  };
}

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

/**
 * Снимок, который может исчезнуть: папка `.webnestdev/screenshots` не входит в архив проекта,
 * и после пробуждения проекта старый PNG отвечает 404. Битый `<img>` рисует браузерную иконку и
 * обрезанный alt, и это читается как поломка панели, хотя пропал только временный файл.
 */
function AsyncScreenshot({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (failed) return <p className="action-detail-empty">{tr("agent.detail.screenshotGone")}</p>;
  return <a className="action-screenshot" href={src} target="_blank" rel="noreferrer" title={tr("agent.detail.openScreenshot")}>
    <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)}/>
  </a>;
}

/** Миниатюра в строке действия: если файла нет, строку показываем без картинки. */
function ActionThumb({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (failed) return null;
  return <img className="action-thumb" src={src} alt={alt} loading="lazy" onError={() => setFailed(true)}/>;
}

function ActionDetailView({ action }: { action: AgentAction }) {
  const detail = actionDetail(action);
  const [copied, setCopied] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: action.id is a trigger: opening another action resets the copied state
  useEffect(() => { setCopied(false); }, [action.id]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const lines = detail.preview?.lines.slice(0, 400) ?? [];
  const hidden = detail.preview ? Math.max(0, detail.preview.total - lines.length) : 0;
  return <div className="action-detail">
    <div className="action-detail-head">
      <div className="action-detail-title">
        <strong>{detail.title}</strong>
        {detail.note && <span title={detail.note}>{detail.note}</span>}
      </div>
      {detail.copyText && <button type="button" className="action-copy" onClick={() => { void copyToClipboard(detail.copyText ?? "").then(ok => { if (ok) setCopied(true); }); }} title={tr("agent.detail.copyTitle")}>
        {copied ? <Check size={12}/> : <Copy size={12}/>}{tr(copied ? "agent.message.copied" : "agent.message.copy")}
      </button>}
    </div>
    {detail.imageUrl && <AsyncScreenshot src={detail.imageUrl} alt={detail.imageAlt ?? tr("agent.detail.screenshotAlt")}/>}
    {detail.videoUrl && <div className="action-screenshot">
      <video src={detail.videoUrl} controls preload="metadata" aria-label={tr("agent.image.videoAlt")}/>
    </div>}
    {detail.preview && lines.length > 0 && <div className="action-code" role="region" aria-label={detail.title}>
      {lines.map((line, index) => <div key={line.line + ":" + index} className={"code-line code-" + line.kind}>
        <span className="code-no">{line.line}</span>
        <span className="code-sign">{line.sign}</span>
        <code>{line.text || " "}</code>
      </div>)}
      {hidden > 0 && <div className="action-code-more">{tr("agent.detail.linesShown", { shown: lines.length, total: detail.preview.total })}</div>}
    </div>}
    {detail.empty && (!detail.preview || lines.length === 0) && <p className="action-detail-empty">{detail.empty}</p>}
  </div>;
}

/** «1 действие / 2 действия / 5 действий»: счётчик в шапке читается как фраза, а не как число. */
function actionCountLabel(count: number) {
  return trp("agent.unit.actions", count);
}

/**
 * Действия агента — док под полем ввода, а не панель над ним: это статус текущей работы, и он
 * должен стоять там, где уже находится рука. Разворачивается вверх, поверх переписки, и
 * закрывается нажатием в любом месте вне дока — не только своей стрелкой.
 */
export function ActionsDock({ actions, running, open, onOpenChange }: {
  actions: AgentAction[];
  running: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const failed = actions.filter(action => action.status === "failed").length;
  // В свёрнутой строке показываем не абстрактное «выполняется», а последнее действие агента:
  // так видно, что именно он делает прямо сейчас, не раскрывая весь список.
  const current = [...actions].reverse().find(action => action.status === "running");
  const currentLabel = current ? describeAction(current.name).label + (current.target ? " · " + current.target : "") : t("agent.dock.starting");
  // Открытый список держится у последнего действия: агент пишет сверху вниз, и новое должно быть
  // видно без ручной прокрутки.
  // biome-ignore lint/correctness/useExhaustiveDependencies: actions.length is a trigger: a new action should scroll the open list to the end
  useEffect(() => {
    if (!open) return;
    const box = listRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [open, actions.length]);

  return <>
    {open && <div className="actions-popover" id="agent-actions-popover" role="region" aria-label={t("agent.dock.aria")}>
      <div className="actions-popover-head">
        <span className="eyebrow">{t("agent.dock.eyebrow")}</span>
        <span className="actions-popover-count">{actions.length ? actionCountLabel(actions.length) : t("agent.dock.empty")}</span>
        <button type="button" className="icon-button" onClick={() => onOpenChange(false)} title={t("agent.dock.collapse")} aria-label={t("agent.dock.collapseAria")}><ChevronDown size={14}/></button>
      </div>
      <ul className="actions-popover-list" ref={listRef}>
      {actions.map(action => {
        const { icon: Icon, label } = describeAction(action.name);
        const expanded = openId === action.id;
        const detailId = "action-detail-" + action.id;
        // Снимок виден в самой строке действия: человек не должен раскрывать вызов, чтобы
        // посмотреть, как выглядит страница после проверки.
        // У ролика миниатюры нет: <img> по адресу mp4 показал бы битую картинку.
        const thumbUrl = screenshotUrlOf(asRecord(action.output)) || (action.name === "video.generate" ? "" : generatedImageUrlOf(asRecord(action.output)));
        return <li key={action.id} className={"action-row action-" + action.status + (expanded ? " action-open" : "")}>
          <button type="button" className="action-summary" onClick={() => setOpenId(expanded ? null : action.id)} aria-expanded={expanded} aria-controls={detailId}>
            <span className="action-chevron">{expanded ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}</span>
            <span className="action-icon"><Icon size={13}/></span>
            <span className="action-label">{label}</span>
            {action.target && <code className="action-target" title={action.target}>{action.target}</code>}
            {thumbUrl && <ActionThumb src={thumbUrl} alt={t(action.name === "image.generate" ? "agent.dock.generatedImage" : "agent.detail.screenshot")}/>}
            <span className="action-status">
              {action.status === "running"
                ? <LoaderCircle size={12} className="agent-spin"/>
                : action.status === "failed"
                  ? <CircleAlert size={12}/>
                  : action.status === "skipped"
                    ? <CircleDashed size={12}/>
                    : <CircleCheck size={12}/>}
              {action.status !== "running" && typeof action.durationMs === "number" && <small>{t("agent.unit.seconds", { value: (action.durationMs / 1000).toFixed(1) })}</small>}
            </span>
          </button>
          {expanded && <div id={detailId}><ActionDetailView action={action}/></div>}
        </li>;
      })}
      </ul>
    </div>}
    <button type="button" className={"actions-dock-trigger" + (open ? " open" : "")} onClick={() => onOpenChange(!open)} aria-expanded={open} aria-controls="agent-actions-popover" title={t(open ? "agent.dock.hide" : "agent.dock.show")}>
      <PulseTrace className={running ? "actions-dock-live" : ""}/>
      <strong>{t("agent.dock.title")}</strong>
      {actions.length > 0 && <span className="actions-dock-meta">{actionCountLabel(actions.length)}</span>}
      <span className={"actions-dock-state" + (running ? " live" : "")} aria-live="polite">
        {running
          ? <><i className="actions-dock-pulse"/><span>{currentLabel}</span></>
          : t("agent.dock.done")}
      </span>
      {failed > 0 && <span className="actions-dock-error" title={t("agent.dock.errors", { count: failed })} aria-label={t("agent.dock.errors", { count: failed })}><CircleAlert size={12}/>{failed}</span>}
      <ChevronUp size={13} className="actions-dock-chevron"/>
    </button>
  </>;
}

/**
 * The chain of thought of one answer, shown **above** it — the model thinks first and writes after, so
 * the thinking sits where the answer will appear rather than in a separate window far from the text it
 * explains — and one click folds it away.
 *
 * Строка размышления не спорит с ответом за внимание: это одно слово «Размышление» в цвете темы и
 * стрелка «развернуть». Ни пилюли, ни рамки, ни служебных чисел — развернув, пользователь читает сам
 * поток мыслей; свёрнутая строка лишь говорит, что модель думает.
 *
 * Пока модель не прислала ни строчки размышления, остаётся та же надпись без стрелки: разворачивать
 * нечего. Выбор пользователя сильнее умолчания: если блок свернули руками, он таким и останется.
 */
type ThinkingStep = { id: string; title: string; step?: number; label?: string; repeats?: number; text: string; running?: boolean; children?: ThinkingStep[] };

function countThinkingSteps(steps: ThinkingStep[]): number {
  return steps.reduce((sum, step) => sum + 1 + countThinkingSteps(step.children ?? []), 0);
}

/** Один шаг внутри раскрытого блока размышлений; дочерние узлы уже готовы к субагентам. */
function ThinkingStepView({ step, onManualToggle }: { step: ThinkingStep; onManualToggle?: () => void }) {
  const [open, setOpen] = useState(Boolean(step.running));
  useEffect(() => { if (step.running) setOpen(true); }, [step.running]);
  const parts = stepParts(step);
  return <div className={"thinking-step" + (open ? " thinking-step-open" : "") + (step.running ? " thinking-step-live" : "")}>
    <button type="button" className="thinking-step-head" title={tr(open ? "agent.step.collapse" : "agent.step.expand")} onClick={() => { onManualToggle?.(); setOpen(value => !value); }} aria-expanded={open} aria-label={step.title}>
      {parts
        ? <><span className="thinking-step-index">{parts.index}</span>
          <span className="thinking-step-title">{parts.label}</span>
          {parts.repeats > 0 && <span className="thinking-step-more">+{parts.repeats}</span>}</>
        : <span className="thinking-step-title">{step.title}</span>}
      <span className="thinking-step-toggle"><ChevronDown size={11}/></span>
    </button>
    {open && <div className="thinking-step-body">
      <div className="thinking-step-text">{step.text}{step.running && <span className="thinking-cursor" aria-hidden="true"/>}</div>
      {step.children?.length ? <div className="thinking-step-children">{step.children.map(child => <ThinkingStepView key={child.id} step={child} onManualToggle={onManualToggle}/>)}</div> : null}
    </div>}
  </div>;
}

/** Несколько сохранённых шагов одного запуска: один родительский блок и вложенные подшаги. */
function ThinkingTrace({ steps, running, onReading }: { steps: ThinkingStep[]; running?: boolean; onReading?: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(Boolean(running));
  const [chosen, setChosen] = useState(false);
  const { ref: bodyRef, onScroll, onWheel, release } = useStickToBottom<HTMLDivElement>(Boolean(running && open), steps);
  useEffect(() => { if (!chosen) setOpen(Boolean(running)); }, [running, chosen]);
  // Человек раскрыл старый шаг или отлистал размышления — переписка тоже не должна прыгать вниз.
  const manualToggle = () => { release(); onReading?.(); };
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    onScroll(event);
    const box = event.currentTarget;
    if (box.scrollHeight - box.scrollTop - box.clientHeight > 24) onReading?.();
  };
  return <div className={"thinking thinking-trace" + (open ? " thinking-open" : "") + (running ? " thinking-live" : "")}>
    <button type="button" className="thinking-head" title={t(open ? "agent.thinking.hide" : "agent.thinking.show")} onClick={() => { setChosen(true); setOpen(value => !value); }} aria-expanded={open}>
      {running && <NestLoader size={16} label={t("agent.thinking.loading")} />}
      <span className="thinking-title">{t(running ? "agent.thinking.single" : "agent.thinking.plural")}</span>
      <span className="thinking-count">{trp("agent.unit.steps", countThinkingSteps(steps))}</span>
      <span className="thinking-toggle"><ChevronDown size={12}/></span>
    </button>
    {open && <div className="thinking-body thinking-trace-body" ref={bodyRef} onScroll={handleScroll} onWheel={onWheel}>
      {steps.map(step => <ThinkingStepView key={step.id} step={step} onManualToggle={manualToggle} />)}
    </div>}
  </div>;
}

export function MessageThinking({ text, running, steps, onReading }: {
  text: string;
  /** The answer this block belongs to is being written right now. */
  running?: boolean;
  /** Несколько шагов одного запуска: тогда родительский блок раскрывает вложенные. */
  steps?: ThinkingStep[];
  /** Человек сам отлистал или раскрыл старый шаг: переписка перестаёт следовать за запуском. */
  onReading?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(Boolean(running));
  const [chosen, setChosen] = useState(false);
  const { ref: bodyRef, onScroll, onWheel } = useStickToBottom<HTMLDivElement>(Boolean(running && open), text);
  useEffect(() => { if (!chosen) setOpen(Boolean(running)); }, [running, chosen]);
  // Все hooks вызваны выше: переключение на набор шагов не меняет их порядок.
  if (steps && countThinkingSteps(steps) > 1) return <ThinkingTrace steps={steps} running={running} onReading={onReading} />;
  const said = Boolean(text.trim());
  // Ни строчки размышления — не повод для пустого окна с обещанием: пока модель молчит, видно только
  // слово, которое само пульсирует, пока идёт работа. Разворачивать нечего, поэтому без стрелки.
  if (!said && running) return <div className="thinking-waiting" role="status"><NestLoader size={16} label={tr("agent.thinking.loading")} /><span className="thinking-title">{tr("agent.thinking.single")}</span></div>;
  // A finished turn without thinking says nothing: an empty folded row would only be noise.
  if (!said) return null;
  return <div className={"thinking" + (open ? " thinking-open" : "") + (running ? " thinking-live" : "")}>
    <button type="button" className="thinking-head" title={t(open ? "agent.thinking.hide" : "agent.thinking.show")} onClick={() => { setChosen(true); setOpen(value => !value); }} aria-expanded={open}>
      {running && <NestLoader size={16} label={t("agent.thinking.loading")} />}
      <span className="thinking-title">{t(running ? "agent.thinking.single" : "agent.thinking.plural")}</span>
      <span className="thinking-toggle"><ChevronDown size={12}/></span>
    </button>
    {open && <div className="thinking-body" ref={bodyRef} onScroll={onScroll} onWheel={onWheel}>
      <div className="thinking-text">{text}{running && <span className="thinking-cursor" aria-hidden="true"/>}</div>
    </div>}
  </div>;
}
