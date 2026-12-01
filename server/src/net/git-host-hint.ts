import { agentSafetySwitch, type AgentEnv } from "../agent/features.js";

/**
 * Подсказка к `net.request` на адрес git-хостинга.
 *
 * История репозитория через REST API — самый дорогой способ её получить: тридцать коммитов с
 * патчами дают сотни килобайт, и модель упирается не в лимит API, а в бюджет вывода шага
 * (12 000 знаков). Дальше она повторяет запрос с большим `maxChars`, ищет у API «компактный
 * формат», скачивает ответ файлом и только потом приходит к атом-фиду — пять шагов на список из
 * двадцати строк.
 *
 * Подсказка стоит ровно в момент запроса, поэтому не занимает системный промт и не спорит с ним:
 * правило «не тяни полный JSON» приходит тогда, когда модель его нарушает. Выключается
 * `AGENT_GIT_HOST_HINT=0` без выкатки.
 */

export const GIT_HOST_HINT_SWITCH = "AGENT_GIT_HOST_HINT";

/** Хосты, у которых история — это коммиты и патчи, а не произвольный JSON. */
const GIT_HOSTS = new Set([
  "bitbucket.org",
  "gitverse.ru",
  "api.gitverse.ru",
  "sourcecraft.dev",
]);

/**
 * Общая часть: она верна для любого хостинга и закрывает две самые частые ошибки — повтор запроса
 * с большим `maxChars` и попытку читать историю подключённого репозитория по сети.
 */
const COMMON =
  "Больший maxChars не поможет: режет бюджет шага, а не сервер, поэтому не повторяйте тот же запрос. " +
  "Если репозиторий подключён к проекту, история уже локальная: git.log, git.diff, git.pull — сеть не нужна.";

/**
 * `owner/repo` из адреса GitHub. У `api.github.com` путь начинается с `/repos/`, у сайта — сразу
 * с владельца; неоднозначный путь не угадывается, вместо него остаётся шаблон.
 */
function githubSlug(host: string, parts: string[]): string | null {
  if (host === "api.github.com") {
    return parts[0] === "repos" && parts.length >= 3 ? parts[1] + "/" + parts[2] : null;
  }
  return parts.length >= 2 ? parts[0] + "/" + parts[1] : null;
}

function adviceFor(host: string, parts: string[]): string | undefined {
  if (host === "github.com" || host === "api.github.com") {
    const slug = githubSlug(host, parts) ?? "<owner>/<repo>";
    return (
      "Это git-хостинг: историю не надо тянуть полным JSON. Последние коммиты — атом-фид " +
      "https://github.com/" + slug + "/commits/<ветка>.atom: двадцать записей, без токена, около 10 КБ. " +
      'Один коммит целиком — тот же запрос с headers:{"accept":"application/vnd.github.v3.diff"}: ' +
      "вернётся diff, а не JSON с патчами в полях."
    );
  }
  if (host === "gitlab.com" || host.endsWith(".gitlab.com")) {
    return (
      "Это git-хостинг: историю не надо тянуть полным JSON. Список коммитов — /repository/commits " +
      "с per_page не больше 5 (сервер отдаст короткую страницу), атом-фид проекта — " +
      "<адрес проекта>/-/commits/<ветка>?format=atom."
    );
  }
  if (GIT_HOSTS.has(host)) {
    return (
      "Это git-хостинг: историю не надо тянуть полным JSON — ограничьте per_page (не больше 5) " +
      "и проверьте, есть ли у проекта атом-фид (?format=atom)."
    );
  }
  return undefined;
}

/** Подсказка для адреса git-хостинга; `undefined` для остальных адресов и при выключенном флаге. */
export function gitHostHint(url: URL, env: AgentEnv = process.env): string | undefined {
  if (!agentSafetySwitch(GIT_HOST_HINT_SWITCH, env)) return undefined;
  // Запрос уже идёт за компактной лентой: подсказка «возьмите ленту» здесь только повторяет шаг.
  if (/\.atom$/.test(url.pathname) || /[?&]format=atom\b/.test(url.search)) return undefined;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const advice = adviceFor(host, url.pathname.split("/").filter(Boolean));
  return advice ? advice + " " + COMMON : undefined;
}
