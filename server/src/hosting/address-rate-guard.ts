import { evaluateNewAddressLimit, NEW_ADDRESS_LIMITS, newAddressRateLimitMessage, type NewAddressKind } from "./address-rate.js";
import {
  attachReleaseToAddressEvent,
  deleteNewAddressEvent,
  deleteNewAddressEventsByRelease,
  insertNewAddressEvent,
  listNewAddressEvents,
} from "./address-rate-store.js";
import { HostingError, type HostingSite } from "./types.js";

/**
 * Проверка и учёт лимита новых адресов перед публикацией и сменой адреса.
 *
 * Очередь на аккаунт нужна, чтобы два одновременных запроса одного пользователя (например,
 * публикация двух проектов или публикация и смена адреса) не прошли проверку оба. Порядок
 * блокировок единый: сначала очередь аккаунта, потом блокировка сайта (`withSiteLock`).
 * Поэтому `startPublish` берёт очередь снаружи, а не внутри `startPublishLocked`.
 */

const queues = new Map<string, Promise<unknown>>();

export function withAddressRateLock<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(userId) ?? Promise.resolve();
  const next = previous.then(action, action);
  queues.set(userId, next.then(() => undefined, () => undefined));
  return next;
}

function rateLimitError(retryAfterMs: number): HostingError {
  return new HostingError(
    "NEW_ADDRESS_RATE_LIMIT",
    newAddressRateLimitMessage({ retryAfterMs }),
    429,
  );
}

async function recentEvents(userId: string, nowMs: number) {
  return listNewAddressEvents(userId, new Date(nowMs - NEW_ADDRESS_LIMITS.windowMs).toISOString());
}

/** Только проверка, без записи: нужна для быстрого отказа до сборки проекта. */
export async function assertNewAddressAllowed(userId: string, nowMs = Date.now()): Promise<void> {
  const decision = evaluateNewAddressLimit(await recentEvents(userId, nowMs), nowMs);
  if (!decision.allowed) throw rateLimitError(decision.retryAfterMs);
}

export type ReservedAddress = { id: string };

/**
 * Проверяет лимит и сразу занимает место в журнале. Вызывать под `withAddressRateLock`
 * (или из кода, который уже держит очередь аккаунта). Если действие не удалось, событие
 * нужно снять через `cancelReservedAddress`.
 */
export async function reserveNewAddress(input: {
  userId: string;
  siteId: string;
  slug: string;
  kind: NewAddressKind;
  nowMs?: number;
}): Promise<ReservedAddress> {
  const nowMs = input.nowMs ?? Date.now();
  const decision = evaluateNewAddressLimit(await recentEvents(input.userId, nowMs), nowMs);
  if (!decision.allowed) throw rateLimitError(decision.retryAfterMs);
  const event = await insertNewAddressEvent({
    userId: input.userId,
    siteId: input.siteId,
    slug: input.slug,
    kind: input.kind,
    createdAt: new Date(nowMs).toISOString(),
  });
  return { id: event.id };
}

export async function cancelReservedAddress(reservation: ReservedAddress | null | undefined): Promise<void> {
  if (!reservation) return;
  await deleteNewAddressEvent(reservation.id).catch(error => {
    console.warn("[hosting] не удалось снять резерв нового адреса", error);
  });
}

export async function linkReservedAddressToRelease(reservationId: string, releaseId: string): Promise<void> {
  await attachReleaseToAddressEvent(reservationId, releaseId).catch(error => {
    // Событие уже записано и лимит учитывает адрес; без releaseId оно просто не снимется
    // при ошибке сборки. Это безопаснее, чем пропустить публикацию без учёта.
    console.warn("[hosting] не удалось связать новый адрес с релизом", error);
  });
}

/** Снимает резерв первой публикации, если сборка завершилась ошибкой. */
export async function releaseFailedFirstPublish(releaseId: string): Promise<void> {
  if (!releaseId) return;
  await deleteNewAddressEventsByRelease(releaseId).catch(error => {
    console.warn("[hosting] не удалось снять событие неудачной первой публикации", error);
  });
}

/**
 * Смена адреса существующего сайта под тем же лимитом. Черновик, который ещё ни разу не
 * публиковался, адрес не меняет публично и лимит не расходует: первая публикация спишет
 * одно событие сама. Если переименование упало, резерв снимается.
 */
export async function renameWithinAddressLimit(input: {
  userId: string;
  site: Pick<HostingSite, "id" | "slug" | "publishedAt">;
  desiredSlug: string;
  run: () => Promise<HostingSite>;
  nowMs?: number;
}): Promise<HostingSite> {
  if (input.site.slug === input.desiredSlug) return input.run();
  const countsAsNewAddress = input.site.publishedAt !== null;
  return withAddressRateLock(input.userId, async () => {
    const reservation = countsAsNewAddress
      ? await reserveNewAddress({
          userId: input.userId,
          siteId: input.site.id,
          slug: input.desiredSlug,
          kind: "slug-change",
          ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
        })
      : null;
    try {
      return await input.run();
    } catch (error) {
      await cancelReservedAddress(reservation);
      throw error;
    }
  });
}
