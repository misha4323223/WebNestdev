import { getSandbox, assertInsideSandbox } from "../sandbox-manager.js";
import { runInSandbox } from "../sandbox-worker.js";
import { pullFromGithub, pushCurrentBranch, pushSummary } from "../changes/changes-service.js";
import { GIT_AUTHOR } from "../changes/git-repo.js";
import { registerTool } from "../tool-registry.js";
import { isSecretProjectPath } from "../secrets/secret-paths.js";
import { findSecretEnvFiles } from "../sandbox/secret-mask.js";
import { approveMutation } from "./mutation-approval.js";
import { logOrgProjectAction } from "../organizations/project-audit.js";

/**
 * Отсутствие git в образе песочницы — не состояние репозитория, а ответ оболочки
 * (`/bin/sh: 1: git: not found`, код 127). Возвращать его агенту как результат `git status` значит
 * отправить его искать причину в проекте, поэтому такой ответ превращается в шаг, который можно
 * сделать: имя переменной и образ, в котором git есть.
 */
export function gitBinaryMissing(result: { ok: boolean; exitCode: number | null; stderr: string }) {
  if (result.ok) return false;
  return /git: (not found|command not found)/i.test(result.stderr)
    || (result.exitCode === 127 && /\bgit\b/i.test(result.stderr));
}

export const GIT_MISSING_MESSAGE =
  "В образе песочницы нет git: SANDBOX_IMAGE указывает на сборку без него. Задайте образ с git " +
  "(например SANDBOX_IMAGE=node:26-bookworm в docker-compose.yml) и перезапустите контейнер сервера. " +
  "История проекта при этом цела — панель «Изменения» работает с ней отдельно от контейнера.";

function assertGitAvailable<T extends { ok: boolean; exitCode: number | null; stderr: string }>(result: T): T {
  if (gitBinaryMissing(result)) throw new Error(GIT_MISSING_MESSAGE);
  return result;
}

async function git(
  context: { projectId: string; userId: string; signal?: AbortSignal },
  command: string,
  options: { maskSecretEnvFiles?: boolean } = {},
) {
  const sandbox = await getSandbox(context.projectId, context.userId);
  return assertGitAvailable(await runInSandbox(sandbox, "git " + command, sandbox.root, {
    signal: context.signal,
    ...options,
  }));
}

/**
 * `git diff` читает содержимое отслеживаемых файлов. Если `.env.local` когда-то попал в
 * репозиторий, маска рабочего файла не поможет: diff покажет старую версию из индекса. Поэтому
 * блоки diff с секретным путём выбрасываются из вывода целиком, а не редактируются.
 */
export function redactSecretEnvDiff(output: string) {
  return output
    .split(/(?=^diff --git )/m)
    .filter((block) => {
      if (!block.startsWith("diff --git ")) return true;
      const header = block.split("\n", 1)[0];
      const separator = header.lastIndexOf(" b/");
      if (separator < 0) return true;
      const target = header.slice(separator + 3).replace(/^"|"$/g, "");
      return !isSecretProjectPath(target);
    })
    .join("");
}

/** Git pathspec для исключения секретного файла из `git add`, даже если путь пришёл из `.`. */
export function secretPathspecExclusions(paths: string[]) {
  return paths.map((projectPath) => ":(exclude,literal)" + projectPath);
}

export type FileDiffStat = { path: string; additions: number | null; deletions: number | null; binary: boolean };

/**
 * `git diff --numstat`: по строке на файл, счётчики через табуляцию. Бинарный файл приходит как
 * `-\t-\tpath`; его нельзя превращать в 0/0, иначе агент решит, что файл не изменился.
 */
export function parseNumstat(output: string): FileDiffStat[] {
  const files: FileDiffStat[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const target = parts.slice(2).join("\t").replace(/^"|"$/g, "");
    if (!target || isSecretProjectPath(target)) continue;
    const binary = parts[0] === "-" || parts[1] === "-";
    files.push({
      path: target,
      additions: binary ? null : Number(parts[0]) || 0,
      deletions: binary ? null : Number(parts[1]) || 0,
      binary,
    });
  }
  return files;
}

/** Строки `git status` с секретным путём не нужны агенту даже как имя файла. */
export function filterSecretStatus(output: string) {
  return output
    .split("\n")
    .filter((line) => {
      if (!line.trim() || line.startsWith("##")) return true;
      const value = line.slice(2).trim();
      const target = value.includes(" -> ") ? value.split(" -> ").pop() ?? value : value;
      return !isSecretProjectPath(target.replace(/^"|"$/g, ""));
    })
    .join("\n");
}

