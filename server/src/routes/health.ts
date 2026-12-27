import type { FastifyInstance } from "fastify";
import { sandboxHost } from "../sandbox/host.js";
import { isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { runQueueStats } from "../agent/run-limiter.js";
import { sandboxQueueStats } from "../sandbox/sandbox-limiter.js";
import { browserQueueStats } from "../tools/browser-limiter.js";
import {
  containerRuntimeUnits,
  hybridPreviewLimit,
  perUserPreviewLimit,
  previewRuntimeLimits,
  runtimeHostUnits,
  runtimePreviewLimit,
  runtimeUnitsInUse,
} from "../preview/preview-limiter.js";
import { isRuntimePreviewMode } from "../preview/types.js";
import { listPreviewsAcrossReplicas, previewAddresses } from "../preview/preview-store.js";
import { previewPublicDomain } from "../preview/preview-host.js";
import { previewStartStats } from "../preview/preview-metrics.js";
import { functionsPreviewStats } from "../preview/functions-preview.js";
import { functionMetricsSnapshot } from "../functions/metrics.js";
import { functionCacheInvalidationActive } from "../functions/cache-invalidation.js";
import { postgresNotificationStats } from "../storage/pg-notifications.js";
import { previewHostBind, previewHostLimits, previewHostPort } from "../preview/preview-host-server.js";
import { probePreviewDoor } from "../preview/door-client.js";
import { egressInfo } from "../egress/proxy-health.js";
import { execProxyQueueStats } from "../preview/exec-proxy.js";
import { agentStepLimit,contextBudgetTokensFor,contextMaxMessagesFor,DEFAULT_CHARS_PER_TOKEN } from "../agent/context-budget.js";
import { sandboxHostRootDir,sandboxRootDir,sandboxRuntime } from "../sandbox/config.js";
import { workspaceSettings } from "../sandbox/workspace-mode.js";
import { lastSandboxMountCheck } from "../sandbox/sandbox-check.js";
import { runtimeDirsHealth } from "../sandbox/runtime-health.js";
import { nodeId } from "../nodes/identity.js";
import { diskStatus, memoryStatus } from "../health/host-metrics.js";
import { renderPrometheusMetrics } from "../health/metrics.js";
import { hostingConfig } from "../hosting/config.js";
import { hostingHealth } from "../hosting/site-store.js";
import { reconcileHealthStats } from "../hosting/reconcile-health.js";
import { smsReadiness, smsSummary } from "../auth/sms.js";
import { mailSettings, mailSettingsSource } from "../mail/mailer.js";
import { postboxConfig, postboxCredentialSummary } from "../mail/postbox.js";
import { lastMailFailure } from "../mail/mail-health.js";
import { archiveStats } from "../storage/archive-health.js";
import { getPlatformEnv, platformEnvSetByPanel } from "../platform/platform-env.js";
import { normalizeAddress } from "../security/client-ip.js";
import { clientDatabaseHealth } from "../database/client-db/health.js";
import type { FastifyRequest } from "fastify";
import { checkPublicHealthRateLimit, PUBLIC_HEALTH_RATE_LIMIT, type PublicHealthConsume } from "../security/health-rate-limit.js";

/**
 * Какая сборка работает на сервере. Значение запекается в образ при выкатке
 * (WEBNESTDEV_BUILD передаёт workflow), и это единственный честный ответ на вопрос,
 * который иначе превращается в догадки: та ли версия сейчас в проде, которую только
 * что выкатили, или ВМ осталась на предыдущей. Браузер с закешированным документом
 * тоже проверяется по этому числу — если оно новое, а вид старый, дело в кеше,
 * а не в выкатке.
 */
function buildId() {
  return process.env.WEBNESTDEV_BUILD?.trim() || "dev";
}

async function dependencyStatus(){
  const sandbox=await sandboxHost().status();
  const mode: "json"|"ydb"|"postgres" = isPostgresEnabled() ? "postgres" : "json";
  let storage:{mode:string;ok:boolean}={mode,ok:true};
  if(isPostgresEnabled()){
    try{await ydbQuery()`SELECT 1 AS ok`;}catch{storage={mode,ok:false};}
  }
  return {
    storage,
    // Пути и последняя проверка монтирования. Без них расхождение «сервер пишет в один
    // каталог, контейнеры монтируют другой» выглядит как жалоба агента на пропавшие файлы,
    // а не как ошибка выкатки с понятным исправлением.
    sandbox:{...sandbox,runtime:sandboxRuntime(),sandboxDir:sandboxRootDir(),sandboxHostDir:sandboxHostRootDir(),mount:lastSandboxMountCheck()},
    // Право записи в `.secret-runtime*` — это и есть следствие drift установленного скрипта
    // владельцев: таймер может быть активен, а каталог — root:root, и тогда предпросмотр падает
    // с EACCES до первого байта кода. Хеш скрипта из контейнера не сравнить (`/usr/local/sbin`
    // хоста не смонтирован), а право записи видно здесь и отвечает на тот же вопрос.
    runtimeDirs: await runtimeDirsHealth(sandboxRootDir()).catch(error => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })),
    // Режим хранения workspace и готовность owner-маршрутизации. Секретов здесь нет: токен
    // показывается только как факт настройки, чтобы диагностика не превращалась в утечку.
    workspace: workspaceSettings(),
  };
}

