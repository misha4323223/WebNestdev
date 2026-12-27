import type { ChatMessage } from "./types";
import { canvasTaskComment } from "./canvas-prompt";

/**
 * Первое сообщение агенту для нового проекта.
 *
 * Идея — это не только имя проекта: агент открывается сразу в планировщике и сам спрашивает,
 * что именно нужно, вместо пустого чата, где человек писал бы то же самое второй раз. Здесь же
 * едет контекст знакомства (роль, опыт, цель), чтобы первый план не приходилось переписывать.
 */
export function ideaKickoff(idea: string, context?: string) {
  return `${idea.trim()}${context ? `\n\n${context}` : ""}\n\nЭто первый запрос по новому проекту. Сейчас нужен только план: не изучай файлы, не упоминай, что проект пуст, и не пиши промежуточных рассуждений. Задай через question.ask два коротких вопроса по одному — для кого продукт и какие разделы и данные важны; если продукту нужны данные, предложи в этом же вопросе выбрать встроенную базу NestDev, свою базу или работу без базы. Затем спроси про стиль и тон. После ответов собери резюме проекта через plan.update: цель и аудитория, страницы и экраны, данные и выбранная база, интеграции, визуальный стиль, проверка. Все пункты оставь pending и не начинай разработку. Если проект веб-приложение с серверной частью, заложи в план и резюме раздельную сборку: frontend собирается в статический каталог, серверная часть запускается отдельным npm-скриптом на своём порту и обслуживает /api (и /ws, если нужен); в резюме укажи эти имена и пути. Такой проект должен открываться в лёгком предпросмотре. Единый процесс (Next.js, Nuxt, Remix), бота и проект без страниц так не делить — для них укажи обычный запуск.`;
}

/**
 * Служебные части автозапуска, которые не должен видеть человек.
 *
 * Первое сообщение проекта — это не реплика пользователя: шаблон, импорт и знакомство складывают
 * туда инструкции планировщику, контекст анкеты и пути загруженных файлов. Модель обязана их
 * получить, а в переписке они выглядят как чужой промт, поэтому чат показывает только смысл:
 * идею проекта или короткую подпись автозапуска. История при этом не меняется — на сервер уходит
 * исходный текст, и агент по-прежнему видит все инструкции.
 */
export type PublicAttachment = {
  /** Путь в проекте или публичная ссылка из хранилища. */
  path: string;
  image: boolean;
  remote: boolean;
};

export type PublicMessage = {
  text: string;
  /** true — сообщение целиком служебное и в закладках-запросах ему делать нечего. */
  internal: boolean;
  /** Вложения, восстановленные из служебного хвоста: по ним чат показывает превью. */
  attachments: PublicAttachment[];
};

const plannerTail = /\s*Сначала работай в режиме планировщика[\s\S]*$/;
// Инструкции планировщику в первом сообщении нового проекта — тоже служебная часть: человек
// написал идею, а не правила для модели.
const newProjectTail = /\s*Это первый запрос по новому проекту\.\s*Сейчас нужен только план:[\s\S]*$/;
// Задачу «собрать тему» запускает кнопка панели «Тема», а не пользователь: в переписке ей хватает
// одной строки, хотя модели уходит весь текст с шагами (см. lib/agent-compose.ts).
const themeSetup = /^Собери тему проекта/;
const onboardingContext = /\s*Контекст из знакомства при входе\.[\s\S]*?(?=\s*(?:Сначала работай в режиме планировщика|$))/;
const attachmentTail = /\s*Эти файлы уже (?:доступны|лежат в проекте, используй их по путям):\s*([\s\S]*)$/;

/**
 * Инструкция для загрузки файлов проекта. Она остаётся в запросе к модели, но вырезается из
 * человеческой реплики: пользователь прикрепил файл, а не писал служебный текст.
 */
export const PROJECT_ANALYSIS_TAIL = "\n\nПеред выполнением задачи сначала разберись, что за проект в загруженных файлах: определи стек, " +
  "пакетный менеджер, скрипты установки/сборки/запуска, точки входа, backend и необходимые переменные окружения. " +
  "Сверь это с PLAN FOR THIS RUN: если проекту нужен постоянный сервер или контейнерный предпросмотр, а тариф его " +
  "не даёт, не запускай dev/start и предложи «Премиум»; на текущем тарифе сделай только то, что действительно возможно. " +
  "Не начинай установку зависимостей до этого анализа.";

const projectFilePattern = /(?:^|[\\/])(?:package\.json|pnpm-lock\.yaml|yarn\.lock|package-lock\.json|requirements\.txt|pyproject\.toml|Pipfile|Cargo\.toml|go\.mod|pom\.xml|build\.gradle|composer\.json|Gemfile|docker-compose\.ya?ml|Dockerfile)$|\.(?:zip|tar|tgz|gz|rar|7z|js|jsx|ts|tsx|vue|svelte|py|go|rs|java|kt|php|rb|cs|sql|json|ya?ml|toml|md|html|css|scss|less)$/i;

/** Загружен ли вместе с задачей файл, по которому нужно сначала понять проект. */
export function looksLikeProjectUpload(files: Array<{name:string}>): boolean {
  return files.some(file => projectFilePattern.test(file.name));
}
const imageFile = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#].*)?$/i;

