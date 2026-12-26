import { readFileSync } from "node:fs";
import os from "node:os";

/**
 * Занятость процессора узла.
 *
 * Процент считается по разнице двух снимков `/proc/stat`: сумма всех полей строки `cpu` — это
 * общее время, `idle + iowait` — простой. Одиночный снимок процента не даёт, поэтому снимок
 * хранится по ключу узла, а результат кэшируется на `TTL_MS`: экран админки опрашивает
 * `/api/admin/nodes` часто, и чтение `/proc/stat` на каждый запрос было бы лишней работой и
 * шумом. Если `/proc/stat` недоступен (не Linux) или между снимками прошло слишком много
 * времени, процент равен `null`, а не нулю.
 */
export type CpuStat = { total: number; idle: number };

export type NodeCpuReading = {
  cpuPercent: number | null;
  loadAvg1m: number;
  cpuCores: number;
};

const TTL_MS = 15_000;
const MAX_GAP_MS = 60_000;

/** Разбор первой строки `/proc/stat` (`cpu  user nice system idle iowait ...`). */
export function parseProcStat(text: string): CpuStat | null {
  const line = text.split("\n")[0]?.trim() ?? "";
  if (!line.startsWith("cpu")) return null;
  const values = line.split(/\s+/).slice(1).map(Number);
  if (values.length < 4 || values.some(value => !Number.isFinite(value))) return null;
  const idle = (values[3] ?? 0) + (values[4] ?? 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  return total > 0 ? { total, idle } : null;
}

/** Процент занятости между двумя снимками, округление до 0.1. */
export function cpuPercentBetween(prev: CpuStat, cur: CpuStat): number | null {
  const dTotal = cur.total - prev.total;
  const dIdle = cur.idle - prev.idle;
  if (dTotal <= 0) return null;
  const percent = (1 - dIdle / dTotal) * 100;
  return Math.round(Math.max(0, Math.min(100, percent)) * 10) / 10;
}

export type CpuSamplerOptions = {
  readStat?: () => string | null;
  loadAvg?: () => number;
  cpuCores?: () => number;
  now?: () => number;
  ttlMs?: number;
};

function readProcStatText(): string | null {
  try {
    return readFileSync("/proc/stat", "utf8");
  } catch {
    return null;
  }
}

type Snapshot = CpuStat & { at: number };

/** Создаёт сэмплер с кэшем и снимками по ключу узла. Вынесено для тестов. */
export function createCpuSampler(options: CpuSamplerOptions = {}) {
  const snapshots = new Map<string, Snapshot>();
  const cache = new Map<string, { at: number; reading: NodeCpuReading }>();
  const ttlMs = options.ttlMs ?? TTL_MS;
  return function sample(nodeKey: string): NodeCpuReading {
    const now = options.now ? options.now() : Date.now();
    const cached = cache.get(nodeKey);
    if (cached && now - cached.at < ttlMs) return cached.reading;

    const rawLoad = options.loadAvg ? options.loadAvg() : os.loadavg()[0];
    const loadAvg1m = Number.isFinite(rawLoad) && rawLoad >= 0 ? Math.round(rawLoad * 100) / 100 : 0;
    const rawCores = options.cpuCores ? options.cpuCores() : os.cpus().length;
    const cpuCores = Number.isFinite(rawCores) && rawCores > 0 ? Math.trunc(rawCores) : 0;

    let cpuPercent: number | null = null;
    const text = options.readStat ? options.readStat() : readProcStatText();
    const cur = text ? parseProcStat(text) : null;
    if (cur) {
      const prev = snapshots.get(nodeKey);
      snapshots.set(nodeKey, { ...cur, at: now });
      if (prev && now - prev.at <= MAX_GAP_MS) cpuPercent = cpuPercentBetween(prev, cur);
    }

    const reading: NodeCpuReading = { cpuPercent, loadAvg1m, cpuCores };
    cache.set(nodeKey, { at: now, reading });
    return reading;
  };
}

const defaultSampler = createCpuSampler();

/** Текущие CPU/load/ядра узла (с кэшем на 15 секунд). */
export function sampleNodeCpu(nodeKey: string): NodeCpuReading {
  return defaultSampler(nodeKey);
}