/**
 * Где живёт дверь публичных предпросмотров и далеко ли она от своего потолка.
 *
 * `in-process` — прежнее поведение: слушатель в этом же процессе, лимиты общие с API.
 * `separate` — дверь своим процессом (`PREVIEW_DOOR_SEPARATE=1`): лимиты считаются там, а здесь
 * остаётся только её живое состояние, снятое коротким запросом к её health-слушателю.
 */
async function previewDoorInfo(){
  const limits=previewHostLimits();
  if(process.env.PREVIEW_DOOR_SEPARATE!=="1"){
    return {mode:"in-process" as const,bind:previewHostBind(),port:previewHostPort(),limits};
  }
  return {mode:"separate" as const,limits,health:await probePreviewDoor()};
}

/**
 * What the host is doing right now — the same numbers the launch checklist tells an operator to
 * watch, in one place, so nobody has to guess why a preview or a run is waiting:
 *
 * - the three queues (conversations, sandbox containers, Chromium) with what is running, what is
 *   waiting and what the limit is;
 * - how many previews are alive per kind, because a static preview is a listener (~0.5 MB) and a
 *   runtime preview is a container, and only the second one has a cap;
 * - disk and memory, because those are what actually run out first.
 */
async function activity(){
  const previewStates = await listPreviewsAcrossReplicas().catch(() => []);
  // Бюджет `runtimeUnits` — про память этой ноды, поэтому чужие preview в него не входят.
  // Строку без узла считаем своей: старые записи не должны выглядеть как чужая нагрузка.
  const localNode = nodeId();
  const localPreviewStates = previewStates.filter(state => !state.node || state.node === localNode);
  return {
    // После этапа 2.2 сервер должен работать не от uid 0. Значение читается из процесса, а не
    // из переменной окружения: именно оно отвечает, сбросил ли entrypoint права на самом деле.
    process: {
      uid: typeof process.getuid === "function" ? process.getuid() : null,
      gid: typeof process.getgid === "function" ? process.getgid() : null,
    },
    runs: runQueueStats(),
    sandbox: sandboxQueueStats(),
    browser: browserQueueStats(),
    // Дверь функций: сколько запросов дошло до контейнера, сколько ждали слот, сколько
    // упало и за какое время. Живёт в памяти процесса; после перезапуска начинается заново.
    functions: {
      ...functionMetricsSnapshot(),
      // `pg_notify` — слушатель подключён; `local` — JSON-режим или выключенный кеш.
      cacheInvalidation: functionCacheInvalidationActive() ? "pg_notify" as const : "local" as const,
      // Обрывы LISTEN/NOTIFY не видны в ответах приложения: уведомления просто перестают
      // приходить, а кеш живёт до TTL. Счётчик переподключений показывает это сразу.
      notifications: postgresNotificationStats(),
    },
    previews: {
      runtime: previewStates.filter(state => isRuntimePreviewMode(state.mode)).length,
      runtimeContainer: previewStates.filter(state => state.mode === "container").length,
      runtimeHybrid: previewStates.filter(state => state.mode === "hybrid").length,
      // Сколько runtime-предпросмотров разрешено одному аккаунту: это правило продукта.
      runtimePerUser: perUserPreviewLimit(),
      // Отдельные потолки Docker и hybrid плюс общий бюджет ноды в hybrid-слотах.
      runtimeLimit: runtimePreviewLimit(),
      runtimeHybridLimit: hybridPreviewLimit(),
      runtimeUnits: runtimeUnitsInUse(localPreviewStates, previewRuntimeLimits()),
      runtimeHostUnits: runtimeHostUnits(),
      runtimeContainerUnits: containerRuntimeUnits(),
      static: previewStates.filter(state => state.mode === "static").length,
      // Статический preview с функциями остаётся mode=static, поэтому его executor не виден
      // в runtime выше. Отдельный счётчик показывает живой контейнер функций, иначе
      // `runtime=0` выглядит как «preview-контейнер не запускался».
      functions: functionsPreviewStats().active,
      functionsLimit: functionsPreviewStats().limit,
      // Старты за последние 30 минут по узлам: p95 и ошибки. Это история запусков, а не
      // количество живых preview выше; админка уже читает её, health показывает рядом.
      starts: [...previewStartStats().entries()].map(([node, stats]) => ({ node, ...stats })),
      // Адреса живых предпросмотров: `settled` — этот адрес подтверждён запросом самого сервера,
      // то есть приложение видно и панели, и Chromium. `settled: false` у работающего предпросмотра
      // — это ответ на «предпросмотр запущен, а в панели белый экран», который иначе искали бы
      // только на ВМ (см. preview/preview-address.ts).
      addresses: previewAddresses(),
      // Очередь второй двери к приложению (`docker exec`): она включается только тогда, когда
      // адрес контейнера серверу недоступен, и без этих чисел «предпросмотр стал медленным»
      // выглядело бы как непонятное замедление, а не как исчерпанный предел (preview/exec-proxy.ts).
      exec: execProxyQueueStats(),
      // Публичный домен предпросмотра: пусто — адресов `<проект>.<домен>` на этом хосте нет,
      // и панель показывает приложение только своим путём (PREVIEW_PUBLIC_DOMAIN).
      publicDomain: previewPublicDomain(),
      // Дверь публичных адресов и её лимиты (пункт 6.1 плана). В режиме `separate` это уже
      // другой процесс: здесь видно, отвечает ли он и сколько соединений держит, иначе вопрос
      // «почему предпросмотры перестали открываться» снова начинался бы с захода на ВМ.
      door: await previewDoorInfo(),
    },
    // Фильтр исходящей сети для кода проекта (пункт 5.1 плана). Режим, адрес прокси и счётчики
    // отказов: «npm install перестал ставиться» должно объясняться из health, а не из логов
    // контейнера, которого может уже не быть.
    egress: await egressInfo(),
    // Сколько контекста уходит модели за один шаг: без этого числа отказ провайдера по размеру
    // промпта выглядит необъяснимым (agent/context-budget.ts).
    // `charsPerTokenDefault` — стартовая оценка: во время запуска она уточняется по отчёту
    // провайдера (см. `run.progress.tokens`), поэтому здесь честно только значение по умолчанию.
    context: {
      budgetTokens: contextBudgetTokensFor("paid"),
      maxMessages: contextMaxMessagesFor("paid"),
      charsPerTokenDefault: DEFAULT_CHARS_PER_TOKEN,
      paid: { budgetTokens: contextBudgetTokensFor("paid"), maxMessages: contextMaxMessagesFor("paid") },
      free: { budgetTokens: contextBudgetTokensFor("free"), maxMessages: contextMaxMessagesFor("free") },
      steps: agentStepLimit(),
    },
    // Холодный ярус: сколько проектов он освободил с запуска, сколько было ошибок и что
    // показал последний проход. По этим числам видно, работает ли архивация по давлению,
    // не читая логи и не заходя на ВМ.
    archive: archiveStats(),
    disk: await diskStatus(sandboxRootDir()),
    memory: await memoryStatus(),
  };
}

