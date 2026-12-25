import { CHAT_SCREENSHOT_RULES } from "./chat-screenshot-rules.js";
import { dateContextLine } from "./date-context.js";
import {
  CORE_PROMPT,
  DEPLOYMENT_RULES,
  INTERACTIVE_UI_BASE_RULES,
  MEDIA_RULES,
  PLATFORM_RULES,
  PREVIEW_RUNTIME_RULES,
  SCOUT_RULES,
  SEO_RULES,
  SELF_CHECK_RULES,
  VERIFICATION_STOP_RULES,
} from "./message-builder.js";
import { ENGINEERING_RULES } from "./engineering-rules.js";
import { agentSafetySwitch } from "./features.js";
import { MOBILE_TOOL_RULES } from "./expo-tool-rules.js";
import { PLATFORM_PUBLISH_RULES } from "./platform-publish-rules.js";
import { PLATFORM_ERROR_RULES } from "./platform-error-rules.js";

/**
 * Chromium-инструменты: только они приходят вместе с `browserCheck`, в отличие от `browser.open` и
 * `browser.inspect`, которые доступны всегда и Chromium не поднимают.
 */
const BROWSER_CHECK_TOOLS = new Set(["browser.runtime", "browser.scenario", "browser.screenshot", "browser.perf"]);

/**
 * Задача про публичные страницы: лендинг, каталог, блог, портфолио, публикация или SEO. Только
 * в этом случае нужен длинный SEO-блок; внутренняя правка приложения без публичной части — нет.
 */
const PUBLIC_PAGE_WORDS = /(сайт|лендинг|landing|\bsite\b|страниц|\bpage|seo|блог|blog|магазин|store|shop|каталог|catalog|портфолио|portfolio|документац|publish|опублик|деплой|deploy|витрин)/i;

export function wantsPublicPages(task: string): boolean {
  return PUBLIC_PAGE_WORDS.test(task);
}

/**
 * Собирает системный промт под конкретный каталог инструментов запуска.
 *
 * Правило простое: блок, который говорит «зови deploy.status», «зови expo.build» или «сделай
 * финальный кадр через browser.screenshot», включается только вместе с этой группой. Иначе модель
 * получает инструкцию про инструмент, которого нет: она либо тратит шаг на отказ, либо обещает
 * пользователю действие, которое не может выполнить.
 *
 * Сам `SYSTEM_PROMPT` остаётся полным — он нужен тестам и совместимости; выбор делает рантайм
 * один раз на запуск, вместе с `selectToolNames`.
 *
 * SEO-блок — самый длинный из условных (около 2,3 тыс. знаков) и говорит только про публичные
 * страницы. При включённом `AGENT_PROMPT_SLIM` он добавляется, когда в запуске есть `deploy.*`
 * или сама задача про сайт с публичными страницами: на правке кнопки в закрытом кабинете он не
 * нужен и только размывает правила. `seo.*` есть в базовом наборе инструментов всегда, поэтому
 * решает именно текст задачи. `AGENT_PROMPT_SLIM=0` возвращает прежнее поведение без выкатки.
 */
export function systemPromptFor(toolNames: readonly string[], task = "", now: Date = new Date()): string {
  let deploy = false;
  let expo = false;
  let browser = false;
  let waive = false;
  let platformReport = false;
  for (const name of toolNames) {
    if (name.startsWith("deploy.")) deploy = true;
    else if (name.startsWith("expo.")) expo = true;
    else if (name === "verification.waive") waive = true;
    else if (name === "platform.report") platformReport = true;
    else if (BROWSER_CHECK_TOOLS.has(name)) browser = true;
  }
  const seoRules = !agentSafetySwitch("AGENT_PROMPT_SLIM") || deploy || wantsPublicPages(task);
  // Дата идёт первой строкой: модель иначе берёт её из памяти обучения.
  return dateContextLine(now) +
    CORE_PROMPT +
    SELF_CHECK_RULES +
    (waive ? VERIFICATION_STOP_RULES : "") +
    ENGINEERING_RULES +
    (expo ? MOBILE_TOOL_RULES : "") +
    (deploy ? DEPLOYMENT_RULES : "") +
    PLATFORM_PUBLISH_RULES +
    SCOUT_RULES +
    MEDIA_RULES +
    INTERACTIVE_UI_BASE_RULES +
    (browser ? CHAT_SCREENSHOT_RULES : "") +
    PLATFORM_RULES +
    (platformReport ? PLATFORM_ERROR_RULES : "") +
    PREVIEW_RUNTIME_RULES +
    (seoRules ? SEO_RULES : "");
}
