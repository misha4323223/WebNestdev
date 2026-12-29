import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RawData } from "ws";
import { z } from "zod";
import { AgentRuntime } from "../agent-runtime.js";
import { getCurrentUser } from "../auth/auth.js";
import { getProject,getConversation,appendConversationMessages,getProjectProvider,conversationMeta,loadConversationTail,loadConversationUserMessages } from "../project-store.js";
import { agentFeatureEnabled } from "../agent/features.js";
import { historyWindowSize, windowHistory } from "../agent/history-window.js";
import type { ChatMessage } from "../types.js";
import { consumeAgentRun } from "../account/usage-store.js";
import { planAllows } from "../account/entitlements.js";
import { getPlatformModelForPlan, platformModelPlanFor } from "../platform/platform-models.js";
import { AccountBusyError, runWithRunSlot } from "../agent/run-limiter.js";
import { planForSubject } from "../account/subject-plan.js";
import { projectBillingSubject } from "../organizations/subject.js";
import { conversationRunTouchedAt, registerConversationRunAbort } from "../agent/active-runs.js";
import { positiveInt } from "../concurrency.js";
import { isShuttingDown } from "../lifecycle.js";
import { PLATFORM_BUSY_CODE, PLATFORM_BUSY_MESSAGE, PLATFORM_PAUSED_MESSAGE, startWaitActivity } from "../agent/wait-activity.js";
import { roleForProject } from "../collaboration/access-core.js";
import { mintWsTicket, verifyWsTicket, wsTicketTtlMs } from "../auth/ws-ticket.js";
import { publishProjectEvent, subscribeProjectEvents } from "../collaboration/events.js";
import { getProjectOperation, operationBusyMessage, tryAcquireProjectOperation, type OperationLease } from "../collaboration/presence.js";

const messageSchema=z.discriminatedUnion("role",[
  z.object({role:z.literal("user"),content:z.string().max(100000)}),
  z.object({role:z.literal("assistant"),content:z.string().max(100000),tool_calls:z.array(z.object({id:z.string(),name:z.string(),arguments:z.record(z.string(),z.unknown())})).optional()}),
  z.object({role:z.literal("tool"),content:z.string().max(100000),tool_call_id:z.string()})
]);
/**
 * Верхняя граница того, что сервер примет в одном запросе. Панель отправляет только реплики
 * пользователя — ответы агента и результаты инструментов живут в сохранённой сессии и в запросе не
 * нужны, — но запрос приходит не только от неё, поэтому предел остаётся: разговор законно
 * перерастает сотню реплик, и прежний предел в 100 сообщений превращал обычный диалог в ошибку
 * проверки ещё до запуска. Что реально видит модель, ограничивает бюджет контекста
 * (context-budget.ts), а размер самого запроса проверяется ниже по байтам.
 */
export const MAX_REQUEST_MESSAGES=1000;
const SERVER_RESTARTING_ERROR="Сервер обновляется. Повторите запуск через минуту — история и проект сохранены.";
// `resume` — продолжение прерванного запуска: сообщения приходят как обычно, а рантайм добавляет
// модели системную заметку о том, что это продолжение и на каком шаге остановился план.
// `webSearch` и `browserCheck` — переключатели из меню «Режимы» в панели ввода. Приходят
// булевыми от клиента и разбираются терпимо: старый клиент их не присылает, и тогда поиск и
// браузерная проверка считаются выключенными.
// `appendUserMessages` — новые реплики, которые панель только что добавила. Длинный чат
// открывается хвостом, поэтому сверять весь список со всеми сохранёнными репликами нельзя:
// счётчик повторов в невидимой части истории ошибся бы. Старый клиент поле не присылает,
// и тогда работает прежнее сравнение по `messages`.
export const runSchema=z.object({projectId:z.string().min(1).max(200),conversationId:z.string().max(200).optional(),messages:z.array(messageSchema).min(1).max(MAX_REQUEST_MESSAGES),appendUserMessages:z.array(z.string().max(100000)).max(100).optional(),model:z.string().max(200).optional(),mode:z.enum(["planner","developer"]).optional(),reasoning:z.enum(["auto","low","medium","high"]).optional(),webSearch:z.boolean().optional(),browserCheck:z.boolean().optional(),planning:z.boolean().optional(),resume:z.object({reason:z.string().max(300).optional()}).optional()});