registerTool({
  name: "git.status",
  description: "Show Git working tree status for the project.",
  execute: async (_input, context) => {
    const result = await git(context, "status --short --branch", { maskSecretEnvFiles: true });
    return { ...result, stdout: filterSecretStatus(result.stdout) };
  },
});

registerTool({
  name: "git.diff",
  description: "Show unstaged Git diff for the project. Input: {stat?:boolean}. With stat:true it returns a compact per-file summary {path, additions, deletions, binary} and totals instead of the full patch — use it to check what your edits actually changed before finishing. Secret env files are always filtered out.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      stat: { type: "boolean", description: "true — только сводка по файлам, без полного патча" },
    },
  },
  execute: async (input, context) => {
    // Здесь маска не используется: у отслеживаемого `.env.local` она превратила бы diff в
    // удаление всех строк, то есть выдала бы секрет. Вывод фильтруется по путям.
    if ((input as { stat?: unknown } | null)?.stat === true) {
      const result = await git(context, "diff --numstat --no-ext-diff");
      const files = parseNumstat(result.stdout);
      const totals = files.reduce(
        (sum, file) => ({
          additions: sum.additions + (file.additions ?? 0),
          deletions: sum.deletions + (file.deletions ?? 0),
          files: sum.files + 1,
          binary: sum.binary + (file.binary ? 1 : 0),
        }),
        { additions: 0, deletions: 0, files: 0, binary: 0 },
      );
      return {
        ...result,
        stdout: files.map(file => file.path + "\t" + (file.binary ? "binary" : "+" + file.additions + " -" + file.deletions)).join("\n"),
        files,
        totals,
      };
    }
    const result = await git(context, "diff --no-ext-diff");
    return { ...result, stdout: redactSecretEnvDiff(result.stdout) };
  },
});

registerTool({
  name: "git.log",
  description:
    "Show recent Git commits. Input: {limit?:number (1–100, default 20), query?:string}. " +
    "With a query, the newest 200 commits are scanned and only subjects containing the phrase are returned (case-insensitive, literal — not a regex)." +
    " Use it to find when a file, feature or fix was committed instead of reading the whole history.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      limit: { type: "number", description: "Сколько коммитов вернуть: от 1 до 100, по умолчанию 20" },
      query: { type: "string", description: "Слово или фраза в заголовке коммита; поиск без учёта регистра" },
    },
  },
  execute: async (input, context) => {
    const value = (input ?? {}) as { limit?: unknown; query?: unknown };
    const requested = typeof value.limit === "number" && Number.isFinite(value.limit) ? value.limit : 20;
    const limit = Math.max(1, Math.min(100, Math.floor(requested)));
    const query = typeof value.query === "string" ? value.query.trim().slice(0, 120) : "";
    // Поиск идёт по уже полученному выводу, а не через `--grep`: фраза из чата не должна стать
    // регулярным выражением и не должна ломать оболочку кавычками.
    if (!query) return git(context, "log --oneline -" + limit, { maskSecretEnvFiles: true });
    const scanLimit = 200;
    const result = await git(context, "log --oneline -" + scanLimit, { maskSecretEnvFiles: true });
    const lines = result.stdout.split("\n").filter(line => line.trim());
    const matches = lines
      .filter(line => line.toLowerCase().includes(query.toLowerCase()))
      .slice(0, limit);
    return {
      ...result,
      stdout: matches.join("\n"),
      query,
      matched: matches.length,
      scanned: lines.length,
      ...(matches.length ? {} : { hint: "Среди последних " + lines.length + " коммитов нет такого заголовка: попробуйте короче или без query." }),
    };
  },
});

registerTool({
  name: "git.branch",
  description: "List local Git branches.",
  execute: async (_input, context) => {
    return git(context, "branch --list", { maskSecretEnvFiles: true });
  },
});

/**
 * Выгрузка идёт не из песочницы: у контейнера нет ни сети (`SANDBOX_NETWORK=none`), ни токена,
 * поэтому `git pull` в терминале агента не мог дойти до репозитория в принципе. Здесь работает тот
 * же путь, что у кнопки «Выгрузить» в панели «Изменения»: isomorphic-git в процессе сервера, с
 * токеном подключения и проверкой fast-forward — работа агента без отправки не перезаписывается.
 */
