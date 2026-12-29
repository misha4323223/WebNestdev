import Fastify from "fastify";
import { ZodError } from "zod";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeStorage, closeStorage, describeStorage, assertStorageConfigured, verifyStorageSchema } from "./storage/ydb.js";
import { reapOrphanPreviews, reapRemotePreviews } from "./preview-manager.js";
import { startDependencyCacheCleanup } from "./preview/dependency-cache.js";
import { startPreviewSweeper } from "./preview/idle-sweep.js";
import { describePreviewFailover, startPreviewFailoverSweeper, stopPreviewFailoverSweeper } from "./preview/preview-failover.js";
import { describePreviewMode } from "./preview/static-preview.js";
import { describePreviewHostServer, startPreviewHostServer, stopPreviewHostServer } from "./preview/preview-host-server.js";
import { describeFunctionsHostServer, startFunctionsHostServer, stopFunctionsHostServer } from "./functions/host-server.js";
import { startFunctionCacheInvalidation, stopFunctionCacheInvalidation } from "./functions/cache-invalidation.js";
import { describePreviewLimits } from "./preview/preview-limiter.js";
import { describeRunLimiter } from "./agent/run-limiter.js";
import { activeRunTotal } from "./agent/active-runs.js";
import { beginShutdown } from "./lifecycle.js";
import { installProcessGuards } from "./process-guards.js";
import { releaseRunLeasesForNode } from "./agent/run-lease.js";
import { describeContextBudget } from "./agent/context-budget.js";
import { describeAgentFeatures } from "./agent/features.js";
import { describeProviderRetry } from "./provider/provider-retry.js";
import { describeFreeModelRoute } from "./provider/free-model.js";
import { describeImageGeneration } from "./provider/image-generation.js";
import { describeVideoGeneration } from "./provider/video-generation.js";
import { describeSandboxLimiter } from "./sandbox/sandbox-limiter.js";
import { startSandboxMaintenance } from "./sandbox/cleanup.js";
import { describeWebSearch } from "./web/search.js";
import { assertEncryptionConfigured } from "./storage/secret-crypto.js";
import { describeTrustProxy, trustProxyOption } from "./security/client-ip.js";
import { registerSameOriginGuard } from "./security/same-origin.js";
import { registerSecurityHeaders } from "./security/headers.js";
import { registerApiRateLimit } from "./security/api-rate-limit.js";
import { describeSandboxPaths, describeSandboxRuntime, npmInstallTimeoutMs, sandboxRuntime } from "./sandbox/config.js";
import { describeWorkspaceSettings } from "./sandbox/workspace-mode.js";
import { dockerCliRunner, productionAbuseWatch } from "./security/abuse-watch.js";
import { initializeNodeRegistry, stopNodeHeartbeat } from "./nodes/local-node.js";
import { stopRemoteNodeHeartbeat } from "./nodes/remote-heartbeat.js";
import { describeProjectRebalance, stopProjectRebalance } from "./nodes/rebalance.js";
import { NoCapacityError, NoSandboxNodeError } from "./nodes/placement.js";
import { registerOwnerRouting, registerOwnerWebSocket } from "./nodes/owner-router.js";
import { startOwnerDoor } from "./nodes/owner-door.js";
import { internalApiTokenConfigured, ownerRoutingEnabled } from "./sandbox/workspace-mode.js";
import { SandboxNodeUnavailableError, SharedWorkspaceRequiredError, WorkspaceOwnerMismatchError } from "./sandbox/host.js";
import { clientHttpError } from "./http/client-error.js";
import { noteResponseStatus } from "./health/request-metrics.js";
import { configureDockerEndpoint, describeDockerEndpoint } from "./sandbox/docker/endpoint.js";
import { describeSandboxMount,verifySandboxMount } from "./sandbox/sandbox-check.js";
import { ensureDataDir, listProjectOwners, WorkspaceMigrationRequiredError } from "./project-store.js";
import { clearAllPreviewSecrets } from "./secrets/preview-secrets.js";
import { prepareRuntimeDirs } from "./sandbox/runtime-startup.js";
import { cleanupAbandonedTemp } from "./storage/temp-cleanup.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerPanelFiles } from "./routes/panel-static.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerCollaborationRoutes } from "./collaboration/routes.js";
import { registerOrganizationRoutes } from "./organizations/routes.js";
import { registerPlatformCompanyBillingRoutes } from "./organizations/platform-routes.js";
import { registerPlatformEnterpriseRoutes } from "./organizations/platform-enterprise-routes.js";
import { registerEnterpriseAccessRoutes } from "./organizations/enterprise-access-routes.js";
import { registerAdminCompanyBillingRoutes } from "./routes/admin-company-billing.js";
import { registerAdminEnterpriseAccessRoutes } from "./routes/admin-enterprise-access.js";
import { registerUserTotpRoutes } from "./auth/user-totp-routes.js";
import { registerEnterpriseTwoFactorRoutes } from "./auth/enterprise-two-factor-routes.js";
import { registerPreviewRoutes } from "./routes/preview.js";
import { registerPreviewDoorRoutes } from "./routes/preview-door.js";
import { registerEgressRoutes } from "./routes/egress.js";
import { describeEgress } from "./egress/config.js";
import { startInProcessEgressProxy } from "./egress/in-process.js";
import { registerToolRoutes } from "./routes/tools.js";
import { registerWorkspaceRoutes } from "./routes/workspace.js";
import { registerWorkspaceEntryRoutes } from "./routes/workspace-entries.js";
import { registerMediaRoutes } from "./routes/media.js";
import { registerThemeRoutes } from "./routes/theme.js";
import { registerCanvasRoutes } from "./routes/canvas.js";
import { registerAgentWebSocket } from "./routes/agent-ws.js";
import { registerProviderRoutes } from "./routes/providers.js";
import { registerGitHubRoutes } from "./routes/github.js";
import { registerGitLabRoutes } from "./routes/gitlab.js";
import { registerRepoRoutes } from "./repos/routes.js";
import { REPO_PROVIDERS } from "./repos/index.js";
import { registerYandexRoutes } from "./routes/yandex.js";
import { registerVkRoutes } from "./routes/vk.js";
import { registerDatabaseRoutes } from "./routes/database.js";
import { registerCloudRoutes } from "./routes/cloud.js";
import { registerDomainRoutes } from "./routes/domains.js";
import { registerServiceRoutes } from "./routes/services.js";
import { registerSecretRoutes } from "./routes/secrets.js";
import { registerAccessRoutes } from "./routes/access.js";
import { registerDeploymentRoutes } from "./routes/deployment.js";
import { registerQuestionRoutes } from "./routes/questions.js";
import { registerChangesRoutes } from "./routes/changes.js";
import { registerTasksRoutes } from "./routes/tasks.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAdminAnalyticsRoutes } from "./routes/admin-analytics.js";
import { registerAdminEconomicsRoutes } from "./routes/admin-economics.js";
import { registerAdminAuditRoutes } from "./routes/admin-audit.js";
import { registerAdminPlatformErrorRoutes } from "./routes/admin-platform-errors.js";
import { registerAdminInfraRoutes } from "./routes/admin-infra.js";
import { registerAdminCloudRoutes } from "./routes/admin-cloud.js";
import { registerAdminNodeRoutes } from "./routes/admin-nodes.js";
import { registerAdminPanelApiRouteRoutes } from "./routes/admin-panel-api-route.js";
import { syncPanelApiMapOnStartup } from "./panel-api/caddy-map.js";
import { registerAdminPruneRoutes } from "./routes/admin-prune.js";
import { registerAdminReleasesRoutes } from "./routes/admin-releases.js";
import { registerAdminMailRoutes } from "./routes/admin-mail.js";
import { registerAdminUserActionRoutes } from "./routes/admin-users.js";
import { registerAdminUserDeletionRoutes } from "./routes/admin-user-deletion.js";
import { registerAdminUserNodeRoutes } from "./routes/admin-user-node.js";
import { runAccountDeletionJob } from "./account/user-deletion-job.js";
import { registerAdminBillingRoutes } from "./routes/admin-billing.js";
import { registerAdminOnboardingRoutes } from "./routes/admin-onboarding.js";
import { registerAdminCreditRoutes } from "./routes/admin-credits.js";
import { registerAdminReferralRoutes } from "./routes/admin-referrals.js";
import { registerAdminQuotaRoutes } from "./routes/admin-quotas.js";
import { registerAdminPushRoutes } from "./routes/admin-push.js";
import { registerAdminPlanRoutes } from "./routes/admin-plans.js";
import { registerAdminPromoCodesRoutes } from "./routes/admin-promo-codes.js";
import { registerAdminAiRoutes } from "./routes/admin-ai.js";
import { registerAdminAiImageRoutes } from "./routes/admin-ai-image.js";
import { registerAdminAiVideoRoutes } from "./routes/admin-ai-video.js";
import { registerAdminAiModelsRoutes } from "./routes/admin-ai-models.js";
import { registerAdminSearchRoutes } from "./routes/admin-search.js";
import { registerAdminProjectRoutes } from "./routes/admin-projects.js";
import { registerWorkspaceMigrationRoutes } from "./routes/workspace-migration.js";
import { registerInternalWorkspaceRoutes } from "./routes/internal-workspace.js";
import { registerAdminPreviewResetRoutes } from "./routes/admin-preview.js";
import { registerAdminProjectPermissionsRoutes } from "./routes/admin-project-permissions.js";
import { registerHostingRoutes } from "./routes/hosting.js";
import { registerShowcaseRoutes } from "./showcase/routes.js";
import { registerAbuseRoutes } from "./abuse/routes.js";
import { registerLandingVisitsRoutes } from "./routes/landing-visits.js";
import { registerAbuseAdminRoutes } from "./abuse/admin-routes.js";
import { registerHostingAbuseCheckAdminRoutes } from "./hosting/abuse-check/admin-routes.js";
import { registerHostingJobRoutes } from "./routes/hosting-jobs.js";
import { registerCustomDomainRoutes } from "./routes/custom-domains.js";
import { registerAccountHostRoutes } from "./routes/account-hosts.js";
import { describeHosting, hostingConfig } from "./hosting/config.js";
import { startCustomDomainCaddyRefresh } from "./hosting/caddy-refresh.js";
import { startCustomDomainTlsActivation } from "./hosting/domain-activation.js";
import { reconcileHosting } from "./hosting/reconcile.js";
import { registerUnsubscribeRoutes } from "./routes/unsubscribe.js";
import { describePostbox, postboxConfig, postboxStatus } from "./mail/postbox.js";
import { checkMailDomain } from "./mail/domain.js";
import { mailSettings } from "./mail/mailer.js";
import { startMailQueue, stopMailQueue } from "./mail/queue.js";
import { registerPhoneAuthRoutes } from "./routes/phone-auth.js";
import { registerAccountRoutes } from "./routes/account.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerBillingRoutes } from "./routes/billing.js";
import { registerBillingPromoRoutes } from "./routes/billing-promo.js";
import { registerReferralRoutes } from "./routes/referrals.js";
import { registerSupportRoutes } from "./routes/support.js";
import { registerDonationRoutes } from "./routes/donations.js";
import { startBillingSweeper, stopBillingSweeper } from "./billing/recurring.js";
import { startStorageReconcileScheduler } from "./account/storage-scheduler.js";
import { describeObjectStore } from "./storage/object-store.js";
import { describeMediaConfig, mediaConfigFromEnv } from "./media/media-store.js";
import { startProjectArchiveScheduler } from "./storage/archive-scheduler.js";
import { startWorkspaceSnapshotScheduler, stopWorkspaceSnapshotScheduler } from "./storage/snapshot-scheduler.js";
import { startOrphanProjectSweeper } from "./storage/orphan-sweeper.js";
import { archiveProject as archiveProjectToBucket, runQueuedRestore } from "./storage/project-archive.js";
import { startJobWorker } from "./jobs/worker.js";
import { runBackgroundJob } from "./hosting/background-jobs-run.js";
import { sendProjectRestoreError } from "./routes/project-restore-error.js";
import { importArchiveRecordsFromDisk } from "./storage/project-archive-state.js";
import { startAlertScheduler } from "./health/alerts.js";
import { startAdminPushScheduler, stopAdminPushScheduler } from "./push/push-service.js";
import { describeBilling, robokassaConfig } from "./billing/robokassa.js";
import { registerPlatformRoutes } from "./routes/platform.js";
import { registerPlatformPlanRoutes } from "./routes/platform-plans.js";
import { loadPlatformEnv } from "./platform/platform-env.js";
import { ensureDemoUser, migrateLegacySessions } from "./auth/auth-store.js";
import { ensureBootstrapAdmin } from "./admin/bootstrap.js";
// Каталог инструментов регистрируется одним модулем: его же импортирует eval, иначе отдельный
// процесс отправлял бы модели запрос без `tools`.
import "./tools/register.js";

