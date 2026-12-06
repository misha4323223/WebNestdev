import { verifyMetrika } from "./analytics.js";
import { verifyCdek, verifyYandexDelivery } from "./delivery.js";
import { verifyMoysklad } from "./inventory.js";
import { verifySmsAero, verifySmsRu } from "./sms.js";
import type { ServiceVerifyDeps } from "./http.js";

type Verifier = (fields: Record<string, string>, deps: ServiceVerifyDeps) => Promise<string>;

/**
 * Проверки сервисов, которые живут отдельными модулями. `verify.ts` сначала смотрит сюда,
 * поэтому старый общий switch не растёт с каждой новой карточкой.
 */
export const ADDITIONAL_VERIFIERS: Record<string, Verifier> = {
  "yandex-metrika": verifyMetrika,
  cdek: verifyCdek,
  "yandex-delivery": verifyYandexDelivery,
  moysklad: verifyMoysklad,
  "sms-ru": verifySmsRu,
  smsaero: verifySmsAero,
};
