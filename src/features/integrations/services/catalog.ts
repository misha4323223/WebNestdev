/**
 * Сервисы, которые подключаются ключом. Описание повторяет серверный каталог
 * (`server/src/services/catalog.ts`): поля должны совпадать, иначе форма отправит не то,
 * что сервер ждёт. Названия переменных окружения приходят с сервера вместе со статусом.
 *
 * Правило ссылок: `keyUrl` — это страница, где ключ ВЫДАЁТСЯ, а не главная сервиса. Если кабинет
 * не даёт постоянной ссылки на нужный раздел, ведём на страницу входа кабинета или на инструкцию
 * провайдера именно про выдачу ключа. Пошаговых подсказок в каталоге нет: карточка их не
 * показывает, а ссылка ведёт туда, где ключ создаётся.
 */

import type { BrandId } from "../../../components/BrandLogo";
import type { MessageKey } from "../../../lib/i18n/messages";
import { EXTRA_SERVICES } from "./catalog-extra";

export type ServiceCategoryId =
  | "storage"
  | "email"
  | "payments"
  | "analytics"
  | "ai"
  | "maps"
  | "crm"
  | "support"
  | "delivery"
  | "inventory"
  | "sms"
  | "security"
  | "mobile";

export type ServiceCategory = {
  id: ServiceCategoryId;
  name: MessageKey;
  note: MessageKey;
};

export const SERVICE_CATEGORIES: ServiceCategory[] = [
  { id: "storage", name: "integrations.cat.storage.name", note: "integrations.cat.storage.note" },
  { id: "email", name: "integrations.cat.email.name", note: "integrations.cat.email.note" },
  { id: "payments", name: "integrations.cat.payments.name", note: "integrations.cat.payments.note" },
  { id: "analytics", name: "integrations.cat.analytics.name", note: "integrations.cat.analytics.note" },
  { id: "ai", name: "integrations.cat.ai.name", note: "integrations.cat.ai.note" },
  { id: "maps", name: "integrations.cat.maps.name", note: "integrations.cat.maps.note" },
  { id: "crm", name: "integrations.cat.crm.name", note: "integrations.cat.crm.note" },
  { id: "support", name: "integrations.cat.support.name", note: "integrations.cat.support.note" },
  { id: "delivery", name: "integrations.cat.delivery.name", note: "integrations.cat.delivery.note" },
  { id: "inventory", name: "integrations.cat.inventory.name", note: "integrations.cat.inventory.note" },
  { id: "sms", name: "integrations.cat.sms.name", note: "integrations.cat.sms.note" },
  { id: "security", name: "integrations.cat.security.name", note: "integrations.cat.security.note" },
  { id: "mobile", name: "integrations.cat.mobile.name", note: "integrations.cat.mobile.note" },
];

export type ServiceField = {
  key: string;
  label: MessageKey;
  placeholder: MessageKey;
  secret?: boolean;
  multiline?: boolean;
  optional?: boolean;
};

export type ServiceInfo = {
  id: string;
  name: MessageKey;
  category: ServiceCategoryId;
  tagline: MessageKey;
  /** Страница выдачи ключа — ссылка «Где взять ключ» ведёт ровно туда. */
  keyUrl: string;
  docsUrl: string;
  fields: ServiceField[];
  /** Официальный логотип сервиса. */
  logo: BrandId;
};

