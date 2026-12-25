/**
 * Пороги здоровья платформы — один источник правды для писем и админ-API.
 *
 * Здесь нет чтения файлов и отправки: только сравнение уже собранных чисел. Благодаря этому
 * один и тот же набор правил используют и планировщик алертов, и `/api/admin/infra`, а тесты
 * проверяют границы без Docker, S3 и почты.
 */

export const HEALTH_THRESHOLDS = {
  diskUsedPercent: 75,
  memoryUsedPercent: 85,
  swapUsedPercent: 50,
  archiveErrorsLastHour: 0,
  backupMaxAgeHours: 30,
  /** 16 МБ — заметный разрыв, после которого standby уже не «почти догнал». */
  replicationLagBytes: 16 * 1024 * 1024,
  /**
   * Контроллер пишет снимок раз в CHECK_INTERVAL_SECONDS (5 с). Запас в 3 минуты покрывает
   * медленный такт (docker inspect с таймаутом 15 с) и лаг чтения через FUSE/Gluster. Проверка
   * алертов и так идёт раз в 5 минут, поэтому мёртвый контроллер всё равно виден на следующем
   * цикле.
   */
  haStatusMaxAgeSeconds: 180,
} as const;

export type HealthCheckId =
  | "disk"
  | "memory"
  | "swap"
  | "archive"
  | "backup"
  /** Ошибки последнего прохода уборки релизов хостинга (hosting/reconcile-health.ts). */
  | "reconcile"
  | "replication"
  | "standby"
  | "controller"
  /** Доля отказов маршрутов ИИ за окно; считается в health/provider-checks.ts. */
  | "provider"
  /** Доля упавших запусков агента за окно. */
  | "runs"
  /** Доля входа из кэша провайдера: падение значит, что префикс промпта перестал быть стабильным. */
  | "cache";
export type HealthUnit = "percent" | "count" | "hours" | "bytes";

export type HealthCheck = {
  id: HealthCheckId;
  label: string;
  /** `null` — показатель не измерен; это не «всё хорошо». */
  ok: boolean | null;
  value: number | null;
  limit: number;
  unit: HealthUnit;
  detail?: string;
};

export type HealthStatus = "ok" | "degraded" | "unknown";

export type HealthInput = {
  diskUsedPercent: number | null;
  memoryUsedPercent: number | null;
  swapUsedPercent: number | null;
  /** Swap вообще есть на хосте? Без swap проверка не применима, а не «идеально». */
  swapConfigured: boolean;
  archiveErrorsLastHour: number;
  /** Проверка бэкапа имеет смысл только для Postgres, а не для JSON-хранилища. */
  backupApplicable: boolean;
  backupAgeHours: number | null;
  backupDetail?: string;
  /** `undefined` — хостинг выключен или уборка ещё не запускалась: проверку не добавляем. */
  reconcileErrors?: number | null;
  reconcileDetail?: string;
};

const round = (value: number) => Math.round(value * 10) / 10;

function percentCheck(
  id: "disk" | "memory" | "swap",
  label: string,
  value: number | null,
  limit: number,
  detail?: string,
): HealthCheck {
  if (value === null) {
    return { id, label, ok: null, value: null, limit, unit: "percent", detail: detail ?? "не измерено" };
  }
  const rounded = round(value);
  return {
    id,
    label,
    ok: rounded < limit,
    value: rounded,
    limit,
    unit: "percent",
    ...(detail ? { detail } : {}),
  };
}

export function buildHealthChecks(input: HealthInput): HealthCheck[] {
  const checks: HealthCheck[] = [
    percentCheck("disk", "Диск", input.diskUsedPercent, HEALTH_THRESHOLDS.diskUsedPercent),
    percentCheck("memory", "Память", input.memoryUsedPercent, HEALTH_THRESHOLDS.memoryUsedPercent),
  ];

  if (!input.swapConfigured) {
    checks.push({
      id: "swap",
      label: "Swap",
      ok: true,
      value: null,
      limit: HEALTH_THRESHOLDS.swapUsedPercent,
      unit: "percent",
      detail: "swap не настроен",
    });
  } else {
    checks.push(percentCheck("swap", "Swap", input.swapUsedPercent, HEALTH_THRESHOLDS.swapUsedPercent));
  }

  const archiveErrors = Math.max(0, Math.trunc(input.archiveErrorsLastHour));
  checks.push({
    id: "archive",
    label: "Архивация проектов",
    ok: archiveErrors <= HEALTH_THRESHOLDS.archiveErrorsLastHour,
    value: archiveErrors,
    limit: HEALTH_THRESHOLDS.archiveErrorsLastHour,
    unit: "count",
    ...(archiveErrors > 0 ? { detail: "ошибки за последний час" } : {}),
  });

  if (!input.backupApplicable) {
    checks.push({
      id: "backup",
      label: "Резервная копия",
      ok: true,
      value: null,
      limit: HEALTH_THRESHOLDS.backupMaxAgeHours,
      unit: "hours",
      detail: "не применимо: JSON-хранилище",
    });
  } else if (input.backupAgeHours === null) {
    checks.push({
      id: "backup",
      label: "Резервная копия",
      ok: false,
      value: null,
      limit: HEALTH_THRESHOLDS.backupMaxAgeHours,
      unit: "hours",
      detail: input.backupDetail ?? "манифест последней копии не найден",
    });
  } else {
    const age = Math.max(0, round(input.backupAgeHours));
    checks.push({
      id: "backup",
      label: "Резервная копия",
      ok: age <= HEALTH_THRESHOLDS.backupMaxAgeHours,
      value: age,
      limit: HEALTH_THRESHOLDS.backupMaxAgeHours,
      unit: "hours",
    });
  }

  if (input.reconcileErrors !== undefined) {
    const errors = input.reconcileErrors === null ? null : Math.max(0, Math.trunc(input.reconcileErrors));
    checks.push({
      id: "reconcile",
      label: "Уборка релизов публикации",
      ok: errors === null ? null : errors === 0,
      value: errors,
      limit: 0,
      unit: "count",
      ...(errors === null
        ? { detail: "уборка ещё не запускалась" }
        : errors > 0
          ? { detail: input.reconcileDetail ?? "ошибки удаления старых релизов" }
          : {}),
    });
  }

  return checks;
}

/** Худший статус: ошибка важнее неизвестного значения, неизвестное — важнее «всё хорошо». */
export function healthStatus(checks: HealthCheck[]): HealthStatus {
  if (checks.some(check => check.ok === false)) return "degraded";
  if (checks.some(check => check.ok === null)) return "unknown";
  return "ok";
}
