/**
 * Одна проверка перед ответом.
 *
 * Агент проверяет работу сам, но иногда заканчивает без проверки: тогда ответ уходит с
 * пометкой «не проверено», а красные тесты остаются незамеченными. Это ровно тот случай,
 * который ловит гейт ответа: перед первым ответом без проверки платформа один раз запускает
 * тесты проекта сама.
 *
 * Это не возврат цикла сборки после каждой правки. Проверка одна, только в момент ответа, и
 * только если модель не проверяла работу сама.
 */

/**
 * Команда одной проверки. Сначала тесты проекта, а если тестового скрипта нет — сборка: для
 * лендингов сборка и есть проверка (битые ссылки на файлы, синтаксис). Запускается тем пакетным
 * менеджером, который объявлен в проекте. Если нет ни тестов, ни сборки, команда печатает
 * `NO_CHECK_SCRIPT`: тогда гейт работает как раньше и просит модель проверить работу.
 */
export const FINAL_CHECK_COMMAND =
  "node -e \"try{const fs=require('fs'),cp=require('child_process');" +
  "const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));" +
  "const scripts=pkg.scripts||{};" +
  "const arg=(scripts.test?'test':scripts.build?'build':null);" +
  "if(!arg){console.log('NO_CHECK_SCRIPT');process.exit(0)}" +
  "const m=fs.existsSync('pnpm-lock.yaml')?'pnpm':fs.existsSync('yarn.lock')?'yarn':fs.existsSync('bun.lockb')?'bun':'npm';" +
  "const r=cp.spawnSync(m,['run',arg],{stdio:'inherit'});" +
  "process.exit(r.status===null?1:r.status)}catch(e){console.error(e instanceof Error?e.message:String(e));process.exit(1)}\"";

/** Метка «в проекте нет ни тестов, ни сборки»: это не успех и не провал, проверку запустить нельзя. */
export const NO_CHECK_SCRIPT_MARKER = "NO_CHECK_SCRIPT";

/** Есть ли в проекте тестовый скрипт. Если нет — автоматическую проверку запускать нечем. */
export function finalCheckUnavailable(output: unknown): boolean {
  if (typeof output !== "object" || output === null) return false;
  const value = output as { stdout?: unknown; stderr?: unknown };
  for (const stream of [value.stdout, value.stderr]) {
    if (typeof stream === "string" && stream.includes(NO_CHECK_SCRIPT_MARKER)) return true;
  }
  return false;
}

/** Прошла ли автоматическая проверка. */
export function finalCheckPassed(output: unknown): boolean {
  if (typeof output !== "object" || output === null) return false;
  const value = output as { ok?: unknown; exitCode?: unknown; signal?: unknown };
  return value.ok === true && value.exitCode === 0 && value.signal == null && !finalCheckUnavailable(output);
}