/**
 * Хостинг для внутреннего `/api/health`: включён ли он, где лежат релизы, сколько занимает
 * и когда была последняя публикация. Сайты и релизы отдаются одним агрегатом, а не обходом
 * каждого сайта: health опрашивается часто. Публичный ответ через Caddy этот блок не получает.
 */
async function hostingInfo(){
  try{
    const config=hostingConfig();
    const disk=await diskStatus(config.sitesDir);
    const summary=await hostingHealth().catch(error=>{
      console.warn("[hosting] health summary failed:",error instanceof Error?error.message:String(error));
      return null;
    });
    return {
      enabled:config.enabled,
      domain:config.publicDomain,
      nodeId:config.nodeId,
      sharedStorage:config.sharedStorage,
      diskFreeBytes:disk ? Math.round(disk.freeMb*1024*1024) : null,
      ...(summary ?? {unavailable:true}),
      // Ошибки уборки релизов: раньше они жили только в логе, и `failures24h=0` выглядел
      // зелёным при неспособности удалить stale-релиз (02.12.2026: root-owned `bmg`).
      reconcile: reconcileHealthStats(),
    };
  }catch(error){
    // Кривой HOSTING_PUBLIC_DOMAIN не должен ронять health: оператор должен увидеть
    // «хостинг не настроен» и причину, а не 500 от всего сервера.
    return {enabled:false,unavailable:true,reason:error instanceof Error?error.message:String(error)};
  }
}

