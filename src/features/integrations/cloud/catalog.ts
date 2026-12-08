/**
 * Российские облака, которые подключаются ключом. Описание повторяет серверный каталог
 * (`server/src/cloud/providers.ts`): поля должны совпадать, иначе форма отправит не то, что
 * сервер ждёт. Отдельный файл — чтобы карточки и каталог не разрастались.
 *
 * `keyUrl` — страница, где ключ выдаётся, а не главная облака: у консоли нет постоянной ссылки
 * на раздел сервисного аккаунта, поэтому ведём на инструкцию провайдера именно про создание
 * ключа. Пошаговых подсказок в каталоге нет: карточка их не показывает, путь к ключу объясняет
 * страница по кнопке «Где взять ключ».
 */

import type { BrandId } from "../../../components/BrandLogo";
import type { MessageKey } from "../../../lib/i18n/messages";

export type CloudProviderId = "timeweb" | "cloudru" | "mws" | "regru";

export type CloudProviderField = {
  key: string;
  label: MessageKey;
  placeholder: MessageKey;
  secret?: boolean;
  multiline?: boolean;
};

export type CloudProviderInfo = {
  id: CloudProviderId;
  name: MessageKey;
  /** Страница выдачи ключа — ссылка «Где взять ключ» ведёт ровно туда. */
  keyUrl: string;
  docsUrl: string;
  /** Короткий слоган под названием — одна строка, без абзацев. */
  tagline: MessageKey;
  fields: CloudProviderField[];
  /** Официальный логотип сервиса. */
  logo: BrandId;
};

export const CLOUD_PROVIDERS: CloudProviderInfo[] = [
  {
    id: "timeweb",
    logo: "timeweb",
    name: "integrations.cloud.timeweb.name",
    keyUrl: "https://timeweb.cloud/docs/account-management/token",
    docsUrl: "https://timeweb.cloud/tools/api-docs",
    tagline: "integrations.cloud.timeweb.tagline",
    fields: [{ key: "token", label: "integrations.cloud.timeweb.token.label", placeholder: "integrations.cloud.timeweb.token.placeholder", secret: true }],
  },
  {
    id: "cloudru",
    logo: "cloudru",
    name: "integrations.cloud.cloudru.name",
    keyUrl: "https://cloud.ru/docs/console_api/ug/topics/guides__service_accounts_key-create",
    docsUrl: "https://cloud.ru/docs/console_api/ug/topics/guides__auth_api",
    tagline: "integrations.cloud.cloudru.tagline",
    fields: [
      { key: "keyId", label: "integrations.cloud.cloudru.keyId.label", placeholder: "integrations.cloud.cloudru.keyId.placeholder" },
      { key: "secret", label: "integrations.cloud.cloudru.secret.label", placeholder: "integrations.cloud.cloudru.secret.placeholder", secret: true },
      { key: "projectId", label: "integrations.cloud.cloudru.projectId.label", placeholder: "integrations.cloud.cloudru.projectId.placeholder" },
    ],
  },
  {
    id: "mws",
    logo: "mts",
    name: "integrations.cloud.mws.name",
    keyUrl: "https://mws.ru/docs/cloud-platform/iam/general/keys-auth-create.html",
    docsUrl: "https://mws.ru/docs/cloud-platform/iam/general/sa-get-access-token.html",
    tagline: "integrations.cloud.mws.tagline",
    fields: [{ key: "key", label: "integrations.cloud.mws.key.label", placeholder: "integrations.cloud.mws.key.placeholder", multiline: true, secret: true }],
  },
  {
    id: "regru",
    logo: "regru",
    name: "integrations.cloud.regru.name",
    keyUrl: "https://reg.cloud/support/cloud/oblachnyye-servery/rabota-s-serverom/api-dlya-oblachnykh-serverov",
    docsUrl: "https://developers.cloudvps.reg.ru/",
    tagline: "integrations.cloud.regru.tagline",
    fields: [{ key: "token", label: "integrations.cloud.regru.token.label", placeholder: "integrations.cloud.regru.token.placeholder", secret: true }],
  },
];
