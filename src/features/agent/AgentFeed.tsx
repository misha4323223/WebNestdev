import { useEffect, useState } from "react";
import { Camera, ChevronDown, CircleAlert, CircleDashed, ExternalLink, Film, Image as ImageIcon } from "lucide-react";
import { PulseTrace } from "../../components/PulseTrace";
import type { AgentAction } from "../../lib/types";
import type { MessageKey } from "../../lib/i18n/messages";
import { t as tr } from "../../lib/i18n/translate";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ActionDetailView, describeAction } from "./agent-activity";
import type { FeedActionGroup, FeedMedia } from "./agent-feed";

/**
 * Действия агента в ленте чата — по образцу рабочего журнала: группа «Работал 1 ч 2 мин»
 * сворачивается целиком, каждая строка действия раскрывается в подробности (правка файла,
 * прочитанный текст, команда, результаты поиска), а изображения и видео показываются
 * отдельными сворачиваемыми карточками. Под полем ввода действий больше нет.
 */

const VERBS: Record<string, MessageKey> = {
  "fs.list": "agent.feed.verb.fs.list",
  "fs.read": "agent.feed.verb.fs.read",
  "fs.grep": "agent.feed.verb.fs.grep",
  "fs.outline": "agent.feed.verb.fs.outline",
  "fs.write": "agent.feed.verb.fs.write",
  "fs.edit": "agent.feed.verb.fs.edit",
  "fs.rename": "agent.feed.verb.fs.rename",
  "fs.delete": "agent.feed.verb.fs.delete",
  "terminal.exec": "agent.feed.verb.terminal.exec",
  "npm.install": "agent.feed.verb.npm.install",
  "pip.install": "agent.feed.verb.pip.install",
  "net.request": "agent.feed.verb.net.request",
  "net.download": "agent.feed.verb.net.download",
  "image.generate": "agent.feed.verb.image.generate",
  "video.generate": "agent.feed.verb.video.generate",
  "image.inspect": "agent.feed.verb.image.inspect",
  "project.check": "agent.feed.verb.project.check",
  "project.test": "agent.feed.verb.project.test",
  "project.assets": "agent.feed.verb.project.assets",
  "browser.perf": "agent.feed.verb.browser.perf",
  "preview.start": "agent.feed.verb.preview.start",
  "preview.stop": "agent.feed.verb.preview.stop",
  "project.verify": "agent.feed.verb.project.verify",
  "verification.waive": "agent.feed.verb.verification.waive",
  "browser.open": "agent.feed.verb.browser.open",
  "browser.inspect": "agent.feed.verb.browser.inspect",
  "browser.runtime": "agent.feed.verb.browser.runtime",
  "browser.scenario": "agent.feed.verb.browser.scenario",
  "browser.screenshot": "agent.feed.verb.browser.screenshot",
  "web.search": "agent.feed.verb.web.search",
  "web.read": "agent.feed.verb.web.read",
  "agent.scout": "agent.feed.verb.agent.scout",
  "ui.render": "agent.feed.verb.ui.render",
  "secrets.request": "agent.feed.verb.secrets.request",
  "agent.review": "agent.feed.verb.review",
};

function verbKeyOf(name: string): MessageKey | null {
  const exact = VERBS[name];
  if (exact) return exact;
  if (name.startsWith("git.")) return "agent.feed.verb.prefix.git";
  if (name.startsWith("browser.")) return "agent.feed.verb.prefix.browser";
  if (name.startsWith("preview.")) return "agent.feed.verb.prefix.preview";
  if (name.startsWith("project.")) return "agent.feed.verb.prefix.project";
  if (name.startsWith("web.")) return "agent.feed.verb.prefix.web";
  if (name.startsWith("fs.")) return "agent.feed.verb.prefix.fs";
  if (name.startsWith("image.") || name.startsWith("video.")) return "agent.feed.verb.prefix.media";
  return null;
}

