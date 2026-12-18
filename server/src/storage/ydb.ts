/**
 * Storage dispatcher: в режиме "postgres" (новый) — делегирует в pg.ts.
 * Старые импорты (../storage/ydb.js) продолжают работать без изменений.
 */
export {
  isPostgresEnabled,
  ydbQuery,
  longQuery,
  getTable,
  initializeStorage,
  closeStorage,
  describeStorage,
  assertStorageConfigured,
  verifyStorageSchema,
  withAdvisoryLock,
} from "./pg.js";
