/**
 * Итог последней уборки релизов хостинга для `/api/health` и аварийных писем.
 *
 * Сам `reconcileHosting` только пишет строку в лог: если удалить stale-релиз не удалось,
 * `failures24h` остаётся нулём, и ошибка копится молча (02.12.2026 так висел root-owned
 * релиз `bmg`). Здесь хранится последний проход и суммарное число ошибок с запуска —
 * этого достаточно, чтобы health показывал проблему и письмо уходило без чтения логов.
 *
 * Состояние в памяти намеренно: после рестарта `lastAt = null` («ещё не запускалась»),
 * а не ложное «всё хорошо».
 */

export type ReconcileHealthStats = {
  /** Время последнего завершённого прохода; `null` — прохода ещё не было. */
  lastAt: string | null;
  sitesChecked: number;
  /** Удалено каталогов-сирот за последний проход. */
  removed: number;
  /** Ошибки последнего прохода. */
  errors: number;
  /** Ошибки за все проходы с запуска процесса. */
  errorsTotal: number;
  runs: number;
};

const empty = (): ReconcileHealthStats => ({
  lastAt: null,
  sitesChecked: 0,
  removed: 0,
  errors: 0,
  errorsTotal: 0,
  runs: 0,
});

let state: ReconcileHealthStats = empty();

export function recordReconcileResult(
  result: { sitesChecked: number; orphanDirectoriesRemoved: number; errors: number },
  now = new Date(),
): ReconcileHealthStats {
  state = {
    lastAt: now.toISOString(),
    sitesChecked: result.sitesChecked,
    removed: result.orphanDirectoriesRemoved,
    errors: Math.max(0, result.errors),
    errorsTotal: state.errorsTotal + Math.max(0, result.errors),
    runs: state.runs + 1,
  };
  return { ...state };
}

export function reconcileHealthStats(): ReconcileHealthStats {
  return { ...state };
}

/** Для тестов: состояние не должно переживать проверку. */
export function resetReconcileHealth(): void {
  state = empty();
}