/** Цвет иконки по семейству инструмента: файлы, интернет, терминал, браузер, медиа. */
function iconCategory(name: string) {
  if (name.startsWith("fs.")) return "fs";
  if (name.startsWith("web.") || name.startsWith("net.")) return "web";
  if (name.startsWith("terminal.") || name.startsWith("npm.") || name.startsWith("pip.")) return "term";
  if (name.startsWith("browser.")) return "browser";
  if (name.startsWith("image.") || name.startsWith("video.")) return "media";
  if (name.startsWith("preview.")) return "preview";
  if (name.startsWith("project.") || name.startsWith("git.") || name === "agent.scout") return "project";
  return "";
}

/** Строка действия: глагол в прошедшем времени и то, что он затронул. */
export function feedActionSummary(action: AgentAction): string {
  const key = verbKeyOf(action.name);
  const verb = key ? tr(key) : describeAction(action.name).label;
  const target = action.target.trim();
  if (!target || (action.name === "fs.list" && target === ".")) return verb;
  if (action.name === "web.search") return verb + " " + tr("agent.feed.quoted", { value: target });
  if (action.name === "image.generate" || action.name === "video.generate") return verb + ": " + target;
  return verb + " " + target;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return tr("agent.unit.seconds", { value: total });
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return tr("agent.feed.hours", { value: hours }) + (minutes > 0 ? " " + tr("agent.feed.minutes", { value: minutes }) : "");
  }
  if (minutes >= 10) return tr("agent.feed.minutes", { value: minutes });
  return tr("agent.feed.minutes", { value: minutes }) + (seconds > 0 ? " " + tr("agent.unit.seconds", { value: seconds }) : "");
}

/** Тикающий счётчик текущей работы: минуты и секунды, например 04:55. */
export function formatRunClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
}

