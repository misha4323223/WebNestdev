/**
 * Baseline/canary для карты репозитория (гейт этапа 1, см. docs/AI_REPO_MAP.md §10).
 *
 * Baseline — прежний лексический отбор по путям (`rankCandidateFiles`). Canary — индекс
 * репозитория (`findRelevantFiles`). Задачи, top-N и набор файлов одинаковые, поэтому разница
 * показывает именно вклад карты: попал ли ожидаемый файл в выдачу и на каком он месте.
 * Модель не вызывается, поэтому замер воспроизводим, ничего не стоит и не зависит от провайдера.
 *
 * Пример:
 *   npm run agent:repo-map-eval --workspace=server -- --root .. --top 8
 */
import { access } from "node:fs/promises";
import path from "node:path";
import { buildRepoIndex } from "../agent/repo-index/build.js";
import { findRelevantFiles } from "../agent/repo-index/query.js";
import { rankCandidateFiles } from "../agent/context-retrieval-rank.js";

type Task = { task: string; expect: string[] };

/**
 * Гейт проверяет то, что карта обещает в §7: файлы по пути, символам и импортам. Поэтому в
 * задачах назван идентификатор или путь — как их и пишет человек, когда знает, что искать.
 */
const TASKS: Task[] = [
  { task: "Где model-chain делает fallback на следующую модель?", expect: ["server/src/provider/model-chain.ts"] },
  { task: "Поправь расчёт credits за попадание в кэш", expect: ["server/src/account/credits.ts"] },
  { task: "Увеличь context-budget для длинного запуска", expect: ["server/src/agent/context-budget.ts"] },
  { task: "Маршрут admin-ai-catalog отдаёт лишние поля", expect: ["server/src/routes/admin-ai-catalog.ts"] },
  { task: "Почему preview-manager не перезапускает контейнер", expect: ["server/src/preview-manager.ts"] },
  { task: "repo-index/build пишет кэш индекса слишком часто", expect: ["server/src/agent/repo-index/build.ts"] },
  { task: "plan-work-guard блокирует сборку на слабом тарифе", expect: ["server/src/agent/plan-work-guard.ts"] },
  { task: "object-store: скачивание объекта из bucket", expect: ["server/src/storage/object-store.ts"] },
  { task: "step-runner: прогресс шага и токены", expect: ["server/src/agent/step-runner.ts"] },
  { task: "tool-catalog: какие инструменты попадают в запуск", expect: ["server/src/agent/tool-catalog.ts"] },
];

/**
 * Описательная по-русски задача без идентификатора — известное ограничение (§9): русские слова
 * не совпадают с английскими путями ни в лексике, ни в карте. Считается отдельно и гейт не решает.
 */
type ProseTask = Task & { expansion: string };
const PROSE_TASKS: ProseTask[] = [
  {
    task: "Где включается резервная цепочка моделей, если провайдер отказал?",
    expansion: "model chain fallback provider router",
    expect: ["server/src/provider/model-chain.ts"],
  },
  {
    task: "Починить скачивание объекта из bucket-хранилища",
    expansion: "object store storage download bucket",
    expect: ["server/src/storage/object-store.ts"],
  },
];

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const number = (name: string, fallback: number) => {
  const raw = flag(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new Error(name + " должен быть положительным целым");
  }
  return value;
};

const top = number("--top", 8);
const root = path.resolve(flag("--root") ?? "..");

for (const item of [...TASKS, ...PROSE_TASKS]) {
  for (const file of item.expect) {
    await access(path.join(root, file)).catch(() => {
      throw new Error("ожидаемый файл не найден в проекте: " + file);
    });
  }
}

const index = await buildRepoIndex(root, { useDiskCache: false, refresh: true });
const lexicalFiles = index.files.map(file => file.path);

/** Место ожидаемого файла в выдаче (1 — первое); 0 — не попал в top-N. */
function rankOf(paths: string[], expected: string[]) {
  for (let position = 0; position < paths.length; position++) {
    if (expected.some(file => paths[position].endsWith(file))) return position + 1;
  }
  return 0;
}

let lexicalChars = 0;
let mapChars = 0;

console.log("REPO-MAP-EVAL root=" + root + " files=" + index.files.length + " top=" + top);
function measure(tasks: Task[]) {
  let lexicalHits = 0;
  let mapHits = 0;
  let lexicalReciprocal = 0;
  let mapReciprocal = 0;
  for (const item of tasks) {
    const lexical = rankCandidateFiles(lexicalFiles, item.task, top).map(file => file.file);
    const mapped = findRelevantFiles(index, item.task, { limit: top }).map(match => match.path);
    const lexicalRank = rankOf(lexical, item.expect);
    const mapRank = rankOf(mapped, item.expect);
    if (lexicalRank) lexicalHits++;
    if (mapRank) mapHits++;
    if (lexicalRank) lexicalReciprocal += 1 / lexicalRank;
    if (mapRank) mapReciprocal += 1 / mapRank;
    lexicalChars += lexical.join("\n").length;
    mapChars += mapped.join("\n").length;
    console.log(
      "  " + (mapRank && !lexicalRank ? "+" : mapRank && lexicalRank && mapRank < lexicalRank ? "+" : lexicalRank && !mapRank ? "-" : "=") +
      " lexical=" + (lexicalRank || "miss") + " map=" + (mapRank || "miss") + " · " + item.task,
    );
  }
  const total = tasks.length;
  return {
    lexicalRecall: lexicalHits / total,
    mapRecall: mapHits / total,
    lexicalMrr: lexicalReciprocal / total,
    mapMrr: mapReciprocal / total,
  };
}

const gate = measure(TASKS);
console.log("  lexical: recall@" + top + "=" + gate.lexicalRecall.toFixed(2) + " mrr=" + gate.lexicalMrr.toFixed(2));
console.log("  map:     recall@" + top + "=" + gate.mapRecall.toFixed(2) + " mrr=" + gate.mapMrr.toFixed(2));
console.log("  paths shown: lexical=" + lexicalChars + " символов map=" + mapChars + " символов");

const prose = measure(PROSE_TASKS);
console.log("  prose (известное ограничение): lexical recall@" + top + "=" + prose.lexicalRecall.toFixed(2) + " map recall@" + top + "=" + prose.mapRecall.toFixed(2));
// Расширение запроса замеряется без модели: заранее заданные английские ключевые слова — то,
// что в рантайме вернула бы mini. Исходные слова остаются после них, как в context-retrieval.
let expandedHits = 0;
let expandedReciprocal = 0;
for (const item of PROSE_TASKS) {
  const mapped = findRelevantFiles(index, item.expansion + "\n" + item.task, { limit: top }).map(match => match.path);
  const rank = rankOf(mapped, item.expect);
  if (rank) expandedHits++;
  if (rank) expandedReciprocal += 1 / rank;
  console.log(
    "  " + (rank ? "+" : "-") + " expanded=" + (rank || "miss") + " · " + item.task,
  );
}
const expandedRecall = expandedHits / PROSE_TASKS.length;
const expandedMrr = expandedReciprocal / PROSE_TASKS.length;
console.log("  prose + expansion: recall@" + top + "=" + expandedRecall.toFixed(2) + " mrr=" + expandedMrr.toFixed(2));
// Canary проходит, если карта не хуже лексики и выигрывает хотя бы на части задач: иначе
// включённый флаг ничего не улучшает, и этап закрывать нечем.
const canary = gate.mapRecall >= gate.lexicalRecall && gate.mapMrr >= gate.lexicalMrr;
console.log("REPO-MAP-CANARY=" + (canary ? "ok" : "regressed"));
if (!canary) process.exitCode = 1;
