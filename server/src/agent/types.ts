import type { AgentEvent,AgentRunRequest,ReasoningEffort,ScoutRunner,WriterRunner } from "../types.js";
export type EventSink=(event:AgentEvent)=>void;
export type AgentContext={
  runId:string;
  request:AgentRunRequest;
  emit:EventSink;
  signal?:AbortSignal;
  /** Номер шага текущего запуска: по нему строится узел reasoning. */
  step?:number;
  /**
   * Инструменты, которые модель видит в этом запуске. Набор фиксируется на старте, чтобы
   * схемы не менялись между шагами и не ломали кэш префикса DeepSeek.
   */
  toolNames?:readonly string[];
  /** Корень изолированной копии исполнителя; без него инструменты работают с проектом. */
  root?:string;
  /** Главная модель шага: по ней инструмент зрения решает, видит ли агент картинку сам. */
  model?:string;
  /** Глубина, выбранная для этого шага; `auto` уже разрешён в конкретное значение. */
  reasoning?:ReasoningEffort;
  /** Read-only субагент для независимого исследования репозитория. */
  scout?:ScoutRunner;
  /** Scoped implementer subagent; absent unless AGENT_MULTI_WRITER is enabled. */
  writer?:WriterRunner;
};
