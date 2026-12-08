/**
 * Регистраторы доменов. Описание повторяет серверный каталог (`server/src/domains/providers.ts`):
 * поля должны совпадать, иначе форма отправит не то, что сервер ждёт.
 *
 * Доступ выдаётся в кабинете регистратора, а не по кнопке OAuth, поэтому у каждой карточки
 * есть ссылка `keyUrl` — на страницу, где включается API и выдаётся пароль или токен. Пошаговых
 * подсказок в каталоге нет: карточка их не показывает, путь к ключу объясняет эта страница.
 */

import type { BrandId } from "../../../components/BrandLogo";
import type { MessageKey } from "../../../lib/i18n/messages";

export type DomainRegistrarId = "regru" | "beget" | "timeweb";

export type RegistrarField = {
  key: string;
  label: MessageKey;
  placeholder: MessageKey;
  secret?: boolean;
  multiline?: boolean;
};

export type DomainRegistrarInfo = {
  id: DomainRegistrarId;
  name: MessageKey;
  /** Страница выдачи пароля/токена для API — ссылка «Где взять ключ» ведёт ровно туда. */
  keyUrl: string;
  docsUrl: string;
  tagline: MessageKey;
  fields: RegistrarField[];
  /** Официальный логотип регистратора. */
  logo: BrandId;
};

export const DOMAIN_REGISTRARS: DomainRegistrarInfo[] = [
  {
    id: "regru",
    logo: "regru",
    name: "integrations.domain.regru.name",
    keyUrl: "https://help.reg.ru/support/partneram/reg-api/kakiye-ogranicheniya-yest-pri-rabote-s-reg-api",
    docsUrl: "https://help.reg.ru/support/partneram/reg-api/chto-takoye-reg-api-i-kto-mozhet-ispolzovat-reg-api",
    tagline: "integrations.domain.regru.tagline",
    fields: [
      { key: "username", label: "integrations.domain.regru.username.label", placeholder: "integrations.domain.regru.username.placeholder" },
      { key: "password", label: "integrations.domain.regru.password.label", placeholder: "integrations.domain.regru.password.placeholder", secret: true },
    ],
  },
  {
    id: "beget",
    logo: "beget",
    name: "integrations.domain.beget.name",
    keyUrl: "https://beget.com/ru/kb/manual/nastrojki-akkaunta",
    docsUrl: "https://beget.com/ru/kb/api/obshhij-princzip-raboty-s-api",
    tagline: "integrations.domain.beget.tagline",
    fields: [
      { key: "login", label: "integrations.domain.beget.login.label", placeholder: "integrations.domain.beget.login.placeholder" },
      { key: "passwd", label: "integrations.domain.beget.passwd.label", placeholder: "integrations.domain.beget.passwd.placeholder", secret: true },
    ],
  },
  {
    id: "timeweb",
    logo: "timeweb",
    name: "integrations.domain.timeweb.name",
    keyUrl: "https://timeweb.cloud/docs/account-management/token",
    docsUrl: "https://timeweb.cloud/tools/api-docs",
    tagline: "integrations.domain.timeweb.tagline",
    fields: [
      { key: "token", label: "integrations.domain.timeweb.token.label", placeholder: "integrations.domain.timeweb.token.placeholder", secret: true },
    ],
  },
];