/**
 * Состояние SMS для /api/health: провайдер, тестовый режим, способ аутентификации и —
 * главное — читается ли выбранный ключ. Без последнего «ключ задан» было неотличимо от
 * «ключ не читается», и об этом узнавали только по отказу отправки.
 */
async function smsInfo(){
  const readiness=await smsReadiness();
  return {
    ...smsSummary(),
    ready:readiness.ready,
    // Каким путём прочитан ключ сервисного аккаунта: /app/… в переменной и файл в каталоге
    // секретов — разные вещи, и именно это различие решает, уходят SMS или нет.
    ...(readiness.keyFile===undefined?{}:{keyFile:readiness.keyFile}),
    ...(readiness.note===undefined?{}:{note:readiness.note}),
    ...(readiness.problem===undefined?{}:{problem:readiness.problem}),
  };
}

/**
 * Состояние почты: чем подписывается письмо, откуда взят ключ и что сервис ответил в последний раз.
 *
 * Без этого блока разбор «ответ из админки не уходит» начинался с чтения `.env` на ВМ: снаружи
 * неотличимы «ключ не задан», «ключ SMTP вместо ключа рассылки» и «сервис отказал». Токен возраста
 * здесь нет там, где его не знает никто (готовый `POSTBOX_IAM_TOKEN`), — лучше `null`, чем число,
 * которое ничего не значит.
 */
function mailInfo(){
  const settings=mailSettings();
  const source=mailSettingsSource();
  const credential=postboxCredentialSummary();
  const campaigns=postboxConfig();
  const campaignsReady=Boolean(campaigns.auth)||credential.kind==="metadata";
  const sender=settings?.from ?? (campaigns.sender || null);
  // Значение из панели важнее .env выкатки, поэтому при замене переменной в GitHub ответ
  // «почему адрес прежний» лежит здесь, а не в логах деплоя.
  const senderKey=source==="MAIL_SMTP" ? "MAIL_FROM" : "POSTBOX_SENDER";
  return {
    provider:"postbox" as const,
    sender,
    senderSource:sender ? (platformEnvSetByPanel(senderKey) ? "panel" : "environment") : null,
    // Домен вместо адреса (`nestdev.ru` вместо `mail@nestdev.ru`) — это 550 на шаге from,
    // и по одному виду значения это видно раньше, чем по отказу отправки.
    senderIsAddress:sender ? sender.includes("@") : null,
    // Чем реально уходят письма поддержки и оплаты. Вид и источник описывают одно и то же:
    // раньше здесь могли оказаться ключ писем и ключ рассылки вперемешку, и поле врало именно
    // в том разборе, для которого сделано. Ключ рассылки — в `campaigns.credentialKind`.
    credentialKind:source==="MAIL_SMTP" ? "smtp-credentials" : source==="POSTBOX_KEY" ? "smtp-key" : "none",
    credentialSource:source ?? null,
    // Каталог, в котором создан сервисный аккаунт: его не хватает в разборе «403 от Postbox».
    folderId:(getPlatformEnv("YANDEX_FOLDER_ID") ?? "").trim() || null,
    tokenAgeSeconds:credential.tokenAgeSeconds,
    ready:Boolean(settings),
    campaigns:{
      configured:campaignsReady,
      credentialKind:credential.kind,
      ...(campaignsReady?{}:{reason:"нет ключа рассылки: нужен POSTBOX_IAM_TOKEN, POSTBOX_STATIC_KEY_ID и POSTBOX_STATIC_SECRET или ключ сервисного аккаунта. POSTBOX_KEY_ID и POSTBOX_SECRET — ключ SMTP, для REST он не годится"}),
    },
    lastError:lastMailFailure(),
  };
}

/**
 * Подробности health нужны оператору и health-check на самой ВМ, а не посетителю сайта.
 * Публичный ответ через Caddy не должен показывать абсолютные пути песочниц, очереди и
 * адреса предпросмотров: это карта внутреннего устройства. Считаем запрос внутренним, только
 * если он пришёл напрямую на loopback (health-check контейнера или `docker compose exec`).
 */
