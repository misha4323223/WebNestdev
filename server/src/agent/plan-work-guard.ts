import { accountPlanFor } from "../billing/store.js";
import { planAllows } from "../account/entitlements.js";
import type { PlanId } from "../account/plans.js";
import { readDeploymentProfile } from "../deployment/profile.js";

/**
 * Что агенту разрешено собирать на тарифе.
 *
 * «Старт» и «Плюс» не получают контейнерный preview, поэтому сборка серверного проекта для них
 * бессмысленна: результат нельзя ни запустить, ни проверить. Отказ происходит до запуска
 * команды, а не после десяти минут `next build`. Статика и статика с serverless-функциями
 * разрешены: их отдаёт статический хостинг, а функции — одноразовый исполнитель.
 *
 * Это защита от случайной сборки, а не песочница: агент по-прежнему может править файлы.
 * Проверка намеренно смотрит только на команды сборки/запуска, чтобы не запрещать тесты,
 * линтеры и чтение проекта.
 */

const SERVER_COMMAND = new RegExp(
  [
    // package-manager scripts
    String.raw`(?:^|[;&|]\s*|\s)(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|dev|start|serve|preview)\b`,
    // framework CLIs, включая вызов через npx/локальный bin: `npx next build` — та же сборка
    String.raw`(?:^|[;&|]\s*|\s)(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:build|dev|preview|start)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:npx|bunx|npm\s+exec|pnpm\s+exec|yarn\s+exec)\s+(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:build|dev|preview|start)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:[^\s]*\/)?node_modules\/\.bin\/(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:build|dev|preview|start)\b`,
    // direct server entry points
    String.raw`(?:^|[;&|]\s*|\s)(?:node|tsx|ts-node|nodemon|deno|bun)\s+(?!--test\b)(?:--?[^\s]+\s+)*[^\s]+\.(?:js|mjs|cjs|ts)\b`,
    // Python app servers
    String.raw`(?:^|[;&|]\s*|\s)(?:uvicorn|gunicorn|flask|streamlit|python3?|fastapi)\b`,
  ].join("|"),
  "i",
);

/**
 * Команды, которые поднимают долгоживущий dev/start/preview-сервер. На тарифах без
 * контейнерного preview их нельзя запускать даже для статического проекта: preview.start
 * соберёт файлы и отдаст их сам, а отдельный процесс только займёт место в песочнице.
 * `npm run build` сюда намеренно не входит.
 */
const DEV_SERVER_COMMAND = new RegExp(
  [
    String.raw`(?:^|[;&|]\s*|\s)(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:dev|preview|start)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:npx|bunx|npm\s+exec|pnpm\s+exec|yarn\s+exec)\s+(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:dev|preview|start)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:[^\s]*\/)?node_modules\/\.bin\/(?:next|nuxt|remix|astro|svelte-kit|vite)\s+(?:dev|preview|start)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:uvicorn|gunicorn|flask|streamlit|fastapi)\b`,
    String.raw`(?:^|[;&|]\s*|\s)python3?\s+-m\s+(?:http\.server|SimpleHTTPServer)\b`,
  ].join("|"),
  "i",
);

/**
 * Сборка статического фронтенда. Проект с Vite-фронтендом в корне и сервером в отдельном
 * каталоге (`server/`, `api/`) профиль считает серверным, и без этого правила отказ получал и
 * корневой `npm run build`, который собирает только статику и запуска сервера не требует.
 */
