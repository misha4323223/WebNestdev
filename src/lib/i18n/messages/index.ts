import { type Locale } from "../locale";
import type { PluralCatalog } from "../types";
import { account as accountEn } from "./en/account";
import { agent as agentEn } from "./en/agent";
import { auth as authEn } from "./en/auth";
import { billing as billingEn } from "./en/billing";
import { canvas as canvasEn } from "./en/canvas";
import { changes as changesEn } from "./en/changes";
import { collaboration as collaborationEn } from "./en/collaboration";
import { common as commonEn } from "./en/common";
import { database as databaseEn } from "./en/database";
import { connect as connectEn } from "./en/connect";
import { files as filesEn } from "./en/files";
import { footer as footerEn } from "./en/footer";
import { project as projectEn } from "./en/project";
import { projectIcon as projectIconEn } from "./en/project-icon";
import { template as templateEn } from "./en/template";
import { terminal as terminalEn } from "./en/terminal";
import { cookies as cookiesEn } from "./en/cookies";
import { deploy as deployEn } from "./en/deploy";
import { domains as domainsEn } from "./en/domains";
import { home as homeEn } from "./en/home";
import { hosting as hostingEn } from "./en/hosting";
import { integrations as integrationsEn } from "./en/integrations";
import { integrationsCatalog as integrationsCatalogEn } from "./en/integrations-catalog";
import { landing as landingEn } from "./en/landing";
import { landingPages as landingPagesEn } from "./en/landing-pages";
import { layout as layoutEn } from "./en/layout";
import { legal as legalEn } from "./en/legal";
import { media as mediaEn } from "./en/media";
import { notifications as notificationsEn } from "./en/notifications";
import { onboarding as onboardingEn } from "./en/onboarding";
import { plurals as pluralsEn } from "./en/plurals";
import { preview as previewEn } from "./en/preview";
import { provider as providerEn } from "./en/provider";
import { secrets as secretsEn } from "./en/secrets";
import { support as supportEn } from "./en/support";
import { seo as seoEn } from "./en/seo";
import { settings as settingsEn } from "./en/settings";
import { showcase as showcaseEn } from "./en/showcase";
import { workspace as workspaceEn } from "./en/workspace";
import { organizations as organizationsEn } from "./en/organizations";
import { account as accountRu } from "./ru/account";
import { agent as agentRu } from "./ru/agent";
import { auth as authRu } from "./ru/auth";
import { billing as billingRu } from "./ru/billing";
import { canvas as canvasRu } from "./ru/canvas";
import { changes as changesRu } from "./ru/changes";
import { collaboration as collaborationRu } from "./ru/collaboration";
import { common as commonRu } from "./ru/common";
import { database as databaseRu } from "./ru/database";
import { connect as connectRu } from "./ru/connect";
import { files as filesRu } from "./ru/files";
import { footer as footerRu } from "./ru/footer";
import { project as projectRu } from "./ru/project";
import { projectIcon as projectIconRu } from "./ru/project-icon";
import { template as templateRu } from "./ru/template";
import { terminal as terminalRu } from "./ru/terminal";
import { cookies as cookiesRu } from "./ru/cookies";
import { deploy as deployRu } from "./ru/deploy";
import { domains as domainsRu } from "./ru/domains";
import { home as homeRu } from "./ru/home";
import { hosting as hostingRu } from "./ru/hosting";
import { integrations as integrationsRu } from "./ru/integrations";
import { integrationsCatalog as integrationsCatalogRu } from "./ru/integrations-catalog";
import { landing as landingRu } from "./ru/landing";
import { landingPages as landingPagesRu } from "./ru/landing-pages";
import { layout as layoutRu } from "./ru/layout";
import { legal as legalRu } from "./ru/legal";
import { media as mediaRu } from "./ru/media";
import { notifications as notificationsRu } from "./ru/notifications";
import { onboarding as onboardingRu } from "./ru/onboarding";
import { plurals as pluralsRu } from "./ru/plurals";
import { preview as previewRu } from "./ru/preview";
import { provider as providerRu } from "./ru/provider";
import { secrets as secretsRu } from "./ru/secrets";
import { support as supportRu } from "./ru/support";
import { seo as seoRu } from "./ru/seo";
import { settings as settingsRu } from "./ru/settings";
import { showcase as showcaseRu } from "./ru/showcase";
import { workspace as workspaceRu } from "./ru/workspace";
import { organizations as organizationsRu } from "./ru/organizations";

/**
 * Русский словарь — источник ключей: `MessageKey` выводится из него, поэтому опечатка в ключе
 * ломает сборку, а не показывает `layout.sidebar.newChat` в интерфейсе. Английский словарь
 * покрывает его частично (`Partial`): участок без перевода показывает русский текст.
 */
export const ru = { ...commonRu, ...agentRu, ...authRu,   ...billingRu, ...canvasRu,
  ...accountRu,
  ...providerRu,
  ...secretsRu,
  ...notificationsRu,
  ...cookiesRu,
  ...supportRu,
  ...collaborationRu,
  ...showcaseRu,
  ...legalRu, ...changesRu, ...databaseRu, ...deployRu, ...domainsRu, ...homeRu, ...hostingRu,   ...landingRu, ...landingPagesRu, ...layoutRu, ...mediaRu, ...onboardingRu, ...integrationsRu, ...integrationsCatalogRu, ...connectRu, ...filesRu, ...footerRu, ...projectIconRu, ...projectRu, ...templateRu, ...terminalRu,   ...previewRu, ...seoRu, ...settingsRu, ...workspaceRu, ...organizationsRu };

export type MessageKey = keyof typeof ru;

export const en: Partial<Record<MessageKey, string>> = { ...commonEn, ...agentEn, ...authEn,   ...billingEn, ...canvasEn,
  ...accountEn,
  ...providerEn,
  ...secretsEn,
  ...notificationsEn,
  ...cookiesEn,
  ...supportEn,
  ...collaborationEn,
  ...showcaseEn,
  ...legalEn, ...changesEn, ...databaseEn, ...deployEn, ...domainsEn, ...homeEn, ...hostingEn,   ...landingEn, ...landingPagesEn, ...layoutEn, ...mediaEn, ...onboardingEn, ...integrationsEn, ...integrationsCatalogEn, ...connectEn, ...filesEn, ...footerEn, ...projectIconEn, ...projectEn, ...templateEn, ...terminalEn,   ...previewEn, ...seoEn, ...settingsEn, ...workspaceEn, ...organizationsEn };

export const catalogs: Record<Locale, Partial<Record<MessageKey, string>>> = { ru, en };

export type PluralKey = keyof typeof pluralsRu;

export const pluralCatalogs: Record<Locale, PluralCatalog> = { ru: pluralsRu, en: pluralsEn };