function isInternalHealthRequest(request:FastifyRequest){
  const address=normalizeAddress(request.raw.socket.remoteAddress);
  if(address==="127.0.0.1"||address==="::1")return true;
  // Прокси ходит в опубликованный порт с адреса docker-моста — на node-2 это 172.30.0.1,
  // тот же адрес, с которого скрейпит Prometheus. Поэтому адрес из списка принимается только
  // у запроса без заголовков прокси: скрейп их не ставит, а посетитель всегда приходит через
  // Caddy с `X-Forwarded-For`. Иначе allowlist открывал бы `/metrics` и `/api/sandbox/status`
  // всему интернету на той ноде, где Caddy проксирует в host-порт (проверено 02.12.2026:
  // снаружи был 200, пока запрос шёл через node-2).
  if(hasProxyHeaders(request))return false;
  return scrapeAddressAllowed(address);
}

function hasProxyHeaders(request:FastifyRequest):boolean{
  const headers=request.headers;
  return headers["x-forwarded-for"]!==undefined||headers["x-real-ip"]!==undefined||headers["forwarded"]!==undefined;
}

/** IPv4 в целое число или `null`, если это не IPv4. */
function ipv4ToInt(address:string):number|null{
  const parts=address.split(".");
  if(parts.length!==4)return null;
  let value=0;
  for(const part of parts){
    if(!/^\d{1,3}$/.test(part))return null;
    const octet=Number(part);
    if(octet>255)return null;
    value=value*256+octet;
  }
  return value;
}

/**
 * Адреса скрейпера, которым разрешены внутренние ответы кроме loopback.
 *
 * `METRICS_SCRAPE_ALLOW` — список IPv4/CIDR через запятую (`10.0.0.5`, `10.0.0.0/24`).
 * По умолчанию список пуст, и поведение прежнее: только loopback. Так сбор метрик со второй
 * ноды включается явно и не меняет то, что видит интернет.
 *
 * Разрешать здесь «любой приватный адрес» нельзя: публичный трафик приходит через Caddy, и
 * его `socket.remoteAddress` — адрес docker-моста (172.x), то есть тоже приватный. Правило
 * по RFC1918 открыло бы подробности всего внутренного устройства любому посетителю.
 */
function scrapeAddressAllowed(address:string):boolean{
  const raw=(getPlatformEnv("METRICS_SCRAPE_ALLOW") ?? process.env.METRICS_SCRAPE_ALLOW ?? "").trim();
  if(!raw)return false;
  for(const entry of raw.split(",")){
    const rule=entry.trim();
    if(!rule)continue;
    const [base,prefixText]=rule.split("/");
    if(prefixText===undefined){
      if(base===address)return true;
      continue;
    }
    const prefix=Number(prefixText);
    if(!Number.isInteger(prefix)||prefix<0||prefix>32)continue;
    const target=ipv4ToInt(address);
    const network=ipv4ToInt(base);
    if(target===null||network===null)continue;
    const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
    if(((target&mask)>>>0)===((network&mask)>>>0))return true;
  }
  return false;
}

export type HealthRouteDeps = {
  consumePublicHealth?: PublicHealthConsume;
};

/**
 * Public health answer: only whether mail and SMS are ready. Provider names,
 * credential sources, folder ids and the sender address stay internal; the
 * public endpoint is the first thing an attacker reads for a map of the host.
 */
async function publicHealthInfo(){
  let mailReady=false;
  try{ mailReady=Boolean(mailSettings()); }catch{ mailReady=false; }
  let smsReady=false;
  try{ smsReady=(await smsReadiness()).ready; }catch{ smsReady=false; }
  return { ok:true, mail:{ready:mailReady}, sms:{ready:smsReady} };
}

