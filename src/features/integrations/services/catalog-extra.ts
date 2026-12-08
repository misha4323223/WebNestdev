import type { ServiceInfo } from "./catalog";

/**
 * Новые карточки каталога. Поля повторяют серверный `catalog-extra.ts`: форма отправляет ровно
 * то, что сервер ждёт. Держим отдельно, чтобы основной каталог не разрастался.
 */
export const EXTRA_SERVICES: ServiceInfo[] = [
  {
    id: "yandex-metrika",
    logo: "yandex",
    name: "integrations.svc.yandex-metrika.name",
    category: "analytics",
    tagline: "integrations.svc.yandex-metrika.tagline",
    keyUrl: "https://oauth.yandex.ru/client/new",
    docsUrl: "https://yandex.ru/dev/metrika/ru/management/",
    fields: [
      { key: "counterId", label: "integrations.svc.yandex-metrika.counterId.label", placeholder: "integrations.svc.yandex-metrika.counterId.placeholder" },
      { key: "token", label: "integrations.svc.yandex-metrika.token.label", placeholder: "integrations.svc.yandex-metrika.token.placeholder", secret: true },
    ],
  },
  {
    id: "yandex-smartcaptcha",
    logo: "yandex-cloud",
    name: "integrations.svc.yandex-smartcaptcha.name",
    category: "security",
    tagline: "integrations.svc.yandex-smartcaptcha.tagline",
    keyUrl: "https://yandex.cloud/ru/docs/smartcaptcha/operations/get-keys",
    docsUrl: "https://yandex.cloud/ru/docs/smartcaptcha/concepts/validation",
    fields: [
      { key: "clientKey", label: "integrations.svc.yandex-smartcaptcha.clientKey.label", placeholder: "integrations.svc.yandex-smartcaptcha.clientKey.placeholder" },
      { key: "serverKey", label: "integrations.svc.yandex-smartcaptcha.serverKey.label", placeholder: "integrations.svc.yandex-smartcaptcha.serverKey.placeholder", secret: true },
    ],
  },
  {
    id: "jivo",
    logo: "jivo",
    name: "integrations.svc.jivo.name",
    category: "support",
    tagline: "integrations.svc.jivo.tagline",
    keyUrl: "https://app.jivosite.com/",
    docsUrl: "https://www.jivo.ru/help/installation/",
    fields: [{ key: "widgetId", label: "integrations.svc.jivo.widgetId.label", placeholder: "integrations.svc.jivo.widgetId.placeholder" }],
  },
  {
    id: "cdek",
    logo: "cdek",
    name: "integrations.svc.cdek.name",
    category: "delivery",
    tagline: "integrations.svc.cdek.tagline",
    keyUrl: "https://lk.cdek.ru/",
    docsUrl: "https://www.cdek.ru/ru/integration/api",
    fields: [
      { key: "clientId", label: "integrations.svc.cdek.clientId.label", placeholder: "integrations.svc.cdek.clientId.placeholder" },
      { key: "clientSecret", label: "integrations.svc.cdek.clientSecret.label", placeholder: "integrations.svc.cdek.clientSecret.placeholder", secret: true },
    ],
  },
  {
    id: "yandex-delivery",
    logo: "yandex",
    name: "integrations.svc.yandex-delivery.name",
    category: "delivery",
    tagline: "integrations.svc.yandex-delivery.tagline",
    keyUrl: "https://dostavka.yandex.ru/",
    docsUrl: "https://yandex.ru/support/delivery-profile/ru/api/express/overview",
    fields: [{ key: "token", label: "integrations.svc.yandex-delivery.token.label", placeholder: "integrations.svc.yandex-delivery.token.placeholder", secret: true }],
  },
  {
    id: "moysklad",
    logo: "moysklad",
    name: "integrations.svc.moysklad.name",
    category: "inventory",
    tagline: "integrations.svc.moysklad.tagline",
    keyUrl: "https://online.moysklad.ru/",
    docsUrl: "https://dev.moysklad.ru/doc/api/remap/1.2/",
    fields: [{ key: "token", label: "integrations.svc.moysklad.token.label", placeholder: "integrations.svc.moysklad.token.placeholder", secret: true }],
  },
  {
    id: "sms-ru",
    logo: "smsru",
    name: "integrations.svc.sms-ru.name",
    category: "sms",
    tagline: "integrations.svc.sms-ru.tagline",
    keyUrl: "https://sms.ru/?panel=login",
    docsUrl: "https://sms.ru/docs/api",
    fields: [{ key: "apiId", label: "integrations.svc.sms-ru.apiId.label", placeholder: "integrations.svc.sms-ru.apiId.placeholder", secret: true }],
  },
  {
    id: "smsaero",
    logo: "smsaero",
    name: "integrations.svc.smsaero.name",
    category: "sms",
    tagline: "integrations.svc.smsaero.tagline",
    keyUrl: "https://smsaero.ru/cabinet/settings/apikey/",
    docsUrl: "https://smsaero.ru/integration/documentation/api",
    fields: [
      { key: "email", label: "integrations.svc.smsaero.email.label", placeholder: "integrations.svc.smsaero.email.placeholder" },
      { key: "apiKey", label: "integrations.svc.smsaero.apiKey.label", placeholder: "integrations.svc.smsaero.apiKey.placeholder", secret: true },
    ],
  },
];
