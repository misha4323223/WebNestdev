import { applyBaselineSchema } from "./001-baseline.js";
import { addProjectIcon, dropProjectIcon } from "./002-project-icon.js";
import { addPromoCodes, dropPromoCodes } from "./003-promo-codes.js";
import { addConversationMemory, dropConversationMemory } from "./004-conversation-memory.js";
import { addReferrals, dropReferrals } from "./005-referrals.js";
import { addBillingPeriod, dropBillingPeriod } from "./006-billing-period.js";
import { addAdminPush, dropAdminPush } from "./007-admin-push.js";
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
];

/** Текущая версия схемы — последняя в реестре. */
export const SCHEMA_VERSION = MIGRATIONS.reduce((max, migration) => Math.max(max, migration.version), 0);
