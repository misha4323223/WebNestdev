/**
 * Как бюджет памяти считает контейнер песочницы: по выданному потолку или по факту.
 *
 * Раньше резервировался потолок `--memory` (1024 МБ для всех «обычных» команд). Это безопасно, но
 * неточно: `git status` и `npm run build` стояли в бюджете одинаково, и две сборки
 * занимали весь бюджет ноды, хотя фактически ели 300–400 МБ каждая. Замер на node-1 01.12.2026:
 * esbuild на 100 файлах — 305 МБ, на 200 — 348 МБ; упор в 1 ГБ даёт только синтетический бандл
 * на 300 файлов, и там 1 ГБ — потолок, а не потребность.
 *
 * Поэтому по умолчанию (`SANDBOX_MEMORY_MODE=measured`) сначала резервируется небольшая стартовая
 * доля, а после команды занятая память уточняется по замеру `docker stats`: пик × 1.3, но не ниже
 * 256 МБ и не выше потолка контейнера — выше он всё равно не вырастет, а ниже 256 МБ платформа не
 * опускает ни один контейнер. `reserved` возвращает прежнее поведение (резерв по потолку) одной
 * переменной, без выкатки нового кода.
 *
 * Стартовая доля нужна, чтобы решение о запуске было консервативным до первого замера: 512 МБ —
 * это середина между лёгкой командой (256 МБ) и сборкой (400–500 МБ по замеру). Короткая команда
 * (`ls`, `git status`) успевает закончиться до первого замера и платит ровно стартовую долю.
 *
 * Потолок `--memory` не меняется: контейнер по-прежнему не может выйти за 1024 МБ, и OOM внутри
 * контейнера остаётся способом отказа. Общий потолок ноды держит не бюджет, а cgroup-slice
 * (`SANDBOX_CGROUP_PARENT`): бюджет решает, сколько запускать, slice — сколько всего разрешено
 * ядру на все контейнеры песочницы сразу.
 */

export type SandboxMemoryMode = "measured" | "reserved";

const START_MB = 512;
const FLOOR_MB = 256;
const PEAK_FACTOR = 1.3;

/** Режим учёта. Неизвестное значение — ошибка, а не молчаливый откат: опечатка в `.env` иначе
 * выглядела бы как включённый замер. */
export function sandboxMemoryMode(raw: string | undefined = process.env.SANDBOX_MEMORY_MODE): SandboxMemoryMode {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "measured";
  if (value === "measured" || value === "reserved") return value;
  throw new Error('SANDBOX_MEMORY_MODE="' + value + '" не поддерживается: используйте measured или reserved');
}

/** Сколько резервировать до первого замера: половина потолка, но не больше 512 и не меньше 256 МБ
 * (если сам потолок меньше — ровно он). */
export function memoryStartMb(ceilingMb: number, budgetMb: number): number {
  const ceiling = Math.max(1, Math.floor(ceilingMb));
  const start = Math.min(ceiling, START_MB);
  const floor = Math.min(FLOOR_MB, ceiling);
  return Math.max(1, Math.min(Math.max(1, Math.floor(budgetMb)), Math.max(start, floor)));
}

/** Списание по замеру: пик с запасом на следующий запуск, в пределах [256, потолок] МБ. */
export function memoryChargeMb(peakMb: number, ceilingMb: number, budgetMb: number): number {
  const ceiling = Math.max(1, Math.floor(ceilingMb));
  const floor = Math.min(FLOOR_MB, ceiling);
  const measured = Math.ceil(Math.max(0, peakMb) * PEAK_FACTOR);
  return Math.max(1, Math.min(Math.max(1, Math.floor(budgetMb)), Math.max(floor, Math.min(ceiling, measured))));
}

/** Для документации и лога старта: одной строкой, как считается память. */
export function describeSandboxMemoryMode(): string {
  const mode = sandboxMemoryMode();
  return mode === "measured"
    ? "память контейнеров: по факту (старт " + START_MB + " МБ, списание max(" + FLOOR_MB + ", пик × " + PEAK_FACTOR + "))"
    : "память контейнеров: по потолку --memory";
}