const FRONTEND_BUILD_COMMAND = new RegExp(
  [
    String.raw`(?:^|[;&|]\s*|\s)(?:vite|astro|parcel|react-scripts|rollup|esbuild|webpack|ng)\s+(?:build|generate)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:npx|bunx|npm\s+exec|pnpm\s+exec|yarn\s+exec)\s+(?:vite|astro|parcel|react-scripts|rollup|esbuild|webpack|ng)\s+(?:build|generate)\b`,
    String.raw`(?:^|[;&|]\s*|\s)(?:[^\s]*\/)?node_modules\/\.bin\/(?:vite|astro|parcel|react-scripts|rollup|esbuild|webpack|ng)\s+(?:build|generate)\b`,
  ].join("|"),
  "i",
);
/** Скрипт сборки, который поднимает или собирает сервер: такой проект остаётся под запретом. */
const SERVER_BUILD_SCRIPT = /\b(next|nuxt|remix|node|tsx|ts-node|nodemon|uvicorn|gunicorn|fastapi|flask|python3?)\b/i;

export function isServerBuildCommand(command: string) {
  return SERVER_COMMAND.test(command);
}

export function isFrontendBuildCommand(command: string) {
  return FRONTEND_BUILD_COMMAND.test(command);
}

/** Корневой `scripts.build` собирает только фронтенд: рядом лежащий сервер он не трогает. */
function isFrontendBuildScript(script: string | null) {
  if (!script || SERVER_BUILD_SCRIPT.test(script)) return false;
  return FRONTEND_BUILD_COMMAND.test(script);
}

export function isDevServerCommand(command: string) {
  return DEV_SERVER_COMMAND.test(command);
}

export type PlanWorkGuardRefusal = { allowed: false; reason: string; code: "PLAN_FEATURE_REQUIRED" };
export type PlanWorkGuardResult = { allowed: true } | PlanWorkGuardRefusal;

/**
 * Отказ тарифа, а не ошибка проекта.
 *
 * Код нужен вызывающему: упавшую сборку модель может исправить, а ограничение тарифа — нет.
 * Автоматическая проверка обязана различать эти случаи, иначе запуск просит модель «исправить»
 * то, что от неё не зависит, и заканчивается ошибкой уже после её финального ответа.
 */
export class PlanWorkRefusedError extends Error {
  readonly code = "PLAN_FEATURE_REQUIRED" as const;
  readonly feature = "containerPreview" as const;
  constructor(reason: string) {
    super(reason);
    this.name = "PlanWorkRefusedError";
  }
}

export async function checkPlanCanBuildProject(input: {
  root: string;
  userId: string;
  /** Готовый тариф вызывающего: у проекта компании это тариф компании, не личный. */
  plan?: PlanId;
  command: string;
}): Promise<PlanWorkGuardResult> {
  if (!isServerBuildCommand(input.command)) return { allowed: true };
  const plan = input.plan ?? await accountPlanFor(input.userId).catch(() => "free" as const);
  // Контейнерный preview — это и есть право запускать серверный проект. На «Премиуме» оно есть.
  if (planAllows(plan, "containerPreview")) return { allowed: true };
  if (isDevServerCommand(input.command)) {
    return {
      allowed: false,
      code: "PLAN_FEATURE_REQUIRED",
      reason:
        "На этом тарифе контейнерный dev-сервер недоступен. Запускайте предпросмотр через preview.start: " +
        "он соберёт проект и отдаст статику. Команды сборки и тесты (npm run build, npm test) разрешены.",
    };
  }
  const profile = await readDeploymentProfile(input.root).catch(() => null);
  if (!profile || profile.projectType.backend !== "server") return { allowed: true };
  // Сервер лежит отдельным каталогом, а корень собирает статику: такая сборка разрешена, сервер
  // на этом тарифе всё равно не запустить. Если сервер в корне или его собирает тот же скрипт,
  // запрет остаётся.
  if (
    profile.projectType.serverDir &&
    profile.projectType.serverDir !== "." &&
    (isFrontendBuildCommand(input.command) || isFrontendBuildScript(profile.projectType.buildCommand))
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    code: "PLAN_FEATURE_REQUIRED",
    reason:
      "Тариф не позволяет собирать серверный проект: контейнерный preview доступен только на «Премиуме». " +
      "На этом тарифе агент собирает статику и serverless-функции. Уберите серверный запуск или перейдите на «Премиум».",
  };
}