export async function registerHealthRoutes(app:FastifyInstance, deps:HealthRouteDeps = {}){
  app.get("/api/health",async(request,reply)=>{
    if(!isInternalHealthRequest(request)){
      const limit=await checkPublicHealthRateLimit(request.ip,PUBLIC_HEALTH_RATE_LIMIT,deps.consumePublicHealth);
      if(!limit.allowed){
        reply.header("Retry-After",String(limit.retryAfter));
        return reply.code(429).send({error:"Слишком много запросов",code:"RATE_LIMITED",retryAfter:limit.retryAfter});
      }
      return publicHealthInfo();
    }
    return {
      ok:true,
      service:"webnestdev-server",
      build:buildId(),
      ...(await dependencyStatus()),
      // Клиентская база: живое соединение администратора и то, включён ли TLS. Без этой
      // строки разрыв «PgBouncer требует TLS, а админский пул ходит без него» виден только
      // в journalctl упавшего таймера квот (так и было 03–04.12.2026).
      clientDatabase: await clientDatabaseHealth(),
      // Настроен ли вход по SMS на самом деле: провайдер по имени и способ аутентификации.
      // Секретов здесь нет, зато «SMS перестали приходить» проверяется одной командой
      // curl localhost:8787/api/health вместо чтения .env на ВМ.
      sms:await smsInfo(),
      // Почта: откуда ключ, чем подписывается письмо и что ответил сервис в последний раз.
      mail:mailInfo(),
      hosting:await hostingInfo(),
      activity:await activity(),
    };
  });
  //
  // Только номер сборки и ничего больше: открытая вкладка панели спрашивает его, чтобы понять,
  // не устарела ли она после выкатки (см. src/lib/app-build.ts). Поэтому здесь нет ни Docker, ни
  // базы, ни метрик — проверка идёт с каждой вкладки раз в пару минут и должна стоить почти ноль.
  //
  app.get("/api/version",async()=>({ok:true,build:buildId()}));
  app.get("/api/ready",async(request,reply)=>{
    const dependencies=await dependencyStatus();
    // Расхождение путей песочницы — не временная неисправность хоста, а сломанная выкатка:
    // агент пишет файлы, которых не видит терминал. Готовность обязана об этом сказать.
    const ok=dependencies.storage.ok && dependencies.sandbox.available && dependencies.sandbox.mount?.reason!=="mismatch";
    if(!isInternalHealthRequest(request)){
      return reply.code(ok?200:503).send({ok,service:"webnestdev-server",build:buildId()});
    }
    return reply.code(ok?200:503).send({ok,service:"webnestdev-server",build:buildId(),...dependencies,sms:await smsInfo(),activity:await activity()});
  });
  /**
   * Готовность исполнительного узла, отдельно от панели. API может принимать вход и читать
   * проекты, пока локальный Docker недоступен; но этот узел не должен получать задания,
   * которым нужны контейнеры. NLB и оператор могут проверять этот адрес отдельно, а `/api/ready`
   * остаётся общей готовностью API (хранилище + песочница + монтирование).
   */
  app.get("/api/node/ready",async(request,reply)=>{
    const dependencies=await dependencyStatus();
    const ok=dependencies.sandbox.available && dependencies.sandbox.mount?.reason!=="mismatch";
    if(!isInternalHealthRequest(request)){
      return reply.code(ok?200:503).send({ok,service:"webnestdev-node",build:buildId()});
    }
    return reply.code(ok?200:503).send({ok,service:"webnestdev-node",build:buildId(),sandbox:dependencies.sandbox});
  });
  /**
   * Диагностика песочницы узла: версия Docker, память, диск, пути монтирования и режим
   * workspace. Для посетителя это карта внутреннего устройства, поэтому снаружи маршрута нет —
   * так же, как у `/metrics`: `404`, а не `403`, чтобы ответ не подтверждал его существование.
   * Нужен он только оператору и health-check на самой ВМ, и вызовов из панели у него нет.
   */
  app.get("/api/sandbox/status",async(request,reply)=>{
    if(!isInternalHealthRequest(request))return reply.code(404).send();
    return sandboxHost().status();
  });
  /**
   * Prometheus scrape. Только loopback: снаружи это карта очередей и памяти, а scrape идёт с
   * самой ВМ или через `docker compose exec`, как и внутренний `/api/health`. Для внешнего
   * запроса маршрут не существует, а не отвечает 403 — так он не подтверждает своё наличие.
   */
  app.get("/metrics",async(request,reply)=>{
    if(!isInternalHealthRequest(request))return reply.code(404).send();
    // Диск читается на каждый скрейп: без него «диск кончается» видно только письмом, когда
    // порог уже перешёл, а не графиком заранее. Ошибка чтения не должна ломать скрейп.
    const disk=await diskStatus(sandboxRootDir()).catch(()=>null);
    return reply
      .type("text/plain; version=0.0.4; charset=utf-8")
      .send(renderPrometheusMetrics({build:buildId(),node:nodeId(),disk:disk?{usedPercent:disk.usedPercent,freeMb:disk.freeMb}:null}));
  });
}
