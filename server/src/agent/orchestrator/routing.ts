/**
 * Stage 4 model routing and the hard per-run token budget.
 *
 * The router decides which model tier a run starts on, once, before the provider is created:
 * planning and architecture work go to Max, small mechanical edits go to Mini, everything else
 * stays on the main model. The tier is a preference, never a requirement: a tier that is not
 * configured for the plan falls back to the main model, so enabling the flag without a catalog
 * entry changes nothing. An explicit model chosen by the user always wins and never reaches here.
 *
 * The budget is a separate safety net: `AGENT_RUN_TOKEN_BUDGET` caps the whole run, not one step.
 * When the cap is reached the next step is answered without tools, so the user gets a saved
 * summary instead of a run that keeps spending.
 *
 * Pure functions live here so the policy is testable without a provider, a sandbox or storage.
 */
export type ModelTier = "main" | "max" | "mini";
export type RouteTask = "plan" | "architecture" | "review" | "mechanical" | "default";

/** The tier a task prefers. A missing tier falls back to the main model. */
export const ROUTE_TIER: Record<RouteTask, ModelTier> = {
  plan: "max",
  architecture: "max",
  review: "max",
  mechanical: "mini",
  default: "main",
};

/** Catalog ids of the tiers; `nestdev` is the main model and always exists. */
export const TIER_MODEL_ID: Record<ModelTier, string> = {
  main: "nestdev",
  max: "max",
  mini: "mini",
};

/**
 * Architecture work is broad and expensive to get wrong, so it prefers the stronger model. The
 * list is deliberately about meaning rather than file names: «поправь кнопку» is not architecture
 * just because the word «интерфейс» appears next to it.
 */
const ARCHITECTURE_RE =
  /архитектур|рефактор|миграц|схем[аыуе]|структур[аы]|api\b|контракт|безопасн|производительн|оптимизац|нагрузк|масштаб|инфраструктур|база данных|postgres|mysql|typescript|monorepo/i;

/**
 * Small, local edits: only cosmetics and text. A verb alone ("исправь", "замени", "удали") says
 * nothing about the size of the work — «исправь баг в авторизации» is a code change, not a label
 * change. The list is deliberately about appearance and wording, not about actions.
 */
const MECHANICAL_RE =
  /цвет|отступ|шрифт|заголов|подпись|текст кнопки|кнопк|опечатк|формулировк|\btypo\b|\bcolor\b|\bfont\b|\blabel\b|\bunderline\b|\bpadding\b|\bmargin\b|\bwording\b/i;
/**
 * Old broad list, kept only for the kill switch: with `AGENT_ROUTER_MINI_FOR_CODE=1` a short edit
 * with these verbs goes to Mini again, exactly as before the fix.
 */
const LEGACY_MECHANICAL_RE =
  /исправ|поправ|переимен|поменяй|замени|удали|добавь (?:кнопку|текст|ссылку|поле|отступ)|опечатк|цвет|отступ|шрифт|заголов|текст кнопки|\bfix\b|\brename\b|\breplace\b|\btypo\b|\bcolor\b|\blabel\b/i;
/**
 * Signs of real code work. A task with any of them never starts on Mini by default: the cheap model
 * loses the context of a multi-file fix and returns a plausible edit that no check confirmed.
 */
const CODE_RE =
  /баг|ошибк|логик|функци|метод|класс|переменн|авториз|аутентиф|валидац|тест|\bapi\b|endpoint|стек-трейс|stack\s?trace|\.(?:ts|tsx|jsx?|mjs|cjs|py|go|rs|java|php|rb|sql|json|ya?ml|vue|svelte)\b/i;
const MECHANICAL_MAX_CHARS = 220;

export type ClassifyRouteInput = {
  mode?: string;
  planning?: boolean;
  task?: string;
  /** `AGENT_ROUTER_MINI_FOR_CODE=1`: разрешить кодовые правки на Mini (старое поведение). */
  miniForCode?: boolean;
};

/**
 * The task class of one run. Planner and first-run planning are always `plan`; architecture
 * signals win over mechanical ones (the stronger model is the safe side of a mistake); a short
 * cosmetic edit is `mechanical`; anything else stays on the main model.
 *
 * Code work never reaches Mini unless the operator sets `AGENT_ROUTER_MINI_FOR_CODE=1`: the safe
 * side of this mistake is the main model, not a cheap run that has to be redone.
 */
