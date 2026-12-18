import { statfs } from "node:fs/promises";
import { sandboxRootDir } from "./config.js";

/**
 * Тормоз на заполненном диске. Он останавливает только то, что добавляет байты (установка
 * зависимостей, сборка, скачивание), и намеренно не мешает удалять и править файлы: иначе с
 * полного диска нельзя было бы убрать мусор и занятость осталась бы высокой навсегда.
 *
 * Порог задан в процентах, а не в гигабайтах, сознательно: диски нод разные и растут
 * (48 ГБ у `node-1`, 100 ГБ у `node-2`), а один процент — это одно и то же правило на любой
 * машине. Гигабайтный порог пришлось бы пересчитывать после каждого увеличения диска.
 */

/** 85 % — выше порога алертов (75 %) и давления холодного яруса (75/68). */
export const DEFAULT_DISK_GROWTH_LIMIT_PERCENT = 85;

/** Как долго держится замер: в одном ответе агента может быть несколько растущих вызовов. */
const MEASURE_CACHE_MS = 5_000;

export class DiskGrowthLimitError extends Error {
  readonly statusCode = 507;
  readonly code = "DISK_GROWTH_LIMIT";

  constructor(
    readonly usedPercent: number,
    readonly limitPercent: number,
  ) {
    super(messageFor(usedPercent, limitPercent));
    this.name = "DiskGrowthLimitError";
  }
}

function messageFor(usedPercent: number, limitPercent: number): string {
  return (
    "На диске узла занято " +
    usedPercent +
    " % (порог " +
    limitPercent +
    " %): установка зависимостей, сборки и скачивание файлов остановлены, " +
    "чтобы не заполнить диск до конца. Удаление файлов, правка существующих и терминал работают: " +
    "удалите node_modules, старые сборки или ненужный проект — когда занятость опустится ниже порога, " +
    "работа продолжится."
  );
}

/**
 * Порог из env. Битое значение не отключает тормоз и не роняет запуск: берётся 85 %.
 * Ниже 50 % порог не опускается (это уже обычная работа), выше 99 % не поднимается:
 * 100 % означал бы «диск уже полон» и ничего не остановил бы заранее.
 */
export function diskGrowthLimitPercent(raw = process.env.WEBNESTDEV_DISK_GROWTH_LIMIT_PERCENT): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_DISK_GROWTH_LIMIT_PERCENT;
  return Math.min(99, Math.max(50, Math.round(value)));
}

/** Занятость раздела так же, как её считает health: свободно только то, что доступно. */
export function usedPercentOf(info: { blocks: number | bigint; bavail: number | bigint }): number | null {
  const total = Number(info.blocks);
  const available = Number(info.bavail);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(available)) return null;
  return Math.round(((total - available) / total) * 100);
}

export type DiskGuardDeps = {
  /** Подмена замера в тестах; в бою — `statfs`. */
  measure?: (root: string) => Promise<number | null>;
  now?: () => number;
};

const measured = new Map<string, { at: number; percent: number | null }>();

async function measureUsedPercent(root: string): Promise<number | null> {
  try {
    return usedPercentOf(await statfs(root));
  } catch {
    return null;
  }
}

export async function diskUsedPercentForGuard(root: string, deps: DiskGuardDeps = {}): Promise<number | null> {
  const now = (deps.now ?? Date.now)();
  const cached = measured.get(root);
  if (cached && now - cached.at < MEASURE_CACHE_MS) return cached.percent;
  const percent = await (deps.measure ?? measureUsedPercent)(root);
  measured.set(root, { at: now, percent });
  return percent;
}

/**
 * Занятость выше порога — причина отказа, `null` — место есть.
 *
 * `null` от `statfs` не блокирует работу: «не измерили» — это не «диск полон», и запрещать всё
 * из-за одного непрочитанного раздела было бы хуже, чем пропустить установку (health в этом
 * случае отдельно показывает «не измерено»).
 */
export async function diskGrowthLimitReason(options: { root?: string; deps?: DiskGuardDeps } = {}): Promise<string | null> {
  const percent = await diskUsedPercentForGuard(options.root ?? sandboxRootDir(), options.deps ?? {});
  if (percent === null) return null;
  const limit = diskGrowthLimitPercent();
  return percent >= limit ? messageFor(percent, limit) : null;
}

/**
 * Проверка перед растущей операцией. Путь предпросмотра возвращает `{ok:false,reason}`, поэтому
 * там используется `diskGrowthLimitReason`; здесь — для тех, кто обязан бросить исключение.
 */
export async function assertDiskCanGrow(options: { root?: string; deps?: DiskGuardDeps } = {}): Promise<void> {
  const percent = await diskUsedPercentForGuard(options.root ?? sandboxRootDir(), options.deps ?? {});
  if (percent === null) return;
  const limit = diskGrowthLimitPercent();
  if (percent >= limit) throw new DiskGrowthLimitError(percent, limit);
}

/** Только для тестов: кэш замера живёт на уровне модуля. */
export function resetDiskGuardCacheForTests() {
  measured.clear();
}
