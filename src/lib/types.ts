import type { UiBlock } from "./ui-blocks";

/** Один узел дерева размышлений; `parentId` уже сохраняется для будущих субагентов. */
export type ReasoningBlock={
  id:string;
  runId:string;
  parentId?:string;
  kind:"step"|"subagent";
  title:string;
  /** Подпись действия без номера: «чтение файла». У старых блоков может отсутствовать. */
  label?:string;
  /** Сколько вызовов инструментов было сверх первого. */
  repeats?:number;
  text:string;
  step:number;
  status:"running"|"done"|"error";
  startedAt:string;
  finishedAt?:string;
};
export type ChatMessage={
  role:"user"|"assistant"|"tool";
  content:string;
  /** Автор реплики в совместном проекте; у старых сообщений поля нет. */
  author?:{id:string;email:string};
  /** Блоки ui.render, переданные готовому ответу в этом сеансе; после перезагрузки их даёт история. */
  uiBlocks?:UiBlock[];
  /** What the model thought before answering; kept in the history and shown on demand. */
  reasoning?:string;
  /** Структурированные шаги: старые чаты приходят только с плоским `reasoning`. */
  reasoningBlocks?:ReasoningBlock[];
  /**
   * Живая пометка панели: текст шага, после которого запуск вызвал инструменты, — это ход
   * работы, а не готовый ответ. В истории то же самое выводится из порядка сообщений.
   */
  interim?:boolean;
  /** Tool calls a stored assistant turn made, used to rebuild the action list. */
  tool_calls?:Array<{id:string;name:string;arguments:Record<string,unknown>}>;
  /** Set on a stored tool result: the call this message answers. */
  tool_call_id?:string;
};
/** "planner" only studies the project and publishes a plan; "developer" applies changes. */
export type AgentMode="planner"|"developer";
/** How deeply the model is asked to reason before answering. */
export type ReasoningEffort="low"|"medium"|"high";
/** `auto` lets the server raise or lower the depth per step; explicit values always win. */
export type ReasoningMode=ReasoningEffort|"auto";
/**
 * Что сервер знает о поддержке `reasoning_effort` у выбранной модели: `confirmed` — рассуждения
 * пришли, `silent` — поле принято, но мыслей нет (обычная чат-модель его игнорирует), `rejected` —
 * шлюз отказал формой и запрос уходит без поля. `enabled=false` — глубину выключил администратор.
 */
export type ReasoningSupport={enabled:boolean;effort:ReasoningEffort|null;status:"confirmed"|"silent"|"rejected"|"unknown";checkedAt:string|null};
/** Одна модель в выборе композера: основная, бесплатная Air или дополнительная из каталога. */
export type PlatformModelOption={
  id:string;
  name:string;
  description:string;
  available:boolean;
  locked:boolean;
  freeModel:boolean;
  current:boolean;
  reasoning:ReasoningSupport|null;
  /** Во сколько раз модель дороже основной по входу; 0 — бесплатная Air. */
  creditMultiplier:number;
};
export type FileEntry={name:string;type:"file"|"directory"};
/** `static` serves the built app without a dev server, so there is no hot reload. */
/** `hybrid` serves a built frontend and proxies its API/WebSocket to a backend container. */
export type PreviewMode="container"|"static"|"hybrid";
/** Этапы долгого запуска: установка зависимостей, сборка, старт контейнера и ожидание ответа. */
export type PreviewStartPhase="checking"|"installing"|"building"|"starting"|"waiting";
export type PreviewStartProgress={phase:PreviewStartPhase;message:string;detail?:string;startedAt:number;updatedAt:number;/** Режим выбранного запуска: нужен панели для подписи простоя. */mode?:PreviewMode};
/**
 * `ready` — приложение ответило внутри контейнера, `settled` — тот же адрес ответил серверу (то
 * есть панели и агенту); `hint` объясняет, чего именно не хватает. Разница видна пользователю:
 * «готов, но недоступен» — это белый экран в панели, а не ожидание запуска. `viaExec` — третий
 * случай: адрес контейнера серверу недоступен, и приложение отдаётся панели через `docker exec`.
 */
export type PreviewState={running:boolean;port?:number;ready?:boolean;settled?:boolean;viaExec?:boolean;ownerUnavailable?:boolean;mode?:PreviewMode;hint?:string;error?:string;
/** Пока `preview.start` не завершился, здесь лежит текущий этап запуска. */
starting?:PreviewStartProgress;
/** Публичный адрес предпросмотра (`https://<проект>.preview.домен`), когда он настроен на сервере. */
publicUrl?:string};

export type PlanItemStatus="pending"|"in_progress"|"done";
export type PlanItem={title:string;status:PlanItemStatus;note?:string};
/** The task plan the agent publishes with plan.update and the user watches live. */
export type PlanState={items:PlanItem[];updatedAt:string};
/** One tool call shown in the activity feed of a run. */
export type AgentAction={
  id:string;
  name:string;
  target:string;
  /**
   * `skipped` — инструмент ответил, что делать нечего (например, в проекте нет тестового
   * скрипта). Это не ошибка: строка не краснеет и не считается сбоем запуска.
   */
  status:"running"|"done"|"failed"|"skipped";
  startedAt:number;
  durationMs?:number;
  /** The arguments the model sent, kept for the expandable action details. */
  input?:unknown;
  /** The tool result, or undefined while the call is still running. */
  output?:unknown;
  /**
   * Full previous file content when it is known from an earlier read or write.
   * An empty string means the file was known to be empty; undefined means unknown.
   */
  before?:string;
  /** Действие текущего запуска ещё не попало в сохранённую историю (нужно ленте чата). */
  live?:boolean;
  /** После какой видимой реплики показать действие: индекс в списке реплик без служебных сообщений. */
  anchorIndex?:number;
};