export function classifyRouteTask(input: ClassifyRouteInput): RouteTask {
  if (input.mode === "planner" || input.planning === true) return "plan";
  const task = (input.task ?? "").trim();
  if (!task) return "default";
  if (ARCHITECTURE_RE.test(task)) return "architecture";
  if (task.length > MECHANICAL_MAX_CHARS) return "default";
  const miniForCode = input.miniForCode === true;
  if (!miniForCode && CODE_RE.test(task)) return "default";
  if (MECHANICAL_RE.test(task)) return "mechanical";
  return miniForCode && LEGACY_MECHANICAL_RE.test(task) ? "mechanical" : "default";
}

/**
 * The first available tier in preference order. `available` is built from the plan catalog, so a
 * model the plan does not allow is absent and the router never picks it.
 */
export function routeModel(
  task: RouteTask,
  available: Partial<Record<ModelTier, string>>,
): { tier: ModelTier; id: string } | null {
  const preferred = ROUTE_TIER[task];
  const order: ModelTier[] = preferred === "max"
    ? ["max", "main", "mini"]
    : preferred === "mini"
      ? ["mini", "main", "max"]
      : ["main", "max", "mini"];
  for (const tier of order) {
    const id = available[tier];
    if (id) return { tier, id };
  }
  return null;
}

/**
 * After two failed checks the run may move to a stronger tier once. A Mini run can fall back to
 * the main model (it is always configured); a main run can move to Max when the catalog has it.
 * The caller tries the tiers in order and stops at the first configured one.
 */
export function escalationTiers(current: ModelTier): ModelTier[] {
  if (current === "mini") return ["max", "main"];
  if (current === "main") return ["max"];
  return [];
}

export const MIN_RUN_TOKEN_BUDGET = 10_000;
export const MAX_RUN_TOKEN_BUDGET = 20_000_000;

export type ParsedRunTokenBudget = {
  limit: number | null;
  problem: string | null;
};

/**
 * `0`, an empty value or a missing variable disables the cap, which is the old behaviour. A
 * malformed value is reported once at startup and also disables the cap rather than silently
 * choosing a number the operator did not ask for.
 */
export function parseRunTokenBudget(raw: unknown): ParsedRunTokenBudget {
  if (raw === undefined || raw === null) return { limit: null, problem: null };
  const text = String(raw).trim();
  if (!text || text === "0") return { limit: null, problem: null };
  const value = Number(text);
  if (!Number.isInteger(value) || value < MIN_RUN_TOKEN_BUDGET || value > MAX_RUN_TOKEN_BUDGET) {
    return {
      limit: null,
      problem:
        "AGENT_RUN_TOKEN_BUDGET: нужно целое от " +
        MIN_RUN_TOKEN_BUDGET +
        " до " +
        MAX_RUN_TOKEN_BUDGET +
        " или 0, получено «" +
        text +
        "»; лимит выключен",
    };
  }
  return { limit: value, problem: null };
}

export type RunTokenBudget = {
  limit: number;
  spent: (promptTokens: number, completionTokens: number) => number;
  remaining: (promptTokens: number, completionTokens: number) => number;
  exceeded: (promptTokens: number, completionTokens: number) => boolean;
};

/**
 * A run budget compares totals the runtime already accumulates; it does not decide anything about
 * a single step. `exceeded` is true at the limit, not above it, so the cap is exact rather than
 * one step late.
 */
export function createRunTokenBudget(limit: number): RunTokenBudget {
  const safeLimit = Math.max(MIN_RUN_TOKEN_BUDGET, Math.floor(limit));
  const spent = (promptTokens: number, completionTokens: number) =>
    Math.max(0, promptTokens) + Math.max(0, completionTokens);
  return {
    limit: safeLimit,
    spent,
    remaining: (promptTokens, completionTokens) => Math.max(0, safeLimit - spent(promptTokens, completionTokens)),
    exceeded: (promptTokens, completionTokens) => spent(promptTokens, completionTokens) >= safeLimit,
  };
}

/** Model-facing notice for the step that must finish the run without tools. */
export function runBudgetNotice(limit: number, spent: number): string {
  return "RUN TOKEN BUDGET REACHED: this run has used about " +
    Math.max(0, Math.round(spent)) +
    " of " +
    limit +
    " tokens. Tools are disabled for this step. Do not start new work and do not claim anything you did not verify. " +
    "Answer the user in their language with what is done, which checks passed, what is left, and the exact next action. " +
    "The work and its context are saved; «продолжай» starts a new run from this point.";
}

/** Answer when the model returns nothing on the budget step. */
export function runBudgetAnswer(limit: number): string {
  return "На этот запуск исчерпан лимит токенов (" +
    limit +
    "). Вся работа и контекст сохранены — напишите «продолжай», и я продолжу с этого места.";
}
