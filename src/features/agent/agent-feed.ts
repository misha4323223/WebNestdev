import type { AgentAction, ChatMessage } from "../../lib/types";
import { hiddenPlanningIndexes } from "../../lib/agent-kickoff";
import { isAgentInternalTool } from "../../lib/agent-internal-tools";
import { t as tr } from "../../lib/i18n/translate";
import { deriveActions, type ChatImage } from "./agent-activity";

/**
 * Действия агента в ленте переписки.
 *
 * История хранит вызовы инструментов и их результаты отдельными сообщениями, а текущий
 * запуск — плоским списком действий. Модуль раскладывает и то, и другое по местам между
 * репликами: после запроса пользователя идут действия, потом промежуточный ответ, потом
 * снова действия и так до финального ответа. Это только представление: порядок сообщений,
 * который видит модель, не меняется.
 */
export type FeedMedia = ChatImage;

export type FeedActionGroup = {
  /** Устойчивый ключ React: первый вызов группы. */
  id: string;
  actions: AgentAction[];
  /** Картинки, ролики и снимки, которые агент показал в переписке из этой группы. */
  media: FeedMedia[];
  /** Сколько заняла работа; undefined, когда время неизвестно (старая история без отметок). */
  durationMs?: number;
  /** Начало группы для тикающего заголовка текущей работы. */
  startedAt?: number;
  /** Группа ещё идёт прямо сейчас. */
  running: boolean;
  /** Действия текущего запуска, которых ещё нет в сохранённых сообщениях. */
  live: boolean;
  /** Сколько действий завершилось ошибкой. */
  errors: number;
  /** Индекс видимой реплики, после которой показывается группа. */
  anchor: number;
};

/** Работа одного запроса, свёрнутая под окончательным ответом. */
export type FeedRunArchive = {
  /** Первая видимая реплика запроса. */
  start: number;
  /** Индекс окончательного ответа. */
  finalIndex: number;
  /** Промежуточные ответы агента до окончательного. */
  messageIndexes: number[];
  /** Группы действий, которые были до окончательного ответа. */
  groups: FeedActionGroup[];
  /** Время всей работы запроса. */
  durationMs: number;
};

