import type { AgentMode } from "../types.js";
import { plannerToolVisible } from "./planner-policy.js";

/**
 * Набор схем инструментов, который получает модель в одном запуске.
 *
 * Раньше каждый шаг отправлял все зарегистрированные инструменты: 72 схемы, около 69 000
 * символов. Почти половина из них относится к деплою и мобильным сборкам и обычной правке кода
 * не нужна. Здесь набор выбирается один раз на запуск: он остаётся стабильным для кэша
 * префикса DeepSeek и не раздувает каждый следующий шаг. Инструменты подключённых интеграций
 * (cloud, yandex, domain) остаются всегда: они зависят от аккаунта, а не от формулировки задачи.
 *
 * Это не замена проверкам безопасности: `executeTool` всё равно откажет в инструменте, которого
 * нет в этом наборе, а планировщик дополнительно запрещает изменения.
 */

const CORE_TOOLS = [
  "project.list_files", "project.stat",
  "fs.list", "fs.read", "fs.write", "fs.edit", "fs.rename", "fs.delete", "fs.grep", "fs.outline",
  "terminal.exec", "terminal.start", "terminal.tail", "terminal.stop", "terminal.jobs",
  "npm.install", "pip.install",
  "git.status", "git.diff", "git.log", "git.branch", "git.pull", "git.add", "git.commit", "git.push",
  "preview.start", "preview.stop", "preview.status", "preview.logs",
  "project.verify", "project.check", "project.assets", "verification.waive", "seo.templates", "seo.check",
  // Эти инструменты нужны обычной задаче, а не только деплою: системный промпт прямо
  // требует net.request/net.download для внешних API и файлов, database.status — перед
  // написанием хранения, service.status — перед просьбой о ключе интеграции.
  "net.request", "net.download",
  "database.status", "database.env", "database.client",
  "service.status", "service.env", "service.secrets",
  "browser.open", "browser.inspect",
  "image.view", "image.inspect", "image.generate", "video.generate", "ui.render",
  "note.remember", "note.find", "chat.history",
  "plan.update", "question.ask", "design.theme", "secrets.request", "platform.report",
  "agent.scout",
] as const;

/** Карта репозитория подключается только при включённом AGENT_REPO_MAP. */
const REPO_TOOLS = ["repo.map", "repo.find"] as const;
/** Тестовый контур подключается только при включённом AGENT_TEST_RUNNER. */
const TEST_TOOLS = ["project.test"] as const;
/** Архитектурная память подключается только при включённом AGENT_ARCH_MEMORY. */
const MEMORY_TOOLS = ["project.memory"] as const;
/** Milestone-план подключается только при включённом AGENT_MILESTONES. */
const MILESTONE_TOOLS = ["plan.milestones"] as const;
/** Мульти-исполнитель подключается только при включённом AGENT_MULTI_WRITER. */
const MULTI_WRITER_TOOLS = ["agent.delegate"] as const;
/** Инструменты, которые подключаются только когда пользователь включил поиск. */
const WEB_TOOLS = ["web.search", "web.read"] as const;
/** Chromium дорогой и запускается только по явному переключателю. */
const BROWSER_TOOLS = ["browser.runtime", "browser.scenario", "browser.screenshot", "browser.perf"] as const;
/** Деплой, облака, домены, базы и сервисы — отдельная группа по смыслу задачи. */
const DEPLOY_PREFIXES = ["deploy.", "domain.", "cloud.", "yandex.", "service.", "database."] as const;
/**
 * Публикация на самой платформе: отдельная небольшая группа, чтобы «опубликуй сайт» не тащило
 * в запуск весь внешний деплой (облака, базы, интеграции).
 */
const HOSTING_PREFIX = "hosting.";
const HOSTING_TOOLS = ["hosting.status", "hosting.publish", "hosting.domain.add", "hosting.domain.check"] as const;
const DEPLOY_TOOLS = ["access.request"] as const;
/**
 * Подключённые облака, домены и Yandex Cloud — состояние аккаунта, а не текст задачи.
 * Короткое «проверь ещё раз» после включения изменений не должно оставлять модель без
 * yandex.request: иначе она решает, что инструменты пропали, хотя подключение на месте.
 * Остальные дорогие группы (deploy, expo) по-прежнему выбираются по задаче.
 */
const INTEGRATION_TOOLS = [
  "cloud.status", "cloud.request", "cloud.catalog",
  "yandex.status", "yandex.resources", "yandex.request",
  "domain.check", "domain.list", "domain.request",
] as const;
/** Expo нужен только мобильному проекту, а не обычному лендингу. */
const MOBILE_PREFIX = "expo.";

const DEPLOY_RE = /(депло|deploy|хостинг|hosting|домен|domain|dns|ssl|сервер|vps|облак|cloud|yandex|яндекс|s3|storage|хранилищ|почт|email|smtp|оплат|payment|stripe|юkassa|подключ|интеграц|база данных|database|postgres|mysql|mongo|redis)/i;
/** Публикация на платформе и подключение своего домена к сайту — тоже повод дать hosting.*. */
const PUBLISH_RE = /(опублик|публикац|publish|выкат|вылож|залив|в сеть|релиз|rollout)/i;
const MOBILE_RE = /(expo|react native|мобильн|\bandroid\b|\bios\b)/i;