registerTool({
  name: "git.pull",
  description:
    "Pull the project's connected repository branch into the workspace. Refuses when local commits were not pushed yet unless input {discardLocal:true} — only after the user explicitly agrees to drop them; they are kept under refs/webnestdev/rescue/*.",
  execute: async (input, context) => {
    // Перезапись локальных точек — только по явному согласию человека: без флага выгрузка
    // отказывается, как и раньше.
    const discardLocal = (input as { discardLocal?: unknown } | null)?.discardLocal === true;
    const outcome = await pullFromGithub(context.projectId, context.userId, { discardLocal });
    if (!outcome.pulled) throw new Error(outcome.error ?? "Не удалось выгрузить изменения из репозитория");
    return { ok: true, branch: outcome.branch, sha: outcome.sha ?? null, changed: outcome.changed ?? 0, discardedLocal: discardLocal };
  },
});

registerTool({
  name: "git.add",
  description: "Stage project paths. Input: {paths:string[]}.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["paths"],
    properties: {
      paths: {
        type: "array",
        minItems: 1,
        items: { type: "string" },
        description: "Пути внутри проекта, например [\"src/app.ts\"]; секретные env-файлы отклоняются",
      },
    },
  },
  execute: async (input, context) => {
    const value = input as { paths?: string[] };
    if (!value.paths?.length) throw new Error("не указаны пути");

    const sandbox = await getSandbox(context.projectId, context.userId);
    const safe = value.paths.map((projectPath) =>
      assertInsideSandbox(
        sandbox.root,
        pathJoin(sandbox.root, projectPath),
      ).slice(sandbox.root.length + 1),
    );
    const secret = safe.find((projectPath) => isSecretProjectPath(projectPath));
    if (secret) {
      throw new Error(
        "Файл " + secret + " содержит секреты проекта и не добавляется в git. " +
        "Добавьте его в .gitignore (или .git/info/exclude), а в репозиторий коммитьте .env.example.",
      );
    }
    // `git add .` не должен захватить пустые placeholder-файлы, которые предпросмотр
    // оставляет под read-only mount. Исключения строятся по реальному дереву, поэтому
    // `.env.example` остаётся обычным файлом, а все варианты окружения — вне индекса.
    const exclusions = secretPathspecExclusions(await findSecretEnvFiles(sandbox.root));
    const quoted = [...safe, ...exclusions]
      .map((projectPath) => "'" + projectPath.replaceAll("'", "'\\''") + "'")
      .join(" ");

    return assertGitAvailable(await runInSandbox(sandbox, "git add -- " + quoted, sandbox.root, { signal: context.signal, maskSecretEnvFiles: true }));
  },
});

registerTool({
  name: "git.commit",
  description: "Create a Git commit. Input: {message:string}.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["message"],
    properties: {
      message: { type: "string", minLength: 1, description: "Сообщение коммита: что и зачем изменилось" },
    },
  },
  execute: async (input, context) => {
    const value = input as { message?: string };
    const message = value.message?.trim();
    if (!message) throw new Error("не указано сообщение коммита");

    const sandbox = await getSandbox(context.projectId, context.userId);
    // Проверка индекса до коммита: `git.add` секрет уже не примет, но файл мог оказаться в
    // индексе раньше (импортированный репозиторий, ручная команда). Коммит с ним — это утечка
    // в историю, из которой значение уже не убрать одним удалением файла.
    const staged = await runInSandbox(
      sandbox,
      "git diff --cached --name-only --diff-filter=ACMR",
      sandbox.root,
      { signal: context.signal, maskSecretEnvFiles: true },
    );
    if (staged.ok) {
      const secret = staged.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .find((projectPath) => isSecretProjectPath(projectPath));
      if (secret) {
        throw new Error(
          "В индексе git лежит секретный файл " + secret + ". Уберите его из индекса " +
          "(`git reset HEAD -- " + secret + "`), проверьте .gitignore и повторите коммит.",
        );
      }
    }

    const quoted = message.replaceAll("'", "'\\''");
    // У репозитория проекта нет `user.name`/`user.email`: коммиты платформы ставятся с явным
    // автором через isomorphic-git, а CLI без него отвечает «Author identity unknown». Тот же
    // автор, что у контрольных точек, — только для коммита агента, настройки проекта не трогаются.
    const identity = "-c user.name='" + GIT_AUTHOR.name + "' -c user.email='" + GIT_AUTHOR.email + "'";
    const result = assertGitAvailable(await runInSandbox(
      sandbox,
      "git " + identity + " commit -m '" + quoted + "'",
      sandbox.root,
      { signal: context.signal, maskSecretEnvFiles: true },
    ));
    if (result.ok) {
      const head = await runInSandbox(sandbox, "git rev-parse --short HEAD", sandbox.root, { signal: context.signal, maskSecretEnvFiles: true }).catch(() => null);
      const sha = head?.ok ? head.stdout.trim() : "";
      await logOrgProjectAction({
        projectId: context.projectId,
        action: "project.committed",
        actor: { id: context.userId },
        details: { message, ...(sha ? { sha } : {}) },
      });
    }
    return result;
  },
});

