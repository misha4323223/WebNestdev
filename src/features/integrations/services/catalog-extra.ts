import type { ServiceInfo } from "./catalog";

/**
 * Новые карточки каталога. Поля повторяют серверный `catalog-extra.ts`: форма отправляет ровно
 * то, что сервер ждёт. Держим отдельно, чтобы основной каталог не разрастался.
 */
export const EXTRA_SERVICES: ServiceInfo[] = [
  {
    id: "yandex-metrika",
    logo: "yandex",
    name: "Яндекс Метрика",
    category: "analytics",
    tagline: "Счётчик, цели и статистика",
    keyUrl: "https://oauth.yandex.ru/client/new",
    docsUrl: "https://yandex.ru/dev/metrika/ru/management/",
    fields: [
      { key: "counterId", label: "Номер счётчика", placeholder: "например, 12345678" },
      { key: "token", label: "OAuth-токен", placeholder: "токен с правом metrika:read", secret: true },
    ],
  },
  {
    id: "yandex-smartcaptcha",
    logo: "yandex-cloud",
    name: "Yandex SmartCaptcha",
    category: "security",
    tagline: "Капча в формах сайта",
    keyUrl: "https://yandex.cloud/ru/docs/smartcaptcha/operations/get-keys",
    docsUrl: "https://yandex.cloud/ru/docs/smartcaptcha/concepts/validation",
    fields: [
      { key: "clientKey", label: "Ключ клиента", placeholder: "ключ для виджета на странице" },
      { key: "serverKey", label: "Ключ сервера", placeholder: "секретный ключ проверки", secret: true },
    ],
  },
  {
    id: "jivo",
    logo: "jivo",
    name: "Jivo",
    category: "support",
    tagline: "Чат с посетителями на сайте",
    keyUrl: "https://app.jivosite.com/",
    docsUrl: "https://www.jivo.ru/help/installation/",
    fields: [{ key: "widgetId", label: "Идентификатор виджета", placeholder: "10 символов из кода установки" }],
  },
  {
    id: "cdek",
    logo: "cdek",
    name: "СДЭК",
    category: "delivery",
    tagline: "Расчёт доставки и ПВЗ",
    keyUrl: "https://lk.cdek.ru/",
    docsUrl: "https://www.cdek.ru/ru/integration/api",
    fields: [
      { key: "clientId", label: "Client ID", placeholder: "идентификатор клиента" },
      { key: "clientSecret", label: "Client Secret", placeholder: "секретный ключ клиента", secret: true },
    ],
  },
  {
    id: "yandex-delivery",
    logo: "yandex",
    name: "Яндекс Доставка",
    category: "delivery",
    tagline: "Курьеры и пункты выдачи",
    keyUrl: "https://dostavka.yandex.ru/",
    docsUrl: "https://yandex.ru/support/delivery-profile/ru/api/express/overview",
    fields: [{ key: "token", label: "Токен API", placeholder: "Bearer-токен из кабинета", secret: true }],
  },
  {
    id: "moysklad",
    logo: "moysklad",
    name: "МойСклад",
    category: "inventory",
    tagline: "Товары, остатки и заказы",
    keyUrl: "https://online.moysklad.ru/",
    docsUrl: "https://dev.moysklad.ru/doc/api/remap/1.2/",
    fields: [{ key: "token", label: "Токен доступа", placeholder: "токен из настроек МоегоСклада", secret: true }],
  },
  {
    id: "sms-ru",
    logo: "smsru",
    name: "SMS.RU",
    category: "sms",
    tagline: "SMS-уведомления клиентам",
    keyUrl: "https://sms.ru/?panel=login",
    docsUrl: "https://sms.ru/docs/api",
    fields: [{ key: "apiId", label: "api_id", placeholder: "ключ с главной страницы кабинета", secret: true }],
  },
  {
    id: "smsaero",
    logo: "smsaero",
    name: "SMS Aero",
    category: "sms",
    tagline: "SMS-уведомления клиентам",
    keyUrl: "https://smsaero.ru/cabinet/settings/apikey/",
    docsUrl: "https://smsaero.ru/integration/documentation/api",
    fields: [
      { key: "email", label: "E-mail аккаунта", placeholder: "логин из кабинета SMS Aero" },
      { key: "apiKey", label: "API-ключ", placeholder: "ключ из раздела API и SMPP", secret: true },
    ],
  },
];