export type ToolCatalogOptions = {
  mode: AgentMode;
  task?: string;
  webSearch?: boolean;
  browserCheck?: boolean;
  /** Experimental repository map; off unless AGENT_REPO_MAP is enabled. */
  repoMap?: boolean;
  /** Experimental test runner; off unless AGENT_TEST_RUNNER is enabled. */
  testRunner?: boolean;
  /** Experimental durable project memory; off unless AGENT_ARCH_MEMORY is enabled. */
  archMemory?: boolean;
  /** Experimental run-sized milestone plan; off unless AGENT_MILESTONES is enabled. */
  milestones?: boolean;
  /** Experimental scoped implementer subagents; off unless AGENT_MULTI_WRITER is enabled. */
  multiWriter?: boolean;
  /**
   * Проект сам является мобильным (есть expo в package.json или app config). Тогда expo-инструменты
   * выдаются независимо от формулировки реплики: «собери приложение» тоже про сборку.
   */
  mobileProject?: boolean;
  /**
   * В проекте есть незавершённый `deploy_project.md`. Это состояние работы, а не слово в реплике:
   * «продолжай» после перезагрузки — тоже продолжение деплоя, и без группы `deploy.*` промт
   * требовал бы инструмент, которого модель не получила.
   */
  deployPlanActive?: boolean;
};

function isDeployTool(name: string) {
  return DEPLOY_PREFIXES.some(prefix => name.startsWith(prefix)) || (DEPLOY_TOOLS as readonly string[]).includes(name);
}

function isMobileTool(name: string) {
  return name.startsWith(MOBILE_PREFIX);
}

/**
 * Возвращает имена инструментов для запуска. Набор стабилен до конца запуска; задача и
 * переключатели влияют только на его состав, а не на порядок.
 */
export function selectToolNames(options: ToolCatalogOptions): string[] {
  const task = options.task ?? "";
  const deploy = DEPLOY_RE.test(task);
  const hosting = deploy || PUBLISH_RE.test(task) || options.deployPlanActive === true;
  // Слова в задаче — не единственный признак: проект может быть Expo-приложением, а реплика
  // короткой («собери приложение»). Тогда инструменты сборки нужны так же.
  const mobile = MOBILE_RE.test(task) || options.mobileProject === true;
  // Незавершённый план развёртывания — такой же признак проекта, как Expo-приложение: реплика
  // может быть короткой, а работа всё ещё продолжается.
  const deployPlan = options.deployPlanActive === true;
  const planner = options.mode === "planner";
  const names: string[] = [
    ...CORE_TOOLS,
    ...INTEGRATION_TOOLS,
    ...(options.repoMap ? REPO_TOOLS : []),
    ...(options.testRunner ? TEST_TOOLS : []),
    ...(options.archMemory ? MEMORY_TOOLS : []),
    ...(options.milestones ? MILESTONE_TOOLS : []),
    ...(options.multiWriter ? MULTI_WRITER_TOOLS : []),
    ...(options.webSearch ? WEB_TOOLS : []),
    ...(options.browserCheck ? BROWSER_TOOLS : []),
  ];
  // Дополнительные группы добавляются после ядра, чтобы порядок схем оставался предсказуемым.
  if (deploy || deployPlan) names.push("deploy.plan", "deploy.status", "deploy.check", "access.request");
  // Остальные инструменты групп находятся по префиксу в полном реестре: так новая команда
  // внутри уже выбранной группы не потеряется из-за забытого списка.
  const fromRegistry = (name: string) => {
    if (name.startsWith(HOSTING_PREFIX)) return hosting;
    if (isDeployTool(name)) return deploy;
    if (isMobileTool(name)) return mobile;
    return false;
  };
  // `getToolDefinitionsFor` сам отфильтрует имена, которых нет в реестре; здесь важно только
  // сохранить стабильный порядок и не включать чужие группы.
  for (const name of [
    ...HOSTING_TOOLS,
    "deploy.plan", "deploy.status", "deploy.check",
    "access.request",
    "expo.status", "expo.setup", "expo.build", "expo.build_status",
    "expo.update", "expo.updates", "expo.update.rollback",
  ]) {
    if (!fromRegistry(name)) continue;
    names.push(name);
  }
  const unique = [...new Set(names)];
  // Planner gets an allowlist, not a denylist: a new mutating tool is invisible until its
  // read/conditional policy is recorded in planner-policy.ts.
  return planner ? unique.filter(plannerToolVisible) : unique;
}

/**
 * Для тестов и наблюдаемости: сколько символов занимает выбранный набор. Это не точные токены —
 * коэффициент остаётся тем же, что у бюджета контекста.
 */
export function toolCatalogChars(names: readonly string[]): number {
  return names.reduce((sum, name) => sum + name.length, 0);
}