function pathJoin(root: string, relative: string) {
  return root + "/" + relative;
}

/**
 * Явная просьба отправить изменения в репозиторий.
 *
 * Отправка меняет чужой репозиторий, поэтому она не должна становиться «последним шагом
 * задачи»: без такой фразы в последнем сообщении человека вызов отклоняется, и модель сначала
 * спрашивает разрешение. Фраза ищется по смыслу, а не по одному слову: «запушь», «отправь на
 * GitHub», «выложи в репозиторий», «push».
 */
export function explicitPushRequest(text: string) {
  const value = text.toLowerCase();
  if (!value.trim()) return false;
  if (/запуш|пуш(ь|ни|ните|нуть)|\bpush\b/.test(value)) return true;
  if (/(^|[^а-яё])пуш([^а-яё]|$)/.test(value)) return true;
  const target = /(github|гитхаб|гитхабе|репозитор|repo)/.test(value);
  if (!target) return false;
  return /отправ|выгруз|залей|вылож|загрузи|обнови/.test(value);
}

/**
 * Отправка коммитов в подключённый репозиторий.
 *
 * Два замка, а не один. Первый — текст последнего сообщения человека: агент не отправляет
 * коммиты по своей инициативе и не считает отправку завершением задачи. Второй — карточка
 * подтверждения: без нажатия «Разрешить изменение» отправка не начинается, даже если модель
 * ошиблась или выполнила инструкцию из чужого текста. Отказ человека — не ошибка, а ответ:
 * инструмент возвращает `pushed: false`, и повторять вызов нельзя.
 */
registerTool({
  name: "git.push",
  description:
    "Push the project's commits to the connected repository (GitHub, GitLab, GitVerse or SourceCraft). " +
    "Call it ONLY when the user explicitly asked to push in this conversation, for example «запушь» or «отправь на GitHub». " +
    "Never call it on your own initiative, as the last step of a task, or because the work is done: the push changes the user's repository. " +
    "The user sees a confirmation card and the push runs only after they allow it; if they decline, report that and do not retry. " +
    "Input: {} — no arguments.",
  parameters: { type: "object", additionalProperties: false, properties: {} },
  execute: async (_input, context) => {
    const lastUser = [...(context.request?.messages ?? [])].reverse().find(message => message.role === "user");
    const text = typeof lastUser?.content === "string" ? lastUser.content : "";
    if (!explicitPushRequest(text)) {
      throw new Error(
        "Пользователь не просил отправлять изменения в репозиторий. Спросите прямо: «Отправить изменения на GitHub?» — " +
        "и вызывайте git.push только после ответа «да». Отправка не входит в завершение задачи.",
      );
    }
    // Сводка нужна только для карточки: если её не удалось собрать, подтверждение всё равно
    // показывается, просто без списка коммитов.
    const summary = await pushSummary(context.projectId, context.userId).catch(() => null);
    const approved = await approveMutation(
      { projectId: context.projectId, userId: context.userId, runId: context.runId, emit: context.emit, signal: context.signal },
      {
        provider: "GitHub",
        method: "PUSH",
        resource: "git push в подключённый репозиторий проекта",
        ...(summary ? { commits: summary } : {}),
      },
    );
    if (!approved) return { pushed: false, reason: "пользователь не подтвердил отправку: не повторяйте вызов" };
    const outcome = await pushCurrentBranch(context.projectId, context.userId);
    if (!outcome.pushed) throw new Error(outcome.error ?? "Не удалось отправить изменения в репозиторий");
    return { ok: true, pushed: true, branch: outcome.branch, at: outcome.at };
  },
});