function parseAttachments(tail: string): PublicAttachment[] {
  const attachments: PublicAttachment[] = [];
  for (const line of tail.split("\n")) {
    const match = /^-\s+(.+?)\s+\((изображение в проекте|файл в проекте|изображение по публичной ссылке|файл по публичной ссылке|публичная ссылка в хранилище)\)\s*$/.exec(line);
    if (!match) continue;
    const attachmentPath = match[1] ?? "";
    const label = match[2] ?? "";
    const remote = label.includes("ссылк");
    attachments.push({
      path: attachmentPath,
      image: label.startsWith("изображение") || (label === "публичная ссылка в хранилище" && imageFile.test(attachmentPath)),
      remote,
    });
  }
  return attachments;
}

export type ApprovedPlanStep = { title: string; note?: string };

/**
 * Утверждение плана — не реплика пользователя, а событие перехода в разработку.
 * Шаги лежат в том же служебном сообщении, чтобы чат показал утверждённый план карточкой,
 * а не строкой «План утверждён» от лица человека.
 */
export function approvedPlanSteps(raw: string): ApprovedPlanStep[] | null {
  const text = raw.trim();
  if (!/^План утверждён\./.test(text)) return null;
  const steps: ApprovedPlanStep[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\.\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const body = match[2] ?? "";
    const separator = body.indexOf(" — ");
    if (separator < 0) steps.push({ title: body });
    else steps.push({ title: body.slice(0, separator), note: body.slice(separator + 3) });
  }
  return steps;
}

/**
 * Сырой ход планирования перед утверждением плана.
 *
 * Пока открыто окно планирования, человек видит только вопросы и резюме, а текст модели и
 * вызовы инструментов остаются в истории для контекста. После утверждения рабочий чат
 * показывает переписку, и тот же план появлялся дважды: карточкой и длинным текстом
 * ассистента. В переписке ход планировщика перед карточкой скрывается; сама история и то,
 * что получает модель, не меняются.
 */
export function hiddenPlanningIndexes(messages: ChatMessage[]): Set<number> {
  const hidden = new Set<number>();
  messages.forEach((message, index) => {
    if (message.role !== "user" || !approvedPlanSteps(message.content)) return;
    for (let previous = index - 1; previous >= 0; previous--) {
      const candidate = messages[previous];
      if (!candidate || candidate.role === "user") break;
      if (candidate.role === "assistant") hidden.add(previous);
    }
  });
  return hidden;
}

/** Реплики для показа в чате: без результатов инструментов и сырого плана перед карточкой. */
export function transcriptMessages(messages: ChatMessage[]): ChatMessage[] {
  const hidden = hiddenPlanningIndexes(messages);
  return messages.filter((message, index) => message.role !== "tool" && !hidden.has(index));
}

export function publicUserMessage(raw: string): PublicMessage {
  const text = raw.trim();
  // Задача из канваса: человек видит только свою просьбу, а селектор, координаты и снимок
  // остаются в тексте сообщения для агента и в переписке не показываются.
  const canvasComment = canvasTaskComment(text);
  if (canvasComment !== null) return { text: canvasComment, internal: false, attachments: [] };
  if (/^Разверни проект по квизу\./.test(text)) return { text: "Развернуть проект по выбранным параметрам", internal: false, attachments: [] };
  if (/^Продолжи развёртывание по квизу\./.test(text)) return { text: "Продолжить развёртывание", internal: false, attachments: [] };
  if (/^План утверждён\./.test(text)) return { text: "План утверждён — начинаю разработку", internal: true, attachments: [] };
  // Все коннекторы используют одну формулировку; раньше скрывался только GitHub, и огромный
  // служебный промпт GitLab/GitVerse висел в переписке как сообщение пользователя.
  const repository = /^Импортирован репозиторий (?:[^:]+):\s*([^\s(]+)/.exec(text);
  if (repository) return { text: "Импорт репозитория " + repository[1], internal: true, attachments: [] };
  const template = /^Быстрый старт(?:\s*:\s*[^→]+→\s*|\s+по шаблону\s*)«([^»]+)»/.exec(text);
  if (template) return { text: "Шаблон «" + template[1] + "»", internal: true, attachments: [] };
  if (themeSetup.test(text)) return { text: "Собрать тему проекта", internal: true, attachments: [] };
  const attachmentMatch = attachmentTail.exec(text);
  const attachments = attachmentMatch ? parseAttachments(attachmentMatch[1] ?? "") : [];
  const visible = text
    .replace(plannerTail, "")
    .replace(newProjectTail, "")
    .replace(onboardingContext, "")
    .replace(attachmentTail, "")
    .replace(PROJECT_ANALYSIS_TAIL, "")
    .trim();
  // `internal` относится ко всему сообщению, а не к вырезанной части: идея проекта и текст
  // с прикреплёнными файлами остаются запросами пользователя, даже если служебный хвост у них убран.
  const fallback = attachments.some(item => item.image) ? "Изображение" : attachments.length ? "Файл" : "Новая задача";
  return { text: visible || fallback, internal: !visible && attachments.length === 0, attachments };
}