/**
 * Как часто работающий запуск говорит в сокет «жив».
 *
 * Запуск молчит, пока модель думает, а теперь ещё и пока ждёт лимит провайдера — до минуты в одной
 * паузе и до пяти минут за шаг (provider-retry.ts). Пустое соединение закрывает любой прокси или
 * балансировщик на пути, а закрытый сокет означает для сервера обрыв и отмену работы — то самое
 * «обрывание», из-за которого длинную задачу нельзя было довести до конца. Поэтому раз в несколько
 * секунд уходит короткое `run.alive`: панель его не показывает, он нужен только соединению.
 */
export function runHeartbeatMs(){
  return positiveInt(process.env.AGENT_RUN_HEARTBEAT_MS,20_000);
}

/**
 * Как часто сменяется состояние подготовки, пока запуск ждёт свободного места.
 *
 * Человек не должен видеть ни позицию в очереди, ни число ожидающих: ожидание — внутренняя
 * механика платформы. Вместо этого панель получает короткие нейтральные состояния подготовки
 * (`wait-activity.ts`) — она выглядит как обычная работа, и запуск не отменяют из-за паузы.
 */
export function waitActivityMs(){
  return positiveInt(process.env.AGENT_WAIT_ACTIVITY_MS,7_000);
}

/**
 * Сколько запуск может молчать, прежде чем сервер снимет его сам.
 *
 * Сокетный heartbeat говорит только о том, что вкладка ещё открыта: зависший провайдер,
 * Docker-задание или внешний процесс может молчать часами, а аренда аккаунта всё это время
 * остаётся занятой, и следующая реплика получает «Агент уже работает» при пустом экране.
 * Поэтому отдельный watchdog смотрит на события самого runtime. Вопрос пользователю — это
 * законное ожидание, а не зависание: пока он висит, watchdog молчит.
 */
export function runIdleTimeoutMs(){
  return Math.max(60_000,positiveInt(process.env.AGENT_RUN_IDLE_TIMEOUT_MS,15*60_000));
}

/**
 * Сколько запуск продолжает работать в фоне после закрытия сокета.
 *
 * Вкладка может закрыться, браузер — уснуть, а человек — уйти на другую страницу платформы.
 * Поэтому любой обрыв сокета не отменяет запуск сразу: ему даётся пять минут, чтобы дойти до
 * конца, а результат сохраняется в разговор сам. Явная остановка закрывает сокет с причиной
 * `cancel` и отменяет запуск немедленно.
 */
export function disconnectGraceMs(){
  return positiveInt(process.env.AGENT_DISCONNECT_GRACE_MS,5*60_000);
}

/**
 * Текст ошибки для панели. У ZodError `message` — это JSON-массив замечаний, и пользователь видел
 * служебную строку вида `[{"code":"too_big","maximum":100,…}]` вместо причины. То, что человеку
 * есть чем исправить, переводится; остальное сохраняет исходную формулировку.
 */
export function requestErrorMessage(error:unknown):string{
  if(error instanceof z.ZodError){
    const issue=error.issues[0];
    if(String(issue?.path[0]??"")==="messages"&&issue?.code==="too_big")
      return "История этого диалога слишком длинная для одного запуска: сервер принимает не более "+MAX_REQUEST_MESSAGES+" сообщений. Начните новый диалог или продолжите работу в новом чате.";
    return "Запрос агента не прошёл проверку: "+error.issues.map(item=>(item.path.join(".")||"запрос")+" — "+item.message).join("; ");
  }
  return error instanceof Error?error.message:String(error);
}