export type AgentFeed = {
  /** Группы действий по индексу видимой реплики, после которой их показать. */
  byAnchor: Map<number, FeedActionGroup[]>;
  groups: FeedActionGroup[];
  /** Индекс последней видимой реплики с текстом (запрос или ответ), после которой идут текущие действия. */
  lastSettledIndex: number;
  /** Итог работы по индексу окончательного ответа запуска: «Работал …» показывается под ним. */
  workSummary: Map<number, number>;
  /** Свёрнутая работа по индексу окончательного ответа: промежуточные ответы и действия. */
  archives: Map<number, FeedRunArchive>;
  /** Группы, которые уже входят в свёрнутую работу: их время показано строкой «Работал …». */
  archivedGroups: Set<string>;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** Картинка из бакета приходит абсолютным URL, старые сохранённые картинки — маршрутом проекта. */
function isOwnMediaUrl(url: string) {
  if (url.startsWith("//")) return false;
  return url.startsWith("/") || /^https?:\/\//i.test(url);
}

function parseTime(value: string | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * Медиа одного действия: только то, что инструмент явно попросил показать в переписке
 * (`shownInChat`). Диагностические снимки и картинки для самого проекта сюда не попадают.
 */
export function feedMediaOfAction(action: AgentAction): FeedMedia | null {
  const output = asRecord(action.output);
  if (output.shownInChat !== true) return null;
  const input = asRecord(action.input);
  if (action.name === "image.generate" || action.name === "video.generate") {
    const url = stringValue(output.url);
    if (!isOwnMediaUrl(url)) return null;
    return {
      url,
      path: stringValue(output.name) || stringValue(output.path),
      prompt: stringValue(input.prompt),
      ...(action.name === "video.generate" ? { kind: "video" as const } : {}),
    };
  }
  if (action.name === "browser.screenshot") {
    const screenshot = asRecord(output.screenshot);
    const url = stringValue(screenshot.bucketUrl) || stringValue(output.bucketUrl) || stringValue(screenshot.url);
    if (!isOwnMediaUrl(url)) return null;
    const pageUrl = stringValue(output.pageUrl);
    return {
      url,
      path: stringValue(screenshot.path) || stringValue(output.path),
      prompt: tr("agent.image.screenshot", { viewport: stringValue(output.viewport) || "desktop" }),
      ...(isOwnMediaUrl(pageUrl) ? { pageUrl } : {}),
      kind: "screenshot" as const,
    };
  }
  return null;
}

/** Медиа группы без повторов: один и тот же адрес показывается один раз. */
export function feedMediaFromActions(actions: AgentAction[]): FeedMedia[] {
  const media: FeedMedia[] = [];
  for (const action of actions) {
    const item = feedMediaOfAction(action);
    if (item && !media.some(existing => existing.url === item.url)) media.push(item);
  }
  return media;
}

export type BuildAgentFeedInput = {
  /** Полная история, включая служебные сообщения с вызовами инструментов и их результатами. */
  messages: ChatMessage[];
  /** Действия текущего запуска (из события сокета); сохранённые история строит сама. */
  liveActions?: AgentAction[];
  /** Запуск идёт прямо сейчас. */
  running?: boolean;
  /** Время каждого сообщения полной истории, параллельно messages. */
  messageTimes?: string[];
  /** Момент отправки запроса: с него сразу тикает «Работает …», ещё до первых действий. */
  runStartedAt?: number;
};

/**
 * Собирает ленту действий. Сохранённые вызовы берут время из messageTimes (начало шага и
 * конец последнего результата), текущие — из startedAt/durationMs событий сокета.
 */
export function buildAgentFeed({ messages, liveActions = [], running = false, messageTimes, runStartedAt }: BuildAgentFeedInput): AgentFeed {
  const hidden = hiddenPlanningIndexes(messages);
  const visibleIndexByOriginal = new Map<number, number>();
  const visibleMessages: ChatMessage[] = [];
  let visibleCount = 0;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message || message.role === "tool" || hidden.has(index)) continue;
    visibleIndexByOriginal.set(index, visibleCount);
    visibleMessages[visibleCount] = message;
    visibleCount++;
  }

  const resultTimes = new Map<string, number | null>();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message || message.role !== "tool" || !message.tool_call_id) continue;
    resultTimes.set(message.tool_call_id, parseTime(messageTimes?.[index]));
  }

  const actionsById = new Map<string, AgentAction>();
  for (const action of deriveActions(messages)) actionsById.set(action.id, action);

  const groups: FeedActionGroup[] = [];
  let pending: AgentAction[] = [];
  let pendingStartedAt: number | null = null;
  let pendingFinishedAt: number | null = null;
  let anchor = -1;
  let lastSettled = -1;

  const flush = () => {
    if (!pending.length) {
      pendingStartedAt = null;
      pendingFinishedAt = null;
      return;
    }
    const actions = pending;
    pending = [];
    const durationMs = pendingStartedAt !== null && pendingFinishedAt !== null && pendingFinishedAt > pendingStartedAt
      ? pendingFinishedAt - pendingStartedAt
      : undefined;
    groups.push({
      id: "actions-" + actions[0]!.id,
      actions,
      media: feedMediaFromActions(actions),
      ...(durationMs !== undefined ? { durationMs } : {}),
      running: false,
      live: false,
      errors: actions.filter(action => action.status === "failed").length,
      anchor,
    });
    pendingStartedAt = null;
    pendingFinishedAt = null;
  };

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message || hidden.has(index) || message.role === "tool") continue;
    const visibleIndex = visibleIndexByOriginal.get(index);
    if (visibleIndex === undefined) continue;
    if (message.role === "user") {
      flush();
      lastSettled = visibleIndex;
      continue;
    }
    if (message.role !== "assistant") continue;
    // Текст шага написан до его вызовов инструментов: сначала закрываем прошлую группу,
    // показываем промежуточный ответ, и только потом начинаем новую группу действий.
    if (message.content.trim()) {
      flush();
      lastSettled = visibleIndex;
    }
    if (!message.tool_calls?.length) continue;
    for (const call of message.tool_calls) {
      if (call.name === "plan.update") continue;
      const action = actionsById.get(call.id);
      if (!action) continue;
      if (!pending.length) anchor = lastSettled;
      pending.push(action);
      const callTime = parseTime(messageTimes?.[index]);
      if (callTime !== null) pendingStartedAt = pendingStartedAt === null ? callTime : Math.min(pendingStartedAt, callTime);
      const finished = resultTimes.get(call.id) ?? null;
      if (finished !== null) pendingFinishedAt = pendingFinishedAt === null ? finished : Math.max(pendingFinishedAt, finished);
    }
  }
  flush();

  // Текущий запуск: действия из сокета раскладываются по якорям, которые панель поставила
  // при вызове инструмента. Без якоря действие относится к последней реплике с текстом.
  const liveByAnchor = new Map<number, AgentAction[]>();
  for (const action of liveActions) {
    if (action.live !== true || isAgentInternalTool(action.name)) continue;
    const key = typeof action.anchorIndex === "number" ? action.anchorIndex : lastSettled;
    const list = liveByAnchor.get(key) ?? [];
    list.push(action);
    liveByAnchor.set(key, list);
  }
  const liveAnchors = [...liveByAnchor.keys()].sort((left, right) => left - right);
  for (const key of liveAnchors) {
    const actions = liveByAnchor.get(key)!;
    let startedAt: number | null = null;
    let finishedAt: number | null = null;
    for (const action of actions) {
      const began = Number.isFinite(action.startedAt) && action.startedAt > 0 ? action.startedAt : null;
      if (began !== null) startedAt = startedAt === null ? began : Math.min(startedAt, began);
      if (began !== null && typeof action.durationMs === "number") {
        const ended = began + action.durationMs;
        finishedAt = finishedAt === null ? ended : Math.max(finishedAt, ended);
      }
    }
    groups.push({
      id: "live-" + actions[0]!.id,
      actions,
      media: feedMediaFromActions(actions),
      ...(startedAt !== null && finishedAt !== null && finishedAt > startedAt ? { durationMs: finishedAt - startedAt } : {}),
      ...(startedAt !== null ? { startedAt } : {}),
      running: false,
      live: true,
      errors: actions.filter(action => action.status === "failed").length,
      anchor: key,
    });
  }

  // Идёт работа: последняя группа текущего запуска показывает тикающий заголовок. Если
  // запуск продолжается после перезагрузки, когда шаги уже сохранены, — последняя группа
  // после последней реплики с текстом.
  let runningGroup: FeedActionGroup | undefined;
  if (running && groups.length) {
    const lastLiveAnchor = liveAnchors.length ? liveAnchors[liveAnchors.length - 1]! : null;
    if (lastLiveAnchor !== null) {
      const active = [...groups].reverse().find(group => group.live && group.anchor === lastLiveAnchor);
      if (active) { active.running = true; runningGroup = active; }
    } else {
      const lastGroup = groups[groups.length - 1]!;
      if (!lastGroup.live && lastGroup.anchor === lastSettled) { lastGroup.running = true; runningGroup = lastGroup; }
    }
  }
  // Запрос отправлен, а действий ещё нет: показываем тикающую строку сразу, чтобы было
  // видно, что запрос ушёл и агент уже работает.
  if (running && !runningGroup) {
    const startedAt = runStartedAt ?? Date.now();
    runningGroup = {
      id: "pending-" + lastSettled,
      actions: [],
      media: [],
      startedAt,
      running: true,
      live: true,
      errors: 0,
      anchor: lastSettled,
    };
    groups.push(runningGroup);
  } else if (running && runningGroup && runStartedAt !== undefined) {
    runningGroup.startedAt = runStartedAt;
  }

  const byAnchor = new Map<number, FeedActionGroup[]>();
  for (const group of groups) {
    const list = byAnchor.get(group.anchor) ?? [];
    list.push(group);
    byAnchor.set(group.anchor, list);
  }

  // Итог работы — одна строка «Работал …» после окончательного ответа запроса, а не в
  // заголовках промежуточных групп. Время — сумма длительностей действий этого запроса.
  const workSummary = new Map<number, number>();
  const archives = new Map<number, FeedRunArchive>();
  const archivedGroups = new Set<string>();
  const runRanges: Array<{ start: number; end: number }> = [];
  let rangeStart = 0;
  for (let index = 0; index < visibleMessages.length; index++) {
    if (visibleMessages[index]?.role !== "user") continue;
    if (index > rangeStart) runRanges.push({ start: rangeStart, end: index });
    rangeStart = index;
  }
  if (rangeStart < visibleMessages.length) runRanges.push({ start: rangeStart, end: visibleMessages.length });
  runRanges.forEach((range, position) => {
    // У идущего запуска окончательного ответа ещё нет: итог появится, когда работа закончится.
    if (running && position === runRanges.length - 1) return;
    let finalAnswer = -1;
    for (let index = range.end - 1; index >= range.start; index--) {
      const message = visibleMessages[index];
      // Окончательный ответ — текст без вызовов инструментов: шаг с tool_calls ещё не конец работы.
      if (message?.role === "assistant" && message.content.trim() && !message.tool_calls?.length) { finalAnswer = index; break; }
    }
    if (finalAnswer < 0) return;
    const rangeGroups = groups.filter(group => group.anchor >= range.start && group.anchor < finalAnswer);
    const total = rangeGroups.reduce((sum, group) => sum + (group.durationMs ?? 0), 0);
    if (total <= 0) return;
    workSummary.set(finalAnswer, total);
    const messageIndexes: number[] = [];
    for (let index = range.start; index < finalAnswer; index++) {
      const message = visibleMessages[index];
      if (message?.role === "assistant" && message.content.trim()) messageIndexes.push(index);
    }
    archives.set(finalAnswer, { start: range.start, finalIndex: finalAnswer, messageIndexes, groups: rangeGroups, durationMs: total });
    for (const group of rangeGroups) archivedGroups.add(group.id);
  });
  return { byAnchor, groups, lastSettledIndex: lastSettled, workSummary, archives, archivedGroups };
}

/** Индекс последней видимой реплики с текстом: после неё встают действия нового шага. */
export function lastSettledMessageIndex(messages: ChatMessage[]): number {
  const hidden = hiddenPlanningIndexes(messages);
  const visible = messages.filter((message, index) => message.role !== "tool" && !hidden.has(index));
  for (let index = visible.length - 1; index >= 0; index--) {
    const message = visible[index];
    if (!message) continue;
    if (message.role === "user") return index;
    if (message.role === "assistant" && message.content.trim()) return index;
  }
  return -1;
}
