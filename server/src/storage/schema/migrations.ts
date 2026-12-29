import { applyBaselineSchema } from "./001-baseline.js";
import { addProjectIcon, dropProjectIcon } from "./002-project-icon.js";
import { addPromoCodes, dropPromoCodes } from "./003-promo-codes.js";
import { addConversationMemory, dropConversationMemory } from "./004-conversation-memory.js";
import { addReferrals, dropReferrals } from "./005-referrals.js";
import { addBillingPeriod, dropBillingPeriod } from "./006-billing-period.js";
import { addAdminPush, dropAdminPush } from "./007-admin-push.js";
import { addProjectCollaboration, dropProjectCollaboration } from "./008-project-collaboration.js";
import { addShowcaseEntries, dropShowcaseEntries } from "./009-showcase-entries.js";
import { addAbuseProtection, dropAbuseProtection } from "./010-abuse-protection.js";
import { addHostingAbuseChecks, dropHostingAbuseChecks } from "./011-hosting-abuse-checks.js";
import { addCanvasTasks, dropCanvasTasks } from "./012-canvas-tasks.js";
import { addOrganizations, dropOrganizations } from "./013-organizations.js";
import { addCompanyBilling, dropCompanyBilling } from "./014-company-billing.js";
import { addCompanyWorkspace, dropCompanyWorkspace } from "./015-company-workspace.js";
import { addOrganizationCreditInvoices, dropOrganizationCreditInvoices } from "./016-organization-credit-invoices.js";
import { addEnterpriseAccess, dropEnterpriseAccess } from "./017-enterprise-access.js";
import { addSiteFunctionsFaas, dropSiteFunctionsFaas } from "./018-site-functions-faas.js";
import { addPlatformErrors, dropPlatformErrors } from "./019-platform-errors.js";
import { addNodeCpu, dropNodeCpu } from "./020-node-cpu.js";
import { addLandingVisits, dropLandingVisits } from "./021-landing-visits.js";
import type { SchemaMigration } from "./runner.js";

/**
 * Реестр миграций: единственное место, где видно, из каких версий состоит схема.
 *
 * Новая правка схемы — новый файл `00N-<что-меняется>.ts` и строка в конце списка. Уже
 * применённые файлы не редактируются: их содержимое не попадёт в базу, где версия записана.
 */
export const MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "baseline", up: applyBaselineSchema },
  { version: 2, name: "project-icon", up: addProjectIcon, down: dropProjectIcon },
  { version: 3, name: "promo-codes", up: addPromoCodes, down: dropPromoCodes },
  { version: 4, name: "conversation-memory", up: addConversationMemory, down: dropConversationMemory },
  { version: 5, name: "referrals", up: addReferrals, down: dropReferrals },
  { version: 6, name: "billing-period", up: addBillingPeriod, down: dropBillingPeriod },
  { version: 7, name: "admin-push", up: addAdminPush, down: dropAdminPush },
  { version: 8, name: "project-collaboration", up: addProjectCollaboration, down: dropProjectCollaboration },
  { version: 9, name: "showcase-entries", up: addShowcaseEntries, down: dropShowcaseEntries },
  { version: 10, name: "abuse-protection", up: addAbuseProtection, down: dropAbuseProtection },
  { version: 11, name: "hosting-abuse-checks", up: addHostingAbuseChecks, down: dropHostingAbuseChecks },
  { version: 12, name: "canvas-tasks", up: addCanvasTasks, down: dropCanvasTasks },
  { version: 13, name: "organizations", up: addOrganizations, down: dropOrganizations },
  { version: 14, name: "company-billing", up: addCompanyBilling, down: dropCompanyBilling },
  { version: 15, name: "company-workspace", up: addCompanyWorkspace, down: dropCompanyWorkspace },
  { version: 16, name: "organization-credit-invoices", up: addOrganizationCreditInvoices, down: dropOrganizationCreditInvoices },
  { version: 17, name: "enterprise-access", up: addEnterpriseAccess, down: dropEnterpriseAccess },
  { version: 18, name: "site-functions-faas", up: addSiteFunctionsFaas, down: dropSiteFunctionsFaas },
  { version: 19, name: "platform-errors", up: addPlatformErrors, down: dropPlatformErrors },
  { version: 20, name: "node-cpu", up: addNodeCpu, down: dropNodeCpu },
  { version: 21, name: "landing-visits", up: addLandingVisits, down: dropLandingVisits },
];

/** Текущая версия схемы — последняя в реестре. */
export const SCHEMA_VERSION = MIGRATIONS.reduce((max, migration) => Math.max(max, migration.version), 0);