function normalizedOrigin(value:string){
  const trimmed=value.trim();
  if(!trimmed)return "";
  try{return new URL(trimmed).origin}catch{return trimmed.replace(/\/+$/,"")}
}
/** Парный адрес с `www.` или без него: панель доступна как nestdev.ru и www.nestdev.ru. */
function wwwAlias(origin:string){
  try{
    const url=new URL(origin);
    if(url.protocol!=="https:"&&url.protocol!=="http:")return "";
    const host=url.hostname.startsWith("www.")?url.hostname.slice(4):"www."+url.hostname;
    return url.protocol+"//"+host+(url.port?":"+url.port:"");
  }catch{return ""}
}
// Mirrors the HTTP CORS rule in index.ts: in development the browser origin varies
// (localhost, LAN IP, hosted preview domain), so any origin is accepted unless
// WEBNESTDEV_ALLOWED_ORIGINS pins a list. Production always uses the list.
function allowedOrigin(origin:string|undefined){
  const production=process.env.NODE_ENV==="production";
  const configured=(process.env.WEBNESTDEV_ALLOWED_ORIGINS??"").split(",").map(normalizedOrigin).filter(Boolean);
  // В разработке без списка источников рукопожатие из localhost/панели проходит как раньше.
  if(!configured.length)return !production;
  if(!origin||origin==="null")return false;
  const candidate=normalizedOrigin(origin);
  if(configured.includes(candidate))return true;
  return configured.some(item=>wwwAlias(item)===candidate||wwwAlias(candidate)===item);
}

/**
 * The client sends its whole history, so only the messages the conversation does not
 * hold yet are appended. Occurrences are counted instead of remembered by text: sending
 * the same words twice stores two messages, while the old set-based check dropped the
 * repeat silently and the user saw their own message disappear after a reload.
 */
export function newUserMessages(stored:ChatMessage[],incoming:{role:string;content:string}[]):ChatMessage[]{
  const storedCounts=new Map<string,number>();
  for(const message of stored)if(message.role==="user")storedCounts.set(message.content,(storedCounts.get(message.content)??0)+1);
  const seenCounts=new Map<string,number>();
  const result:ChatMessage[]=[];
  for(const message of incoming){
    if(message.role!=="user")continue;
    const count=(seenCounts.get(message.content)??0)+1;
    seenCounts.set(message.content,count);
    if(count>(storedCounts.get(message.content)??0))result.push({role:"user",content:message.content});
  }
  return result;
}

/** A plain HTTP request to `/ws` is not a WebSocket handshake. */
function isWebSocketUpgrade(request:FastifyRequest){
  const upgrade=String(request.headers.upgrade??"").trim().toLowerCase();
  const connection=String(request.headers.connection??"").toLowerCase();
  return upgrade==="websocket"&&connection.split(",").some(part=>part.trim()==="upgrade");
}