/** Тикающие часы для заголовка текущей работы; в покое интервал не создаётся. */
function useRunningClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ActionRow({ action, live, groupRunning, open, onToggle }: {
  action: AgentAction;
  live: boolean;
  groupRunning: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const { icon: Icon } = describeAction(action.name);
  const summary = feedActionSummary(action);
  const pending = action.status === "running" && (live || groupRunning);
  const interrupted = action.status === "running" && !live && !groupRunning;
  return <li className={"agent-feed-row" + (open ? " is-open" : "") + (action.status === "failed" ? " is-failed" : "")}>
    <button type="button" className="agent-feed-row-head" onClick={onToggle} aria-expanded={open} title={summary}>
      <span className={"agent-feed-row-icon cat-" + iconCategory(action.name)}><Icon size={14} strokeWidth={1.8}/></span>
      <span className="agent-feed-row-text">{summary}</span>
      {pending && <span className="agent-feed-row-pulse" role="img" aria-label={t("agent.feed.working")}><PulseTrace/></span>}
      {interrupted && <CircleAlert size={13} className="agent-feed-row-warn" aria-label={t("agent.feed.interrupted")}/>}
      {action.status === "failed" && <CircleAlert size={13} className="agent-feed-row-error" aria-label={t("agent.detail.toolError")}/>}
      {action.status === "skipped" && <CircleDashed size={13} className="agent-feed-row-skip" aria-label={t("agent.feed.skipped")}/>}
      <ChevronDown size={13} className="agent-feed-row-chevron"/>
    </button>
    {open && <div className="agent-feed-row-body"><ActionDetailView action={action}/></div>}
  </li>;
}

/** Сворачиваемая карточка изображения, ролика или снимка страницы. */
export function FeedMediaCard({ media }: { media: FeedMedia }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [failed, setFailed] = useState(false);
  const kind = media.kind ?? "image";
  const title = t(kind === "video" ? "agent.feed.media.video" : kind === "screenshot" ? "agent.feed.media.screenshot" : "agent.feed.media.image");
  const Icon = kind === "video" ? Film : kind === "screenshot" ? Camera : ImageIcon;
  return <section className={"agent-feed-media-card" + (open ? " is-open" : "")}>
    <button type="button" className="agent-feed-media-head" onClick={() => setOpen(value => !value)} aria-expanded={open} title={t(open ? "agent.feed.media.collapse" : "agent.feed.media.expand")}>
      <span className="agent-feed-row-icon cat-media"><Icon size={14} strokeWidth={1.8}/></span>
      <span className="agent-feed-media-title">{title}</span>
      {media.path && <code className="agent-feed-media-name" title={media.path}>{media.path}</code>}
      {!open && media.prompt && <span className="agent-feed-media-hint" title={media.prompt}>{media.prompt}</span>}
      <ChevronDown size={13} className="agent-feed-row-chevron"/>
    </button>
    {open && <div className="agent-feed-media-body">
      {failed
        ? <p className="action-detail-empty">{t("agent.feed.media.gone")}</p>
        : kind === "video"
          ? <div className="agent-feed-media-frame">
              <video src={media.url} controls preload="metadata" playsInline onError={() => setFailed(true)} aria-label={media.prompt || t("agent.image.videoAlt")}/>
            </div>
          : <a className="agent-feed-media-frame" href={media.url} target="_blank" rel="noreferrer" title={t("agent.feed.media.openTab")}>
              <img src={media.url} alt={media.prompt || (kind === "screenshot" ? t("agent.detail.screenshotAlt") : t("agent.image.generatedAlt"))} loading="lazy" onError={() => setFailed(true)}/>
            </a>}
      {(media.prompt || media.pageUrl) && <div className="agent-feed-media-caption">
        {media.prompt && <span className="agent-feed-media-prompt">{media.prompt}</span>}
        {media.pageUrl && <a href={media.pageUrl} target="_blank" rel="noreferrer">{t("agent.image.openPage")} <ExternalLink size={10}/></a>}
        {kind === "video" && <a href={media.url} target="_blank" rel="noreferrer">{t("agent.feed.media.openVideoTab")} <ExternalLink size={10}/></a>}
      </div>}
    </div>}
  </section>;
}

/**
 * Одна группа действий между репликами: заголовок с длительностью, строки действий и
 * медиа. Группа развёрнута по умолчанию, как список действий на скриншоте; строки
 * раскрываются по нажатию, можно открыть несколько сразу.
 */
export function AgentActionGroup({ group, headless = false }: { group: FeedActionGroup; headless?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [openRows, setOpenRows] = useState<Set<string>>(() => new Set());
  const now = useRunningClock(group.running);
  const elapsed = group.running ? Math.max(0, now - (group.startedAt ?? now)) : null;
  // В заголовке группы — только время работы: счётчики действий и ошибок не показываем,
  // ошибки видны значками у самих строк. Пока агент работает, счётчик тикает сразу.
  const header = group.running
    ? tr("agent.feed.workingFor", { duration: formatRunClock(elapsed ?? 0) })
    : typeof group.durationMs === "number" && group.durationMs > 0
      ? tr("agent.feed.workedFor", { duration: formatDuration(group.durationMs) })
      : tr("agent.feed.aria");
  const toggleRow = (id: string) => setOpenRows(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const body = <div className="agent-feed-body">
    <ul className="agent-feed-rows">
      {group.actions.map(action => <ActionRow
        key={action.id}
        action={action}
        live={group.live}
        groupRunning={group.running}
        open={openRows.has(action.id)}
        onToggle={() => toggleRow(action.id)}
      />)}
    </ul>
    {group.media.length > 0 && <div className="agent-feed-media">
      {group.media.map(media => <FeedMediaCard key={media.url} media={media}/>)}
    </div>}
  </div>;
  // Группа внутри раскрытой свёрнутой работы: её раскрывает одна кнопка «Работал …»
  // у окончательного ответа, поэтому своего заголовка у группы нет.
  if (headless) return <section className="agent-feed-group is-headless" aria-label={t("agent.feed.aria")}>{body}</section>;
  return <section className={"agent-feed-group" + (group.running ? " is-running" : "")} aria-label={t("agent.feed.aria")}>
    <button type="button" className="agent-feed-head" onClick={() => setOpen(value => !value)} aria-expanded={open} title={t(open ? "agent.feed.collapse" : "agent.feed.expand")}>
      {group.running && <span className="agent-feed-live-dot" aria-hidden="true"/>}
      <span className="agent-feed-title">{header}</span>
      <ChevronDown size={14} className="agent-feed-head-chevron"/>
    </button>
    {open && body}
  </section>;
}
