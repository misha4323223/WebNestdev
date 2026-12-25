import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { hashAuditIp } from "../secrets/secret-audit.js";

/**
 * Журнал безопасности платформы: кто вошёл, кто не смог, что изменил.
 *
 * Отдельный от `secret-audit` журнал: тот отвечает на вопрос «кто трогал секреты проекта», а
 * этот — «что происходило со входом и платформой». Объединять их значило бы смешивать проектную
 * историю с админской и показывать владельцу проекта чужие события.
 *
 * В журнал не попадают значения ключей, пароли, TOTP-секреты и коды восстановления. Записываются
 * только действие, кто его совершил, над чем и безопасные подробности (имена ключей, счётчики).
 * Поэтому журнал можно читать в админке и хранить рядом с остальными данными.
 *
 * Запись best-effort: сбой журнала не должен отменять уже выполненный вход или сохранение ключей,
 * но и молчать о нём нельзя — ошибка уходит в лог сервера.
 */

export const AUDIT_ACTIONS = {
  "admin.login.failed": "Неудачный вход администратора",
  "admin.login.password": "Пароль администратора принят",
  "admin.login.success": "Вход администратора",
  "admin.login.recovery": "Вход администратора по коду восстановления",
  "admin.bootstrap.password.consumed": "Одноразовый bootstrap-пароль администратора погашен",
  "admin.2fa.failed": "Неверный код второго фактора",
  "admin.2fa.enabled": "Второй фактор подключён",
  "admin.2fa.reissued": "Коды восстановления перевыпущены",
  "admin.logout.all": "Завершены все сеансы администратора",
  "platform.keys.updated": "Изменены ключи платформы",
  "platform.vision.updated": "Изменена модель зрения",
  "platform.image.updated": "Изменена настройка генерации изображений",
  "platform.video.updated": "Изменена настройка генерации видео",
  "platform.search.updated": "Изменены провайдер или ключи интернет-поиска",
  // Внутренний канал ошибок платформы: кто и когда перевёл ошибку в работу или закрыл её.
  "platform.error.updated": "Изменён статус ошибки платформы",
  "platform.ai_model.created": "Добавлена модель платформы",
  "platform.ai_model.updated": "Изменена модель платформы",
  "platform.ai_model.deleted": "Удалена модель платформы",
  "platform.ai_model.tested": "Проверена модель платформы",
  "billing.plans.updated": "Изменены тарифы и скидки",
  "company.billing.settings.updated": "Изменены реквизиты и тарифы для компаний",
  "company.invoice.paid": "Подтверждена оплата счёта компании",
  "company.invoice.receipt": "Внесён чек НПД по счёту компании",
  "company.access.extended": "Продлён доступ компании",
  "company.credits.granted": "Начислены кредиты компании",
  "enterprise.access.invited": "Отправлен доступ к «Интерпрайзу» по почте",
  "enterprise.access.resent": "Доступ к «Интерпрайзу» отправлен повторно",
  "enterprise.access.revoked": "Отозван доступ к «Интерпрайзу»",
  "enterprise.access.accepted": "Клиент активировал доступ к «Интерпрайзу»",
  "billing.promo.created": "Создан промокод",
  "billing.promo.updated": "Изменён промокод",
  "billing.promo.deleted": "Удалён промокод",
  "billing.credits.updated": "Изменена цена и границы докупки кредитов",
  "billing.referrals.updated": "Изменена награда за приглашение",
  "project.deleted": "Удалён проект",
  "project.transferred": "Проект передан другому аккаунту",
  // Удаление аккаунта: одна запись на действие, включая режим, причину и переданные проекты.
  // Автор после удаления обезличивается, но запись остаётся для разбора спорных случаев.
  "user.deleted": "Удалён аккаунт",
  // Массовый перенос проектов на узел: одна запись на всю операцию, а не на каждый проект.
  "user.projects.node": "Проекты аккаунта перенесены на узел",
  // Холодный ярус руками оператора: проект уезжает в бакет или возвращается на диск. Без записи
  // «кто и когда» разбор «исчезли файлы» упирался бы в переписку, а не в журнал.
  "admin.project.archived": "Проект уложен в холодный ярус администратором",
  "admin.project.restored": "Проект возвращён из холодного яруса администратором",
  // Ручной сброс зависшего предпросмотра: действие удаляет контейнер и снимает бронь, поэтому
  // в журнале должны остаться автор и счётчики, иначе «кто остановил preview» не восстановить.
  "admin.preview.reset": "Предпросмотр проекта сброшен администратором",
  // Ремонт владельца файлов: админ вручную запускает chown, когда установка падает на
  // root-owned node_modules. Файлы не удаляются, но правка касается всего дерева проекта.
  "admin.project.permissions": "Права файлов проекта восстановлены администратором",
  "admin.workspace.migrated": "Проект перенесён на другую ноду администратором",
  "hosting.created": "Создан статический сайт",
  "hosting.slug.changed": "Изменён адрес статического сайта",
  "hosting.publish.requested": "Запрошена публикация сайта",
  "hosting.rolled.back": "Сайт переключён на прежний релиз",
  "hosting.unpublished": "Сайт снят с публикации",
  "hosting.deleted": "Сайт удалён",
  "hosting.suspended": "Сайт приостановлен администратором",
  "hosting.restored": "Сайт восстановлен администратором",
  "hosting.abuse_check.flagged": "Автопроверка пометила сайт с предупреждениями",
  "hosting.abuse_check.suspended": "Автопроверка сняла сайт с публикации",
  // Свой домен меняет TLS, DNS-инструкции и публичный адрес. В журнале должны быть видны
  // добавление, проверка, смена основного адреса и удаление, иначе разбор «почему домен
  // перестал открываться» начинается с нуля.
  "hosting.domain.added": "Подключён пользовательский домен",
  "hosting.domain.checked": "Проверены DNS пользовательского домена",
  "hosting.domain.canonical": "Изменён основной адрес пользовательского домена",
  "hosting.domain.removed": "Удалён пользовательский домен",
  "user.registered": "Зарегистрирован аккаунт",
  "user.email.verified": "Подтверждена почта аккаунта",
  "user.login.failed": "Неудачный вход пользователя",
  "user.sessions.revoked": "Завершены все сеансы пользователя",
  // Пароль: запрос ссылки, успешный сброс по ссылке и смена из настроек. Без этих записей
  // «кто сменил пароль и когда» нельзя восстановить ни при разборе взлома, ни в поддержке.
  "user.password.reset.requested": "Запрошено восстановление пароля",
  "user.password.reset": "Пароль восстановлен по ссылке из письма",
  "user.password.changed": "Пароль изменён в настройках",
  // Действия администратора над аккаунтом: каждое меняет доступ или деньги, поэтому в журнале
  // должно быть видно и действие, и автор, а не только след в самой записи аккаунта.
  "user.blocked": "Аккаунт заблокирован администратором",
  // Автоматическая блокировка за нагрузку: у неё нет автора-человека, поэтому в журнале должен
  // быть проект и длительность нагрузки, иначе разбор «за что заблокировали» невозможен.
  "security.abuse.blocked": "Аккаунт заблокирован автоматически за нагрузку CPU",
  // Отказ в регистрации по адресу: нужен, чтобы «почему меня не пустило» разбиралось по
  // журналу, а не догадкам, и чтобы было видно адрес, с которого шёл веер аккаунтов.
  "security.signup.blocked": "Отклонена регистрация: исчерпан предел аккаунтов с IP",
  "user.unblocked": "Блокировка аккаунта снята",
  "user.sessions.revoked.admin": "Сеансы пользователя завершены администратором",
  "user.plan.granted": "Тариф выдан без оплаты",
  "user.tokens.granted": "Начислены токены",
  "user.message.sent": "Отправлено сообщение на аккаунт",
  // Передача проектов меняет владельца диалогов, секретов и опубликованного сайта. Без записи
  // «кто и куда» восстановить историю можно было бы только по журналам самих проектов.
  "projects.transferred": "Проекты переданы другому аккаунту",
  // Статус обращения: по нему поддержка закрывает темы, и «кто закрыл» — часть разбора.
  "support.status": "Статус обращения изменён",
  // Рассылка: кто её отправил, кому писал тестовое письмо и кто остановил очередь. Отправка
  // сотни писем от имени платформы без записи «кто это сделал» — это то, что нельзя разобрать
  // постфактум, поэтому события рассылки идут в тот же журнал, что и ключи платформы.
  // Очистка Docker: событие нужно для того, чтобы удаление на хосте можно было сопоставить с
  // моментом, когда на сервере кончилось место, а не искать причину по интуиции.
  "infra.docker.pruned": "Очистка Docker",
  // Удалённая версия выкатки: без записи «какой образ и сколько освободилось» разбор «почему
  // откат стал медленным» упирается в догадки.
  "infra.release.deleted": "Удалена версия выкатки",
  "node.register": "Зарегистрирован runner-узел",
  "node.status": "Статус узла изменён",
  "node.power": "ВМ включена администратором",
  "node.switchover": "Запущено переключение главной ВМ",
  "node.panel_api_route": "Изменён маршрут API панели",
  // Перенос закрепления проекта между машинами: без записи «кто и откуда куда» разбор
  // «почему проект оказался на другом узле» упирается в догадки.
  "project.node": "Проект перенесён на другой узел",
  "mail.send": "Поставлена рассылка",
  "mail.stop": "Рассылка остановлена",
  "mail.test": "Отправлено тестовое письмо рассылки",
  "mail.test.failed": "Тестовое письмо рассылки не ушло",
  // Ответ поддержки: письмо уходит живому человеку от имени платформы, и «кто ответил и ушло ли»
  // должно читаться из журнала, а не зависеть от того, открыли ли переписку обращения.
  "support.reply": "Отправлен ответ на обращение",
  "support.reply.failed": "Ответ на обращение не ушёл",
  // Витрина: включение и выключение показа владельцем и скрытие карточки администратором.
  "showcase.enabled": "Сайт показан на витрине",
  "showcase.disabled": "Сайт убран с витрины",
  "showcase.status": "Статус карточки витрины изменён",
  "showcase.settings": "Изменён режим модерации витрины",
  // Жалобы на нарушения: получение с публичной формы и смена статуса администратором.
  "abuse.complaint.created": "Получена жалоба на нарушение",
  "abuse.complaint.updated": "Статус жалобы на нарушение изменён",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
export type AuditActorType = "admin" | "user" | "system";

export type AuditEntry = {
  id: string;
  at: string;
  action: AuditAction;
  actorType: AuditActorType;
  actorId: string;
  /** Email или телефон для чтения человеком; пусто у системных событий. */
  actorLabel: string;
  /** id объекта: проект, ключ, аккаунт. */
  target: string;
  /** Человекочитаемое имя объекта; в списках иначе виден только id. */
  targetLabel: string;
  /** Хеш адреса, не сам адрес: сравнить два события можно, восстановить адрес — нет. */
  ipHash: string;
  details: Record<string, string | number | boolean>;
};

export type AuditInput = Omit<AuditEntry, "id" | "at" | "ipHash" | "actorLabel" | "target" | "targetLabel" | "details"> & {
  actorLabel?: string;
  target?: string;
  targetLabel?: string;
  ip?: string;
  details?: Record<string, unknown>;
};

export type AuditQuery = {
  limit?: number;
  action?: string;
  actorId?: string;
  /** Сколько суток назад смотреть; 0 или отсутствие — без ограничения по времени. */
  days?: number;
};

const FILE_NAME = "security-audit.jsonl";
const MAX_DETAIL_KEYS = 12;
const MAX_DETAIL_CHARS = 300;
const MAX_LABEL_CHARS = 200;
const MAX_ACTOR_ID_CHARS = 200;

function dataDirectory() {
  return process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
}

export function auditJournalFile() {
  return path.join(dataDirectory(), FILE_NAME);
}

function cleanText(value: string | undefined, max = MAX_LABEL_CHARS) {
  return (value ?? "").trim().slice(0, max);
}

/**
 * Подробности — только простые значения. Так в журнал нельзя случайно положить объект с токеном
 * или телом запроса: всё, что не строка/число/булево, отбрасывается, а строки обрезаются.
 */
export function cleanAuditDetails(details: Record<string, unknown> | undefined) {
  const out: Record<string, string | number | boolean> = {};
  for (const [rawKey, value] of Object.entries(details ?? {})) {
    if (Object.keys(out).length >= MAX_DETAIL_KEYS) break;
    const key = rawKey.trim().slice(0, 60);
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, MAX_DETAIL_CHARS);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

function entryFrom(input: AuditInput): AuditEntry {
  return {
    id: randomUUID(),
    at: new Date().toISOString(),
    action: input.action,
    actorType: input.actorType,
    actorId: cleanText(input.actorId, MAX_ACTOR_ID_CHARS),
    actorLabel: cleanText(input.actorLabel),
    target: cleanText(input.target, MAX_ACTOR_ID_CHARS),
    targetLabel: cleanText(input.targetLabel),
    ipHash: hashAuditIp(input.ip),
    details: cleanAuditDetails(input.details),
  };
}

type AuditRow = {
  id: string;
  at: string;
  action: string;
  actor_type: string;
  actor_id: string;
  actor_label: string;
  target: string;
  target_label: string;
  ip_hash: string;
  details_json: string;
};

function parseDetails(raw: string | undefined) {
  try {
    const parsed = JSON.parse(raw ?? "{}");
    return cleanAuditDetails(parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {});
  } catch {
    return {};
  }
}

function fromRow(row: AuditRow): AuditEntry {
  return {
    id: row.id,
    at: row.at,
    action: row.action as AuditAction,
    actorType: (row.actor_type as AuditActorType) ?? "system",
    actorId: row.actor_id ?? "",
    actorLabel: row.actor_label ?? "",
    target: row.target ?? "",
    targetLabel: row.target_label ?? "",
    ipHash: row.ip_hash ?? "",
    details: parseDetails(row.details_json),
  };
}

/** Запись события. Никогда не бросает: вызывающий не должен терять вход из-за журнала. */
export async function recordAudit(input: AuditInput): Promise<{ ok: boolean; error?: string }> {
  const entry = entryFrom(input);
  try {
    if (isPostgresEnabled()) {
      await ydbQuery()`
        INSERT INTO ${ydbQuery().identifier(getTable("security_audit"))}
          (id, at, action, actor_type, actor_id, actor_label, target, target_label, ip_hash, details_json)
        VALUES (${entry.id}, ${entry.at}, ${entry.action}, ${entry.actorType}, ${entry.actorId},
                ${entry.actorLabel}, ${entry.target}, ${entry.targetLabel}, ${entry.ipHash},
                ${JSON.stringify(entry.details)})
      `;
    } else {
      const file = auditJournalFile();
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await appendFile(file, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
    }
    return { ok: true };
  } catch (error) {
    console.error("[audit] не удалось записать событие безопасности", entry.action, error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Последние события, новые сверху. Фильтры необязательны и не меняют форму ответа. */
export async function listAudit(query: AuditQuery = {}): Promise<AuditEntry[]> {
  const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
  const action = query.action?.trim() || null;
  const actorId = query.actorId?.trim() || null;
  const days = Number.isFinite(query.days) && (query.days ?? 0) > 0 ? Math.min(365, Math.floor(query.days as number)) : 0;
  const since = days ? new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() : null;

  if (isPostgresEnabled()) {
    // Фильтры передаются параметрами, поэтому имена таблиц и колонок остаются статическими.
    // `$1::text IS NULL` — «фильтра нет»; так один запрос покрывает все комбинации.
    const [rows] = await ydbQuery()<Array<AuditRow>>`
      SELECT id, at, action, actor_type, actor_id, actor_label, target, target_label, ip_hash, details_json
      FROM ${ydbQuery().identifier(getTable("security_audit"))}
      WHERE (${action}::text IS NULL OR action = ${action})
        AND (${actorId}::text IS NULL OR actor_id = ${actorId})
        AND (${since}::text IS NULL OR at >= ${since})
      ORDER BY at DESC
      LIMIT ${limit}
    `;
    return (rows ?? []).map(fromRow);
  }

  let raw: string;
  try {
    raw = await readFile(auditJournalFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: AuditEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as AuditEntry;
      const entry = { ...parsed, details: cleanAuditDetails(parsed.details as Record<string, unknown> | undefined) };
      if (action && entry.action !== action) continue;
      if (actorId && entry.actorId !== actorId) continue;
      if (since && entry.at < since) continue;
      entries.push(entry);
    } catch {
      // Повреждённая строка не должна скрывать остальные события.
    }
  }
  return entries.slice(-limit).reverse();
}