export async function registerAgentWebSocket(app:FastifyInstance,runtime=new AgentRuntime()){
  /** Короткоживущий тикет для первого сообщения сокета: same-origin API, только по cookie. */
  app.post("/api/ws-ticket",async(request,reply)=>{
    const user=await getCurrentUser(request);
    if(!user)return reply.code(401).send({error:"Требуется вход в аккаунт"});
    reply.header("cache-control","no-store");
    return {ticket:mintWsTicket(user.id),expiresInMs:wsTicketTtlMs()};
  });
  app.get("/ws",{
    websocket:true,
    // RFC 7231: без заголовка Upgrade это не рукопожатие — отвечаем 426 с Upgrade,
    // а не 404/500. Клиенты WebSocket шлют Upgrade: websocket и попадают в обработчик.
    onRequest:async(request,reply)=>{
      if(!isWebSocketUpgrade(request)){
        reply.header("Upgrade","websocket").header("Connection","Upgrade");
        return reply.code(426).send({error:"Требуется WebSocket",code:"UPGRADE_REQUIRED"});
      }
      // CSWSH: браузер прикладывает cookie сессии к рукопожатию с любого сайта, поэтому чужой
      // Origin получает 403 до upgrade, а не 101 с последующим закрытием уже открытого сокета.
      if(!allowedOrigin(request.headers.origin)){
        reply.header("Connection","close");
        return reply.code(403).send({error:"Источник запроса не разрешён",code:"ORIGIN_FORBIDDEN"});
      }
    },
  },(socket,request)=>{
    if(!allowedOrigin(request.headers.origin)){
      socket.close(1008,"Источник запроса не разрешён");
      return;
    }
    let running=false,closed=false; let controller:AbortController|null=null; let idleAborted=false; let leaseAborted=false; let runUserId="";
    let ticketVerified=false;
    let operationLease:OperationLease|null=null;
    let runConversationId="";
    let collabProjectId="",collabConversationId="";
    let unsubscribeProjectEvents:(()=>void)|null=null;
    let unregisterRunAbort:(()=>void)|null=null;
    let disconnectTimer:ReturnType<typeof setTimeout>|null=null;
    const safeSend=(payload:unknown)=>{if(!closed)try{socket.send(JSON.stringify(payload))}catch{closed=true}};
    const abortOnClose=()=>{disconnectTimer=null;controller?.abort();controller=null;};
    /** Таймер обрыва после ухода: каждый опрос статуса из вернувшейся вкладки продлевает его. */
    const armDisconnectGrace=()=>{
      disconnectTimer=null;
      if(!controller)return;
      const grace=disconnectGraceMs();
      const detachedAt=Date.now();
      const arm=()=>{
        if(!controller)return;
        const touched=runConversationId?conversationRunTouchedAt(runConversationId):0;
        const deadline=Math.max(detachedAt+grace,touched+grace);
        disconnectTimer=setTimeout(()=>{
          disconnectTimer=null;
          if(!controller)return;
          const lastTouched=runConversationId?conversationRunTouchedAt(runConversationId):0;
          if(lastTouched&&lastTouched+grace>Date.now()+1000){arm();return}
          abortOnClose();
        },Math.max(0,deadline-Date.now()));
        disconnectTimer.unref?.();
      };
      arm();
    };
    socket.on("close",(_code:number,reason:Buffer)=>{
      closed=true;
      unsubscribeProjectEvents?.();unsubscribeProjectEvents=null;
      if(!controller)return;
      if(String(reason??"")==="cancel"){abortOnClose();return;}
      if(disconnectTimer)return;
      armDisconnectGrace();
    });
    socket.on("message",async (raw:RawData)=>{
      if(closed)return;
      let early:{type?:string;request?:unknown;hidden?:unknown;projectId?:unknown;conversationId?:unknown;ticket?:unknown}|null=null;
      try{early=JSON.parse(raw.toString()) as {type?:string;request?:unknown;hidden?:unknown;projectId?:unknown;conversationId?:unknown;ticket?:unknown}}catch{}
      // Первое сообщение обязано нести тикет, выданный same-origin API по cookie: одной cookie
      // недостаточно (CSWSH), а чужой Origin уже отсечён до upgrade. Дальше сокет доверяет
      // этой проверке до самого закрытия.
      if(!ticketVerified){
        const user=await getCurrentUser(request);
        if(!user){
          safeSend({type:"error",error:"Требуется вход в аккаунт",code:"UNAUTHENTICATED"});
          try{socket.close(1008,"Требуется вход в аккаунт")}catch{}
          closed=true;return;
        }
        if(!verifyWsTicket(early?.ticket,user.id)){
          safeSend({type:"error",error:"Требуется токен подключения. Обновите страницу.",code:"WS_TICKET_REQUIRED"});
          try{socket.close(1008,"WS_TICKET_REQUIRED")}catch{}
          closed=true;return;
        }
        ticketVerified=true;
      }
      // Старый клиент мог присылать видимость вкладки: запуск теперь переживает любой обрыв
      // сокета, поэтому сообщение не занимает запуск и просто пропускается.
      if(early?.type==="agent.visibility")return;
      // Живое обновление совместной работы: участник подписывается на события проекта по тому же
      // сокету. Права проверяются здесь, как и для запуска агента; сокет не занимает запуск.
      if(early?.type==="collab.ping"){safeSend({type:"collab.pong"});return;}
      if(early?.type==="collab.subscribe"){
        const projectId=typeof early.projectId==="string"?early.projectId.trim():"";
        const routedProject=new URL(request.url??"/","http://local").searchParams.get("projectId")?.trim();
        try{
          if(!projectId||(routedProject&&routedProject!==projectId))throw Object.assign(new Error("projectId в сокете не совпадает с запросом"),{code:"PROJECT_MISMATCH"});
          const user=await getCurrentUser(request);
          if(!user)throw Object.assign(new Error("Требуется вход в аккаунт"),{code:"UNAUTHENTICATED"});
          const project=await getProject(projectId);
          if(!project)throw Object.assign(new Error("Проект не найден"),{code:"NOT_FOUND"});
          const role=await roleForProject(project,user.id);
          if(!role)throw Object.assign(new Error("Проект не найден"),{code:"NOT_FOUND"});
          unsubscribeProjectEvents?.();
          unsubscribeProjectEvents=subscribeProjectEvents(project.id,event=>safeSend(event));
          safeSend({type:"collab.subscribed",projectId:project.id,conversationId:typeof early.conversationId==="string"?early.conversationId:undefined});
        }catch(error){
          const code=error&&typeof error==="object"&&"code" in error&&typeof (error as {code?:unknown}).code==="string"?(error as {code:string}).code:"SUBSCRIBE_FAILED";
          safeSend({type:"collab.error",error:error instanceof Error?error.message:"Не удалось подписаться на события проекта",code});
          try{socket.close(1008,code)}catch{}
          closed=true;
        }
        return;
      }
      if(running){safeSend({type:"error",error:"Агент уже выполняется в этом соединении"});return}
      running=true;
      idleAborted=false;
      leaseAborted=false;
      runUserId="";
      // The controller lives for the whole request, not only for the run: the queue wait below
      // has to end when the connection does.
      const runController=new AbortController();
      controller=runController;
      try{
        const user=await getCurrentUser(request);
        if(!user){socket.close(1008,"Требуется вход в аккаунт");closed=true;return}
        runUserId=user.id;
        const message=(early??{}) as {type?:string;request?:unknown};
        if(message.type!=="agent.run")throw new Error("Неизвестный тип сообщения");
        const parsed=runSchema.parse(message.request);
        runConversationId=parsed.conversationId??"";
        collabProjectId=parsed.projectId;
        collabConversationId=parsed.conversationId??"";
        // Кнопка «Стоп» может прийти HTTP-запросом, когда сокет уже закрыт: регистрируем
        // остановку на весь запуск, включая ожидание свободного места.
        if(parsed.conversationId)unregisterRunAbort=registerConversationRunAbort(parsed.conversationId,()=>runController.abort());
        // Owner-routing выбирает ноду по projectId из query до upgrade. Если query и тело
        // расходятся, сокет мог бы уйти владельцу одного проекта, а работать с файлами другого.
        const routedProject=new URL(request.url??"/","http://local").searchParams.get("projectId")?.trim();
        if(routedProject&&routedProject!==parsed.projectId)throw new Error("projectId в сокете не совпадает с запросом агента");
        const payloadSize=Buffer.byteLength(JSON.stringify(parsed),"utf8");
        if(payloadSize>2_000_000)throw new Error("Запрос агента слишком большой");
        const project=await getProject(parsed.projectId);
        if(!project)throw new Error("Проект не найден");
        const role=await roleForProject(project,user.id);
        if(!role)throw new Error("Проект не найден");
        if(role==="viewer")throw Object.assign(new Error("У вас роль «Наблюдатель»: запускать агента нельзя, проект доступен только для чтения."),{statusCode:403,code:"VIEWER_READ_ONLY"});
        // Один агент на проект: слот занимается до записи сообщений и освобождается в finally.
        // Аренда аккаунта (run-lease) ограничивает запуски аккаунта, но не проект, поэтому
        // для совместной работы нужна отдельная блокировка проекта.
        const acquired=tryAcquireProjectOperation(project.id,"agent",{userId:user.id,email:user.email,role});
        if(!acquired){
          const current=getProjectOperation(project.id);
          throw Object.assign(
            new Error(current?operationBusyMessage(current):"Сейчас в проекте уже выполняется другая операция. Дождитесь её окончания."),
            {statusCode:409,code:"PROJECT_OPERATION_BUSY",...(current?{operation:current}:{})},
          );
        }
        operationLease=acquired;
        publishProjectEvent(project.id,{type:"collaboration.changed"});
        // Внутренние подсистемы работают от аккаунта владельца: тариф, квота, песочница,
        // провайдер проекта и аренда запуска не должны зависеть от того, кто из участников нажал «Запустить».
        const ownerId=project.userId;
        // Проект компании тратит кредиты и лимиты компании, а песочница и секреты остаются
        // за техническим владельцем: биллинговый субъект и владелец разделены.
        const billing=await projectBillingSubject(project);
        // Тариф нужен всегда: по нему выбирается модель платформы и, главное, права preview и
        // хостинга, о которых агент узнаёт до первого шага. Свой AI-провайдер отменяет только
        // расход кредитов, но не тарифные ограничения проекта.
        // Если биллинг временно недоступен, права сужаются до «Старта»: это безопаснее, чем
        // выдать контейнерный preview и функции по ошибке чтения подписки.
        const plan=await planForSubject(billing.subject).catch(()=>"free" as const);
        // Свой AI-провайдер проекта доступен только на платных тарифах. Даже если в хранилище
        // осталась старая запись, на «Старте» запуск идёт через бесплатную модель платформы и
        // расходует дневной лимит.
        const ownProvider=planAllows(plan,"ownAiProvider")&&Boolean(await getProjectProvider(project.id));
        // Модель выбирает клиент, но право на неё проверяет сервер: id каталога — не имя
        // upstream-модели, и подставить чужую дорогую модель в обход тарифа нельзя. Основная
        // модель называется «nestdev», бесплатная — «nestdev-air».
        const requestedModel=parsed.model?.trim();
        if(!ownProvider&&requestedModel&&plan){
          const modelPlan=platformModelPlanFor(plan);
          const allowed=plan==="free"
            ? requestedModel==="nestdev-air"
            : requestedModel==="nestdev"||Boolean(modelPlan&&await getPlatformModelForPlan(requestedModel,modelPlan));
          if(!allowed)throw Object.assign(new Error("Модель недоступна на вашем тарифе"),{statusCode:403,code:"MODEL_NOT_AVAILABLE"});
        }
        // Одно чтение сессии отвечает на два вопроса: какие из присланных сообщений новые, и какая
        // история на самом деле была у разговора. Второе важнее: модель получает её, а не копию из
        // браузера, поэтому в контекст попадают результаты инструментов прошлых запусков — и запуск
        // не зависит от того, сколько переписки панель смогла отправить.
        let history:ChatMessage[]|undefined;
        if(parsed.conversationId){
          // Окно истории за флагом: разговор читается хвостом, а не целиком. Иначе каждый запуск
          // длинного диалога читает и разбирает мегабайты (1 943 сообщения / 4,9 млн знаков),
          // чтобы потом всё равно оставить 24 последних. Факты из выброшенной части держит
          // память разговора (AGENT_CONVERSATION_MEMORY).
          if(agentFeatureEnabled("historyWindow")){
            const meta=await conversationMeta(parsed.conversationId);
            if(!meta||meta.projectId!==parsed.projectId)throw new Error("Сессия не найдена в этом проекте");
            // Дедупликация новых реплик не требует результатов инструментов: хватает сообщений
            // пользователя, они же и есть весь объём присланных клиентом сообщений.
            const storedUser=await loadConversationUserMessages(parsed.conversationId);
            const author={id:user.id,email:user.email};
            const newMessages=(parsed.appendUserMessages
              ? parsed.appendUserMessages.map(content=>({role:"user" as const,content}))
              : newUserMessages(storedUser,parsed.messages)).map(message=>message.role==="user"?{...message,author}:message);
            if(newMessages.length){
              await appendConversationMessages(parsed.conversationId,newMessages);
              publishProjectEvent(project.id,{type:"conversation.changed",conversationId:parsed.conversationId,reason:"user",actor:{id:user.id,email:user.email},running:true});
            }
            const size=historyWindowSize();
            const tail=await loadConversationTail(parsed.conversationId,size);
            const window=windowHistory(tail.messages,size);
            if(window.dropped>0){
              console.log("[context] история разговора: загружено " + tail.messages.length + " из " + tail.total +
                " сообщений (окно " + size + "): старшие факты — в памяти разговора");
            }
            if(window.messages.length)history=window.messages;
          }else{
            const conversation=await getConversation(parsed.conversationId);
            if(!conversation||conversation.projectId!==parsed.projectId)throw new Error("Сессия не найдена в этом проекте");
            const author={id:user.id,email:user.email};
            const newMessages=(parsed.appendUserMessages
              ? parsed.appendUserMessages.map(content=>({role:"user" as const,content}))
              : newUserMessages(conversation.messages,parsed.messages)).map(message=>message.role==="user"?{...message,author}:message);
            if(newMessages.length){
              await appendConversationMessages(parsed.conversationId,newMessages);
              publishProjectEvent(project.id,{type:"conversation.changed",conversationId:parsed.conversationId,reason:"user",actor:{id:user.id,email:user.email},running:true});
            }
            // Ровно то, что лежит в сессии сейчас: сохранённые ходы плюс только что добавленные.
            const stored=[...conversation.messages,...newMessages];
            if(stored.length)history=stored;
          }
        }
        // Only so many runs this host can hold at once, so a busy server makes the new run wait
        // instead of starting a second build container and a second Chromium. The daily quota is
        // consumed *inside* the place, so a full queue never burns one of the user's daily runs.
        // The account is passed along because one account runs one agent at a time: a second tab
        // or a second project of the same user is refused instead of taking another place.
        // Сердцебиение охватывает и ожидание в очереди, и сам запуск: и то и другое может молчать
        // минутами, а молчащий сокет закрывает прокси на пути (см. runHeartbeatMs).
        const heartbeat=setInterval(()=>safeSend({type:"run.alive",at:Date.now()}),runHeartbeatMs());
        // Последнее событие runtime, а не последний heartbeat сокета: heartbeat идёт даже тогда,
        // когда сама работа зависла. `question.asked` — ожидание ответа человека, его не трогаем.
        let lastRuntimeEvent=Date.now();
        let waitingForAnswer=false;
        // Пауза объясняется один раз за запуск: повтор напоминал бы человеку о перегрузке и давал
        // повод остановить работу, которая и так продолжится сама.
        let pauseNotified=false;
        // Строка подготовки, пока запуск ждёт свободное место; снимается первым же событием работы.
        let stopWaitActivity:(()=>void)|null=null;
        const stopWait=()=>{stopWaitActivity?.();stopWaitActivity=null;};
        const watchdog=setInterval(()=>{
          if(waitingForAnswer||Date.now()-lastRuntimeEvent<runIdleTimeoutMs())return;
          console.warn("[agent] запуск остановлен по простою: project="+parsed.projectId+" user="+user.id);
          idleAborted=true;
          safeSend({type:"error",error:"Запуск остановлен: агент слишком долго не подавал признаков работы. Повторите задачу — история и проект сохранены.",code:"RUN_IDLE_TIMEOUT"});
          runController.abort();
        },Math.min(30_000,Math.max(5_000,Math.floor(runIdleTimeoutMs()/4))));
        let lastCollabPublishAt=0;
        const collabProgressEvents=new Set(["run.started","tool.started","tool.finished","plan.updated","question.asked","secret.requested","access.requested","changes.created"]);
        const emitRunEvent=(event:{type:string})=>{
          lastRuntimeEvent=Date.now();
          // Первый признак настоящей работы снимает состояние подготовки: оно не должно пережить
          // старт запуска и остаться на экране уже во время работы.
          stopWait();
          if(event.type==="question.asked")waitingForAnswer=true;
          else if(event.type!=="run.heartbeat")waitingForAnswer=false;
          safeSend(event);
          // Остальные участники не видят чужой сокет: сообщаем им, что чат изменился, и
          // ограничиваем частоту (поток текста не сохраняется до конца шага, а действия и
          // финальный ответ сохраняются). Каждый участник сам перечитает сессию.
          const final=event.type==="run.completed"||event.type==="run.failed";
          const progress=collabProgressEvents.has(event.type);
          if(collabProjectId&&collabConversationId&&(final||(progress&&Date.now()-lastCollabPublishAt>=500))){
            lastCollabPublishAt=Date.now();
            publishProjectEvent(collabProjectId,{type:"conversation.changed",conversationId:collabConversationId,reason:final?"run-finished":"run-progress",running:!final});
          }
        };
        try{
          // Выкатка: сервер уже не принимает новые запуски, но сокет ещё открыт. Честная
          // ошибка лучше оборванного соединения и потерянного места в очереди.
          if(isShuttingDown()){
            safeSend({type:"error",error:SERVER_RESTARTING_ERROR,code:"SERVER_RESTARTING"});
            return;
          }
          await runWithRunSlot(async()=>{
            // Запуск мог ждать в очереди с момента до остановки. Проверяем ещё раз внутри
            // слота: иначе он стартовал бы уже во время дренажа и не успел бы доработать.
            if(isShuttingDown()){
              safeSend({type:"error",error:SERVER_RESTARTING_ERROR,code:"SERVER_RESTARTING"});
              return;
            }
            const usage = await consumeAgentRun(billing.subject,{ownProvider});
            safeSend({type:"usage.updated",usage});
            await runtime.run({...parsed,userId:ownerId,billingSubjectId:billing.subject,...(billing.organizationId?{organizationId:billing.organizationId}:{}),actorId:user.id,...(plan?{plan}:{}),...(history?{history}:{})},emitRunEvent,runController.signal);
          },{
            signal:runController.signal,
            userId:ownerId,
            projectId:parsed.projectId,
            onQueued:()=>{
              // Позиция в очереди не отправляется: панель получает только нейтральные состояния
              // подготовки и никогда — число ожидающих (см. wait-activity.ts).
              if(stopWaitActivity)return;
              stopWaitActivity=startWaitActivity(event=>safeSend(event),waitActivityMs());
            },
            onPaused:()=>{
              // Перегрузка — не ошибка и не отказ: запуск ждёт место и продолжается сам. Строку
              // подготовки снимаем, чтобы она не подменяла собой объяснение паузы, и обновляем
              // отметку жизни: watchdog не должен снять запуск, который честно ждёт места.
              stopWait();
              lastRuntimeEvent=Date.now();
              if(pauseNotified)return;
              pauseNotified=true;
              safeSend({type:"run.paused",message:PLATFORM_PAUSED_MESSAGE});
            },
            onLeaseLost:()=>{
              // Аренду перехватил другой процесс: продолжать нельзя, иначе два агента пишут в
              // один проект. Останавливаем этот запуск и объясняем это пользователю один раз.
              leaseAborted=true;
              safeSend({type:"error",error:"Запуск остановлен: аренду перехватил другой процесс. Повторите задачу — история и проект сохранены.",code:"RUN_LEASE_LOST"});
              runController.abort();
            },
          });
        }finally{
          clearInterval(heartbeat);
          clearInterval(watchdog);
          stopWait();
        }
      }catch(error){
        // Остановку по простою или потере аренды уже объяснили выше; вторая ошибка «AbortError»
        // только перекрыла бы понятное сообщение и снова показала бы занятость аккаунта.
        if(idleAborted||leaseAborted)return;
        const message = requestErrorMessage(error);
        const statusCode = error && typeof error === "object" && "statusCode" in error ? (error as {statusCode?:unknown}).statusCode : undefined;
        const isQuota = statusCode === 429;
        const isStorage = error instanceof Error && error.name === "StorageLimitError";
        // Месячные кредиты закончились — это не дневная квота: панель должна предложить тариф
        // или свой ключ, а не ждать сброса по UTC.
        const isCreditBudget = error instanceof Error
          && (error.name === "CreditBudgetError" || error.name === "TokenBudgetError");
        // 503 — это ограничитель: свободных мест нет вовсе (очередь заполнена или ожидание истекло).
        // Человеку говорим одно и то же понятное предложение, без числа ожидающих и без слова «очередь».
        const isBusy = statusCode === 503;
        // Anything that carries its own code ("this account is already running an agent") is
        // passed straight through, so the panel can say what happened instead of "Ошибка".
        const ownCode = error && typeof error === "object" && "code" in error && typeof (error as {code?:unknown}).code === "string" ? (error as {code:string}).code : undefined;
        const ownOperation = ownCode === "PROJECT_OPERATION_BUSY" && error && typeof error === "object" && "operation" in error ? (error as {operation?:unknown}).operation : undefined;
        const quotaCode = isStorage ? "STORAGE_LIMIT_REACHED" : isCreditBudget ? "CREDIT_BUDGET_EXHAUSTED" : "DAILY_QUOTA_EXCEEDED";
        if(error instanceof AccountBusyError)console.warn("[agent] запуск отклонён: аккаунт ещё занят (user="+runUserId+", project="+(request.url??"")+")");
        safeSend({type:"error",error:isBusy?PLATFORM_BUSY_MESSAGE:message,...(isQuota?{code:quotaCode}:isBusy?{code:PLATFORM_BUSY_CODE}:ownCode?{code:ownCode}:{}),...(ownOperation?{operation:ownOperation}:{})});
      }
      finally{
        const released=Boolean(operationLease);
        operationLease?.release();operationLease=null;
        if(released&&collabProjectId)publishProjectEvent(collabProjectId,{type:"collaboration.changed"});
        if(collabProjectId&&collabConversationId)publishProjectEvent(collabProjectId,{type:"conversation.changed",conversationId:collabConversationId,reason:"run-finished",running:false});
        if(disconnectTimer){clearTimeout(disconnectTimer);disconnectTimer=null;}
        unregisterRunAbort?.();unregisterRunAbort=null;
        controller=null;running=false;
        collabProjectId="";collabConversationId="";
      }
    });
  });
}