// Неизвестный бэкенд или postgres без DATABASE_URL — ошибка конфигурации, а не повод молча
// работать на JSON-файлах: иначе данные «теряются» при первом же переезде.
assertStorageConfigured();
assertEncryptionConfigured();
// Опечатка в SANDBOX_RUNTIME должна остановить старт, а не оставить контейнеры на runc, пока
// оператор считает, что включён gVisor.
sandboxRuntime();
// Адрес Docker выбирается до первого вызова `docker`: контейнер брокера поднимается вместе с
// сервером, и без ожидания первый `docker run` ушёл бы в закрытый сокет. Если брокера нет,
// функция снимает DOCKER_HOST; в контейнере прямого сокета нет, поэтому API поднимается без
// песочниц и превью, а не с неверным адресом.
await configureDockerEndpoint();

// Адрес клиента: порт приложения наружу не публикуется, поэтому без доверия к Caddy все клиенты
// выглядели бы одним адресом и делили один счётчик попыток входа. Список прокси — из окружения,
// по умолчанию только loopback (см. security/client-ip.ts).
const app=Fastify({logger:true,bodyLimit:2_000_000,requestTimeout:120_000,trustProxy:trustProxyOption()});
// Счётчик ответов для /metrics. Ставится до регистрации маршрутов: в Fastify хук, добавленный
// позже, к уже зарегистрированным маршрутам не применяется. Без него доля 5xx видна только
// в журнале, то есть постфактум и без истории.
app.addHook("onResponse", async (_request, reply) => {
  noteResponseStatus(reply.statusCode);
});
// Последний предохранитель ставится до первого фонового `void`-вызова: иначе один reject без
// `.catch()` или throw в колбэке таймера убивает процесс на месте (Node 15+), не давая ни
// `beginShutdown`, ни `onClose` с закрытием хранилища и heartbeat. Политика — аварийная
// остановка, а не «продолжаем работать»: состояние после неизвестной ошибки не считается целым.
installProcessGuards({
  log: event => app.log.fatal(event, "аварийная остановка процесса"),
  // Окно короче, чем у SIGTERM: ждать запуски агента после неизвестной ошибки не за чем, но
  // дать закрыть соединения и дописать лог нужно.
  shutdown: origin => { void shutdown(origin, { exitCode: 1, graceMs: 5_000 }); },
});
console.log("[security] " + describeTrustProxy());
const production = process.env.NODE_ENV === "production";
const configuredOrigins = process.env.WEBNESTDEV_ALLOWED_ORIGINS;
if (production && !configuredOrigins) throw new Error("В production обязательна переменная WEBNESTDEV_ALLOWED_ORIGINS");
const allowedOrigins = (configuredOrigins ?? "").split(",").map(value => value.trim()).filter(Boolean);
// Админ-приложение живёт на своём источнике, поэтому его адрес добавляется отдельным списком.
// Маршруты /api/admin/* не читают cookie (вход по Bearer-токену), так что расширение CORS не даёт
// чужой странице приложить пользовательский вход и не отдаёт ей данные панели.
const adminOrigins = (process.env.WEBNESTDEV_ADMIN_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
for (const origin of adminOrigins) {
  if (!allowedOrigins.includes(origin)) allowedOrigins.push(origin);
}
if (production && allowedOrigins.some(origin => /^https?:\/\/localhost(?::\d+)?$/i.test(origin))) {
  throw new Error("В production в WEBNESTDEV_ALLOWED_ORIGINS нельзя указывать localhost");
}
await ensureDataDir();
// Временные env-файлы предпросмотра — открытый текст на диске. После падения процесса они
// остаются в каталоге песочниц; старт обязан их убрать, пока не поднялся ни один предпросмотр.
// На общем Docker-хосте с несколькими репликами `PREVIEW_REAP_ON_START=0` выключает и это:
// иначе старт одной реплики удалял бы файлы предпросмотров, которые ведёт другая.
if (process.env.PREVIEW_REAP_ON_START !== "0") await clearAllPreviewSecrets();
// Временные каталоги платформы принадлежат API, а не внешнему процессу: создаём их сразу после
// уборки, чтобы первый предпросмотр не наткнулся на root:root родителя (EACCES на mkdir).
await prepareRuntimeDirs();
// Ключи платформы (GitHub OAuth, Yandex Cloud, SMS, модель платформы), введённые в панели,
// читаются один раз при старте: файл шифрован тем же ключом, что и секреты проектов.
await loadPlatformEnv();
// The live backend is printed once at startup: it is the first thing to check when an
// account, a conversation or an integration seems to have disappeared.
console.log("[storage] " + describeStorage());
// Холодный ярус проектов: настроен ли бакет и включена ли архивация. Без этой строки «диск
// кончается, а архивов нет» выглядит как поломка, хотя причина — незаданные PLATFORM_S3_*.
console.log("[storage] " + describeObjectStore());
try {
  console.log("[media] " + describeMediaConfig(mediaConfigFromEnv()));
} catch (error) {
  console.warn("[media] конфигурация неполная: " + (error instanceof Error ? error.message : String(error)));
}
// Which preview mode this host runs is the first thing to check when memory or a project's
// preview behaves unexpectedly (PREVIEW_MODE: auto | static | container).
console.log("[preview] " + describePreviewMode() + "; " + describePreviewLimits());
// Статический хостинг: домен, TLS и SITES_DIR. Строка печатается даже при выключенном
// HOSTING_ENABLED: уже опубликованные сайты Caddy продолжает отдавать.
console.log("[hosting] " + describeHosting());
// Публичные адреса предпросмотра (`<проект>.preview.<домен>`): по какому адресу их отдаёт
// реверс-прокси и поднята ли дверь. Без этой строки «предпросмотр работает только в панели»
// выглядит как поведение по умолчанию, а не как незаданная переменная PREVIEW_PUBLIC_DOMAIN.
console.log("[preview] " + describePreviewHostServer());
// How many conversations this host runs in parallel (AGENT_MAX_CONCURRENT_RUNS) and how many
// containers they may start at once (SANDBOX_MAX_CONCURRENT). The second line is the memory
// one: a run is mostly waiting on the model, a container is what costs RAM.
console.log("[agent] " + describeRunLimiter());
// Сколько контекста сервер готов отправить модели за один шаг: именно это число (а не лимит
// провайдера) решает, дойдёт ли запрос вообще — см. agent/context-budget.ts.
console.log("[agent] " + describeContextBudget());
// Какие экспериментальные ветки развития включены. По умолчанию выключены все: строка нужна,
// чтобы после выкатки было видно, что новый путь не активен, а не выглядел сломанным.
console.log("[agent] " + describeAgentFeatures());
// Что делает отказ провайдера по лимиту частоты: шаг ждёт и повторяется, а запуск продолжается
// (provider-retry.ts). Без этой строки «агент вдруг думает дольше обычного» выглядит непонятно.
console.log("[agent] " + describeProviderRetry());
// Какая модель обслуживает бесплатный тариф и есть ли у неё резерв: без этой строки «на старте
// отвечает не то, что ожидали» выглядит как случайность, а не как незаданный PLATFORM_AI_FREE_*.
console.log("[agent] " + describeFreeModelRoute());
// Готова ли генерация картинок для проектов (инструмент image.generate): без этой строки «агент
// не смог нарисовать картинку» и «PLATFORM_IMAGE_* не заданы» выглядят одинаково.
console.log("[image] " + describeImageGeneration());
console.log("[video] " + describeVideoGeneration());
console.log("[sandbox] " + describeSandboxLimiter());
// Кто отвечает за поиск в интернете и настроен ли платный провайдер: без этой строки «поиск
// возвращает отказ» и «ключ Yandex не подхватился» выглядят одинаково.
console.log("[web] " + describeWebSearch());
// Настроена ли оплата и в каком режиме: без этой строки «кнопка оплаты не работает» и «ключи не
// сохранились» выглядят одинаково.
const billingConfig = robokassaConfig();
console.log("[billing] " + describeBilling(billingConfig));
// Без Receipt Робокасса не формирует чек и просит зарегистрировать доход вручную. Это не
// «лишний» параметр для НПД: его отсутствие как раз и приводит к ошибке номенклатуры.
if (billingConfig.configured && !billingConfig.receipt) {
  console.warn("[billing] Receipt JSON выключен: Робокасса не сформирует чек. Включите ROBOKASSA_RECEIPT, если фискализация идёт через Робокассу");
}
// Настроена ли рассылка через Postbox и с какими пределами: проверка идёт в фоне, потому что
// без ключа она ждёт метаданные ВМ, а старт сервера ждать этого не должен.
void postboxStatus()
  .then(status => console.log("[mail] " + describePostbox(status)))
  .catch(error => console.warn("[mail] состояние рассылки не проверено: " + (error instanceof Error ? error.message : error)));
// Ключ и адрес отправителя ещё не значит, что получатели примут письмо: без DKIM/SPF
// Postbox-домен не подтверждён, и письмо об оплате уйдёт в спам или будет отклонено. Проверка
// не блокирует старт и печатает только причину, без значений ключей.
void (async () => {
  const settings = mailSettings();
  if (!settings) return;
  const domain = await checkMailDomain(settings.from, postboxConfig().dkimSelectors);
  if (!domain.verified) console.warn("[mail] домен отправителя " + domain.domain + " не подтверждён: " + domain.hint);
})().catch(error => console.warn("[mail] проверка домена не удалась: " + (error instanceof Error ? error.message : error)));
// Каталог песочниц у сервера и у docker — разные вещи: контейнеры проектов монтируют путь,
// который демон разбирает на хосте. Оба печатаются при старте, чтобы расхождение было видно
// сразу, а не после того, как агент пожалуется на пустой терминал.
console.log("[sandbox] " + describeSandboxPaths());
console.log("[sandbox] " + describeSandboxRuntime());
// Режим workspace печатается отдельно: по одной строке видно, остались ли проекты на общем
// томе или включён локальный режим, и готова ли owner-маршрутизация. Токен не печатается.
console.log("[sandbox] " + describeWorkspaceSettings());
// Установка зависимостей идёт дольше обычной команды; без этой строки «почему install ждал
// десять минут» и «где менять предел» ищут в коде, а не в логе старта.
console.log("[sandbox] установка зависимостей: до " + Math.round(npmInstallTimeoutMs() / 1000) + " с (NPM_INSTALL_TIMEOUT_MS)");
console.log("[docker] " + describeDockerEndpoint());
console.log("[egress] " + describeEgress());
// База инициализируется в фоне: DDL на «холодной» серверлесс-базе занимает 30–60 с.
// Если дождаться её здесь, app.listen() так и не выполнится (порт 8787 не поднимется,
// а healthcheck и клиенты не дождутся ответа). HTTP стартует сразу; DDL отрабатывает в фоне.
// Сверка размеров хранилища стартует после инициализации базы: она читает проекты и пишет
// размеры, а не поднимает сервер. Первый проход отложен, чтобы не спорить с контейнерами,
// которые поднимаются сразу после деплоя; дальше — раз в сутки (см. storage-scheduler.ts).
let stopStorageReconcile: (() => void) | null = null;
let ownerDoor: Awaited<ReturnType<typeof startOwnerDoor>> = null;
// Сторож песочниц стартует после listen (ему нужен Docker через брокер), а останавливаться должен
// вместе с остальными таймерами — в единственном onClose ниже. Свой addHook там уже нельзя:
// Fastify не принимает хуки после listen.
let stopSandboxMaintenance: (() => void) | null = null;
let stopCustomDomainCaddyRefresh: (() => void) | null = null;
let stopCustomDomainTlsActivation: (() => void) | null = null;
initializeStorage()
  .then(async () => {
    // Сверка схемы идёт до первого запроса: неприменённая миграция должна остановить старт,
    // а не превратиться в 500 у пользователя. В JSON-режиме проверка ничего не делает.
    try {
      await verifyStorageSchema();
    } catch (error) {
      app.log.error({ error: error instanceof Error ? error.message : error }, "storage schema check failed");
      // Схема не совпала с кодом: дальше каждый запрос к этим таблицам — 500. Лучше
      // остановиться и перезапуститься, чтобы ошибка была видна в логе, а не у пользователя.
      process.exit(1);
    }
    // До первого запроса убираем raw-ID сессий из базы: иначе копия `sessions` остаётся
    // пригодной для входа до следующего появления пользователя. Ошибка не мешает старту.
    try {
      const migrated = await migrateLegacySessions();
      if (migrated) app.log.info({ migrated }, "legacy sessions hashed");
    } catch (error) {
      app.log.warn(
        { error: error instanceof Error ? error.message : error },
        "legacy session migration skipped",
      );
    }
    // Рестарт API не должен оставлять аккаунт «занятым» до истечения TTL: runtime старого
    // процесса уже нет, а строка аренды ещё существует. Ошибка очистки не мешает старту.
    try {
      const released = await releaseRunLeasesForNode();
      if (released) console.log("[agent] снято зависших аренд запуска после рестарта: " + released);
    } catch (error) {
      app.log.warn({ error: error instanceof Error ? error.message : error }, "run lease cleanup skipped");
    }
    stopStorageReconcile = startStorageReconcileScheduler();
    // Межнодовая инвалидация кеша функций: слушатель pg_notify живёт столько же, сколько
    // процесс. Ошибка не должна мешать API: локальный TTL и сброс при публикации остаются.
    try {
      const listening = await startFunctionCacheInvalidation((level, message) => {
        if (level === "warn") console.warn("[functions] " + message);
        else console.log("[functions] " + message);
      });
      if (listening) app.log.info("function cache invalidation ready");
    } catch (error) {
      app.log.warn(
        { error: error instanceof Error ? error.message : error },
        "function cache invalidation listener skipped",
      );
    }
    // Custom domains живут отдельно от флага новых публикаций: выключение feature flag не
    // должно снимать маршруты уже подключённых доменов и мешать продлению сертификатов.
    stopCustomDomainCaddyRefresh = startCustomDomainCaddyRefresh();
    stopCustomDomainTlsActivation = startCustomDomainTlsActivation();
    // Отметки холодного яруса переезжают из JSON на хосте в таблицу. Импорт идемпотентен и
    // повторяется при каждом старте: файл, которого ещё нет в базе, будет перенесён. Ошибка
    // импорта не должна мешать серверу подняться — архивы и без неё читаются по старым файлам
    // в JSON-режиме, а в PostgreSQL просто не будет части отметок до следующего старта.
    try {
      await importArchiveRecordsFromDisk();
    } catch (error) {
      app.log.warn(
        { error: error instanceof Error ? error.message : error },
        "cold tier markers import skipped",
      );
    }
    // The local node is the first placement target and the source of the project-node backfill.
    // A failure here must not prevent the API from starting: the first project creation retries
    // registration, and a clear error is better than serving projects pinned to nowhere.
    try {
      const registry = await initializeNodeRegistry();
      app.log.info(
        { node: registry.node.id, backfilledProjects: registry.backfilledProjects },
        "node registry ready",
      );
      // Могут ли проекты переезжать между машинами сами: без этой строки «разъехались» и
      // «выключено» выглядят одинаково при разборе инцидента.
      console.log("[nodes] " + describeProjectRebalance());
      // После реестра: reconcile сайтов опирается на node_id и не должен трогать чужие
      // файлы на этой ВМ. Первый проход — после DDL, дальше раз в час.
      if (hostingConfig().enabled) {
        void reconcileHosting().catch(error => app.log.warn({ error: error instanceof Error ? error.message : error }, "hosting reconcile skipped"));
        const timer = setInterval(() => {
          void reconcileHosting().catch(error => app.log.warn({ error: error instanceof Error ? error.message : error }, "hosting reconcile skipped"));
        }, 60 * 60_000);
        timer.unref();
      }
    } catch (error) {
      app.log.warn(
        { error: error instanceof Error ? error.message : error },
        "node registry initialization skipped",
      );
    }
    // Первый администратор из окружения — путь для ВМ, где нет удобного терминала
    // (docs/ADMIN_API.md). Существующая запись не меняется; пароль в лог не попадает.
    // Ошибка здесь не должна выглядеть как «хранилище не поднялось»: база уже готова.
    try {
      const bootstrap = await ensureBootstrapAdmin();
      if (bootstrap.status === "created") app.log.info({ email: bootstrap.email }, "admin account created from environment");
      else if (bootstrap.status === "skipped" && process.env.ADMIN_BOOTSTRAP_EMAIL) {
        app.log.warn({ reason: bootstrap.reason }, "admin bootstrap skipped");
      }
    } catch (error) {
      app.log.error({ error: error instanceof Error ? error.message : error }, "admin bootstrap failed");
    }
  })
  .catch((err) => {
    console.error("[storage] init failed (background):", err?.message ?? err);
  });

const demoEnabled = process.env.WEBNESTDEV_DEMO_USER ? process.env.WEBNESTDEV_DEMO_USER !== "0" : !production;
if (demoEnabled) {
  const demo = await ensureDemoUser();
  app.log.info({ demoEmail: demo.email, created: demo.created }, "demo account ready");
}

app.addHook("onClose", async () => { stopWorkspaceSnapshotScheduler(); stopAdminPushScheduler(); await ownerDoor?.close(); ownerDoor = null; stopCustomDomainTlsActivation?.(); stopCustomDomainCaddyRefresh?.(); stopSandboxMaintenance?.(); stopBillingSweeper(); stopMailQueue(); stopStorageReconcile?.(); stopNodeHeartbeat(); stopRemoteNodeHeartbeat(); stopProjectRebalance(); stopPreviewFailoverSweeper(); await stopPreviewHostServer(); await stopFunctionsHostServer(); await stopFunctionCacheInvalidation(); await closeStorage(); });

await registerSecurityHeaders(app);

app.setErrorHandler((error, request, reply) => {
  // Проект в холодном ярусе: первый доступ ставит восстановление в фон, а клиент получает
  // `409 PROJECT_RESTORING` с прогрессом — это нормальный ход, а не сбой сервера.
  if (sendProjectRestoreError(error, reply)) return;
  if (error instanceof NoSandboxNodeError || error instanceof NoCapacityError || error instanceof SandboxNodeUnavailableError || error instanceof SharedWorkspaceRequiredError || error instanceof WorkspaceOwnerMismatchError || error instanceof WorkspaceMigrationRequiredError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
      if (error instanceof ZodError) {
        return reply.code(400).send({
            error: "Некорректный запрос",
            issues: error.issues.map(issue => ({ path: issue.path, message: issue.message })),
        });
    }
    // Ошибки, которые Fastify уже считает клиентскими (например, пустое тело при
    // Content-Type: application/json). Без этой ветки они уходили в общий 500.
    const client = clientHttpError(error);
    if (client) {
        return reply.code(client.statusCode).send({ error: client.message, code: client.code });
    }
  request.log.error(error);
  if (reply.sent) return;
  return reply.code(500).send({ error: "Внутренняя ошибка сервера" });
});
// In development the browser origin varies (localhost, LAN IP, hosted preview
// domain), so any origin is reflected unless WEBNESTDEV_ALLOWED_ORIGINS pins a list.
await app.register(cors,{origin: production || configuredOrigins ? allowedOrigins : true, credentials:true});
await app.register(cookie);
await app.register(websocket);
// Общий лимит на адрес клиента: раньше неавторизованный флуд по /api/* упирался только в CPU.
// Статика, health, ready и метрики не считаются; API_RATE_LIMIT_MAX=0 выключает без выкатки.
await registerApiRateLimit(app);
// CSRF: изменяющий запрос с чужого источника отклоняется. `SameSite=Lax` не помогает, когда
// приложение пользователя открыто на поддомене предпросмотра — это тот же сайт. Запросы без
// `Origin` (серверные вызовы, вебхуки оплаты) пропускаются: подделать cookie межсайтовая
// страница всё равно не может (см. security/same-origin.ts).
await registerSameOriginGuard(app);
// Owner-routing выключен по умолчанию и сразу возвращается. Включённый режим пересылает
// проектные HTTP-запросы на приватный API ноды-владельца; WS пока не проксируется.
registerOwnerRouting(app);

await registerHealthRoutes(app);
await registerAuthRoutes(app);
// Второй фактор обычных пользователей: вход по коду и управление TOTP в настройках.
await registerUserTotpRoutes(app);
// Обязательный TOTP для «Бизнеса»: настройка кода до выдачи сессии.
await registerEnterpriseTwoFactorRoutes(app);
// Вход администратора платформы: отдельные аккаунты, пароль + TOTP, сессия по Bearer-токену
// (docs/ADMIN_API.md). Ставится рядом с пользовательским входом, но не делит с ним ни записи, ни сессии.
await registerAdminRoutes(app);
// Push-подписки админ-приложения: токен Expo, темы и устройство под администраторской сессией.
await registerAdminPushRoutes(app);
// Статистика для админ-приложения: только чтение, тот же Bearer-токен и та же дверь (docs/ADMIN_API.md).
await registerAdminAnalyticsRoutes(app);
// Деньги админки: расход по моделям, выручка, маржа и цена подписки (docs/ADMIN_API.md).
await registerAdminEconomicsRoutes(app);
// Журнал безопасности: входы, второй фактор, ключи платформы, удаление проектов.
await registerAdminAuditRoutes(app);
// Внутренний канал ошибок платформы: список, детали и статусы разбора (docs/ADMIN_API.md).
await registerAdminPlatformErrorRoutes(app);
// Инфраструктура: диск, Docker, песочницы, бакеты и база. Только чтение и только админ-токен.
await registerAdminInfraRoutes(app);
// Облако МТС: машины, диски, внешние адреса и бакеты одним снимком для экрана «Облако».
await registerAdminCloudRoutes(app);
// Реестр узлов и drain: администратор видит размещение и может вывести машину из обслуживания.
await registerAdminNodeRoutes(app);
// Маршрут API панели: выбор ноды или выключение из удалённой админки (map-файл Caddy).
await registerAdminPanelApiRouteRoutes(app);
// При старте применяем сохранённый выбор маршрута API панели (или PANEL_API_VIA_NODE1, пока
// выбора нет). Ошибка записи не роняет старт: Caddy остаётся на прежнем map-файле.
try {
  await syncPanelApiMapOnStartup();
} catch (error) {
  console.warn("[panel-api] не удалось применить маршрут API панели: " + (error instanceof Error ? error.message : String(error)));
}
// Безопасная очистка Docker: кэш сборки и висячие образы. Контейнеры и тома не трогает.
await registerAdminPruneRoutes(app);
// Версии выкатки на диске: активная, окно откката, зависшая под контейнерами, старая — и удаление.
await registerAdminReleasesRoutes(app);
// Рассылка через Postbox: сегменты, предпросмотр, тест, отправка и остановка (docs/MAIL.md).
await registerAdminMailRoutes(app);
// Действия над аккаунтом: сеансы, блокировка, тариф без оплаты, надбавка к пулу токенов.
// Каждое — с `confirm: true`, записью в журнал безопасности и запретом на свой аккаунт.
await registerAdminUserActionRoutes(app);
// Удаление аккаунта: предпросмотр (что затронется и что мешает) и само действие двумя режимами.
await registerAdminUserDeletionRoutes(app);
// Массовый перенос проектов аккаунта на один узел: одна запись в аудит и одна транзакция.
await registerAdminUserNodeRoutes(app);
// Реестр платежей и подписок плюс калибровка пула: сколько токенов реально выбирают.
await registerAdminBillingRoutes(app);
await registerAdminOnboardingRoutes(app);
// Докупка кредитов: цена за 1000, минимум и максимум для внешней админки.
await registerAdminCreditRoutes(app);
// Размер награды за приглашение: меняется без выкатки, как и настройки докупки кредитов.
await registerAdminReferralRoutes(app);
// Квоты аккаунтов: лимиты и остаток по каждому пользователю для внешней админки.
await registerAdminQuotaRoutes(app);
// Витрина тарифов: название, описание, цена и скидка. Меняется и из панели, и из внешней админки.
await registerAdminPlanRoutes(app);
// Оплата компаний из внешней админки: реквизиты продавца, тарифы, счета, акты, чеки и продление.
await registerAdminCompanyBillingRoutes(app);
// Промокоды: создание, даты, тарифы, лимиты, отзыв и история применений — только API.
await registerAdminPromoCodesRoutes(app);
// Главный AI-провайдер: чтение, проверка черновика и переключение из внешней админки.
await registerAdminAiRoutes(app);
// Генерация изображений: свой Base URL, модель и токен сервиса — без правки .env.
await registerAdminAiImageRoutes(app);
await registerAdminAiVideoRoutes(app);
// Дополнительные модели платформы (Max, Mini): каталог, проверка и управление из внешней админки.
await registerAdminAiModelsRoutes(app);
// Интернет-поиск агента: провайдер и ключи Yandex Search API / Tavily.
await registerAdminSearchRoutes(app);
// Карточка проекта: владелец, репозиторий, превью, переменные секретов, план выкатки.
await registerAdminProjectRoutes(app);
// Перенос локального workspace через snapshot: только админ и только на ноде-владельце.
await registerWorkspaceMigrationRoutes(app);
// Внутренний restore, который вызывает нода-источник после snapshot. Защищён общим токеном.
await registerInternalWorkspaceRoutes(app);
// Зависший предпросмотр: оператор видит активную бронь и может сбросить контейнер,
// состояние и бронь одной ручкой. Это ручной путь на случай, который не закрыла автоматика.
await registerAdminPreviewResetRoutes(app);
// Ручной ремонт владельца файлов проекта (root-owned node_modules ломают npm install).
await registerAdminProjectPermissionsRoutes(app);
// Отписка — публичная страница, а не /api: ссылка приходит в письме и открывается без сессии.
await registerUnsubscribeRoutes(app);
await registerPhoneAuthRoutes(app);
await registerAccountRoutes(app);
// Уведомления аккаунта: подаренные токены и выданный тариф. Пишет админка, читает человек.
await registerNotificationRoutes(app);
await registerBillingRoutes(app);
// Предпросмотр промокода: сумма и подписанный токен, без резерва до выставления счёта.
await registerBillingPromoRoutes(app);
// Рефералка: личный код и итоги приглашений в личном кабинете.
await registerReferralRoutes(app);
await registerSupportRoutes(app);
await registerDonationRoutes(app);
await registerProjectRoutes(app);
// Совместный доступ: участники, приглашения, присутствие и блокировка операций.
await registerCollaborationRoutes(app);
// Компании и отделы (этап 2): участники, роли, общие проекты, счета и акты, журнал, пилот.
await registerOrganizationRoutes(app);
// Кабинет владельца платформы: реквизиты продавца, тарифы, подтверждение оплат компаний.
await registerPlatformCompanyBillingRoutes(app);
// Кабинет владельца и страница клиента: доступ к «Бизнесу» по почте (без привязки тарифа).
await registerPlatformEnterpriseRoutes(app);
await registerEnterpriseAccessRoutes(app);
// То же для удалённой админки: Bearer-токен администратора.
await registerAdminEnterpriseAccessRoutes(app);
await registerHostingRoutes(app);
// Витрина: показ опубликованных сайтов пользователей отдельным модулем.
await registerShowcaseRoutes(app);
// Жалобы на нарушения: публичная форма и разбор во внешней админке.
await registerAbuseRoutes(app);
// Посетители главной: публичная отметка из браузера и список для удалённой админки.
await registerLandingVisitsRoutes(app);
await registerAbuseAdminRoutes(app);
// Автопроверка опубликованных сайтов: результаты и ручной повторный запуск.
await registerHostingAbuseCheckAdminRoutes(app);
await registerAccountHostRoutes(app);
await registerHostingJobRoutes(app);
await registerCustomDomainRoutes(app);
await registerPreviewRoutes(app);
// Внутренний канал для двери предпросмотра, когда она работает отдельным процессом (пункт 6.1):
// состояние проекта и предпросмотра по общему токену. Публичного смысла у маршрутов нет, но
// `/api/*` виден через Caddy, поэтому дверь — токен, а не адрес.
await registerPreviewDoorRoutes(app);
// Внутренний канал egress-прокси (пункт 5.1): адрес источника → проект. Нужен только ради
// журнала отказов — сам трафик идёт через прокси, а не через API.
await registerEgressRoutes(app);
await registerToolRoutes(app);
await registerWorkspaceRoutes(app);
await registerWorkspaceEntryRoutes(app);
await registerMediaRoutes(app);
await registerThemeRoutes(app);
await registerCanvasRoutes(app);
await registerProviderRoutes(app);
await registerGitHubRoutes(app);
await registerGitLabRoutes(app);
// GitVerse и SourceCraft: один и тот же набор маршрутов, разные адаптеры (/api/gitverse, /api/sourcecraft).
for (const provider of REPO_PROVIDERS) await registerRepoRoutes(app, provider);
await registerYandexRoutes(app);
await registerVkRoutes(app);
await registerDatabaseRoutes(app);
await registerCloudRoutes(app);
await registerDomainRoutes(app);
await registerServiceRoutes(app);
await registerSecretRoutes(app);
await registerAccessRoutes(app);
await registerDeploymentRoutes(app);
await registerQuestionRoutes(app);
await registerChangesRoutes(app);
await registerTasksRoutes(app);
await registerPlatformRoutes(app);
await registerPlatformPlanRoutes(app);
await registerAgentWebSocket(app);
// После штатного `/ws`: слой оборачивает его upgrade-listener и пересылает сокет владельцу.
// При выключенном owner-routing ничего не меняется.
registerOwnerWebSocket(app);

// Раздача собранной панели: документ никогда не кэшируется, файлы сборки — надолго. Правила и
// причина такого распределения живут в одном месте и проверяются тестом (routes/panel-static.ts).
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist");
await registerPanelFiles(app, rootDir);


// Хвосты прошлого запуска: если процесс убили посреди архивации или распаковки, `finally`
// не выполнился и временные файлы остались. Убираем их до `listen`, пока этот процесс ещё
// ничего не создал. Ошибка уборки не должна мешать серверу подняться: это обслуживание.
try {
  // При встроенном воркере (обычная выкатка) других процессов, которым принадлежали бы эти
  // файлы, нет: можно убрать все совпадения, включая хвост только что убитого процесса.
  // Если воркер вынесен (`JOBS_INLINE_WORKER=0`), оставляем часовой порог, чтобы не удалить
  // его идущую распаковку.
  const separateWorker = process.env.JOBS_INLINE_WORKER === "0";
  const cleaned = await cleanupAbandonedTemp(separateWorker ? {} : { maxAgeMs: 0 });
  if (cleaned.files || cleaned.dirs || cleaned.failed) {
    const mb = cleaned.bytes > 0 ? " (" + (cleaned.bytes / (1024 * 1024)).toFixed(1) + " МБ)" : "";
    console.log(
      "[storage] убраны временные файлы прошлого запуска: " + cleaned.files + " файлов" + mb +
      ", " + cleaned.dirs + " папок" + (cleaned.failed ? ", ошибок: " + cleaned.failed : ""),
    );
  }
} catch (error) {
  console.warn(
    "[storage] уборка временных файлов не удалась: " + (error instanceof Error ? error.message : String(error)),
  );
}
await app.listen({host:"0.0.0.0",port:Number(process.env.PORT??8787)});
// SIGTERM приходит при каждой выкатке. Без обработчика процесс умирал сразу: идущие
// запуски обрывались, а расход, который пишется в finally, терялся. Теперь новые запуски
// не принимаются, активные получают время доработать, затем Fastify закрывается штатно
// (его onClose останавливает фоновые циклы).
const shutdownGraceMs=(()=>{
  const value=Number(process.env.WEBNESTDEV_SHUTDOWN_GRACE_MS);
  return Number.isFinite(value)&&value>=0?value:120_000;
})();
let shutdownPromise:Promise<void>|null=null;
function shutdown(signal:string,options:{exitCode?:number;graceMs?:number}={}):Promise<void>{
  if(shutdownPromise)return shutdownPromise;
  const exitCode=options.exitCode??0;
  const graceMs=options.graceMs??shutdownGraceMs;
  shutdownPromise=(async()=>{
    if(!beginShutdown(signal))return;
    console.log("[server] "+signal+": новых запусков не принимаю, жду активные до "+Math.round(graceMs/1000)+" с");
    const deadline=Date.now()+graceMs;
    while(activeRunTotal()>0&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,250));
    const left=activeRunTotal();
    if(left>0)console.warn("[server] после ожидания осталось запусков: "+left+"; закрываю процесс");
    // app.close() перестаёт слушать порты и ждёт соединения; открытые WebSocket могут
    // держать его долго, поэтому выход ограничен вторым таймаутом.
    await Promise.race([app.close(),new Promise(resolve=>setTimeout(resolve,10_000))]);
    process.exit(exitCode);
  })();
  return shutdownPromise;
}
process.on("SIGTERM",()=>void shutdown("SIGTERM"));
process.on("SIGINT",()=>void shutdown("SIGINT"));
// Внутренняя дверь поднимается после публичного API: она пересылает запросы на loopback.
// Без owner-routing и токена она не запускается и не занимает порт.
if (ownerRoutingEnabled() && !internalApiTokenConfigured()) {
  console.warn("[owner] WEBNESTDEV_OWNER_ROUTING=1, но WEBNESTDEV_INTERNAL_TOKEN не задан: owner-routing будет отказывать 503");
}
ownerDoor = await startOwnerDoor();
// Preview containers outlive the server that started them, so the ones left from a
// previous run are stopped on boot instead of running on with nothing owning them.
void reapOrphanPreviews()
  .then(result => { if (result.stopped) app.log.info({ stopped: result.stopped }, "stopped orphan preview containers"); })
  .catch(error => app.log.warn({ error: error instanceof Error ? error.message : error }, "preview reap skipped"));
void reapRemotePreviews()
  .then(result => { if (result.stopped) app.log.info({ stopped: result.stopped }, "stopped orphan preview containers on remote nodes"); })
  .catch(error => app.log.warn({ error: error instanceof Error ? error.message : error }, "remote preview reap skipped"));
// Локальные кэши node_modules не должны расти годами. Уборщик обходит только каталоги
// зависимостей этой ноды и удаляет те, к которым не обращались дольше TTL (по умолчанию 30 дней).
// Список всех проектов, а не только этой ноды: кэш — локальная копия, но проект мог уехать
// на другую ноду. Если проекта больше нет в базе, его node_modules здесь точно не нужен.
startDependencyCacheCleanup(
  message => app.log.info(message),
  async () => new Set((await listProjectOwners()).map(project => project.id)),
);
// Долгие задания принадлежат контейнерам, а не процессу: после перезапуска прочитать их уже
// никто не сможет, поэтому они снимаются на старте — как и контейнеры предпросмотра.
//
// Сторож песочниц добавляет к этому уборку зависших контейнеров команд (`created`/`exited`/`dead`)
// и повторяет проход раз в `SANDBOX_REAP_INTERVAL_MINUTES`: один такой контейнер в состоянии
// `created` держит слой образа, и настоящая версия остаётся на диске даже после уборки образов
// (см. sandbox/cleanup.ts).
stopSandboxMaintenance = startSandboxMaintenance((message, extra) => app.log.info(extra ?? {}, message));
// Детектор майнинга (5.2): раз в минуту снимает CPU контейнеров платформы через брокер. Реакция —
// блокировка аккаунта с записью в журнал и понятной причиной, а не молчаливое убийство процесса.
// `ABUSE_WATCH=0` выключает наблюдение на машине без Docker CLI: каждая выборка иначе стоила бы
// таймаута, а пользы не было бы.
if (process.env.ABUSE_WATCH !== "0") {
  const abuseWatch = productionAbuseWatch(dockerCliRunner);
  const interval = Number(process.env.ABUSE_WATCH_INTERVAL_MS ?? 60_000);
  const every = Number.isFinite(interval) && interval >= 30_000 ? interval : 60_000;
  console.log("[abuse] наблюдение за нагрузкой контейнеров включено, интервал " + Math.round(every / 1000) + " с");
  const timer = setInterval(() => {
    void abuseWatch.tick().catch(error =>
      app.log.warn({ error: error instanceof Error ? error.message : error }, "abuse watch tick skipped"),
    );
  }, every);
  timer.unref();
}
// Песочница проверяется один раз после старта: маркер в каталоге песочниц и `cat` его из
// контейнера. Это единственный способ узнать, что контейнеры видят те же файлы, что и агент;
// результат остаётся в /api/health (`sandbox.mount`), а расхождение ещё и понижает /api/ready.
void verifySandboxMount()
  .then(result => {
    const line = describeSandboxMount(result);
    if (result.ok) app.log.info("sandbox mount ok: " + line);
    else app.log.error("sandbox mount failed: " + line);
  })
  .catch(error => app.log.warn({ error: error instanceof Error ? error.message : error }, "sandbox mount check skipped"));
// Публичный адрес предпросмотра отдаётся отдельным слушателем (см. preview/preview-host-server.ts):
// приложение занимает на своём поддомене весь путь, включая `/api`, и живой WebSocket с него, а
// подстановочный маршрут в этом же приложении занял бы `/*` у раздачи панели. Дверь поднимается
// только при заданном PREVIEW_PUBLIC_DOMAIN; отказ не мешает серверу работать.
//
// `PREVIEW_DOOR_SEPARATE=1` — дверь работает своим процессом (preview/door-main.ts): соединения
// открытых предпросмотров больше не занимают память API, а падение двери не трогает панель.
// Процесс поднимает супервизор в контейнере; здесь важно только не занять тот же порт вторым
// слушателем, поэтому собственный слушатель в этом режиме выключен.
// Фильтр исходящей сети (пункт 5.1). В контейнере прокси — отдельный процесс под супервизором
// (`EGRESS_PROXY_SEPARATE=1`); здесь остаётся случай, когда супервизора нет: тогда прокси
// поднимается в этом процессе, чтобы переменные, которые получили контейнеры проектов, вели
// к работающему слушателю, а не в пустоту.
void startInProcessEgressProxy()
  .then(result => {
    if (result.started) console.log("[egress] прокси в процессе API слушает порт " + String(result.port));
    else if (result.reason) console.log("[egress] прокси в API не поднят: " + result.reason);
  })
  .catch(error => console.warn("[egress] прокси не запустился: " + (error instanceof Error ? error.message : String(error))));
if (process.env.PREVIEW_DOOR_SEPARATE === "1") {
  console.log("[preview] дверь публичных адресов вынесена в отдельный процесс (PREVIEW_DOOR_SEPARATE=1)");
} else {
  void startPreviewHostServer()
    .then(result => {
      if (result.started) console.log("[preview] дверь публичных адресов слушает порт " + result.port);
      else console.log("[preview] дверь публичных адресов не поднята: " + result.reason);
    })
    .catch(error => console.error("[preview] дверь публичных адресов не поднялась: " + (error instanceof Error ? error.message : error)));
}
// Serverless-функции опубликованных сайтов. Отдельный слушатель, потому что Caddy отправляет
// туда только `/api/*` сайта, а панель и её API не должны пересекаться с пользовательским кодом.
void startFunctionsHostServer()
  .then(result => {
    if (result.started) console.log("[functions] " + describeFunctionsHostServer());
    else console.log("[functions] дверь не поднята: " + result.reason);
  })
  .catch(error => console.error("[functions] дверь не поднялась: " + (error instanceof Error ? error.message : error)));
// A preview nobody uses is stopped after PREVIEW_IDLE_MS (five minutes by default): without
// the sweep every project that was ever previewed would keep a dev server and its memory.
startPreviewSweeper();
// После подтверждённой потери ноды снимаем её мёртвые preview и перевешиваем проекты на живую.
startPreviewFailoverSweeper();
console.log("[preview] failover: " + describePreviewFailover());
// Давно не открытые проекты уезжают в бакет и освобождают диск (PROJECT_ARCHIVE_ENABLED=1).
startProjectArchiveScheduler();
// Горячие snapshot локальных проектов для failover. В shared-режиме выключены.
startWorkspaceSnapshotScheduler();
// Каталоги удалённых проектов, которые остались на общем диске: их нет в базе, открыть их некому.
startOrphanProjectSweeper();
// Очередь долгих заданий: архивация по команде оператора и восстановление, прерванное
// рестартом. Встроенный воркер можно выключить (`JOBS_INLINE_WORKER=0`) и держать очередь на
// отдельном процессе — `node server/dist/scripts/job-worker.js`.
if (process.env.JOBS_INLINE_WORKER !== "0") {
  startJobWorker({
    concurrency: Number(process.env.JOBS_CONCURRENCY ?? 2),
    kinds: ["project.archive", "project.restore", "account.delete"],
    workerId: "archive:" + process.pid,
    handlers: {
      "project.archive": async job => {
        const result = await archiveProjectToBucket(job.projectId, job.userId);
        return { done: result.bytes, total: result.bytes };
      },
      "project.restore": (job, context) => runQueuedRestore(job.projectId, job.userId, context.report),
      // Уборка архивов удалённого аккаунта: записи проектов уже удалены, остались объекты в бакете.
      "account.delete": job => runAccountDeletionJob(job),
    },
  });
}
// Фоновые задания хостинга — отдельный пул. Архивация проекта не должна занимать слоты
// оплаты и webhook'ов, а фоновые задачи не должны претендовать на архивные задания.
if (process.env.JOBS_INLINE_WORKER !== "0" && process.env.BACKGROUND_JOBS_ENABLED !== "0") {
  const concurrency = Math.min(4, Math.max(1, Number(process.env.BACKGROUND_JOBS_CONCURRENCY ?? 2)));
  startJobWorker({
    concurrency,
    kinds: ["hosting.job"],
    workerId: "background:" + process.pid,
    log: line => console.log(line),
    handlers: {
      "hosting.job": job => runBackgroundJob(job),
    },
  });
}
// Аварийные письма: диск, память, swap, ошибки архивации и возраст бэкапа. Почта уже настроена
// для писем платформы, отдельный сервис уведомлений не нужен; внешний монитор подключается отдельно.
startAlertScheduler();
// Ночной дайджест push-уведомлений админки: раз в минуту проверяет, не пора ли отправить накопленное.
startAdminPushScheduler();
// Автопродление подписок: раз в час, и только когда в магазине включена услуга периодических
// платежей. Без неё цикл не делает ни одного запроса к Робокассе.
startBillingSweeper();
// Очередь рассылки: одно письмо в секунду, состояние в базе. После перезапуска она продолжает
// незаконченные кампании с того письма, на котором остановилась.
startMailQueue();
