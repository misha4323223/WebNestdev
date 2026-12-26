import { Fragment, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { AgentActionGroup, formatDuration } from "./AgentFeed";
import type { AgentFeed, FeedRunArchive } from "./agent-feed";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Кнопка «Работал …» над раскрытой работой на телефоне: остаётся на месте, пока под ней
 * раскрываются действия, и не уезжает вниз к окончательному ответу. На широком экране
 * такую же кнопку под ответом рисует сама строка MessageRow.
 */
export function RunWorkedToggle({ durationMs, open, onToggle }: {
  durationMs: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  if (durationMs <= 0) return null;
  return <button
    type="button"
    className="message-worked message-worked-toggle run-worked-toggle"
    onClick={onToggle}
    aria-expanded={open}
    title={t(open ? "agent.feed.collapse" : "agent.feed.expand")}
  >
    {t("agent.feed.workedFor", { duration: formatDuration(durationMs) })}
    <ChevronDown size={13} className="message-worked-chevron"/>
  </button>;
}

/**
 * Раскрытая свёрнутая работа запроса: промежуточные ответы и действия идут над окончательным
 * ответом в том же порядке, в каком были в переписке. Из старых мест на странице они скрыты,
 * поэтому в переписке нет дублей.
 */
export function RunArchiveBody({ archive, feed, renderMessage }: {
  archive: FeedRunArchive;
  feed: AgentFeed;
  renderMessage: (index: number) => ReactNode;
}) {
  const hiddenMessages = new Set(archive.messageIndexes);
  const items: ReactNode[] = [];
  for (let index = archive.start; index < archive.finalIndex; index++) {
    if (hiddenMessages.has(index)) items.push(<Fragment key={"message-" + index}>{renderMessage(index)}</Fragment>);
    for (const group of feed.byAnchor.get(index) ?? []) {
      if (!archive.groups.includes(group)) continue;
      items.push(<AgentActionGroup key={group.id} group={group} headless/>);
    }
  }
  return <div className="run-archive-body">{items}</div>;
}
