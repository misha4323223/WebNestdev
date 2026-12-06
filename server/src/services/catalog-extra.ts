import type { ServiceDefinition } from "./catalog.js";

/**
 * Сервисы, которых не хватало опубликованным сайтам: аналитика, защита форм, чат поддержки,
 * доставка, учёт и SMS-уведомления приложения. Держим их отдельным модулем, чтобы основной
 * каталог не разрастался: здесь только описания карточек, проверки — в `verify/`.
 */
export const EXTRA_SERVICES: ServiceDefinition[] = [
  // ── Аналитика ─────────────────────────────────────────────────────────────
  {
    id: "yandex-metrika",
    name: "Яндекс Метрика",
    category: "analytics",
    tagline: "Счётчик, цели и статистика посещений",
    keyUrl: "https://oauth.yandex.ru/client/new",
    docsUrl: "https://yandex.ru/dev/metrika/ru/management/",
    steps: [
      "Создайте приложение на oauth.yandex.ru с доступом metrika:read и получите OAuth-токен.",
      "Откройте Метрику → нужный счётчик: его номер виден в адресе страницы и в настройках.",
      "Вставьте номер счётчика и токен — прочитаем название и адрес счётчика.",
    ],
    fields: [
      { key: "counterId", label: "Номер счётчика", placeholder: "например, 12345678" },
      { key: "token", label: "OAuth-токен", placeholder: "токен с правом metrika:read", secret: true },
    ],
    env: [
      { name: "YANDEX_METRIKA_COUNTER_ID", field: "counterId" },
      { name: "YANDEX_METRIKA_TOKEN", field: "token" },
    ],
    verification: "check",
    verificationNote: "Проверяем чтением счётчика: возвращаются его название и адрес, статистика не меняется.",
  },

  // ── Защита форм ───────────────────────────────────────────────────────────
  {
    id: "yandex-smartcaptcha",
    name: "Yandex SmartCaptcha",
    category: "security",
    tagline: "Капча в формах сайта",
    keyUrl: "https://yandex.cloud/ru/docs/smartcaptcha/operations/get-keys",
    docsUrl: "https://yandex.cloud/ru/docs/smartcaptcha/concepts/validation",
    steps: [
      "Консоль Yandex Cloud → каталог → SmartCaptcha → нужная капча (или создайте новую).",
      "На вкладке «Обзор» скопируйте «Ключ клиента» и «Ключ сервера».",
      "Вставьте оба ключа: серверный шифруется и в браузер не возвращается.",
    ],
    fields: [
      { key: "clientKey", label: "Ключ клиента", placeholder: "ключ для виджета на странице" },
      { key: "serverKey", label: "Ключ сервера", placeholder: "секретный ключ проверки", secret: true },
    ],
    env: [
      { name: "SMARTCAPTCHA_CLIENT_KEY", field: "clientKey" },
      { name: "SMARTCAPTCHA_SERVER_KEY", field: "serverKey" },
    ],
    verification: "store",
    verificationNote: "SmartCaptcha проверяет только одноразовый токен от виджета. Без него серверный ключ не проверить, поэтому ключи сохраняются без проверки.",
  },

  // ── Поддержка ─────────────────────────────────────────────────────────────
  {
    id: "jivo",
    name: "Jivo",
    category: "support",
    tagline: "Чат с посетителями на сайте",
    keyUrl: "https://app.jivosite.com/",
    docsUrl: "https://www.jivo.ru/help/installation/",
    steps: [
      "Приложение Jivo → «Управление» → «Каналы связи» → «Настроить» у канала сайта.",
      "Раздел «Установка»: скопируйте идентификатор виджета — 10 символов после widget/.",
      "Вставьте идентификатор: код чата агент добавит в проект.",
    ],
    fields: [{ key: "widgetId", label: "Идентификатор виджета", placeholder: "10 символов из кода установки" }],
    env: [{ name: "JIVO_WIDGET_ID", field: "widgetId" }],
    verification: "store",
    verificationNote: "Загрузчик Jivo отдаёт скрипт для любого идентификатора, поэтому проверить канал нельзя: идентификатор сохраняется без проверки.",
  },

  // ── Доставка ──────────────────────────────────────────────────────────────
  {
    id: "cdek",
    name: "СДЭК",
    category: "delivery",
    tagline: "Расчёт доставки, ПВЗ и заказы",
    keyUrl: "https://lk.cdek.ru/",
    docsUrl: "https://www.cdek.ru/ru/integration/api",
    steps: [
      "Личный кабинет СДЭК → «Настройки» → «API».",
      "Скопируйте client_id и client_secret (для теста подойдут ключи тестового контура).",
      "Вставьте оба значения — получим токен и прочитаем один город из справочника.",
    ],
    fields: [
      { key: "clientId", label: "Client ID", placeholder: "идентификатор клиента" },
      { key: "clientSecret", label: "Client Secret", placeholder: "секретный ключ клиента", secret: true },
    ],
    env: [
      { name: "CDEK_CLIENT_ID", field: "clientId" },
      { name: "CDEK_CLIENT_SECRET", field: "clientSecret" },
    ],
    verification: "check",
    verificationNote: "Получаем токен и читаем один город из справочника — заказ не создаётся.",
  },
  {
    id: "yandex-delivery",
    name: "Яндекс Доставка",
    category: "delivery",
    tagline: "Курьеры и пункты выдачи Яндекса",
    keyUrl: "https://dostavka.yandex.ru/",
    docsUrl: "https://yandex.ru/support/delivery-profile/ru/api/express/overview",
    steps: [
      "Личный кабинет Яндекс Доставки → вкладка «Интеграции».",
      "В разделе активации интеграции нажмите «Получить токен» и скопируйте его.",
      "Вставьте токен — проверим чтением списка заявок, ничего не создавая.",
    ],
    fields: [{ key: "token", label: "Токен API", placeholder: "Bearer-токен из кабинета", secret: true }],
    env: [{ name: "YANDEX_DELIVERY_TOKEN", field: "token" }],
    verification: "check",
    verificationNote: "Проверяем поиском заявок с пустым фильтром: только чтение, заказ не создаётся.",
  },

  // ── Учёт ──────────────────────────────────────────────────────────────────
  {
    id: "moysklad",
    name: "МойСклад",
    category: "inventory",
    tagline: "Товары, остатки и заказы",
    keyUrl: "https://online.moysklad.ru/",
    docsUrl: "https://dev.moysklad.ru/doc/api/remap/1.2/",
    steps: [
      "МойСклад → меню пользователя → «Настройки» → «Токены» → «+ Токен».",
      "Скопируйте токен сотрудника с правом просмотра товаров.",
      "Вставьте токен — прочитаем одну карточку товара, данные не меняются.",
    ],
    fields: [{ key: "token", label: "Токен доступа", placeholder: "токен из настроек МоегоСклада", secret: true }],
    env: [{ name: "MOYSKLAD_TOKEN", field: "token" }],
    verification: "check",
    verificationNote: "Проверяем чтением одной карточки товара — данные не меняются.",
  },

  // ── SMS-уведомления приложения ────────────────────────────────────────────
  {
    id: "sms-ru",
    name: "SMS.RU",
    category: "sms",
    tagline: "SMS-уведомления клиентам приложения",
    keyUrl: "https://sms.ru/?panel=login",
    docsUrl: "https://sms.ru/docs/api",
    steps: [
      "Войдите в кабинет SMS.RU: api_id показан на главной странице кабинета.",
      "Скопируйте api_id.",
      "Вставьте ключ — проверим методом auth/check, SMS не отправится.",
    ],
    fields: [{ key: "apiId", label: "api_id", placeholder: "ключ с главной страницы кабинета", secret: true }],
    env: [{ name: "SMSRU_API_ID", field: "apiId" }],
    verification: "check",
    verificationNote: "Проверяем методом auth/check: он подтверждает ключ и не отправляет SMS. Это канал уведомлений приложения, а не вход в NestDev.",
  },
  {
    id: "smsaero",
    name: "SMS Aero",
    category: "sms",
    tagline: "SMS-уведомления клиентам приложения",
    keyUrl: "https://smsaero.ru/cabinet/settings/apikey/",
    docsUrl: "https://smsaero.ru/integration/documentation/api",
    steps: [
      "Кабинет SMS Aero → «API и SMPP» → скопируйте API-ключ.",
      "Логин — e-mail, указанный при регистрации аккаунта.",
      "Вставьте e-mail и ключ — проверим методом auth, SMS не отправится.",
    ],
    fields: [
      { key: "email", label: "E-mail аккаунта", placeholder: "логин из кабинета SMS Aero" },
      { key: "apiKey", label: "API-ключ", placeholder: "ключ из раздела API и SMPP", secret: true },
    ],
    env: [
      { name: "SMSAERO_EMAIL", field: "email" },
      { name: "SMSAERO_API_KEY", field: "apiKey" },
    ],
    verification: "check",
    verificationNote: "Проверяем методом auth: он подтверждает ключ и не отправляет SMS. Это канал уведомлений приложения, а не вход в NestDev.",
  },
];
