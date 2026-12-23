/**
 * Согласие человека на отправку коммитов в репозиторий.
 *
 * Просьба приходит двумя путями: словами в чате («запушь», «отправь на GitHub», короткое «да»
 * в ответ на вопрос агента) или кнопкой в окне вопроса. Ответ кнопкой не попадает в реплики
 * пользователя, поэтому последний подтверждённый вопрос запоминается на короткое время: иначе
 * `git.push` отклонял отправку сразу после нажатия «Да».
 */

/** Куда уходят коммиты: GitHub, GitLab и другие подключённые сервисы, а не почта и формы. */
const PUSH_TARGET = /(github|гитхаб|gitlab|gitverse|sourcecraft|репозитор|\bpush\b|запуш|выгруз|вылож|залей|залить)/i;

/** Первое слово короткого утвердительного ответа: «да», «отправляй», «выгрузи», «ок». */
const AFFIRMATIVE_START = /^(да|ага|угу|ок|окей|хорошо|давай|конечно|разрешаю|подтверждаю|го|yes|yep|ok|okay|sure|отправ(ить|ь|ляй|ляйте)|пуш(ь|ни|ните)|запуш(ь|и|ите)?|выгруз(и|ите|ить|жай|жайте)|вылож(и|ите|ить)|залей|залить)$/i;

/** Слова, из которых может состоять короткое согласие: «да, отправляй на GitHub». */
const REPLY_WORDS = new Set([
  "да", "ага", "угу", "ок", "окей", "хорошо", "давай", "конечно", "разрешаю", "подтверждаю", "го", "yes", "yep", "ok", "okay", "sure",
  "можно", "пожалуйста", "ну", "же", "точно", "всё", "все", "их", "это", "изменения", "изменений", "коммиты", "коммитов", "на", "в",
  "github", "гитхаб", "гитхабе", "репозиторий", "gitlab", "gitverse", "sourcecraft", "push", "пуш",
  "отправляй", "отправляйте", "отправь", "отправьте", "отправить", "пушь", "пушни", "пушните",
  "запушь", "запуш", "запуши", "запушите", "выгружай", "выгружайте", "выгрузи", "выгрузите", "выгрузить",
  "выложи", "выложите", "выложить", "залей", "залейте", "залить",
]);

const NEGATIVE = /(^|[^a-zа-яё])(нет|неа|не надо|не нужно|не хочу|отмена|отменить|отказ|не отправляй|не отправляйте|не пуш|не выгружай|no|nope|cancel)([^a-zа-яё]|$)/i;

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

/** Упоминает ли текст отправку в репозиторий (без требования согласия). */
export function mentionsPushTarget(text: string) {
  return PUSH_TARGET.test(text);
}

/**
 * Короткий утвердительный ответ без отрицания: «да», «да, отправляй», «Ок».
 * Длинная фраза вроде «давай сделаем лендинг» согласием на отправку не считается.
 */
export function affirmativeReply(text: string) {
  const value = text.trim();
  if (!value || value.length > 120) return false;
  if (NEGATIVE.test(value)) return false;
  const words = value.toLowerCase().split(/[^a-zа-яё0-9-]+/).filter(Boolean);
  if (!words.length || words.length > 6) return false;
  if (!AFFIRMATIVE_START.test(words[0] ?? "")) return false;
  return words.every(word => REPLY_WORDS.has(word));
}

type RecentAnswer = { question: string; answer: string; at: number };

const recentAnswers = new Map<string, RecentAnswer>();
const ANSWER_TTL_MS = 15 * 60 * 1000;

function answerKey(projectId: string, userId: string) {
  return projectId + "\u0000" + userId;
}

/** Запоминает ответ на вопрос агента: кнопка «Да» в окне должна работать как согласие. */
export function recordQuestionAnswer(input: {
  projectId: string;
  userId: string;
  question: string;
  answer: string;
  now?: number;
}) {
  const answer = input.answer.trim();
  if (!answer) return;
  recentAnswers.set(answerKey(input.projectId, input.userId), {
    question: input.question,
    answer,
    at: input.now ?? Date.now(),
  });
}

/**
 * Был ли только что утвердительный ответ на вопрос про отправку в репозиторий.
 * Ответ забирается один раз: повторный вызов `git.push` без нового согласия отклоняется.
 */
export function consumeQuestionPush(projectId: string, userId: string, now = Date.now()) {
  const key = answerKey(projectId, userId);
  const entry = recentAnswers.get(key);
  if (!entry) return false;
  recentAnswers.delete(key);
  if (now - entry.at > ANSWER_TTL_MS) return false;
  if (!mentionsPushTarget(entry.question) && !mentionsPushTarget(entry.answer)) return false;
  return affirmativeReply(entry.answer);
}

/** Сброс памяти между тестами. */
export function clearRecentQuestionAnswers() {
  recentAnswers.clear();
}