const BASE_SERVICES: ServiceInfo[] = [
  {
    id: "selectel-storage",
    logo: "selectel",
    name: "integrations.svc.selectel-storage.name",
    category: "storage",
    tagline: "integrations.svc.selectel-storage.tagline",
    keyUrl: "https://docs.selectel.ru/account/manage-keys/",
    docsUrl: "https://docs.selectel.ru/en/api/object-storage-s3/",
    fields: [
      { key: "accessKey", label: "integrations.svc.selectel-storage.accessKey.label", placeholder: "integrations.svc.selectel-storage.accessKey.placeholder" },
      { key: "secretKey", label: "integrations.svc.selectel-storage.secretKey.label", placeholder: "integrations.svc.selectel-storage.secretKey.placeholder", secret: true },
      { key: "endpoint", label: "integrations.svc.selectel-storage.endpoint.label", placeholder: "integrations.svc.selectel-storage.endpoint.placeholder", optional: true },
      { key: "region", label: "integrations.svc.selectel-storage.region.label", placeholder: "integrations.svc.selectel-storage.region.placeholder", optional: true },
    ],
  },
  {
    id: "vk-storage",
    logo: "vk",
    name: "integrations.svc.vk-storage.name",
    category: "storage",
    tagline: "integrations.svc.vk-storage.tagline",
    keyUrl: "https://cloud.vk.ru/docs/ru/storage/s3/instructions/access-management/access-keys",
    docsUrl: "https://cloud.vk.ru/docs/en/storage/s3/quick-start",
    fields: [
      { key: "accessKey", label: "integrations.svc.vk-storage.accessKey.label", placeholder: "integrations.svc.vk-storage.accessKey.placeholder" },
      { key: "secretKey", label: "integrations.svc.vk-storage.secretKey.label", placeholder: "integrations.svc.vk-storage.secretKey.placeholder", secret: true },
      { key: "endpoint", label: "integrations.svc.vk-storage.endpoint.label", placeholder: "integrations.svc.vk-storage.endpoint.placeholder", optional: true },
      { key: "region", label: "integrations.svc.vk-storage.region.label", placeholder: "integrations.svc.vk-storage.region.placeholder", optional: true },
    ],
  },
  {
    id: "yandex-storage",
    logo: "yandex-cloud",
    name: "integrations.svc.yandex-storage.name",
    category: "storage",
    tagline: "integrations.svc.yandex-storage.tagline",
    keyUrl: "https://yandex.cloud/ru/docs/iam/operations/authentication/manage-access-keys",
    docsUrl: "https://yandex.cloud/ru/docs/storage/s3/",
    fields: [
      { key: "accessKey", label: "integrations.svc.yandex-storage.accessKey.label", placeholder: "integrations.svc.yandex-storage.accessKey.placeholder" },
      { key: "secretKey", label: "integrations.svc.yandex-storage.secretKey.label", placeholder: "integrations.svc.yandex-storage.secretKey.placeholder", secret: true },
      { key: "endpoint", label: "integrations.svc.yandex-storage.endpoint.label", placeholder: "integrations.svc.yandex-storage.endpoint.placeholder", optional: true },
      { key: "region", label: "integrations.svc.yandex-storage.region.label", placeholder: "integrations.svc.yandex-storage.region.placeholder", optional: true },
    ],
  },
  {
    id: "timeweb-storage",
    logo: "timeweb",
    name: "integrations.svc.timeweb-storage.name",
    category: "storage",
    tagline: "integrations.svc.timeweb-storage.tagline",
    keyUrl: "https://timeweb.cloud/docs/s3-storage/manage-storage/s3-guide",
    docsUrl: "https://timeweb.cloud/tools/api-docs",
    fields: [
      { key: "accessKey", label: "integrations.svc.timeweb-storage.accessKey.label", placeholder: "integrations.svc.timeweb-storage.accessKey.placeholder" },
      { key: "secretKey", label: "integrations.svc.timeweb-storage.secretKey.label", placeholder: "integrations.svc.timeweb-storage.secretKey.placeholder", secret: true },
      { key: "endpoint", label: "integrations.svc.timeweb-storage.endpoint.label", placeholder: "integrations.svc.timeweb-storage.endpoint.placeholder", optional: true },
      { key: "region", label: "integrations.svc.timeweb-storage.region.label", placeholder: "integrations.svc.timeweb-storage.region.placeholder", optional: true },
    ],
  },
  {
    id: "cloudru-storage",
    logo: "cloudru",
    name: "integrations.svc.cloudru-storage.name",
    category: "storage",
    tagline: "integrations.svc.cloudru-storage.tagline",
    keyUrl: "https://cloud.ru/docs/s3e/ug/topics/api__api-key",
    docsUrl: "https://cloud.ru/docs/s3e/ug/topics/api__api-key",
    fields: [
      { key: "tenantId", label: "integrations.svc.cloudru-storage.tenantId.label", placeholder: "integrations.svc.cloudru-storage.tenantId.placeholder" },
      { key: "keyId", label: "integrations.svc.cloudru-storage.keyId.label", placeholder: "integrations.svc.cloudru-storage.keyId.placeholder" },
      { key: "secretKey", label: "integrations.svc.cloudru-storage.secretKey.label", placeholder: "integrations.svc.cloudru-storage.secretKey.placeholder", secret: true },
      { key: "endpoint", label: "integrations.svc.cloudru-storage.endpoint.label", placeholder: "integrations.svc.cloudru-storage.endpoint.placeholder", optional: true },
      { key: "region", label: "integrations.svc.cloudru-storage.region.label", placeholder: "integrations.svc.cloudru-storage.region.placeholder", optional: true },
    ],
  },
  {
    id: "notisend",
    logo: "notisend",
    name: "integrations.svc.notisend.name",
    category: "email",
    tagline: "integrations.svc.notisend.tagline",
    keyUrl: "https://app.notisend.ru/",
    docsUrl: "https://notisend.ru/dev/email/api/",
    fields: [{ key: "apiKey", label: "integrations.svc.notisend.apiKey.label", placeholder: "integrations.svc.notisend.apiKey.placeholder", secret: true }],
  },
  {
    id: "sendsay",
    logo: "sendsay",
    name: "integrations.svc.sendsay.name",
    category: "email",
    tagline: "integrations.svc.sendsay.tagline",
    keyUrl: "https://docs.sendsay.ru/sendsay-api/how-to-get-apikey/",
    docsUrl: "https://docs.sendsay.ru/",
    fields: [
      { key: "account", label: "integrations.svc.sendsay.account.label", placeholder: "integrations.svc.sendsay.account.placeholder" },
      { key: "apiKey", label: "integrations.svc.sendsay.apiKey.label", placeholder: "integrations.svc.sendsay.apiKey.placeholder", secret: true },
    ],
  },
  {
    id: "rusender",
    logo: "rusender",
    name: "integrations.svc.rusender.name",
    category: "email",
    tagline: "integrations.svc.rusender.tagline",
    keyUrl: "https://rusender.ru/knowledge-base/email-service/email-api/kak-sozdat-api-klyuch/",
    docsUrl: "https://rusender.ru/developer/api/email/",
    fields: [{ key: "apiKey", label: "integrations.svc.rusender.apiKey.label", placeholder: "integrations.svc.rusender.apiKey.placeholder", secret: true }],
  },
  {
    id: "unisender",
    logo: "unisender",
    name: "integrations.svc.unisender.name",
    category: "email",
    tagline: "integrations.svc.unisender.tagline",
    keyUrl: "https://www.unisender.com/ru/support/api/common/api-key/",
    docsUrl: "https://www.unisender.com/ru/support/api/common/api-key/",
    fields: [{ key: "apiKey", label: "integrations.svc.unisender.apiKey.label", placeholder: "integrations.svc.unisender.apiKey.placeholder", secret: true }],
  },
  {
    id: "yandex-postbox",
    logo: "yandex-cloud",
    name: "integrations.svc.yandex-postbox.name",
    category: "email",
    tagline: "integrations.svc.yandex-postbox.tagline",
    keyUrl: "https://yandex.cloud/ru/docs/postbox/operations/send-email",
    docsUrl: "https://yandex.cloud/ru/docs/postbox/",
    fields: [
      { key: "apiKeyId", label: "integrations.svc.yandex-postbox.apiKeyId.label", placeholder: "integrations.svc.yandex-postbox.apiKeyId.placeholder" },
      { key: "apiKeySecret", label: "integrations.svc.yandex-postbox.apiKeySecret.label", placeholder: "integrations.svc.yandex-postbox.apiKeySecret.placeholder", secret: true },
    ],
  },
  {
    id: "yookassa",
    logo: "yookassa",
    name: "integrations.svc.yookassa.name",
    category: "payments",
    tagline: "integrations.svc.yookassa.tagline",
    keyUrl: "https://yookassa.ru/my/merchant/integration/api-keys",
    docsUrl: "https://yookassa.ru/developers/api",
    fields: [
      { key: "shopId", label: "integrations.svc.yookassa.shopId.label", placeholder: "integrations.svc.yookassa.shopId.placeholder" },
      { key: "secretKey", label: "integrations.svc.yookassa.secretKey.label", placeholder: "integrations.svc.yookassa.secretKey.placeholder", secret: true },
    ],
  },
  {
    id: "cloudpayments",
    logo: "cloudpayments",
    name: "integrations.svc.cloudpayments.name",
    category: "payments",
    tagline: "integrations.svc.cloudpayments.tagline",
    keyUrl: "https://merchant.cloudpayments.ru/",
    docsUrl: "https://cloudpayments.atlassian.net/wiki/spaces/KB/pages/3664052280/public+id+API",
    fields: [
      { key: "publicId", label: "integrations.svc.cloudpayments.publicId.label", placeholder: "integrations.svc.cloudpayments.publicId.placeholder" },
      { key: "apiSecret", label: "integrations.svc.cloudpayments.apiSecret.label", placeholder: "integrations.svc.cloudpayments.apiSecret.placeholder", secret: true },
    ],
  },
  {
    id: "robokassa",
    logo: "robokassa",
    name: "integrations.svc.robokassa.name",
    category: "payments",
    tagline: "integrations.svc.robokassa.tagline",
    keyUrl: "https://docs.robokassa.ru/ru/quick-start",
    docsUrl: "https://docs.robokassa.ru/ru/",
    fields: [
      { key: "merchantLogin", label: "integrations.svc.robokassa.merchantLogin.label", placeholder: "integrations.svc.robokassa.merchantLogin.placeholder" },
      { key: "password1", label: "integrations.svc.robokassa.password1.label", placeholder: "integrations.svc.robokassa.password1.placeholder", secret: true },
      { key: "password2", label: "integrations.svc.robokassa.password2.label", placeholder: "integrations.svc.robokassa.password2.placeholder", secret: true },
    ],
  },
  {
    id: "tbank-payments",
    logo: "tbank",
    name: "integrations.svc.tbank-payments.name",
    category: "payments",
    tagline: "integrations.svc.tbank-payments.tagline",
    keyUrl: "https://www.tbank.ru/business/help/business-payments/internet-acquiring/how-use/terminal/",
    docsUrl: "https://developer.tinkoff.ru/eacq/",
    fields: [
      { key: "terminalKey", label: "integrations.svc.tbank-payments.terminalKey.label", placeholder: "integrations.svc.tbank-payments.terminalKey.placeholder" },
      { key: "password", label: "integrations.svc.tbank-payments.password.label", placeholder: "integrations.svc.tbank-payments.password.placeholder", secret: true },
    ],
  },
  {
    id: "gigachat",
    logo: "gigachat",
    name: "integrations.svc.gigachat.name",
    category: "ai",
    tagline: "integrations.svc.gigachat.tagline",
    keyUrl: "https://developers.sber.ru/studio/",
    docsUrl: "https://developers.sber.ru/docs/ru/gigachat/api/reference/rest/post-token",
    fields: [
      { key: "authKey", label: "integrations.svc.gigachat.authKey.label", placeholder: "integrations.svc.gigachat.authKey.placeholder", secret: true },
      { key: "scope", label: "integrations.svc.gigachat.scope.label", placeholder: "integrations.svc.gigachat.scope.placeholder", optional: true },
    ],
  },
  {
    id: "yandex-ai",
    logo: "yandex-cloud",
    name: "integrations.svc.yandex-ai.name",
    category: "ai",
    tagline: "integrations.svc.yandex-ai.tagline",
    keyUrl: "https://yandex.cloud/ru/docs/ai-studio/operations/get-api-key",
    docsUrl: "https://yandex.cloud/ru/docs/ai-studio/",
    fields: [
      { key: "apiKey", label: "integrations.svc.yandex-ai.apiKey.label", placeholder: "integrations.svc.yandex-ai.apiKey.placeholder", secret: true },
      { key: "folderId", label: "integrations.svc.yandex-ai.folderId.label", placeholder: "integrations.svc.yandex-ai.folderId.placeholder" },
    ],
  },
  {
    id: "yandex-maps",
    logo: "yandex",
    name: "integrations.svc.yandex-maps.name",
    category: "maps",
    tagline: "integrations.svc.yandex-maps.tagline",
    keyUrl: "https://yandex.ru/maps-api/console",
    docsUrl: "https://yandex.com/maps-api/docs/geocoder-api/quickstart.html",
    fields: [{ key: "apiKey", label: "integrations.svc.yandex-maps.apiKey.label", placeholder: "integrations.svc.yandex-maps.apiKey.placeholder", secret: true }],
  },
  {
    id: "2gis",
    logo: "2gis",
    name: "integrations.svc.2gis.name",
    category: "maps",
    tagline: "integrations.svc.2gis.tagline",
    keyUrl: "https://platform.2gis.ru/ru/keys",
    docsUrl: "https://docs.2gis.com/en/api/search/regions/overview",
    fields: [{ key: "apiKey", label: "integrations.svc.2gis.apiKey.label", placeholder: "integrations.svc.2gis.apiKey.placeholder", secret: true }],
  },
  {
    id: "retailcrm",
    logo: "retailcrm",
    name: "integrations.svc.retailcrm.name",
    category: "crm",
    tagline: "integrations.svc.retailcrm.tagline",
    keyUrl: "https://help.retailcrm.pro/Users/ApiKeys",
    docsUrl: "https://help.retailcrm.pro/Developers/ApiRules",
    fields: [
      { key: "accountUrl", label: "integrations.svc.retailcrm.accountUrl.label", placeholder: "integrations.svc.retailcrm.accountUrl.placeholder" },
      { key: "apiKey", label: "integrations.svc.retailcrm.apiKey.label", placeholder: "integrations.svc.retailcrm.apiKey.placeholder", secret: true },
    ],
  },
  {
    id: "bitrix24",
    logo: "bitrix24",
    name: "integrations.svc.bitrix24.name",
    category: "crm",
    tagline: "integrations.svc.bitrix24.tagline",
    keyUrl: "https://apidocs.bitrix24.ru/local-integrations/local-webhooks.html",
    docsUrl: "https://apidocs.bitrix24.ru/local-integrations/local-webhooks.html",
    fields: [{ key: "webhookUrl", label: "integrations.svc.bitrix24.webhookUrl.label", placeholder: "integrations.svc.bitrix24.webhookUrl.placeholder", secret: true }],
  },
  {
    id: "amocrm",
    logo: "amocrm",
    name: "integrations.svc.amocrm.name",
    category: "crm",
    tagline: "integrations.svc.amocrm.tagline",
    keyUrl: "https://developers.kommo.com/docs/private-integration",
    docsUrl: "https://developers.kommo.com/docs/long-lived-token",
    fields: [
      { key: "host", label: "integrations.svc.amocrm.host.label", placeholder: "integrations.svc.amocrm.host.placeholder" },
      { key: "token", label: "integrations.svc.amocrm.token.label", placeholder: "integrations.svc.amocrm.token.placeholder", secret: true },
    ],
  },
  {
    id: "expo",
    logo: "expo",
    name: "integrations.svc.expo.name",
    category: "mobile",
    tagline: "integrations.svc.expo.tagline",
    keyUrl: "https://expo.dev/settings/access-tokens",
    docsUrl: "https://docs.expo.dev/build/setup/",
    fields: [{ key: "token", label: "integrations.svc.expo.token.label", placeholder: "integrations.svc.expo.token.placeholder", secret: true }],
  },
];

/** Базовый каталог и новые карточки из отдельного модуля — один список для интерфейса. */
export const SERVICES: ServiceInfo[] = [...BASE_SERVICES, ...EXTRA_SERVICES];
