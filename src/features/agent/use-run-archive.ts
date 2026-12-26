import { useState } from "react";
import type { AgentFeed } from "./agent-feed";

/**
 * Состояние свёрнутой работы по запросам. Пока ответ не завершён, промежуточные ответы и
 * действия видны как обычно; после окончательного ответа они прячутся под кнопку «Работал …»
 * и раскрываются по нажатию. Окончательный ответ при этом остаётся на месте.
 */
export type RunArchiveView = {
  /** Индексы окончательных ответов, у которых работа раскрыта. */
  openRuns: Set<number>;
  toggleRun: (finalIndex: number) => void;
  /** Видимые реплики промежуточных ответов, которые сейчас скрыты. */
  hiddenMessages: Set<number>;
  /** Группы действий, которые сейчас скрыты. */
  hiddenGroups: Set<string>;
};

export function useRunArchive(feed: AgentFeed, resetKey?: string): RunArchiveView {
  // Ключ хранится вместе с состоянием: при смене чата индексы реплик относятся уже к другой
  // переписке, и прошлые раскрытые ответы не должны открывать чужие реплики.
  const [state, setState] = useState<{ key?: string; open: Set<number> }>(() => ({ key: resetKey, open: new Set() }));
  const openRuns = state.key === resetKey ? state.open : new Set<number>();

  // Промежуточные реплики и группы из старых мест убираются всегда: раскрытая работа
  // показывается отдельным блоком над окончательным ответом, без дублей.
  const hiddenMessages = new Set<number>();
  const hiddenGroups = new Set<string>();
  for (const archive of feed.archives.values()) {
    for (const index of archive.messageIndexes) hiddenMessages.add(index);
    for (const group of archive.groups) hiddenGroups.add(group.id);
  }

  const toggleRun = (finalIndex: number) => {
    setState(current => {
      const open = current.key === resetKey ? new Set(current.open) : new Set<number>();
      if (open.has(finalIndex)) open.delete(finalIndex);
      else open.add(finalIndex);
      return { key: resetKey, open };
    });
  };

  return { openRuns, toggleRun, hiddenMessages, hiddenGroups };
}
