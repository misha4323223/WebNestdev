import { Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,type DragEvent as ReactDragEvent } from "react";
import { AlertTriangle,ArrowDownToLine,Eye,EyeOff,ExternalLink,FileText,KeyRound,ListPlus,Paperclip,Play,RotateCcw,Send,ShieldCheck,Sparkles,Square,X } from "lucide-react";
import { createAgentSocket, fetchWsTicket } from "../../lib/agent-socket";
import { apiJson } from "../../lib/api";
import { addProjectTasks,answerProjectQuestion,cancelProjectSecret,getConversation,getConversationStatus,getProjectChanges,listPendingProjectSecrets,projectAssetUrl,rollbackProjectChanges,saveConversationPlan,skipProjectQuestion,stopConversationRun,submitProjectSecret,uploadProjectFile,type Conversation,type PendingProjectSecret,type ProjectChanges } from "../../lib/project-api";
import { deleteUploadedMedia,uploadProjectMedia } from "../../lib/media-api";
import { cancelProjectAccess,submitProjectAccess } from "../../lib/deployment-api";
import { PlanPanel,actionStatusOf,actionTarget,contentBefore,deriveActions,readPlan,writePlan,type PanelId,type PanelState } from "./agent-activity";
import { AgentActionGroup } from "./AgentFeed";
import { RunArchiveBody, RunWorkedToggle } from "./RunArchiveBody";
import { buildAgentFeed,lastSettledMessageIndex } from "./agent-feed";
import { useRunArchive } from "./use-run-archive";
import { isAgentInternalTool } from "../../lib/agent-internal-tools";
import { chatUiByMessage } from "../../lib/ui-history";
import { flattenLiveUi, removeLiveUiCall, upsertLiveUiCall, type LiveUiCall } from "../../lib/ui-live";
import { parseUiBlocks } from "../../lib/ui-blocks";
import { handOverUiBlocks } from "../../lib/ui-handover";
import { UiBlocks } from "./ui/UiBlocks";
import { MessageRow,type MessageRowHandlers } from "./MessageRow";
import { appendDelta,DELTA_FLUSH_MS,type PendingDelta } from "./delta-buffer";
import { composerKeyAction,isCoarsePointer } from "./composer-keys";
import { checkpointCardsByMessage,type CheckpointNotice } from "./checkpoint-cards";
import type { AgentAction,AgentMode,ChatMessage,PlatformModelOption,PlanItem,PlanState,ReasoningBlock,ReasoningMode,ReasoningSupport } from "../../lib/types";
import type { ProjectOperation } from "../../lib/collaboration-api";
import { QuestionSheet,type AgentQuestion } from "./QuestionSheet";
import { PlanningRoom } from "./PlanningRoom";
import { AgentModeControl } from "./AgentModeControl";
import { ModelPicker } from "./ModelPicker";
import { ComposerNotice,useComposerNotice } from "./ComposerNotice";
import { ChatBookmarks } from "./ChatBookmarks";
import { SupportButton } from "../support/SupportDialog";
import { takeAgentStart } from "../../lib/agent-start";
import { AGENT_COMPOSE_EVENT,AGENT_DRAFT_EVENT } from "../../lib/agent-compose";
import { claimCanvasTask,listPendingCanvasTasks } from "../../lib/canvas-api";
import { canvasTaskComment } from "../../lib/canvas-prompt";
import { looksLikeProjectUpload,PROJECT_ANALYSIS_TAIL,publicUserMessage,transcriptMessages } from "../../lib/agent-kickoff";
import { copyText } from "../../lib/clipboard";
import { parseTaskList } from "../../lib/task-parse";
import { useI18n } from "../../lib/i18n/use-i18n";
import { t as tr, tp as trp } from "../../lib/i18n/translate";

const modeKey="webnestdev.agentMode";
/** Сколько последних сообщений чат читает сразу; более ранние — по кнопке. */
const HISTORY_PAGE_SIZE=200;
const reasoningKey="webnestdev.reasoning";
/**
 * Окно планирования принадлежит чату: пока флаг стоит, первый запуск нового проекта показывает
 * вопросы и резюме вместо обычной переписки. Флаг снимается переходом в разработку или
 * «Пропустить», поэтому возврат в уже начатый проект открывает обычный чат.
 */
function planningKey(conversationId:string){return "webnestdev.planning."+conversationId}
function readPlanning(conversationId:string):{active:boolean;title:string}{
  if(!conversationId)return {active:false,title:""};
  try{
    const raw=localStorage.getItem(planningKey(conversationId));
    if(!raw)return {active:false,title:""};
    const parsed=JSON.parse(raw) as {title?:unknown};
    return {active:true,title:typeof parsed.title==="string"?parsed.title:""};
  }catch{return {active:false,title:""}}
}
function rememberPlanning(conversationId:string,title:string){
  try{localStorage.setItem(planningKey(conversationId),JSON.stringify({title}))}catch{}
}
function forgetPlanning(conversationId:string){
  try{localStorage.removeItem(planningKey(conversationId))}catch{}
}
const panelsKey="webnestdev.runPanels";
/**
 * Поиск в интернете — переключатель в меню «Режимы», рядом с глубиной размышления, по умолчанию
 * выключен. Это разрешение выйти в сеть на этот запуск, а не режим работы, поэтому сервер проверяет
 * тот же флаг: выключенный переключатель означает именно «в интернет не ходить».
 */
const webSearchKey="webnestdev.webSearch";
/**
 * Браузерная проверка — отдельный режим запуска рядом с поиском и глубиной размышления. По
 * умолчанию выключена: Chromium добавляет шаги и результаты в контекст, а значит расходует больше
 * токенов. Сервер проверяет тот же флаг и без него не запускает браузерные инструменты.
 */
const browserCheckKey="webnestdev.browserCheck";
/**
 * The three run windows collapse and remember their state. They live in their own
 * region above the messages, each with its own scroll, so a long list of actions no
 * longer pushes the conversation down while the agent works.
 */
function readPanelState():PanelState{
  try{
    const raw=localStorage.getItem(panelsKey);
    if(raw){
      const parsed=JSON.parse(raw) as Partial<PanelState>;
      return {plan:parsed.plan!==false,actions:parsed.actions!==false};
    }
  }catch{}
  return {plan:true,actions:true};
}

/**
 * Что панель отправляет на каждый запуск: реплики пользователя, и только они.
 *
 * Историю модели владеет сервер: он читает сохранённую сессию и передаёт её в рантайм, поэтому
 * ответы агента и результаты инструментов в запросе не нужны — они там полнее, чем здесь (панель
 * видит только то, что успела получить потоком). Клиентский список нужен для одного: сервер
 * сравнивает его с сессией и дописывает то, чего в ней ещё нет (маршрут agent-ws). Отправка всей
 * переписки означала бы, что длинный диалог уезжает по сети целиком на каждый шаг, а его длина
 * ограничивает запрос ещё до того, как запуск начнётся.
 */
function toUserTurns(messages:ChatMessage[]){
  return messages
    .filter(message=>message.role==="user")
    .map(message=>({role:"user" as const,content:message.content}));
}
/**
 * Черновик поля ввода принадлежит чату: он лежит под ключом разговора, поэтому перезагрузка
 * страницы возвращает написанный текст, а переключение чата — свой текст для каждого чата,
 * а не текст предыдущего.
 */
const draftKey=(conversationId:string)=>"webnestdev.draft."+conversationId;
function readDraft(conversationId:string){
  if(!conversationId)return "";
  try{return localStorage.getItem(draftKey(conversationId))??""}catch{return ""}
}
function writeDraft(conversationId:string,value:string){
  if(!conversationId)return;
  try{
    if(value)localStorage.setItem(draftKey(conversationId),value);
    else localStorage.removeItem(draftKey(conversationId));
  }catch{}
}

/** The mode is a user choice, so it survives reloads and is sent with every run. */
function readStoredMode():AgentMode{
  try{return localStorage.getItem(modeKey)==="planner"?"planner":"developer"}catch{return "developer"}
}

function platformModelKey(projectId:string){return "webnestdev.platformModel."+projectId}
function readStoredPlatformModel(projectId:string){
  try{return localStorage.getItem(platformModelKey(projectId))??undefined}catch{return undefined}
}
function writeStoredPlatformModel(projectId:string,id:string){
  try{localStorage.setItem(platformModelKey(projectId),id)}catch{}
}

function readStoredReasoning():ReasoningMode{
  try{
    const value=localStorage.getItem(reasoningKey);
    return value==="auto"||value==="low"||value==="medium"||value==="high"?value:"auto";
  }catch{return "auto"}
}

/** По умолчанию поиск выключен: в сеть агент идёт только когда человек сам включил кнопку. */
function readStoredWebSearch(){
  try{return localStorage.getItem(webSearchKey)==="on"}catch{return false}
}

/** Браузерная проверка тоже выключена по умолчанию: это дополнительный расход на запуск. */
function readStoredBrowserCheck(){
  try{return localStorage.getItem(browserCheckKey)==="on"}catch{return false}
}

/**
 * Запрос ключа, пришедший событием запуска. Значение здесь не хранится — его вводит пользователь
 * в модальном окне, и оно уходит на сервер отдельным запросом.
 */
type SecretPrompt={requestId:string;variable:string;purpose:string;file:string;/** Окно вернулось после перезагрузки: запуск уже остановлен, но ключ ещё можно сохранить. */recovered?:boolean};
/**
 * Доступ к провайдеру — не один ключ, а набор полей кабинета. Значения живут только в этом
 * состоянии до отправки; в переписку и события запуска они не попадают.
 */
type AccessPrompt={
  requestId:string;
  kind:"cloud"|"domain"|"service"|"database"|"yandex";
  provider:string;
  name:string;
  purpose:string;
  fields:Array<{key:string;label:string;placeholder:string;secret?:boolean;multiline?:boolean;optional?:boolean}>;
  steps:string[];
  keyUrl?:string;
  docsUrl?:string;
  verificationNote:string;
  writes:boolean;
  defaultAllowWrites:boolean;
};
type Attachment={id:string;name:string;path:string;bytes:number;image:boolean;remote?:boolean};
type QueuedMessage={id:string;text:string;attachments:Attachment[]};
/**
 * Сколько раз панель переподключается к серверу сама, прежде чем отдать решение пользователю.
 * Две попытки закрывают короткий обрыв сети или перезапуск сервера; дальше нужен явный «Продолжить»,
 * иначе долгий сбой превратился бы в бесконечный цикл попыток.
 */
const MAX_AUTO_RESUME=2;
/**
 * Сколько раз панель сама сокращает переполненную историю и продолжает запуск. Две попытки
 * закрывают обычный длинный диалог; после них человек получает понятную строку и кнопку
 * «Продолжить», а не техническую ошибку провайдера.
 */
const MAX_CONTEXT_COMPACTIONS=2;
/** Сколько запуск живёт на сервере без сокета вкладки (как в отсрочке сервера). */
const DETACHED_GRACE_MS=5*60_000;
/** Запас к отсрочке сервера: дождаться его остановки, прежде чем показать «Продолжить». */
const DETACHED_GRACE_MARGIN_MS=15_000;
/** Как часто перечитывать разговор, пока запуск идёт в фоне без сокета. */
const DETACHED_POLL_MS=2_500;
/** Предел ожидания, если сервер всё ещё отвечает, что запуск активен. */
const DETACHED_MAX_WAIT_MS=20*60_000;
/**
 * События, после которых ожидание лимита провайдера закончилось: за любым из них идёт настоящая
 * работа или конец запуска, поэтому строка «жду N с и продолжаю» должна уйти.
 */
const RETRY_NOTICE_CLEAR_EVENTS=new Set(["message.delta","reasoning.delta","tool.started","tool.finished","plan.updated","run.completed","run.failed","error"]);

/** The provider state the composer reads to show the model a run will use. */
type ProviderStatus={configured:boolean;provider:string;model:string;platformDefault?:{available:boolean;freeModel?:boolean;displayName?:string;id?:string;description?:string}|null;platformModels?:PlatformModelOption[];selectedModelId?:string|null;reasoning?:ReasoningSupport|null};
type ModelInfo={model:string;provider:string;source:"project"|"platform"|"none"|"unknown";freeModel?:boolean;id?:string;displayName?:string;description?:string};

/**
 * Всё, что больше 300 КБ, уходит в публичный бакет, а не в uploads/ проекта. Порог считается
 * и по исходному файлу: фото на 1 МБ может сжаться до 200 КБ, но это всё равно медиа, а не
 * локальная копия, которая потом попадёт в релиз и на диск ВМ.
 */
const MEDIA_UPLOAD_BYTES=300*1024;

/**
 * Длинная вставка не помещается в промпт: сервер режет сообщение пользователя на 12 000 знаках
 * (`USER_MESSAGE_CHARS` в `server/src/agent/context-budget.ts`). Поэтому такой текст уходит в бакет
 * файлом, как большая картинка, и его можно удалить во вкладке «Вложения».
 */
const PASTE_FILE_CHARS=12000;
/** Начало вставки остаётся в самом сообщении: по нему видно, о чём задача. */
const PASTE_KEEP_CHARS=1500;

function nextId(){return Math.random().toString(36).slice(2)+Date.now().toString(36)}

function formatBytes(bytes:number){
  if(bytes<1024)return bytes+tr("agent.bytes.b");
  if(bytes<1024*1024)return Math.round(bytes/1024)+tr("agent.bytes.kb");
  if(bytes<1024*1024*1024)return (bytes/1024/1024).toFixed(1)+tr("agent.bytes.mb");
  return (bytes/1024/1024/1024).toFixed(2)+tr("agent.bytes.gb");
}

function readAsBase64(file:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error(tr("agent.notice.readFailed")));
    reader.onload=()=>{
      const value=String(reader.result??"");
      resolve(value.slice(value.indexOf(",")+1));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Длинная сторона, до которой уменьшается фото перед загрузкой. 1800 px хватает и на весь экран
 * ретины, и на карточку галереи, а вес снимка с телефона падает с 5 МБ до 300–600 КБ — иначе
 * пачка реальных работ упиралась в лимит запроса и до проекта не доезжала.
 */
const IMAGE_MAX_EDGE=1800;
const IMAGE_QUALITY=0.82;
/** Мелкие картинки не трогаются: перекодирование только испортило бы их. */
const IMAGE_COMPRESS_ABOVE=600_000;

function webpName(name:string){
  const dot=name.lastIndexOf(".");
  return (dot>0?name.slice(0,dot):name)+".webp";
}

/**
 * Фото с телефона перед отправкой уменьшается и перекодируется в WebP (прозрачность сохраняется).
 * Оригинал уходит без изменений, если он уже лёгкий, это SVG/GIF/HEIC (их canvas не читает) или
 * браузер не смог его разобрать: загрузка не должна ломаться из-за сжатия.
 */
async function shrinkImage(file:File):Promise<{blob:Blob;name:string;compressed:boolean}>{
  const plain={blob:file as Blob,name:file.name,compressed:false};
  if(!/^image\/(jpeg|png|webp)$/.test(file.type))return plain;
  if(file.size<=IMAGE_COMPRESS_ABOVE)return plain;
  let bitmap:ImageBitmap|null=null;
  try{
    bitmap=await createImageBitmap(file);
    const scale=Math.min(1,IMAGE_MAX_EDGE/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext("2d");
    if(!context)return plain;
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/webp",IMAGE_QUALITY));
    if(!blob||blob.size>=file.size)return plain;
    return {blob,name:webpName(file.name),compressed:true};
  }catch{
    return plain;
  }finally{
    bitmap?.close();
  }
}

/** Вложения передаются агенту с явным различием: ссылка на бакет или локальный файл проекта. */
function withAttachments(text:string,attachments:Attachment[]){
  if(!attachments.length)return text;
  const remote=attachments.filter(item=>item.remote);
  const list=attachments.map(item=>"- "+item.path+(item.remote
    ? item.image?" (изображение по публичной ссылке)":" (файл по публичной ссылке)"
    : item.image?" (изображение в проекте)":" (файл в проекте)")).join("\n");
  let prompt=text+"\n\nЭти файлы уже доступны:\n"+list;
  if(remote.length)prompt+="\n\nВложения с публичной ссылкой — это файлы чата, а не автоматически файлы проекта. Не вставляй их URL в код без явной просьбы. Если изображение нужно в интерфейсе, скачай его в проект через net.download (например, в public/ или src/assets/) и используй локальный путь, чтобы файл попал в сборку и в публикацию проекта. Публичную ссылку оставляй только если пользователь явно хочет внешний URL или файл слишком большой для сборки.";
  if(attachments.some(item=>item.remote&&!item.image))prompt+="\n\nТекстовый файл по публичной ссылке читай через net.request (GET): это текст в нашем хранилище, он отдаётся целиком (maxChars до 200000). Не скачивай его в проект и не вставляй ссылку в код без просьбы. Если net.request не смог открыть ссылку, сохрани файл через net.download и прочитай его через fs.read.";
  if(remote.length<attachments.length)prompt+="\nДля файлов с локальным путём используй путь в проекте.";
  return prompt;
}

/** Вложения из сохранённой реплики пользователя: нужны, чтобы отправить её ещё раз или поправить. */
function attachmentsOfUserMessage(content:string):Attachment[]{
  return publicUserMessage(content).attachments.map(item=>({
    id:nextId(),
    name:item.path.split(/[\\/]/).filter(Boolean).pop()||item.path,
    path:item.path,
    bytes:0,
    image:item.image,
    remote:item.remote,
  }));
}

/**
 * Запуск, оборвавшийся вместо завершения — перезагрузка вкладки, перезапуск сервера, потеря сети —
 * остаётся в истории ходом без финального ответа: последнее сообщение либо результат инструмента, либо
 * ответ модели с вызовами, на которые результата уже нет. По этому признаку панель после перезагрузки
 * понимает, что работа не закончена, и предлагает продолжить с того же места.
 */
function interruptedRun(messages:ChatMessage[]):{reason:string;label:string}|null{
  const last=messages.at(-1);
  if(!last)return null;
  const pending=last.role==="tool"||(last.role==="assistant"&&Boolean(last.tool_calls?.length));
  if(!pending)return null;
  return {reason:"предыдущий запуск был прерван и не завершён",label:tr("agent.resume.interrupted")};
}

/** Последняя реплика разговора — законченный ответ агента, а не промежуточный вызов инструмента. */
function lastAnswerIsFinal(messages:ChatMessage[]){
  const last=[...messages].reverse().find(message=>message.role!=="tool");
  return Boolean(last&&last.role==="assistant"&&last.content.trim()&&!last.tool_calls?.length);
}

/**
 * Последний ход оборвался на запросе ключа. Сервер хранит такие запросы отдельно, но даже если
 * окно не восстановилось (перезапуск сервера, старая вкладка), при продолжении агенту нужно
 * сказать, какой ключ он просил: из истории вызов без результата вычищается как незавершённый.
 */
function interruptedSecretRequest(messages:ChatMessage[]):{variable:string;file:string}|null{
  // Результат мог сохраниться для другого вызова из того же хода: ищем именно неотвеченный
  // secrets.request, а не просто последнюю реплику.
  const answered=new Set(messages.flatMap(message=>message.role==="tool"?[message.tool_call_id]:[]));
  for(let index=messages.length-1;index>=0;index--){
    const message=messages[index];
    if(message.role!=="assistant")continue;
    const call=message.tool_calls?.find(item=>item.name==="secrets.request"&&!answered.has(item.id));
    if(!call)continue;
    const input=call.arguments as {variable?:unknown;file?:unknown};
    if(typeof input?.variable!=="string")continue;
    return {variable:input.variable,file:typeof input.file==="string"?input.file:".env.local"};
  }
  return null;
}

/** Ответ, к которому относится только что созданная точка: последняя реплика агента. */
function lastAssistantIndex(messages:ChatMessage[]){
  for(let index=messages.length-1;index>=0;index--){
    if(messages[index]?.role==="assistant")return index;
  }
  return -1;
}

export function AgentPanel({projectId,conversationId,onChanged,onOpenModelSettings,onOpenAccountSettings,onRunningChange,onOpenChanges,onPreviewStarted,scrollSignal,onChatEndChange,onScrollBottom,showScroll,writing,readOnly,operation,meUserId,meEmail,showAuthors,onCollaborationRefresh,operationBlocked,remoteRevision,canvasTaskRevision}:{projectId:string;conversationId:string;onChanged:()=>void;onOpenModelSettings?:()=>void;onOpenAccountSettings?:()=>void;onRunningChange?:(running:boolean)=>void;onOpenChanges?:()=>void;onPreviewStarted?:()=>void;scrollSignal?:number;onChatEndChange?:(atEnd:boolean)=>void;onScrollBottom?:()=>void;showScroll?:boolean;writing?:boolean;readOnly?:boolean;operation?:ProjectOperation|null;meUserId?:string;meEmail?:string;showAuthors?:boolean;onCollaborationRefresh?:()=>void;operationBlocked?:boolean;remoteRevision?:number;canvasTaskRevision?:number}){
  const { t } = useI18n();
  const [messages,setMessages]=useState<ChatMessage[]>([]);
  const [prompt,setPrompt]=useState<string>(()=>readDraft(conversationId));
  const [running,setRunning]=useState(false);
  // Момент отправки запроса: по нему сразу тикает «Работает …», ещё до первых действий.
  const [runStartedAt,setRunStartedAt]=useState<number|undefined>(undefined);
  const [loaded,setLoaded]=useState(false);
  const [queue,setQueue]=useState<QueuedMessage[]>([]);
  const [attachments,setAttachments]=useState<Attachment[]>([]);
  // Файлы можно не только выбрать кнопкой, но и перетащить в поле ввода: это первый путь,
  // которым люди кидают фотографии в проект.
  const [dragActive,setDragActive]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [notice,setNotice,clearNotice]=useComposerNotice();
  // Действия под ответом агента: копирование и отправка списка в TASKS.md. Состояние
  // привязано к номеру сообщения, чтобы нажатие не подсвечивало чужие ответы.
  const [copiedMessage,setCopiedMessage]=useState<number|null>(null);
  const [tasksMessage,setTasksMessage]=useState<number|null>(null);
  const copiedMessageTimer=useRef<number|null>(null);
  // Итог задачи в истории проекта: своя карточка под каждым ответом, который завершил запуск.
  // Так точка не пропадает при следующем сообщении и возвращается вместе с историей чата.
  const [checkpointNotices,setCheckpointNotices]=useState<Map<number,CheckpointNotice>>(new Map());
  // Откат к точке перед последним запуском: сначала показываем, куда вернёмся, и только потом трогаем файлы.
  const [rollbackTarget,setRollbackTarget]=useState<{sha:string;shortSha:string;cardSha:string}|null>(null);
  const [rollbackBusy,setRollbackBusy]=useState(false);
  // The plan and the actions of the latest run are what the user watches while the
  // agent works, so they live here next to the messages.
  const [mode,setMode]=useState<AgentMode>(readStoredMode);
  // Первый экран нового проекта: только вопросы и резюме, без обычного чата.
  const [planning,setPlanning]=useState(()=>readPlanning(conversationId).active);
  const [planningTitle,setPlanningTitle]=useState(()=>readPlanning(conversationId).title);
  const [reasoning,setReasoning]=useState<ReasoningMode>(readStoredReasoning);
  const [webSearch,setWebSearch]=useState<boolean>(readStoredWebSearch);
  const [browserCheck,setBrowserCheck]=useState<boolean>(readStoredBrowserCheck);
  const [modelInfo,setModelInfo]=useState<ModelInfo|null>(null);
  const [platformModels,setPlatformModels]=useState<PlatformModelOption[]>([]);
  // Id выбранной модели нужен в момент отправки, когда состояние уже могло перерисоваться.
  const modelIdRef=useRef<string|undefined>(undefined);
  // Поддержка глубины размышления у выбранной модели: если шлюз её не принимает, выбор глубины
  // не показывается — переключатель, который ничего не меняет, хуже его отсутствия.
  const [reasoningSupport,setReasoningSupport]=useState<ReasoningSupport|null>(null);
  const [plan,setPlan]=useState<PlanState|null>(()=>readPlan(conversationId));
  const [actions,setActions]=useState<AgentAction[]>([]);
  /** Время каждого сохранённого сообщения: по нему считается длительность групп действий в ленте. */
  const [messageTimes,setMessageTimes]=useState<string[]|undefined>(undefined);
  /** Сколько сообщений истории идёт перед загруженным окном; 0 — показано всё. */
  const [historyStart,setHistoryStart]=useState(0);
  /** Более ранние сообщения сейчас читаются с сервера. */
  const [historyLoading,setHistoryLoading]=useState(false);
  // Интерактивные блоки текущего запуска, по одному слоту на вызов ui.render. После
  // перезагрузки их заменяет chatUiByMessage: сохранённые вызовы лежат в истории.
  const [liveUi,setLiveUi]=useState<LiveUiCall[]>([]);
  // Тот же ряд для обработчика `run.completed`: там накопленные блоки нужны вне обновления состояния.
  const liveUiRef=useRef<LiveUiCall[]>([]);
  const [panels,setPanels]=useState<PanelState>(readPanelState);
  /**
   * Запрос ключа от агента. Само значение живёт только в этом состоянии до отправки и уходит прямо
   * в песочницу проекта: оно не попадает ни в переписку, ни в события, ни в ответы модели.
   */
  const [secretPrompt,setSecretPrompt]=useState<SecretPrompt|null>(null);
  const [secretValue,setSecretValue]=useState("");
  const [secretBusy,setSecretBusy]=useState(false);
  const [secretError,setSecretError]=useState("");
  /** Доступ к облаку, регистратору, сервису или базе — карточка с полями того же кабинета. */
  const [accessPrompt,setAccessPrompt]=useState<AccessPrompt|null>(null);
  const [accessValues,setAccessValues]=useState<Record<string,string>>({});
  const [accessVisible,setAccessVisible]=useState<Record<string,boolean>>({});
  const [accessWrites,setAccessWrites]=useState(false);
  const [accessBusy,setAccessBusy]=useState(false);
  const [accessError,setAccessError]=useState("");
  // Показать значение можно только на время: окно закрывается — режим показа сбрасывается,
  // чтобы следующий запрос не открывался с открытым ключом.
  const [secretVisible,setSecretVisible]=useState(false);
  /**
   * Вопрос агента, который ждёт выбора. Окно живёт над полем ввода: варианты готовые, но всегда
   * можно написать свой. Запуск в это время стоит и продолжается сразу после ответа.
   */
  const [questionPrompt,setQuestionPrompt]=useState<AgentQuestion|null>(null);
  const [questionBusy,setQuestionBusy]=useState(false);
  const [questionError,setQuestionError]=useState("");
  const [quotaNotice,setQuotaNotice]=useState<"storage"|"daily"|"credits"|null>(null);
  // The project's saved chats. The list comes from the server, so a chat is something
  // the user can return to from another device, not just from this browser.
  // Остановленный запуск — не потеря задачи: история и план уже на сервере, поэтому панель
  // держит кнопку «Продолжить», пока пользователь не продолжит или не отправит новое сообщение.
  const [resume,setResume]=useState<{reason:string;label:string}|null>(null);
  // Автоматическое переподключение: сколько попыток сделано и сколько осталось.
  const [reconnect,setReconnect]=useState<{attempt:number;max:number}|null>(null);
  const socketRef=useRef<WebSocket|null>(null);
  const actionsRef=useRef<AgentAction[]>([]);
  // Сокет закрыт нами (остановка, завершение запуска) — тогда обрыв не считается потерей связи.
  const closedByUsRef=useRef(false);
  /** Запуск дошёл до конца: новые ответы после этого не могут быть его продолжением. */
  const completedRef=useRef(false);
  // Сколько ограниченных автопереподключений уже сделано; сбрасывается в ноль при новом запуске.
  const autoResumeRef=useRef(0);
  // Сколько автоматических сокращений контекста уже было в текущей задаче. Сбрасывается
  // новым сообщением и успешным завершением, чтобы следующая задача снова получила две попытки.
  const contextCompactionsRef=useRef(0);
  /**
   * Строка «провайдер просил подождать — жду и продолжаю» сейчас на экране. Она живёт только до
   * первого признака настоящей работы: пока агент ждёт лимит, панель не должна выглядеть как ошибка.
   */
  const retryNoticeRef=useRef(false);
  /**
   * Что стало с окном ключа, восстановленным после перезагрузки: его сохранили или пропустили.
   * Кнопка «Продолжить» передаёт это модели, чтобы она не запрашивала тот же ключ снова.
   */
  const recoveredSecretRef=useRef<{variable:string;file:string;status:"saved"|"skipped"}|null>(null);
  // Список сообщений: открытый проект показывает конец переписки, а не её начало, и ответ
  // работающего агента остаётся в поле зрения, пока пользователь у нижнего края.
  const messagesBoxRef=useRef<HTMLDivElement|null>(null);
  /**
   * Пользователь у нижнего края переписки: только тогда новые сообщения подхватываются сами.
   * При открытии проекта флаг включён: загруженная история сразу ставится на последнее сообщение,
   * а отлиставший вверх человек выключает его обычной прокруткой.
   */
  const pinnedToEndRef=useRef(true);
  /**
   * Кнопка «вниз» в строке вкладок должна знать, осталось ли что-то ниже: колбэк хранится в ref,
   * чтобы измерение не переподписывало обработчик прокрутки на каждом рендере родителя.
   */
  const chatEndRef=useRef(onChatEndChange);
  chatEndRef.current=onChatEndChange;
  const autoResumeTimerRef=useRef<number|null>(null);
  // Ожидание запуска, который продолжает работать на сервере после обрыва сокета или возврата в чат.
  const detachedWaitTimerRef=useRef<number|null>(null);
  const detachedTokenRef=useRef(0);
  /** Показанный запрос, к которому сейчас ведёт закладка: строка подсвечивается на пару секунд. */
  const [jumpedIndex,setJumpedIndex]=useState<number|null>(null);
  const jumpTimerRef=useRef<number|null>(null);
  // Queued messages start runs from socket callbacks, so the mode is read from a ref.
  const modeRef=useRef<AgentMode>(mode);
  // Запрос уходит из колбеков сокета: флаг окна планирования тоже читается из ref.
  const planningRef=useRef<boolean>(planning);
  planningRef.current=planning;
  const reasoningRef=useRef<ReasoningMode>(reasoning);
  // Очередь и переподключение запускают запуск из колбеков сокета, поэтому флаг читается из ref.
  const webSearchRef=useRef<boolean>(webSearch);
  const browserCheckRef=useRef<boolean>(browserCheck);
  /** A queued template/import start is consumed once per conversation, never twice. */
  const pendingStartRef=useRef<string|null>(null);
  /**
   * Начался следующий шаг модели, но первый текст/размышление этого шага ещё не пришло. Не
   * создаём пустое облачко заранее: иначе предыдущий ответ на мгновение выглядел как пустой
   * ход и человеку казалось, что агент стёр уже показанный ответ, когда пошёл рассуждать дальше.
   */
  const pendingStepRef=useRef(false);
  const fileRef=useRef<HTMLInputElement|null>(null);
  // The socket callbacks and the queue drain start new runs, so they read the latest
  // conversation and queue from refs instead of the render they were created in.
  const messagesRef=useRef<ChatMessage[]>([]);
  // Текущий чат и начало загруженного окна читаются из колбеков после await.
  const conversationRef=useRef(conversationId);
  conversationRef.current=conversationId;
  const historyStartRef=useRef(0);
  const historyLoadingRef=useRef(false);
  const messageTimesRef=useRef<string[]|undefined>(undefined);
  // Последняя история изменений проекта: по ней карточки точек пересчитываются после подгрузки.
  const overviewRef=useRef<ProjectChanges|null|undefined>(undefined);
  // Высота и прокрутка до подстановки ранних сообщений: после вставки список остаётся на том же месте.
  const prependAnchorRef=useRef<{height:number;top:number}|null>(null);
  const queueRef=useRef<QueuedMessage[]>([]);
  // Чат, которому принадлежит текст в поле: по нему панель отличает «пользователь печатает»
  // от «открыт другой чат, и текст надо взять из его черновика».
  const draftOwnerRef=useRef(conversationId);
  /**
   * Действия строк переписки. Строки запоминают свою отрисовку, а панель создаёт обработчики
   * заново на каждый рендер: новая функция в свойствах отключила бы это запоминание у всех строк
   * сразу, и буква в поле ввода снова перерисовывала бы всю переписку. Ref сохраняет identity,
   * а вызов всегда идёт в свежий обработчик.
   */
  const rowHandlersRef=useRef<MessageRowHandlers>({
    copyAnswer:()=>{},answerToTasks:()=>{},resendUserMessage:()=>{},editUserMessage:()=>{},sendUiAction:()=>{},
    prepareRollback:()=>{},rollbackChanges:()=>{},cancelRollback:()=>{},toggleWorked:()=>{},
  });

  useEffect(()=>{queueRef.current=queue},[queue]);

  // Запуск сообщается наверх: рабочая область и главная по этому признаку знают, что агент
  // продолжает работать над проектом, даже когда панель не на экране.
  useEffect(()=>{onRunningChange?.(running)},[running,onRunningChange]);

  // Черновик сохраняется на каждое нажатие, поэтому текст переживает перезагрузку страницы.
  // Эффект стоит перед эффектом переключения чата: черновик уходит под ключ того чата, в котором
  // текст набран, и не переезжает в открытый следом.
  useEffect(()=>{
    if(draftOwnerRef.current!==conversationId)return;
    writeDraft(conversationId,prompt);
  },[prompt,conversationId]);

  // Открыт другой чат: прежний текст уже лежит в его черновике, а поле показывает черновик нового.
  useEffect(()=>{
    if(draftOwnerRef.current===conversationId)return;
    draftOwnerRef.current=conversationId;
    setPrompt(readDraft(conversationId));
  },[conversationId]);

  function updateMessages(updater:(current:ChatMessage[])=>ChatMessage[]){
    messagesRef.current=updater(messagesRef.current);
    setMessages(messagesRef.current);
  }

  /**
   * Поток ответа приходит мелкими кусками, иногда по букве. Если применять каждый кусок сразу,
   * вся переписка перерисовывается десятки раз в секунду, и набор текста в поле ввода начинает
   * «дёргаться». Куски копятся здесь и уходят в состояние не чаще одного раза за кадр.
   */
  const deltaQueueRef=useRef<PendingDelta[]>([]);
  const deltaTimerRef=useRef<number|null>(null);

  /** Куски ответа одного шага: тот же путь, что и раньше, но вызывается из буфера. */
  function applyMessageDelta(delta:string){
    const beginsStep=pendingStepRef.current;
    pendingStepRef.current=false;
    updateMessages(current=>{
      const next=[...current];
      const last=next.at(-1);
      if(beginsStep||last?.role!=="assistant")next.push({role:"assistant",content:delta});
      else next[next.length-1]={...last,content:last.content+delta};
      return next;
    });
  }

  /** Куски размышления: они живут на том ответе, к которому относится шаг. */
  function applyReasoningDelta(event:{delta:string;runId?:string;blockId?:string;step?:number;label?:string;repeats?:number}){
    const delta=event.delta;
    const blockId=event.blockId;
    const beginsStep=pendingStepRef.current;
    pendingStepRef.current=false;
    updateMessages(current=>{
      const next=[...current];
      const last=next.at(-1);
      if(beginsStep)next.push({role:"assistant",content:""});
      if(last?.role!=="assistant")next.push({role:"assistant",content:""});
      const target=next[next.length-1]!;
      const blocks=target.reasoningBlocks??[];
      const index=blockId?blocks.findIndex(block=>block.id===blockId):-1;
      const reasoningBlocks=blockId
        ? index>=0
          ? blocks.map((block,i)=>i===index?{...block,text:block.text+delta,status:"running" as const}:block)
          : [...blocks,{
            id:blockId,runId:event.runId??"",kind:"step" as const,title:tr("agent.step",{step:event.step??1}),
            ...(event.label!==undefined?{label:event.label}:{}),
            ...(event.repeats!==undefined?{repeats:event.repeats}:{}),
            text:delta,step:event.step??1,status:"running" as const,startedAt:new Date().toISOString(),
          }]
        : target.reasoningBlocks;
      next[next.length-1]={...target,reasoning:(target.reasoning??"")+delta,...(reasoningBlocks?{reasoningBlocks}:{})};
      return next;
    });
  }

  /**
   * Отдать накопленное в состояние прямо сейчас. Так делают перед каждым событием, кроме самого
   * потока: порядок событий и есть порядок переписки, поэтому текст обязан дойти до них первым.
   */
  function flushDeltas(){
    if(deltaTimerRef.current!==null){window.clearTimeout(deltaTimerRef.current);deltaTimerRef.current=null}
    const queue=deltaQueueRef.current;
    if(!queue.length)return;
    deltaQueueRef.current=[];
    for(const chunk of queue){
      if(chunk.kind==="message")applyMessageDelta(chunk.delta);
      else applyReasoningDelta(chunk);
    }
  }

  /** Буфер пишет не чаще одного кадра: соседние куски одного вида склеиваются в один. */
  function enqueueDelta(chunk:PendingDelta){
    deltaQueueRef.current=appendDelta(deltaQueueRef.current,chunk);
    if(deltaTimerRef.current!==null)return;
    deltaTimerRef.current=window.setTimeout(()=>{deltaTimerRef.current=null;flushDeltas()},DELTA_FLUSH_MS);
  }

  // Буфер не переживает панель: открытый другой чат не должен получить кусок прошлого ответа.
  useEffect(()=>()=>{
    if(deltaTimerRef.current!==null){window.clearTimeout(deltaTimerRef.current);deltaTimerRef.current=null}
    deltaQueueRef.current=[];
  },[]);

  /** Живой ряд интерфейса и его копия для обработчика завершения: оба меняются одним действием. */
  function updateLiveUi(updater:(current:LiveUiCall[])=>LiveUiCall[]){
    liveUiRef.current=updater(liveUiRef.current);
    setLiveUi(liveUiRef.current);
  }

  /**
   * Прокрутка нужна только тому, кто читает последнее. Если человек отлистал переписку вверх
   * (читать историю), панель его не выдёргивает обратно на каждый ответ агента.
   */
  function trackMessagesScroll(){
    const box=messagesBoxRef.current;
    if(!box)return;
    pinnedToEndRef.current=box.scrollHeight-box.scrollTop-box.clientHeight<120;
    chatEndRef.current?.(pinnedToEndRef.current);
  }

  /**
   * Мгновенный переход к концу переписки из-под правой рельсы: без плавной прокрутки, сразу к
   * последнему сообщению, и автопрокрутка снова включается — дальше ответы идут в поле зрения.
   */
  useEffect(()=>{
    if(!scrollSignal)return;
    const box=messagesBoxRef.current;
    if(!box)return;
    pinnedToEndRef.current=true;
    box.scrollTop=box.scrollHeight;
    setJumpedIndex(null);
    chatEndRef.current?.(true);
  },[scrollSignal]);

  // Положение измеряется после загрузки: история приходит уже прокрученной к концу, и кнопка
  // «вниз» должна появиться только в том случае, если человек сам ушёл выше.
  useEffect(()=>{
    if(!loaded)return;
    const timer=window.setTimeout(()=>{
      const box=messagesBoxRef.current;
      if(!box)return;
      chatEndRef.current?.(box.scrollHeight-box.scrollTop-box.clientHeight<120);
    },0);
    return ()=>window.clearTimeout(timer);
  },[loaded]);

  /**
   * Сброс прокрутки при смене чата: пока грузится новая история, список не должен показывать
   * место прошлой переписки. Дальше панель сама встаёт у последнего сообщения.
   */
  function scrollMessagesToTop(){
    const box=messagesBoxRef.current;
    if(box)box.scrollTop=0;
  }

  /**
   * Переход к запросу из закладки. Строка ставится к верхнему краю переписки и подсвечивается на
   * пару секунд: иначе после плавной прокрутки не видно, что нашлось. Автопрокрутка при этом
   * отключается, иначе следующий ответ агента увёл бы чат обратно вниз.
   */
  function jumpToMessage(index:number){
    const box=messagesBoxRef.current;
    if(!box)return;
    const row=box.querySelector<HTMLElement>('[data-message-index="'+index+'"]');
    if(!row)return;
    pinnedToEndRef.current=false;
    chatEndRef.current?.(false);
    box.scrollTo({top:box.scrollTop+row.getBoundingClientRect().top-box.getBoundingClientRect().top-12,behavior:"smooth"});
    setJumpedIndex(index);
    if(jumpTimerRef.current)window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current=window.setTimeout(()=>setJumpedIndex(null),1600);
  }

  /**
   * Новые сообщения показываются сразу, но только тому, кто читает последнее: отлиставший вверх
   * человек не выдёргивается обратно на каждый ответ агента.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: messages, loaded and actions are triggers: they ask to keep the view pinned to the end
  useEffect(()=>{
    const box=messagesBoxRef.current;
    if(!box||!pinnedToEndRef.current)return;
    box.scrollTop=box.scrollHeight;
    chatEndRef.current?.(true);
  },[messages,loaded,actions]);

  function replaceMessages(next:ChatMessage[]){
    messagesRef.current=next;
    setMessages(next);
  }

  // После подстановки ранних сообщений список остаётся на той же реплике, а не прыгает вверх.
  // biome-ignore lint/correctness/useExhaustiveDependencies: messages is the trigger: the saved anchor is used after the prepended rows render
  useLayoutEffect(()=>{
    const anchor=prependAnchorRef.current;
    if(!anchor)return;
    prependAnchorRef.current=null;
    const box=messagesBoxRef.current;
    if(!box)return;
    const delta=box.scrollHeight-anchor.height;
    if(delta>0)box.scrollTop=anchor.top+delta;
  },[messages]);

  function replaceMessageTimes(times:string[]|undefined){
    messageTimesRef.current=times;
    setMessageTimes(times);
  }

  function replaceHistoryStart(value:number){
    historyStartRef.current=value;
    setHistoryStart(value);
  }

  /** Сколько последних сообщений запросить при обновлении снимка: не меньше уже показанного. */
  function snapshotHistoryLimit(){
    return Math.max(HISTORY_PAGE_SIZE,messagesRef.current.length);
  }

  /**
   * Подгружает окно сообщений перед уже открытым: оно встаёт в начало списка, а прокрутка
   * остаётся на той же реплике. Индексы сообщений, действий и точек пересчитываются под
   * новое начало.
   */
  async function loadOlderMessages(){
    const before=historyStartRef.current;
    if(before<=0||historyLoadingRef.current)return;
    const targetConversation=conversationId;
    historyLoadingRef.current=true;
    setHistoryLoading(true);
    try{
      const page=await getConversation(targetConversation,projectId,{limit:HISTORY_PAGE_SIZE,before});
      if(conversationRef.current!==targetConversation)return;
      const older=Array.isArray(page.messages)?page.messages:[];
      if(!older.length){
        replaceHistoryStart(Math.max(0,Math.min(before,page.start??0)));
        return;
      }
      const box=messagesBoxRef.current;
      prependAnchorRef.current=box?{height:box.scrollHeight,top:box.scrollTop}:null;
      const current=messagesRef.current;
      const next=[...older,...current];
      const timesCurrent=messageTimesRef.current;
      const timesOlder=page.messageTimes;
      const nextTimes=timesOlder&&timesOlder.length===older.length&&timesCurrent&&timesCurrent.length===current.length
        ? [...timesOlder,...timesCurrent]
        : undefined;
      replaceMessages(next);
      replaceMessageTimes(nextTimes);
      replaceHistoryStart(page.start??0);
      const overview=overviewRef.current;
      setCheckpointNotices(currentNotices=>{
        const merged=overview?checkpointCardsByMessage({
          checkpoints:overview.checkpoints,
          conversationId:targetConversation,
          messages:next,
          messageTimes:nextTimes,
        }):new Map<number,CheckpointNotice>();
        for(const [index,notice] of currentNotices){
          const shifted=index+older.length;
          if(!merged.has(shifted))merged.set(shifted,notice);
        }
        return merged;
      });
    }catch{
      // Сеть не ответила — уже показанная история остаётся, кнопку можно нажать ещё раз.
    }finally{
      if(conversationRef.current===targetConversation){
        historyLoadingRef.current=false;
        setHistoryLoading(false);
      }
    }
  }

  function updateActions(updater:(current:AgentAction[])=>AgentAction[]){
    actionsRef.current=updater(actionsRef.current);
    setActions(actionsRef.current);
  }

  function togglePanel(id:PanelId){
    setPanels(current=>{
      const next={...current,[id]:!current[id]};
      try{localStorage.setItem(panelsKey,JSON.stringify(next))}catch{}
      return next;
    });
  }

  function chooseMode(next:AgentMode){
    modeRef.current=next;
    setMode(next);
    try{localStorage.setItem(modeKey,next)}catch{}
  }

  function chooseReasoning(next:ReasoningMode){
    reasoningRef.current=next;
    setReasoning(next);
    try{localStorage.setItem(reasoningKey,next)}catch{}
  }

  /** Выбор платформенной модели: id уходит на сервер, там он проверяется по тарифу. */
  function choosePlatformModel(option:PlatformModelOption){
    if(!option.available||option.locked)return;
    modelIdRef.current=option.id;
    writeStoredPlatformModel(projectId,option.id);
    setPlatformModels(current=>current.map(item=>({...item,current:item.id===option.id})));
    setReasoningSupport(option.reasoning??null);
    setModelInfo({
      id:option.id,
      model:"",
      provider:"",
      source:"platform",
      freeModel:option.freeModel,
      displayName:option.name,
      description:option.description,
    });
  }

  /** Кнопка поиска: включает и выключает выход агента в интернет на следующие запуски. */
  function chooseWebSearch(next:boolean){
    webSearchRef.current=next;
    setWebSearch(next);
    try{localStorage.setItem(webSearchKey,next?"on":"off")}catch{}
  }

  /** Браузерная проверка: разрешает Chromium и автоматическую QA только на этот запуск. */
  function chooseBrowserCheck(next:boolean){
    browserCheckRef.current=next;
    setBrowserCheck(next);
    try{localStorage.setItem(browserCheckKey,next?"on":"off")}catch{}
  }

  /** Stores the plan per conversation so a panel remount keeps showing it. */
  function updatePlan(next:PlanState){
    setPlan(next);
    writePlan(conversationId,next);
  }

  /**
   * Правка резюме в окне планирования. План сразу меняется на экране и в localStorage, а затем
   * уходит в чат на сервере: без этого правка пропадала бы после перезагрузки, потому что
   * серверный план читается раньше локального. Ошибка сохранения не отменяет правку — человек
   * видит её на экране и может утвердить план, но узнаёт, что в чат она не записалась.
   */
  function replacePlanItems(items:PlanItem[]){
    if(!plan?.items.length||!items.length)return;
    updatePlan({...plan,items,updatedAt:new Date().toISOString()});
    void saveConversationPlan(conversationId,items)
      .then(saved=>{if(saved?.items?.length)updatePlan(saved)})
      .catch(error=>setNotice(tr("agent.planning.saveFailed")+": "+(error instanceof Error?error.message:String(error)),{tone:"error",sticky:true}));
  }

  /** Отложенное автоматическое переподключение отменяется, когда панель переключает чат или размонтируется. */
  function cancelAutoResume(){
    if(autoResumeTimerRef.current!==null){window.clearTimeout(autoResumeTimerRef.current);autoResumeTimerRef.current=null}
  }

  /** Ожидание фонового запуска снимается при остановке, смене чата и размонтировании. */
  function cancelDetachedWait(){
    detachedTokenRef.current++;
    if(detachedWaitTimerRef.current!==null){window.clearTimeout(detachedWaitTimerRef.current);detachedWaitTimerRef.current=null}
  }

  /** Показывает сохранённый разговор вместо живого потока: история, действия и план с сервера. */
  function applyStoredConversation(conversation:Conversation,overview?:ProjectChanges|null){
    const persisted=Array.isArray(conversation.messages)?conversation.messages:[];
    replaceMessages(persisted);
    replaceMessageTimes(conversation.messageTimes);
    replaceHistoryStart(conversation.start??0);
    actionsRef.current=deriveActions(persisted);
    setActions(actionsRef.current);
    setPlan(conversation.plan??readPlan(conversationId));
    if(overview!==undefined)overviewRef.current=overview;
    const knownOverview=overviewRef.current;
    if(knownOverview!==undefined)setCheckpointNotices(knownOverview?checkpointCardsByMessage({
      checkpoints:knownOverview.checkpoints,
      conversationId,
      messages:persisted,
      messageTimes:conversation.messageTimes,
    }):new Map());
  }

  /**
   * Живое обновление совместной работы: другой участник отправил сообщение или агент сделал
   * шаг — сервер прислал событие, панель перечитывает сохранённую сессию. Свой запуск сюда не
   * попадает: его ведёт собственный сокет, а перечитывание не должно затирать живой поток.
   */
  const remoteRevisionRef=useRef(remoteRevision??0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: remoteRevision is the trigger; the snapshot helpers only call setters and refs
  useEffect(()=>{
    const next=remoteRevision??0;
    if(next===remoteRevisionRef.current)return;
    // Пока история ещё грузится, событие не отмечаем обработанным: после загрузки эффект
    // повторится и подтянет свежий снимок. Свой запуск ведёт сокет, его события не трогаем.
    if(!loaded){return;}
    if(running||socketRef.current){remoteRevisionRef.current=next;return;}
    remoteRevisionRef.current=next;
    let cancelled=false;
    void Promise.all([
      getConversation(conversationId,projectId,{limit:snapshotHistoryLimit()}),
      getProjectChanges(projectId).catch(()=>null),
    ]).then(([conversation,overview])=>{
      if(cancelled||socketRef.current||running)return;
      applyStoredConversation(conversation,overview);
    }).catch(()=>{});
    return()=>{cancelled=true};
  },[remoteRevision,loaded,running,conversationId,projectId]);

  /**
   * Ждёт запуск, который продолжает работать на сервере без сокета этой вкладки: после ухода
   * со страницы, сворачивания браузера или возврата в открытый чат. Пока сервер отвечает
   * `running`, панель держит состояние работы и подтягивает сохранённые шаги; когда запуск
   * закончился — показывает готовый ответ, а если он оборвался — предлагает продолжить.
   */
  function waitForDetachedRun(){
    cancelDetachedWait();
    const token=detachedTokenRef.current;
    setReconnect(null);
    setNotice("");
    const startedAt=Date.now();
    let fetchFailedAt=0;
    const valid=()=>detachedTokenRef.current===token&&!socketRef.current;
    const fail=()=>{
      if(!valid())return;
      const reason="связь с сервером прервалась во время работы";
      endRun(null,{drain:false,notice:tr("agent.notice.lost"),resume:{reason,label:tr("agent.resume.lost")}});
    };
    let ticks=0;
    const poll=async()=>{
      detachedWaitTimerRef.current=null;
      if(!valid())return;
      let runningOnServer:boolean;
      try{
        runningOnServer=(await getConversationStatus(conversationId,projectId)).running;
      }catch{
        if(!valid())return;
        fetchFailedAt||=Date.now();
        if(Date.now()-fetchFailedAt>DETACHED_GRACE_MS+DETACHED_GRACE_MARGIN_MS){fail();return}
        detachedWaitTimerRef.current=window.setTimeout(()=>{void poll()},DETACHED_POLL_MS);
        return;
      }
      fetchFailedAt=0;
      if(!valid())return;
      if(runningOnServer){
        // Пока запуск идёт, полную переписку читаем реже, чем лёгкий статус: длинный чат
        // не должен перекачиваться каждые пару секунд, но новые шаги и действия видны.
        ticks++;
        if(ticks%2===1){
          try{
            const snapshot=await getConversation(conversationId,projectId,{limit:snapshotHistoryLimit()});
            if(valid()){
              const stored=Array.isArray(snapshot.messages)?snapshot.messages:[];
              if(JSON.stringify(stored)!==JSON.stringify(messagesRef.current))applyStoredConversation(snapshot);
            }
          }catch{}
        }
        if(!valid())return;
        if(Date.now()-startedAt>DETACHED_MAX_WAIT_MS){fail();return}
        setRunning(true);
        setRunStartedAt(current=>current??Date.now());
        detachedWaitTimerRef.current=window.setTimeout(()=>{void poll()},DETACHED_POLL_MS);
        return;
      }
      let conversation:Conversation;
      let overview:ProjectChanges|null;
      try{
        [conversation,overview]=await Promise.all([
          getConversation(conversationId,projectId,{limit:snapshotHistoryLimit()}),
          getProjectChanges(projectId).catch(()=>null),
        ]);
      }catch{
        if(!valid())return;
        detachedWaitTimerRef.current=window.setTimeout(()=>{void poll()},DETACHED_POLL_MS);
        return;
      }
      if(!valid())return;
      const stored=Array.isArray(conversation.messages)?conversation.messages:[];
      applyStoredConversation(conversation,overview);
      if(lastAnswerIsFinal(stored)){
        endRun(null,{drain:true});
        onChanged();
        return;
      }
      // Запуск закончился без финального ответа: если сервер просто перезапустился, пробуем
      // продолжить сами; после исчерпанных попыток оставляем понятную кнопку «Продолжить».
      const reason="связь с сервером прервалась во время работы";
      if(autoResumeRef.current<MAX_AUTO_RESUME){
        const attemptNumber=autoResumeRef.current+1;
        setRunning(false);
        setReconnect({attempt:attemptNumber,max:MAX_AUTO_RESUME});
        cancelAutoResume();
        autoResumeTimerRef.current=window.setTimeout(()=>{
          autoResumeTimerRef.current=null;
          if(!valid())return;
          void resumeUnlessFinished(reason);
        },1200*attemptNumber);
        return;
      }
      fail();
    };
    detachedWaitTimerRef.current=window.setTimeout(()=>{void poll()},0);
  }

  /** Ожидание лимита провайдера кончилось: строка «жду … с» уходит вместе с ним. */
  function clearRetryNotice(){
    if(!retryNoticeRef.current)return;
    retryNoticeRef.current=false;
    setNotice("");
  }

  /**
   * Окно ключа закрывается при смене чата или отмене. Запрос, переживший перезагрузку, не
   * теряется: сервер отдаёт его при открытии чата, а значение можно сохранить и продолжить.
   * Введённое значение очищается всегда — в поле оно не хранится.
   */
  function clearSecretPrompt(){
    setSecretPrompt(null);
    setSecretVisible(false);
    setSecretValue("");
    setSecretError("");
    setSecretBusy(false);
  }

  /** Карточка доступа закрывается вместе с запуском; значения не остаются в состоянии. */
  function clearAccessPrompt(){
    setAccessPrompt(null);
    setAccessValues({});
    setAccessVisible({});
    setAccessError("");
    setAccessBusy(false);
  }

  /**
   * Окно вопроса закрывается вместе со своим запуском: ответ, отправленный в закрытое окно, всё
   * равно некому прочитать, а висящий вопрос над полем выглядит как будто агент ещё ждёт.
   */
  function clearQuestionPrompt(){
    setQuestionPrompt(null);
    setQuestionError("");
    setQuestionBusy(false);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: unmount-only cleanup; cancelAutoResume only clears a timer ref
  useEffect(()=>()=>{
    cancelAutoResume();
    cancelDetachedWait();
    if(jumpTimerRef.current)window.clearTimeout(jumpTimerRef.current);
    if(copiedMessageTimer.current)window.clearTimeout(copiedMessageTimer.current);
  },[]);

  /** A cancelled or aborted run leaves rows spinning, so they are settled as failed. */
  function settleActions(){
    updateActions(current=>current.map(action=>action.status==="running"?{...action,status:"failed" as const,durationMs:Date.now()-action.startedAt}:action));
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the chat is reloaded only when conversation or project changes; the helpers below only call setters and refs
  useEffect(()=>{
    let cancelled=false;
    setLoaded(false);
    queueRef.current=[];setQueue([]);
    setAttachments([]);setNotice("");
    // Итог прошлой задачи принадлежит прошлому чату: в другом разговоре он не про эту работу.
    setCheckpointNotices(new Map());
    retryNoticeRef.current=false;
    // Другой чат открывается у последнего сообщения: историю не нужно каждый раз прокручивать
    // сверху до свежего ответа. Прокрутка прошлой переписки к новой не относится, поэтому
    // список сначала сбрасывается к началу, а затем встаёт у конца.
    pinnedToEndRef.current=true;
    scrollMessagesToTop();
    cancelAutoResume();
    cancelDetachedWait();
    setRunning(false);
    setRunStartedAt(undefined);
    autoResumeRef.current=0;contextCompactionsRef.current=0;setReconnect(null);setResume(null);closedByUsRef.current=true;
    actionsRef.current=[];setActions([]);
    replaceMessageTimes(undefined);
    replaceHistoryStart(0);
    historyLoadingRef.current=false;setHistoryLoading(false);
    overviewRef.current=undefined;
    prependAnchorRef.current=null;
    updateLiveUi(()=>[]);
    setPlan(readPlan(conversationId));
    // Другой чат — своё окно планирования: у нового проекта оно открыто, у начатого — нет.
    const storedPlanning=readPlanning(conversationId);
    planningRef.current=storedPlanning.active;
    setPlanning(storedPlanning.active);
    setPlanningTitle(storedPlanning.title);
    // Запрос ключа и вопрос принадлежат запуску в этом чате: при открытии другого окна устаревают.
    recoveredSecretRef.current=null;
    clearSecretPrompt();
    clearAccessPrompt();
    clearQuestionPrompt();
    void Promise.all([
      // Длинный чат открывается хвостом: последние сообщения и кнопка «Показать более ранние».
      getConversation(conversationId,projectId,{limit:HISTORY_PAGE_SIZE}),
      // Запрос ключа мог остаться от запуска, прерванного перезагрузкой: сервер отдаёт его ещё
      // некоторое время, чтобы поле исчезало не вместе со страницей, а только после ответа.
      listPendingProjectSecrets(projectId,conversationId).catch(()=>({requests:[] as PendingProjectSecret[]})),
      // Точки истории лежат в git, а не в сообщениях. По времени сообщений возвращаем каждую
      // карточку к её ответу, поэтому откат доступен и после перезагрузки чата.
      getProjectChanges(projectId).catch(()=>null),
    ]).then(([conversation,pendingSecrets,overview])=>{
      if(cancelled)return;
      // The whole stored history comes back: answers and the tool results that say how each
      // action ended.
      const persisted=Array.isArray(conversation.messages)?conversation.messages:[];
      // Пустой чат остаётся пустым: задача начинается на главной или с шаблона, и
      // приветственная реплика над полем ввода только занимала место.
      replaceMessages(persisted);
      replaceMessageTimes(conversation.messageTimes);
      replaceHistoryStart(conversation.start??0);
      overviewRef.current=overview;
      setCheckpointNotices(overview?checkpointCardsByMessage({
        checkpoints:overview.checkpoints,
        conversationId,
        messages:persisted,
        messageTimes:conversation.messageTimes,
      }):new Map());
      actionsRef.current=deriveActions(persisted);
      setActions(actionsRef.current);
      // The plan is stored with the conversation; localStorage is only the fallback.
      setPlan(conversation.plan??readPlan(conversationId));
      // Окно ключа возвращается в тот же чат: значение не потеряно, и его можно сохранить.
      const recoveredSecret=pendingSecrets.requests[0];
      if(recoveredSecret){
        setSecretPrompt({
          requestId:recoveredSecret.id,
          variable:recoveredSecret.variable,
          purpose:recoveredSecret.purpose,
          file:recoveredSecret.file,
          recovered:!recoveredSecret.waiting,
        });
        setSecretValue("");setSecretError("");
      }
      // Запуск живёт на сервере и без сокета вкладки: если он ещё идёт, панель показывает
      // работу и ждёт ответ, а не предлагает «Продолжить» поверх активной задачи.
      if(conversation.running){
        setResume(null);
        retryNoticeRef.current=false;
        setRunning(true);
        setRunStartedAt(Date.now());
        setLoaded(true);
        waitForDetachedRun();
        return;
      }
      // Диалог, в котором запуск не дошёл до ответа, открывается сразу с кнопкой «Продолжить».
      setResume(recoveredSecret&&!recoveredSecret.waiting
        ? {reason:"запрос ключа остался без ответа после перезагрузки",label:tr("agent.resume.secretRecovered")}
        : interruptedRun(persisted));
      setLoaded(true);
    }).catch(()=>{
      if(cancelled)return;
      replaceMessages([{role:"assistant",content:tr("agent.notice.loadFailed")}]);
      setLoaded(true);
    });
    // Уход из чата или со страницы не отменяет запуск: сокет закрывается без причины `cancel`,
    // и сервер продолжает работу в фоне до пяти минут.
    return()=>{
      cancelled=true;
      cancelAutoResume();
      cancelDetachedWait();
      closedByUsRef.current=true;
      const socket=socketRef.current;
      socketRef.current=null;
      if(socket)try{socket.close(1000,"detach")}catch{}
    };
  },[conversationId,projectId]);

  /**
   * Шаблон и импорт GitHub ставят задачу до открытия рабочей области. Здесь она забирается один раз:
   * агент переключается в планировщик и сам начинает разговор с уточняющих вопросов, а не ждёт,
   * пока человек напишет то же самое ещё раз.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: pending start is consumed once; mode and run helpers are intentionally not re-run on their identity changes
  useEffect(()=>{
    if(!loaded||running||pendingStartRef.current===conversationId)return;
    const pending=takeAgentStart(conversationId);
    if(!pending){
      // Перезагрузка посреди планирования: очередь уже прочитана, а запуск оборван вместе
      // с сокетом. Окно не должно вечно показывать «Собираю вопросы» — предлагаем продолжить.
      if(planningRef.current&&interruptedRun(messagesRef.current)){
        setResume(current=>current??{
          reason:"планирование проекта было прервано перезагрузкой или потерей связи",
          label:tr("agent.resume.planningInterrupted"),
        });
      }
      return;
    }
    pendingStartRef.current=conversationId;
    // Новый проект и импорт репозитория открываются окном планирования: у импорта первый шаг —
    // вопрос «анализ или запуск», чтобы человек не попадал в чужой сценарий по умолчанию.
    if(pending.planning){
      const title=pending.title||tr("agent.planning.newProject");
      planningRef.current=true;
      setPlanning(true);
      setPlanningTitle(title);
      rememberPlanning(conversationId,title);
    }
    chooseMode("planner");
    startRun({text:pending.prompt,attachments:[]});
  },[loaded,conversationId,running]);

  /**
   * Задача из другой панели — сейчас это кнопка «Собрать тему» в предпросмотре. Очередь и запуск
   * те же, что у кнопки отправки: пока агент работает, сообщение встаёт в очередь и не теряется.
   * Обработчик держится в ref: событие не должно переподписываться на каждый рендер панели.
   */
  const composeRef=useRef<(text:string)=>void>(()=>{});
  composeRef.current=text=>{
    const item:QueuedMessage={id:nextId(),text,attachments:[]};
    if(running){queueRef.current=[...queueRef.current,item];setQueue(queueRef.current);return}
    chooseMode("developer");
    startRun(item);
  };
  useEffect(()=>{
    const onCompose=(event:Event)=>{
      const detail=(event as CustomEvent<{prompt?:unknown}>).detail;
      const text=typeof detail?.prompt==="string"?detail.prompt.trim():"";
      if(text)composeRef.current(text);
    };
    window.addEventListener(AGENT_COMPOSE_EVENT,onCompose);
    return ()=>window.removeEventListener(AGENT_COMPOSE_EVENT,onCompose);
  },[]);

  /**
   * Описание элемента из предпросмотра кладётся в поле ввода, а не отправляется: просьбу
   * («крупнее», «в акцентный цвет») человек дописывает сам. Курсор ставится в конец — сразу после
   * «Что сделать:».
   */
  const promptBoxRef=useRef<HTMLTextAreaElement|null>(null);
  const draftRef=useRef<(text:string)=>void>(()=>{});
  draftRef.current=text=>{
    setPrompt(current=>{
      const existing=current.trim();
      return existing?existing+"\n\n"+text:text;
    });
    window.requestAnimationFrame(()=>{
      const box=promptBoxRef.current;
      if(!box)return;
      box.focus();
      box.selectionStart=box.selectionEnd=box.value.length;
    });
  };
  useEffect(()=>{
    const onDraft=(event:Event)=>{
      const detail=(event as CustomEvent<{draft?:unknown}>).detail;
      const text=typeof detail?.draft==="string"?detail.draft.trim():"";
      if(text)draftRef.current(text);
    };
    window.addEventListener(AGENT_DRAFT_EVENT,onDraft);
    return ()=>window.removeEventListener(AGENT_DRAFT_EVENT,onDraft);
  },[]);

  /**
   * Задачи из канваса предпросмотра. Сервер хранит их до открытия чата, а живое событие
   * `canvas.task` приходит счётчиком. Забираем ожидающие задачи по одной (`claim`), чтобы
   * задача не досталась двум открытым чатам, и сразу запускаем агента: пока он занят, задача
   * встаёт в очередь. В поле ввода она не попадает — там человек писал бы поверх скрытого
   * текста с селектором и координатами. В переписке видна только его просьба. Если чат ещё
   * не открыт, задача ждёт на сервере.
   */
  const canvasTargetRef=useRef({projectId,conversationId,blocked:Boolean(readOnly||operationBlocked)});
  canvasTargetRef.current={projectId,conversationId,blocked:Boolean(readOnly||operationBlocked)};
  const canvasMountedRef=useRef(true);
  useEffect(()=>{
    canvasMountedRef.current=true;
    return ()=>{canvasMountedRef.current=false};
  },[]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: canvasTaskRevision, loaded and conversationId are triggers; the task is sent through composeRef
  useEffect(()=>{
    if(!loaded||readOnly||operationBlocked||!projectId)return;
    const targetConversation=conversationId;
    void listPendingCanvasTasks(projectId)
      .then(async ({tasks})=>{
        for(const task of tasks){
          try{
            const claimed=await claimCanvasTask(projectId,task.id);
            // Пока задача забиралась, панель могла уйти в другой чат или стать только для
            // чтения: тогда запуск не начинаем, чтобы задача не ушла не туда.
            const target=canvasTargetRef.current;
            if(!canvasMountedRef.current||target.blocked||target.projectId!==projectId||target.conversationId!==targetConversation)return;
            composeRef.current(claimed.task.prompt);
          }catch{/* задачу уже забрал другой чат или она исчезла */}
        }
      })
      .catch(()=>undefined);
  },[loaded,readOnly,operationBlocked,projectId,conversationId,canvasTaskRevision]);

  // The model is a project setting, so the composer reads it instead of assuming one;
  // it shows the same model the runtime picks: the project one, or the platform default.
  useEffect(()=>{
    let cancelled=false;
    setModelInfo(null);
    setPlatformModels([]);
    modelIdRef.current=undefined;
    const stored=readStoredPlatformModel(projectId);
    const query=stored?`?model=${encodeURIComponent(stored)}`:``;
    void apiJson<ProviderStatus>(`/api/projects/${encodeURIComponent(projectId)}/provider`+query).then(status=>{
      if(cancelled)return;
      const models=status.platformModels??[];
      setPlatformModels(models);
      setReasoningSupport(status.reasoning??null);
      if(status.configured){
        setModelInfo({model:status.model,provider:status.provider,source:"project"});
        return;
      }
      const selected=status.selectedModelId??models.find(item=>item.current)?.id;
      if(selected){
        modelIdRef.current=selected;
        writeStoredPlatformModel(projectId,selected);
      }
      if(status.platformDefault?.available){
        const current=models.find(item=>item.current);
        setModelInfo({
          model:"",
          provider:"",
          source:"platform",
          freeModel:status.platformDefault.freeModel===true,
          ...(selected?{id:selected}:{}),
          displayName:status.platformDefault.displayName||current?.name||undefined,
          description:status.platformDefault.description||current?.description||undefined,
        });
      }else setModelInfo({model:"",provider:"",source:"none"});
    }).catch(()=>{if(!cancelled)setModelInfo({model:"",provider:"",source:"unknown"})});
    return()=>{cancelled=true};
  },[projectId]);

  /**
   * Перечитывает наблюдение о глубине размышления. Запуск — тоже проверка: если шлюз отклонил
   * `reasoning_effort`, выбор глубины должен исчезнуть сразу, а не после перезагрузки панели.
   */
  function refreshReasoningSupport(){
    const selected=modelIdRef.current;
    void apiJson<ProviderStatus>(`/api/projects/${encodeURIComponent(projectId)}/provider`+(selected?`?model=${encodeURIComponent(selected)}`:``))
      .then(status=>{
        setReasoningSupport(status.reasoning??null);
        if(status.platformModels?.length)setPlatformModels(status.platformModels);
      })
      .catch(()=>{});
  }

  /**
   * Запуск задачи. `resumeReason` означает продолжение прерванного запуска: сообщение пользователя не
   * добавляется, а сервер получает пометку, по которой модели добавляется заметка о продолжении —
   * история и план уже сохранены, поэтому работа продолжается с того же места, а не с начала.
   */
  function startRun(item:{text:string;attachments:Attachment[]}|null,options:{resumeReason?:string;auto?:boolean}={}){
    const resuming=Boolean(options.resumeReason);
    // Ручное продолжение начинает счёт попыток переподключения заново, автоматическое — продолжает
    // считать, чтобы потеря связи не превратилась в бесконечный цикл перезапусков.
    autoResumeRef.current=resuming&&options.auto?autoResumeRef.current+1:0;
    // Новое сообщение или ручное продолжение отменяет отложенную попытку: иначе она сработала бы
    // поверх только что начатого запуска и заменила его.
    if(!options.auto)cancelAutoResume();
    cancelDetachedWait();
    if(!options.auto)contextCompactionsRef.current=0;
    const content=item
      ? withAttachments(item.text,item.attachments)+(looksLikeProjectUpload(item.attachments)?PROJECT_ANALYSIS_TAIL:"")
      : "";
    const myAuthor=meUserId&&meEmail?{id:meUserId,email:meEmail}:undefined;
    const loadedTurns=toUserTurns(messagesRef.current);
    // История открывается хвостом: если в нём ещё нет ни одной реплики пользователя,
    // продолжаем со служебной пустой — сервер всё равно берёт историю из сохранённой сессии.
    const history=resuming
      ?(loadedTurns.length?loadedTurns:[{role:"user" as const,content:""}])
      :[...loadedTurns,{role:"user" as const,content}];
    // Продолжение после пустого ответа переиспользует его облачко: иначе после каждого
    // автоматического сокращения в чате оставалась бы пустая реплика ассистента.
    const last=messagesRef.current.at(-1);
    const reuseEmpty=resuming&&last?.role==="assistant"&&!last.content;
    replaceMessages(reuseEmpty
      ?[...messagesRef.current]
      :resuming
        ?[...messagesRef.current,{role:"assistant",content:""}]
        :[...messagesRef.current,{role:"user",content,...(myAuthor?{author:myAuthor}:{})},{role:"assistant",content:""}]);
    setResume(null);
    setRunning(true);
    setRunStartedAt(Date.now());
    setNotice("");
    onCollaborationRefresh?.();
    // Прошлая карточка остаётся под своим ответом: точка истории не должна исчезать от
    // того, что человек начал следующую задачу.
    // Интерфейс прошлого запуска не должен выглядеть частью нового ответа.
    updateLiveUi(()=>[]);
    // Отправленное сообщение и ответ на него — то, что хочется видеть, даже если до этого
    // переписка была отлистана вверх.
    pinnedToEndRef.current=true;
    // При автопереподключении строка «переподключаюсь…» остаётся видимой до открытия сокета: панель
    // не должна выглядеть бездействующей, пока идёт повторная попытка.
    if(!resuming)setReconnect(null);
    updateActions(()=>[]);
    pendingStepRef.current=false;
    completedRef.current=false;

    /**
     * Соединение и запрос. Оборвавшийся до отправки сокет — это состояние сети, а не ошибка запуска,
     * поэтому попыток несколько с растущей паузой; оборвавшийся во время работы — это точка
     * продолжения, а не потерянная задача: история и план уже на сервере.
     */
    const connect=(attempt:number)=>{
      let opened=false;
      let settled=false;
      closedByUsRef.current=false;
      const maxAttempts=3;
      const socket=createAgentSocket(projectId,event=>{
      // Строка ожидания снимается первым же признаком работы: ответом, размышлением или действием.
      if(RETRY_NOTICE_CLEAR_EVENTS.has(event.type))clearRetryNotice();
      if(event.type==="message.delta"){
        enqueueDelta({kind:"message",delta:event.delta??""});
        return;
      }
      if(event.type==="reasoning.delta"){
        if(event.delta)enqueueDelta({
          kind:"reasoning",
          delta:event.delta,
          ...(event.blockId?{blockId:event.blockId}:{}),
          ...(typeof event.step==="number"?{step:event.step}:{}),
          ...(event.label!==undefined?{label:event.label}:{}),
          ...(event.repeats!==undefined?{repeats:event.repeats}:{}),
          ...(event.runId?{runId:event.runId}:{}),
        });
        return;
      }
      // Всё, что пришло после потока, должно увидеть уже применённый текст: события идут
      // в том же порядке, в каком выстроена переписка.
      flushDeltas();
      if(event.type==="reasoning.start"&&event.blockId){
        const blockId=event.blockId;
        const step=event.step??1;
        const startedAt=event.startedAt??new Date().toISOString();
        const beginsStep=pendingStepRef.current;
        pendingStepRef.current=false;
        updateMessages(current=>{
          const next=[...current];
          const last=next.at(-1);
          if(beginsStep)next.push({role:"assistant",content:""});
          // После перезагрузки посреди запуска история может заканчиваться сообщением пользователя:
          // без облачка ассистента live-блок было бы некуда положить, и размышление пропало бы до
          // сохранения. Пустой ход — тот же placeholder, что создаётся при отправке.
          if(last?.role!=="assistant")next.push({role:"assistant",content:""});
          const target=next[next.length-1]!;
          if(target.reasoningBlocks?.some(block=>block.id===blockId))return current;
          const block:ReasoningBlock={
            id:blockId,
            runId:event.runId??"",
            ...(event.parentId?{parentId:event.parentId}:{}),
            kind:event.blockKind??"step",
            title:event.title??tr("agent.step",{step}),
            ...(event.label!==undefined?{label:event.label}:{}),
            ...(event.repeats!==undefined?{repeats:event.repeats}:{}),
            text:"",
            step,
            status:"running",
            startedAt,
          };
          next[next.length-1]={...target,reasoningBlocks:[...(target.reasoningBlocks??[]),block]};
          return next;
        });
      }
      if(event.type==="reasoning.end"&&event.blockId){
        const blockId=event.blockId;
        updateMessages(current=>{
          const next=[...current];
          const last=next.at(-1);
          if(last?.role!=="assistant"||!last.reasoningBlocks?.some(block=>block.id===blockId))return current;
          next[next.length-1]={
            ...last,
            ...(event.text&&!last.reasoning?{reasoning:event.text}:{}),
            reasoningBlocks:last.reasoningBlocks.map(block=>block.id===blockId?{
              ...block,
              ...(event.text?{text:event.text}:{}),
              ...(event.title?{title:event.title}:{}),
              ...(event.label!==undefined?{label:event.label}:{}),
              ...(event.repeats!==undefined?{repeats:event.repeats}:{}),
              status:event.status??"done",
              finishedAt:event.finishedAt??new Date().toISOString(),
            }:block),
          };
          return next;
        });
      }
      // Пока запуск ждёт свободное место, панель показывает нейтральные состояния подготовки и
      // никогда — позицию в очереди: ожидание это внутренняя механика платформы, и человек не
      // должен решать, что она «висит». `run.queued` остался для старого сервера и говорит то же
      // самое — без числа ожидающих.
      if(event.type==="run.activity"){
        setNotice(event.activity||tr("agent.notice.preparing"),{sticky:true});
      }
      // Перегрузка — пауза, а не ошибка: запуск сохранён и продолжится сам, когда освободится
      // место. Поэтому это строка над полем ввода, а не сообщение об ошибке в переписке.
      if(event.type==="run.paused"){
        setNotice(event.message||tr("agent.notice.paused"),{sticky:true});
      }
      if(event.type==="run.queued"){
        setNotice(tr("agent.notice.preparing"),{sticky:true});
      }
      if(event.type==="run.started"){
        // Признак начатого запуска снимает и строку подготовки, и строку лимита провайдера:
        // они делят одно место, а ссылка не должна пережить показанную строку.
        retryNoticeRef.current=false;
        setNotice("");
      }
      // Новый шаг модели — новый ход в переписке. Без этого живые размышления склеивались в один
      // блок, а сохранённая история показывала их отдельными шагами: теперь оба вида совпадают.
      if(event.type==="run.progress"&&typeof event.step==="number"&&event.step>1){
        // Новый шаг начнёт своё облачко только с первым текстом или размышлением. Пустой
        // placeholder здесь не нужен и как раз создавал впечатление, что предыдущий ответ
        // исчез, когда агент ушёл на следующий шаг.
        pendingStepRef.current=true;
      }
      // Провайдер ответил «подожди»: запуск не прерывается, шаг ждёт и повторяется сам. Пользователь
      // видит это строкой над полем ввода, а не ошибкой в переписке.
      if(event.type==="run.retrying"){
        const wait=typeof event.waitSeconds==="number"&&event.waitSeconds>0?event.waitSeconds:1;
        const reason=tr(event.code==="RATE_LIMIT"?"agent.notice.retryRateLimit":event.code==="NETWORK"?"agent.notice.retryNetwork":"agent.notice.retryUnavailable");
        retryNoticeRef.current=true;
        setNotice(tr("agent.notice.retry",{reason,wait,attempt:event.attempt??1,attempts:event.attempts??1}),{tone:"warning",sticky:true});
      }
      if(event.type==="tool.started"&&event.name&&!isAgentInternalTool(event.name)){
        const name=event.name;
        const id=event.toolCallId??nextId();
        // Текст этого шага, после которого модель ещё зовёт инструменты, — ход работы, а не
        // ответ. Помечаем сразу: иначе «готово» на середине запуска читается как результат.
        updateMessages(current=>{
          const last=current.at(-1);
          if(last?.role!=="assistant"||!last.content.trim()||last.interim)return current;
          return [...current.slice(0,-1),{...last,interim:true}];
        });
        // Агент запускает предпросмотр — панель открывается сразу, не дожидаясь, пока человек
        // найдёт стрелку в шапке. На десктопе она и так на месте, на телефоне это шторка.
        if(name==="preview.start")onPreviewStarted?.();
        // ui.render показывает интерфейс сразу, а не после финального текста: аргументы вызова
        // уже проверены сервером, но клиент повторяет разбор, чтобы не рисовать мусор из истории.
        // Каждый вызов занимает свой слот: второй ui.render дополняет первый, а не затирает его.
        if(name==="ui.render"){
          const blocks=parseUiBlocks(event.input);
          if(blocks)updateLiveUi(current=>upsertLiveUiCall(current,id,blocks));
        }
        // Где в ленте показать действие: после последней реплики с текстом (запрос,
        // промежуточный или финальный ответ), перед следующим ответом агента.
        const anchorIndex=lastSettledMessageIndex(messagesRef.current);
        // Publishing the plan already updates the plan card, so it is not repeated here.
        if(name!=="plan.update")updateActions(current=>{
          const before=contentBefore(current,name,event.input);
          return [...current,{id,name,target:actionTarget(name,event.input).slice(0,160),status:"running",startedAt:Date.now(),input:event.input,live:true,anchorIndex,...(before!==undefined?{before}:{})}];
        });
      }
      if(event.type==="tool.finished"&&event.name&&!isAgentInternalTool(event.name)){
        const id=event.toolCallId??"";
        const output=event.output as {error?:unknown;ok?:unknown}|null;
        const status=actionStatusOf(output);
        const failed=status==="failed";
        updateActions(current=>current.map(action=>action.id===id?{...action,status,durationMs:Date.now()-action.startedAt,output:event.output}:action));
        // Предпросмотр уже поднялся: открытая панель перечитывает статус и показывает кадр
        // без нажатия «Обновить».
        if(event.name==="preview.start"&&!failed)onPreviewStarted?.();
        // Невалидный ui.render убирает только свои блоки; успешный соседний вызов остаётся.
        if(event.name==="ui.render"&&failed)updateLiveUi(current=>removeLiveUiCall(current,id));
        // Картинки, ролики и финальные снимки лента показывает сама по результату
        // инструмента (`shownInChat`): результат уже лежит в действии, отдельное состояние не нужно.
      }
      // Ревьюер — отдельный шаг сервера, а не вызов инструмента, но в ленте действий он
      // выглядит как обычное действие: видно, что запуск не завис, а проверяет изменения.
      if(event.type==="review.started"){
        const id=event.reviewId??nextId();
        const anchorIndex=lastSettledMessageIndex(messagesRef.current);
        updateActions(current=>current.some(action=>action.id===id)?current:[...current,{
          id,name:"agent.review",target:"",status:"running",startedAt:Date.now(),live:true,anchorIndex,
        }]);
      }
      if(event.type==="review.finished"){
        const id=event.reviewId??"";
        const status=event.reviewStatus==="passed"?"done":"failed";
        const output={verdict:event.reviewStatus,summary:event.reviewSummary};
        updateActions(current=>current.map(action=>action.id===id?{...action,status,durationMs:Date.now()-action.startedAt,output}:action));
      }
      if(event.type==="plan.updated"&&event.plan)updatePlan(event.plan);
      if(event.type==="secret.requested"&&event.requestId&&event.variable){
        // Агент просит ключ: карточка в чате показывает только имя переменной, файл и причину;
        // значение вводит пользователь, и в переписку оно не попадает.
        recoveredSecretRef.current=null;
        setSecretPrompt({requestId:event.requestId,variable:event.variable,purpose:event.purpose??"",file:event.file??".env.local"});
        setSecretValue("");setSecretError("");
      }
      if(event.type==="access.requested"&&event.requestId&&event.name&&event.fields?.length){
        // Поля провайдера — в чате, а не в модальном окне поверх переписки: человек видит,
        // какой шаг ждёт, и после сохранения агент продолжает сам.
        setAccessPrompt({
          requestId:event.requestId,
          kind:event.kind??"cloud",
          provider:event.provider??"",
          name:event.name,
          purpose:event.purpose??tr("agent.access.defaultPurpose"),
          fields:event.fields,
          steps:event.steps??[],
          ...(event.keyUrl?{keyUrl:event.keyUrl}:{}),
          ...(event.docsUrl?{docsUrl:event.docsUrl}:{}),
          verificationNote:event.verificationNote??"",
          writes:Boolean(event.writes),
          defaultAllowWrites:event.defaultAllowWrites===true,
        });
        setAccessValues({});setAccessVisible({});setAccessError("");setAccessBusy(false);
        setAccessWrites(event.defaultAllowWrites===true);
      }
      if(event.type==="question.asked"&&event.requestId&&event.question&&event.options?.length){
        // Агент спрашивает о выборе: окно выезжает над полем ввода, а запуск стоит и ждёт ответа.
        setQuestionPrompt({
          requestId:event.requestId,question:event.question,options:event.options,
          multiSelect:Boolean(event.multiSelect),
          ...(event.maxSelections===undefined?{}:{maxSelections:event.maxSelections}),
          allowCustom:event.allowCustom!==false,
          ...(event.approval?{approval:event.approval}:{}),
        });
        setQuestionError("");setQuestionBusy(false);
      }
      if(event.type==="changes.created"&&event.checkpoint){
        // Задача записана в историю проекта. Отправка на GitHub — только по кнопке пользователя.
        // Карточка ставится к последнему ответу агента, а не отдельной строкой в конце чата:
        // следующее сообщение не должно её стирать.
        const index=lastAssistantIndex(messagesRef.current);
        if(index>=0)setCheckpointNotices(current=>new Map(current).set(index,{
          sha:event.checkpoint!.sha,shortSha:event.checkpoint!.shortSha,
          subject:event.checkpoint!.subject,filesChanged:event.checkpoint!.filesChanged,
        }));
        setRollbackTarget(null);
      }
      if(event.type==="run.completed"){
        pendingStepRef.current=false;completedRef.current=true;contextCompactionsRef.current=0;
        // Карточки запуска переезжают в готовый ответ: живой ряд не должен висеть отдельной
        // строкой под текстом до следующего сообщения. Если ответа агента нет, им некуда
        // переехать, и они остаются в живом ряду.
        const blocks=flattenLiveUi(liveUiRef.current);
        if(blocks.length&&lastAssistantIndex(messagesRef.current)>=0){
          updateMessages(current=>handOverUiBlocks(current,blocks));
          updateLiveUi(()=>[]);
        }
        endRun(socket,{drain:true});onChanged();refreshReasoningSupport()
      }
      if(event.type==="run.failed"){
        // Переполнение контекста — не ответ пользователю, а внутренняя деталь запуска. Сервер
        // уже сокращает старые шаги; панель повторяет запуск сама, чтобы человек видел работу,
        // а не строку валидатора провайдера. После двух попыток остаётся понятная кнопка.
        const overflow=event.code==="CONTEXT_OVERFLOW"||event.code==="TOO_MANY_MESSAGES";
        if(overflow){
          const attempt=contextCompactionsRef.current+1;
          if(attempt<=MAX_CONTEXT_COMPACTIONS){
            contextCompactionsRef.current=attempt;
            endRun(socket,{drain:false,keepStepAnswer:true,notice:tr("agent.notice.compacting")});
            cancelAutoResume();
            autoResumeTimerRef.current=window.setTimeout(()=>{
              autoResumeTimerRef.current=null;
              startRun(null,{resumeReason:"контекст диалога переполнен: старые шаги автоматически сокращены, продолжай с того же места и не начинай задачу заново",auto:true});
            },700);
            return;
          }
          const text=tr("agent.notice.compactedLong");
          updateMessages(current=>{
            const next=[...current];
            const last=next.at(-1);
            if(last?.role==="assistant"&&!last.content)next[next.length-1]={...last,content:text};
            else next.push({role:"assistant",content:text});
            return next;
          });
          endRun(socket,{drain:false,notice:tr("agent.notice.compacted"),resume:{
            reason:"контекст диалога переполнен после автоматического сокращения",
            label:tr("agent.resume.compacted"),
          }});
          return;
        }
        updateMessages(current=>[...current,{role:"assistant",content:tr("agent.notice.errorPrefix")+(event.error??tr("agent.notice.unknownError"))}]);
        endRun(socket,{drain:false,notice:tr("agent.notice.failed"),resume:{
          reason:"запуск был остановлен ошибкой: "+(event.error??"неизвестная ошибка").slice(0,160),
          label:tr("agent.notice.errorBody"),
        }});
      }
      if(event.type==="error"){
        const errorMsg = event.error ?? tr("agent.notice.unknownError");
        const isStorageLimit = event.code === "STORAGE_LIMIT_REACHED";
        const isDailyQuota = event.code === "DAILY_QUOTA_EXCEEDED";
        // Кредиты тарифа: сброс не сегодня, а с первого числа месяца, поэтому подсказка другая.
        const isCreditBudget = event.code === "CREDIT_BUDGET_EXHAUSTED" || event.code === "TOKEN_BUDGET_EXHAUSTED";
        // Свободных мест нет: запуск не начался. Это не «ошибка проекта» и не повод продолжать —
        // единственное, что человеку нужно знать, — что платформа загружена и стоит попробовать позже.
        const isBusy = event.code === "PLATFORM_BUSY" || event.code === "SERVER_BUSY";
        // One account runs one agent at a time, so a second tab or project is turned away.
        const isAccountBusy = event.code === "RUN_ALREADY_ACTIVE";
        // Сервер снял зависший запуск: это не ошибка проекта и не занятость аккаунта, а
        // защита от вечного ожидания. Продолжение доступно с того же шага.
        const isIdleTimeout = event.code === "RUN_IDLE_TIMEOUT";
        // Проект уже занят агентом или терминалом: это не ошибка запуска, а блокировка
        // совместной работы. Обновляем состояние, чтобы панель сразу показала занятость.
        const isProjectBusy = event.code === "PROJECT_OPERATION_BUSY";
        if(isProjectBusy)onCollaborationRefresh?.();
        const quotaKind = isStorageLimit ? "storage" : isCreditBudget ? "credits" : isDailyQuota ? "daily" : null;
        updateMessages(current=>[...current,{role:"assistant",content:(quotaKind==="storage"?tr("agent.notice.storagePrefix"):quotaKind==="credits"?tr("agent.notice.creditsPrefix"):quotaKind==="daily"?tr("agent.notice.dailyPrefix"):isAccountBusy?tr("agent.notice.accountBusyPrefix"):isIdleTimeout?tr("agent.notice.idlePrefix"):isBusy?"":tr("agent.notice.errorPrefix"))+errorMsg}]);
        if(quotaKind)setQuotaNotice(quotaKind);
        // Тариф и очередь аккаунта требуют не «Продолжить», а действия с тарифом или ожидания: у этих
        // отказов запуск даже не начался, и кнопка продолжения только запутала бы. Зависший запуск,
        // наоборот, можно продолжить с сохранённого шага.
        const resumable=!quotaKind&&!isAccountBusy&&!isBusy&&!isProjectBusy;
        endRun(socket,{drain:false,notice:quotaKind==="storage"?tr("agent.notice.storageLine"):quotaKind==="credits"?tr("agent.notice.creditsLine"):quotaKind==="daily"?tr("agent.notice.dailyLine"):isAccountBusy?tr("agent.notice.accountBusyLine"):isIdleTimeout?tr("agent.notice.idleLine"):isBusy?tr("agent.notice.busyLine"):isProjectBusy?tr("collaboration.agent.busy"):tr("agent.notice.stopped"),...(resumable?{resume:{reason:"запуск был отклонён сервером: "+errorMsg.slice(0,160),label:tr("agent.notice.serverRejected")}}:{})});
      }
    },()=>drop());
      socketRef.current=socket;
      // Обрыв виден и как ошибка, и как закрытие: сервер отдаёт "connection closed before
      // receiving a handshake response" без ошибки, поэтому считаем и close.
      socket.addEventListener("close",()=>drop());
      socket.addEventListener("open",()=>{
        // Тикет на первое сообщение: без него сервер закроет сокет кодом WS_TICKET_REQUIRED.
        void fetchWsTicket().then(ticket=>{
          if(closedByUsRef.current||socketRef.current!==socket||socket.readyState!==WebSocket.OPEN)return;
          opened=true;
          setReconnect(null);
          socket.send(JSON.stringify({type:"agent.run",ticket,request:{projectId,conversationId,messages:history,mode:modeRef.current,reasoning:reasoningRef.current,webSearch:webSearchRef.current,browserCheck:browserCheckRef.current,...(planningRef.current&&modeRef.current==="planner"?{planning:true}:{}),...(modelIdRef.current?{model:modelIdRef.current}:{}),...(resuming?{resume:{reason:options.resumeReason}}:{}),appendUserMessages:resuming?[]:[content]}}));
        }).catch(()=>{
          // Не получили тикет — закрываем сокет: close handler повторит попытку или покажет ошибку.
          try{socket.close()}catch{}
        });
      },{once:true});

      /**
       * Обрыв соединения. Пока сокет не открылся, это состояние сети — панель сама повторяет попытки.
       * Если связь потеряна во время работы, сервер продолжает запуск в фоне ещё пять минут:
       * панель не начинает второй прогон, а ждёт готовый ответ в разговоре и подтягивает его.
       */
      function drop(){
        if(settled||closedByUsRef.current||completedRef.current||socketRef.current!==socket)return;
        settled=true;
        // Ожидание лимита оборвалось вместе с соединением: следующее уведомление своё.
        retryNoticeRef.current=false;
        if(!opened&&attempt<maxAttempts){
          setReconnect({attempt:attempt+1,max:maxAttempts});
          window.setTimeout(()=>{if(!closedByUsRef.current&&socketRef.current===socket)connect(attempt+1)},700*(attempt+1)*(attempt+1));
          return;
        }
        socketRef.current=null;
        if(!opened){
          setReconnect(null);
          endRun(null,{drain:false,notice:tr("agent.notice.lost"),resume:{reason:"не удалось подключиться к серверу",label:tr("agent.resume.lost")}});
          return;
        }
        // Сокет мёртв: запуск на сервере продолжается без него. Держим состояние работы и
        // перечитываем разговор, пока сервер не скажет, что запуск закончился.
        setReconnect(null);
        setNotice("");
        waitForDetachedRun();
      }
    };
    connect(0);
  }

  /**
   * Запуск закончился: если последним, что сказала модель, был текст шага с инструментами,
   * другого ответа уже не будет — этот текст и есть результат. Более ранние шаги остаются
   * свёрнутыми: у них есть ответ после них.
   */
  function releaseStepAnswer(){
    updateMessages(current=>{
      for(let index=current.length-1;index>=0;index--){
        const message=current[index]!;
        if(message.role!=="assistant"||!message.content.trim())continue;
        if(!message.interim)return current;
        const next=[...current];
        next[index]={...message,interim:undefined};
        return next;
      }
      return current;
    });
  }

  /**
   * Перед автоматическим продолжением проверяем сохранённую сессию: если запуск успел
   * завершиться на сервере, пока сокет молчал, продолжать нечего — показываем готовый ответ.
   * Последняя реплика без вызовов инструментов — это finishRun, то есть законченный запуск.
   */
  async function finishedRunOnServer(){
    // Пока шёл запрос, человек мог нажать «Продолжить»: тогда чужой ответ не должен
    // перезаписывать сообщения нового запуска.
    if(socketRef.current)return false;
    try{
      const conversation=await getConversation(conversationId,projectId,{limit:snapshotHistoryLimit()});
      if(socketRef.current||conversation.running)return false;
      const stored=Array.isArray(conversation.messages)?conversation.messages:[];
      if(!lastAnswerIsFinal(stored))return false;
      applyStoredConversation(conversation);
      onChanged();
      return true;
    }catch{return false}
  }

  /** Автопродолжение после обрыва: только если сервер ещё не закончил работу. */
  async function resumeUnlessFinished(reason:string){
    if(socketRef.current)return;
    if(await finishedRunOnServer()){
      endRun(null,{drain:false});
      return;
    }
    startRun(null,{resumeReason:reason,auto:true});
  }

  /**
   * Конец запуска: панель выходит из состояния «работает» и решает, что показать дальше.
   * `resume` включает кнопку «Продолжить» — так завершается любой остановленный запуск, кроме
   * успешного: история и план уже сохранены, поэтому продолжение начинается с того же места.
   */
  function endRun(socket:WebSocket|null,options:{drain:boolean;notice?:string;resume?:{reason:string;label:string};keepStepAnswer?:boolean}){
    closedByUsRef.current=true;
    cancelDetachedWait();
    // При автоматическом продолжении последний текст остаётся ходом работы: иначе он стал бы
    // ответом, а следом пришёл бы второй ответ на ту же задачу.
    if(!options.keepStepAnswer)releaseStepAnswer();
    if(socket&&socketRef.current===socket)socketRef.current=null;
    if(socket)try{socket.close()}catch{}
    setRunning(false);
    onCollaborationRefresh?.();
    // Запуск кончился — окна ключа, доступа и вопроса закрываются вместе с ним: запросы уже неактуальны.
    clearSecretPrompt();
    clearAccessPrompt();
    clearQuestionPrompt();
    setReconnect(null);
    settleActions();
    setResume(options.resume??null);
    if(options.notice)setNotice(options.notice,{sticky:true});
    if(!options.drain)return;
    // The queue keeps working while the agent is busy, so a finished task hands over
    // to the next message without the user having to press anything.
    const next=queueRef.current[0];
    if(!next)return;
    queueRef.current=queueRef.current.slice(1);
    setQueue(queueRef.current);
    startRun(next);
  }

  /**
   * Stops the run in flight; the server aborts its work when the socket closes. `resume: false` is for
   * the case where another message is starting right away: a continuation button there would point at
   * a run the user has already replaced.
   */
  function interrupt(options:{resume?:boolean}={}){
    closedByUsRef.current=true;
    cancelDetachedWait();
    releaseStepAnswer();
    const socket=socketRef.current;
    // Если сокета уже нет, запуск живёт на сервере в фоне: останавливаем его отдельным запросом.
    const detached=!socket&&running;
    socketRef.current=null;
    if(socket)try{socket.close(1000,"cancel")}catch{}
    if(detached)void stopConversationRun(conversationId,projectId).catch(()=>{});
    setRunning(false);
    clearSecretPrompt();
    clearAccessPrompt();
    clearQuestionPrompt();
    setReconnect(null);
    settleActions();
    setResume(options.resume===false?null:{reason:"пользователь остановил запуск вручную",label:tr("agent.notice.stoppedByUser")});
    updateMessages(current=>{
      const next=[...current];
      const last=next.at(-1);
      // Останавливать — не значит стирать уже сказанное: текст, размышления и их блоки остаются
      // в сообщении, к ним только добавляется пометка. Иначе незаконченный ответ и ход мыслей
      // пропадали бы в момент нажатия «Стоп».
      if(last?.role==="assistant")next[next.length-1]={...last,content:last.content?last.content+tr("agent.notice.stoppedMarker"):tr("agent.notice.stoppedBody")};
      return next;
    });
  }

  function stop(){
    if(!running)return;
    interrupt();
    setNotice(queueRef.current.length?tr("agent.notice.queueWaiting"):tr("agent.notice.stoppedResume"),{sticky:true});
  }

  /** Продолжение прерванного запуска: без нового сообщения и с пометкой для модели. */
  function continueRun(){
    if(running||!resume)return;
    // Окно ключа от прерванного запуска могло остаться без ответа. Если человек нажал
    // «Продолжить», не сохранив значение, модель должна запросить ключ снова: из истории
    // незавершённый вызов инструмента вычищается как не имеющий результата.
    const recovered=recoveredSecretRef.current;
    const secret=secretPrompt??interruptedSecretRequest(messagesRef.current);
    // Причина сервера ограничена 300 символами, а имя переменной и файл уже занимают место.
    // Продолжение и так помечено сервером как resume, поэтому в этом случае говорит только ключ.
    const reason=recovered
      ? (recovered.status==="saved"
        ? "ключ "+recovered.variable+" уже сохранён пользователем в "+recovered.file+": используй process.env и не запрашивай его снова"
        : "ключ "+recovered.variable+" пропущен пользователем: не запрашивай его снова и продолжи без него")
      : secret
        ? "ключ "+secret.variable+" так и не сохранён: запроси его снова через secrets.request"
        : resume.reason;
    startRun(null,{resumeReason:reason});
    recoveredSecretRef.current=null;
  }

  /** Остановка другим сообщением: кнопка продолжения относилась бы к уже заменённому запуску. */
  function interruptForNewRun(){
    if(running)interrupt({resume:false});
  }

  /**
   * Подтверждение плана — это и есть команда агенту: кнопка переводит его из планировщика в
   * разработчика и отправляет утверждённый список шагов следующим сообщением. Пока агент работает
   * или плана нет, кнопка недоступна, поэтому случайно переключить режим нельзя.
   */
  function approvePlan(){
    if(!plan||!plan.items.length||running)return;
    const steps=plan.items.map((item,index)=>(index+1)+". "+item.title+(item.note?" — "+item.note:"")).join("\n");
    chooseMode("developer");
    startRun({text:"План утверждён. Переключаюсь в режим разработчика: выполни утверждённый план по шагам, отмечай прогресс через plan.update и проверь результат.\n\n"+steps,attachments:[]});
  }

  /**
   * Кнопка окна планирования: утверждает резюме и открывает обычный чат уже в режиме
   * разработчика. Флаг снимается до запуска, иначе следующий запрос снова попросил бы только план.
   */
  function startDevelopment(){
    if(running)return;
    planningRef.current=false;
    setPlanning(false);
    forgetPlanning(conversationId);
    if(plan?.items.length){
      approvePlan();
      return;
    }
    // Планировщик закончил без резюме: не держим человека в пустом окне — открываем обычный
    // чат в режиме разработчика, где он может сразу описать задачу.
    chooseMode("developer");
    setResume(null);
  }

  /**
   * Пропуск планирования — не ошибка: человек может сразу перейти к делу. Остановленный
   * планировщик не продолжит задавать вопросы поверх обычного чата.
   */
  function skipPlanning(){
    if(questionBusy)return;
    planningRef.current=false;
    setPlanning(false);
    forgetPlanning(conversationId);
    if(running)interrupt({resume:false});
    else setResume(null);
    chooseMode("developer");
  }

  /**
   * Длинная вставка становится файлом в том же хранилище, что и картинки: сообщение остаётся
   * коротким, полный текст агент читает по ссылке, а человек может удалить файл во вкладке
   * «Вложения». Ошибка загрузки не отправляет текст: иначе он молча обрежется на сервере.
   */
  async function uploadPastedText(text:string):Promise<Attachment>{
    const stamp=new Date().toISOString().slice(0,16).replace(/[-:T]/g,"");
    const name="vstavka-"+stamp+".txt";
    try{
      const file=new File([text],name,{type:"text/plain;charset=utf-8"});
      const result=await uploadProjectMedia(projectId,file);
      return {id:result.key,name,path:result.publicUrl,bytes:result.bytes,image:false,remote:true};
    }catch{
      // Бакет не настроен или не отвечает: текст всё равно не теряется, он ложится в проект
      // (`uploads/`), и агент читает его обычным путём через fs.read.
      const result=await uploadProjectFile(projectId,{name,data:await readAsBase64(new Blob([text]))});
      return {id:result.path,name:result.name,path:result.path,bytes:result.bytes,image:false};
    }
  }

  async function send(){
    const draft=prompt.trim();
    if(readOnly||operationBlocked){onCollaborationRefresh?.();return}
    if(!draft||!loaded||uploading)return;
    let text=draft;
    let pending=attachments;
    if(text.length>PASTE_FILE_CHARS){
      const chars=text.length;
      setUploading(true);
      setNotice(tr("agent.notice.pasteSaving"),{tone:"action",sticky:true});
      try{
        const attachment=await uploadPastedText(text);
        pending=[...attachments,attachment];
        text=text.slice(0,PASTE_KEEP_CHARS)+"\n\n"+tr("agent.notice.pasteInFile",{name:attachment.name,chars});
      }catch(error){
        setNotice(tr("agent.notice.pasteFailed",{error:error instanceof Error?error.message:String(error)}),{tone:"error",sticky:true});
        return;
      }finally{setUploading(false)}
    }
    const item:QueuedMessage={id:nextId(),text,attachments:pending};
    setPrompt("");
    setAttachments([]);
    if(running){
      queueRef.current=[...queueRef.current,item];
      setQueue(queueRef.current);
      return;
    }
    startRun(item);
  }

  /** Действие интерактивного блока: это обычный текст следующего сообщения агенту. */
  function sendUiAction(text:string){
    const value=text.trim();
    if(!value||!loaded||running)return;
    startRun({text:value,attachments:[]});
  }

  function sendQueuedNow(id:string){
    const item=queueRef.current.find(entry=>entry.id===id);
    if(!item)return;
    queueRef.current=queueRef.current.filter(entry=>entry.id!==id);
    setQueue(queueRef.current);
    interruptForNewRun();
    startRun(item);
  }

  function removeQueued(id:string){
    queueRef.current=queueRef.current.filter(entry=>entry.id!==id);
    setQueue(queueRef.current);
  }

  /**
   * Значение ключа уходит отдельным запросом прямо в песочницу проекта: агент получает только
   * подтверждение. Поэтому оно не появляется ни в переписке, ни в событиях запуска.
   */
  async function saveSecret(){
    const prompt=secretPrompt;
    if(!prompt||secretBusy||!secretValue.trim())return;
    const value=secretValue;
    setSecretBusy(true);setSecretError("");
    try{
      const result=await submitProjectSecret(projectId,prompt.requestId,value);
      clearSecretPrompt();
      if(result.delivered===false){
        // Запуск, который ждал ключ, уже остановлен перезагрузкой: значение сохранено, но
        // продолжить его должен человек кнопкой — сама панель новый запуск не начинает.
        recoveredSecretRef.current={variable:prompt.variable,file:prompt.file,status:"saved"};
        setResume({reason:"ключ сохранён после перезагрузки",label:tr("agent.notice.secretSavedResume")});
        setNotice(tr("agent.notice.secretSavedStopped",{file:prompt.file}),{tone:"action"});
      }else{
        setNotice(tr("agent.notice.secretSaved",{file:prompt.file}),{tone:"action"});
      }
    }catch(error){
      setSecretError(error instanceof Error?error.message:tr("agent.notice.secretFailed"));
    }finally{
      // Значение не остаётся в поле даже после ошибки: повторный ввод дешевле утечки.
      setSecretValue("");setSecretBusy(false);
    }
  }

  /** Отмена: агент получает отказ и продолжает без ключа, а не ждёт до таймаута. */
  async function cancelSecret(){
    const prompt=secretPrompt;
    if(!prompt)return;
    clearSecretPrompt();
    if(prompt.recovered){
      recoveredSecretRef.current={variable:prompt.variable,file:prompt.file,status:"skipped"};
      setResume({reason:"запрос ключа закрыт после перезагрузки",label:tr("agent.notice.secretCancelledResume")});
    }
    try{await cancelProjectSecret(projectId,prompt.requestId)}catch{}
  }

  /**
   * Доступ уходит на сервер тем же путём, что и карточка интеграции: поля проверяются у
   * провайдера, сохраняются зашифрованными, а агенту возвращается только подтверждение.
   * Ошибка проверки оставляет карточку открытой — человек исправит поле, не начиная заново.
   */
  async function saveAccess(){
    const prompt=accessPrompt;
    if(!prompt||accessBusy)return;
    const missing=prompt.fields.find(field=>!field.optional&&!accessValues[field.key]?.trim());
    if(missing){setAccessError(tr("agent.notice.fieldRequired",{label:missing.label}));return;}
    setAccessBusy(true);setAccessError("");
    try{
      const values=Object.fromEntries(prompt.fields.map(field=>[field.key,(accessValues[field.key]??"").trim()]));
      const saved=await submitProjectAccess(projectId,prompt.requestId,values,prompt.writes?accessWrites:undefined);
      setAccessPrompt(null);
      setAccessValues({});
      setAccessVisible({});
      setNotice(saved.delivered
        ?tr("agent.notice.accessSaved",{name:prompt.name})
        :tr("agent.notice.accessSavedStopped",{name:prompt.name}),{tone:"action"});
    }catch(error){
      setAccessError(error instanceof Error?error.message:tr("agent.notice.accessFailed"));
    }finally{setAccessBusy(false)}
  }

  /** Отказ от доступа: агент узнаёт сразу и продолжает с тем, что уже есть. */
  async function cancelAccess(){
    const prompt=accessPrompt;
    if(!prompt)return;
    clearAccessPrompt();
    try{await cancelProjectAccess(projectId,prompt.requestId)}catch{}
  }

  /**
   * Ответ на вопрос агента уходит отдельным запросом: запуск уже открыт и ждёт ровно этот ответ,
   * поэтому окно закрывается только после подтверждения сервера, а ошибка остаётся в окне.
   */
  async function answerQuestion(answer:{selected:string[];custom?:string}){
    const prompt=questionPrompt;
    if(!prompt||questionBusy)return;
    setQuestionBusy(true);setQuestionError("");
    try{
      await answerProjectQuestion(projectId,prompt.requestId,answer);
      setQuestionPrompt(null);
    }catch(error){
      setQuestionError(error instanceof Error?error.message:String(error));
    }finally{setQuestionBusy(false)}
  }

  /** Пропуск: агент получает отказ и выбирает разумный вариант сам, а не ждёт таймаута. */
  async function skipQuestion(){
    const prompt=questionPrompt;
    if(!prompt)return;
    clearQuestionPrompt();
    try{await skipProjectQuestion(projectId,prompt.requestId)}catch{}
  }

  /** Снятие ещё не отправленного вложения: объект в бакете не должен остаться сиротой. */
  async function removeAttachment(attachment:Attachment){
    setAttachments(current=>current.filter(item=>item.id!==attachment.id));
    if(!attachment.remote)return;
    try{
      // Файл ещё не отправлен, поэтому ссылок на него в проекте быть не может: проверка
      // исходников здесь только задерживала бы снятие вложения.
      await deleteUploadedMedia(projectId,attachment.id,true);
    }catch(error){
      setNotice(tr("agent.notice.attachmentStayed",{error:error instanceof Error?error.message:String(error)}),{tone:"error",sticky:true});
    }
  }

  async function pickFiles(files:FileList|null){
    if(!files?.length)return;
    setNotice("");
    setUploading(true);
    const uploaded:Attachment[]=[];
    const messages:string[]=[];
    let failedUpload=false;
    try{
      for(const file of Array.from(files)){
        try{
          const prepared=await shrinkImage(file);
          const image=prepared.blob.type.startsWith("image/")||/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(prepared.name);
          const useMedia=file.size>MEDIA_UPLOAD_BYTES||prepared.blob.size>MEDIA_UPLOAD_BYTES;
          if(useMedia){
            // Файл не проходит через JSON: браузер кладёт его в публичный бакет частями.
            // Подпись в списке вложений и так показывает результат, поэтому после загрузки
            // ничего не пишем под чатом: сообщение про хранилище и сжатие только мешало.
            const mediaFile=new File([prepared.blob],prepared.name,{type:prepared.blob.type||"application/octet-stream"});
            const result=await uploadProjectMedia(projectId,mediaFile,(done,total)=>setNotice(tr("agent.notice.uploading",{name:file.name,percent:Math.round(done/total*100)}),{tone:"progress",sticky:true}));
            uploaded.push({id:result.key,name:prepared.name,path:result.publicUrl,bytes:result.bytes,image,remote:true});
            continue;
          }
          const data=await readAsBase64(prepared.blob);
          const result=await uploadProjectFile(projectId,{name:prepared.name,data});
          uploaded.push({id:result.path,name:result.name,path:result.path,bytes:result.bytes,image});
        }catch(error){
          failedUpload=true;
          messages.push(file.name+": "+(error instanceof Error?error.message:tr("agent.notice.uploadFailed")));
        }
      }
      if(uploaded.length)setAttachments(current=>[...current,...uploaded]);
      // Проект из файлов сначала разбирается: человек сразу видит, что запуск не начнётся
      // вслепую, а агент сверит стек и возможности тарифа до установки зависимостей.
      if(uploaded.length&&looksLikeProjectUpload(uploaded))messages.push(tr("agent.notice.analyseProject"));
      if(messages.length)setNotice(messages.join(" · "),failedUpload?{tone:"error",sticky:true}:undefined);
      else setNotice("");
    }finally{
      setUploading(false);
      if(fileRef.current)fileRef.current.value="";
    }
  }

  /** Перетаскивание в поле ввода: тот же путь, что и кнопка «Прикрепить». */
  function dropFiles(event:ReactDragEvent){
    event.preventDefault();
    setDragActive(false);
    if(!loaded||uploading)return;
    void pickFiles(event.dataTransfer?.files??null);
  }

  // Gateway model ids carry a folder prefix (gpt://<folder>/<model>), so the chip shows
  // the model itself and the tooltip keeps the full id.
  // На бесплатном тарифе модель платформы — это цепочка бесплатной модели и её резерва.
  // Конкретное имя здесь показывать нельзя: от шага к шагу оно может меняться, а для человека
  // это один агент NestDev.
  const freeModel=modelInfo?.source==="platform"&&modelInfo.freeModel===true;
  // У платформенной модели ID не показываем даже в запасе: имя поставщика и модели — не для панели.
  const modelName=modelInfo?.displayName||(freeModel?"NestDev Air":modelInfo?(modelInfo.source==="platform"?t("agent.model.platform"):modelInfo.model.split("/").pop()||t("agent.model.none")):t("agent.model.detecting"));
  const modelDetails=freeModel?"":[modelInfo?.provider,modelInfo?.model].filter(Boolean).join(" · ");
  const modelTitle=freeModel
    ?t("agent.model.airTitle")
    :!modelInfo
      ?t("agent.model.titleEmpty")
      :modelInfo.source==="platform"
        ?t("agent.model.titlePlatform",{name:modelInfo.description?modelInfo.displayName+" · "+modelInfo.description:modelInfo.displayName||t("agent.model.platform")})
        :modelInfo.model
          ?t("agent.model.titleProject",{details:modelDetails})
          :t("agent.model.titleMissing");

  // Tool results are part of the stored history but not of the transcript; the action
  // list is built from them instead.
  const visibleMessages=useMemo(()=>transcriptMessages(messages),[messages]);
  // Группы действий в ленте: сохранённые вызовы из истории и текущие вызовы из сокета.
  // Каждая группа встаёт после своей реплики: действия → промежуточный ответ → действия → ответ.
  const feed=useMemo(()=>buildAgentFeed({messages,liveActions:actions,running,messageTimes,runStartedAt}),[messages,actions,running,messageTimes,runStartedAt]);
  // Промежуточные ответы и действия завершённого запроса свёрнуты под кнопкой «Работал …».
  // Смена начала окна (подгрузка ранних сообщений или снимок) сдвигает индексы — раскрытые
  // ранее блоки работы сбрасываются вместе с ключом.
  const archiveView=useRunArchive(feed,conversationId+":"+historyStart);
  // Сохранённые интерактивные блоки привязаны к следующему ответу агента; при загрузке чата
  // они приходят из аргументов ui.render, а не из отдельного поля сообщения.
  const chatUi=useMemo(()=>chatUiByMessage(messages),[messages]);
  // Карточки точек истории лежат по индексу в полной истории, а в списке видны только реплики.
  // Сопоставление считается один раз на изменение переписки, а не ищется для каждой строки.
  const checkpointsByMessage=useMemo(()=>{
    const map=new Map<ChatMessage,CheckpointNotice>();
    messages.forEach((message,index)=>{
      const notice=checkpointNotices.get(index);
      if(notice)map.set(message,notice);
    });
    return map;
  },[messages,checkpointNotices]);
  // Несколько ui.render в одном ходе дополняют друг друга: flatten сохраняет порядок вызовов.
  const liveUiBlocks=useMemo(()=>flattenLiveUi(liveUi),[liveUi]);
  // Ответ, после которого тот же ход сказал ещё один, — промежуточный итог: он сворачивается,
  // чтобы два «готово» подряд не выглядели как два разных результата одной задачи.
  // Служебный автозапуск (шаблон, импорт, знакомство) остаётся в истории для модели, но человек
  // видит только смысл — идею проекта или короткую подпись. В закладки такие сообщения не идут:
  // это не запросы пользователя, и метка на каждый автозапуск только путала бы навигацию.
  const shownUserMessage=(content:string)=>publicUserMessage(content);
  const bookmarks=visibleMessages.flatMap((message,index)=>{
    if(message.role!=="user")return [];
    const shown=shownUserMessage(message.content);
    return shown.internal?[]:[{index,text:shown.text}];
  });

  /** Копирование готового ответа: текст целиком, без обрезания по видимой области. */
  async function copyAnswer(index:number,content:string){
    const ok=await copyText(content);
    if(!ok){
      setNotice(tr("agent.notice.copyFailed"),{tone:"error",sticky:true});
      return;
    }
    setNotice("");
    setCopiedMessage(index);
    if(copiedMessageTimer.current)window.clearTimeout(copiedMessageTimer.current);
    copiedMessageTimer.current=window.setTimeout(()=>setCopiedMessage(null),1800);
  }

  /** Круглая стрелка под репликой: отправляет тот же текст ещё раз, как будто его снова написали в поле ввода. */
  function resendUserMessage(_index:number,content:string){
    if(readOnly||operationBlocked){onCollaborationRefresh?.();return}
    if(!loaded||uploading)return;
    const shown=publicUserMessage(content);
    if(shown.internal)return;
    // Задачу из канваса отправляем исходным текстом: в переписке видна просьба, но модели
    // снова нужны селектор, координаты и снимок. Остальные реплики уходят тем, что видно.
    const text=canvasTaskComment(content)!==null?content:shown.text;
    const item:QueuedMessage={id:nextId(),text,attachments:attachmentsOfUserMessage(content)};
    setNotice("");
    if(running){
      queueRef.current=[...queueRef.current,item];
      setQueue(queueRef.current);
      return;
    }
    startRun(item);
  }

  /** Карандаш под репликой: возвращает её текст (и вложения) в поле ввода, чтобы поправить и отправить. */
  function editUserMessage(_index:number,content:string){
    if(readOnly||operationBlocked)return;
    const shown=publicUserMessage(content);
    if(shown.internal)return;
    setPrompt(shown.text);
    setAttachments(attachmentsOfUserMessage(content));
    window.requestAnimationFrame(()=>{
      const box=promptBoxRef.current;
      if(!box)return;
      box.focus({preventScroll:true});
      box.selectionStart=box.selectionEnd=box.value.length;
    });
  }

  /**
   * «В задачи» берёт из ответа только список дел: вступления, код и таблицы остаются в переписке.
   * Сервер сам отбрасывает дубли, поэтому повторное нажатие не плодит строки в TASKS.md.
   */
  async function answerToTasks(index:number,content:string){
    if(tasksMessage!==null)return;
    const items=parseTaskList(content);
    if(!items.length){
      setNotice(tr("agent.notice.noTasks"),{tone:"warning"});
      return;
    }
    setTasksMessage(index);
    try{
      const result=await addProjectTasks(projectId,{items});
      const added=result.added;
      setNotice(added
        ?trp("agent.tasks.added",added)+(result.skipped?tr("agent.notice.tasksSkipped",{count:result.skipped}):"")
        :tr("agent.notice.tasksExist"),added?{tone:"success"}:{tone:"info"});
    }catch(error){
      setNotice(tr("agent.notice.tasksFailed",{error:error instanceof Error?error.message:String(error)}),{tone:"error",sticky:true});
    }finally{
      setTasksMessage(null);
    }
  }

  // Карточка точки истории появляется под ответом; если человек читает последние сообщения,
  // прокручиваем к ней, но не выдёргиваем из архива выше.
  useEffect(()=>{
    if(!checkpointNotices.size)return;
    const box=messagesBoxRef.current;
    if(!box)return;
    const atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<160;
    if(atBottom)window.requestAnimationFrame(()=>{box.scrollTop=box.scrollHeight});
  },[checkpointNotices]);

  /** Точка для отката — состояние перед запуском этой карточки, а не сам последний коммит. */
  async function prepareRollback(notice:CheckpointNotice){
    if(rollbackBusy)return;
    setRollbackBusy(true);
    try{
      const overview=await getProjectChanges(projectId);
      const index=overview.checkpoints.findIndex(item=>item.sha===notice.sha);
      const previous=index>=0?overview.checkpoints[index+1]:overview.checkpoints[1];
      if(!previous){setNotice(tr("agent.notice.rollbackNothing"),{tone:"warning"});return}
      setRollbackTarget({sha:previous.sha,shortSha:previous.shortSha,cardSha:notice.sha});
    }catch(error){
      setNotice(tr("agent.notice.historyFailed",{error:error instanceof Error?error.message:String(error)}),{tone:"error",sticky:true});
    }finally{setRollbackBusy(false)}
  }

  async function rollbackChanges(){
    if(!rollbackTarget||rollbackBusy)return;
    const target=rollbackTarget;
    setRollbackBusy(true);
    try{
      await rollbackProjectChanges(projectId,target.sha);
      setRollbackTarget(null);
      // Карточка остаётся: это след запуска в переписке, а не временное уведомление.
      setNotice(tr("agent.notice.rolledBack",{sha:target.shortSha}),{tone:"success"});
      onChanged();
    }catch(error){
      setNotice(tr("agent.notice.rollbackFailed",{error:error instanceof Error?error.message:String(error)}),{tone:"error",sticky:true});
    }finally{setRollbackBusy(false)}
  }

  rowHandlersRef.current={
    copyAnswer:(index,content)=>void copyAnswer(index,content),
    answerToTasks:(index,content)=>void answerToTasks(index,content),
    resendUserMessage:(index,content)=>resendUserMessage(index,content),
    editUserMessage:(index,content)=>editUserMessage(index,content),
    sendUiAction:text=>sendUiAction(text),
    prepareRollback:notice=>void prepareRollback(notice),
    rollbackChanges:()=>void rollbackChanges(),
    cancelRollback:()=>setRollbackTarget(null),
    toggleWorked:index=>archiveView.toggleRun(index),
    onOpenChanges,
  };

  if(planning) return <PlanningRoom
    title={planningTitle}
    loaded={loaded}
    question={questionPrompt}
    questionBusy={questionBusy}
    questionError={questionError}
    onAnswer={answer=>void answerQuestion(answer)}
    onSkipQuestion={()=>void skipQuestion()}
    plan={plan}
    running={running}
    resume={resume}
    onContinue={continueRun}
    onStart={startDevelopment}
    onSkip={skipPlanning}
    onPlanItemsChange={replacePlanItems}
  />;

  const renderRow=(i:number,archived=false)=><MessageRow
    message={visibleMessages[i]!}
    index={i}
    live={running&&i===visibleMessages.length-1}
    workedMs={archived?undefined:feed.workSummary.get(i)}
    workedToggle={archived?false:feed.archives.has(i)}
    workedOpen={archived?false:archiveView.openRuns.has(i)}
    copied={copiedMessage===i}
    tasks={tasksMessage===i}
    tasksBusy={tasksMessage!==null}
    jumped={jumpedIndex===i}
    checkpoint={checkpointsByMessage.get(visibleMessages[i]!)}
    rollbackTarget={rollbackTarget??undefined}
    rollbackBusy={rollbackBusy}
    chatUi={chatUi}
    projectId={projectId}
    running={running}
    showAuthor={showAuthors}
    handlers={rowHandlersRef}
  />;

  return <section className="chat">
    {/* Переписка и её закладки. Полоска закладок — рядом со скроллом, а не в нём: у каждой метки
        своя точка в переписке, и она должна оставаться на месте при прокрутке. */}
    <div className="messages-wrap">
    <div className="messages" ref={messagesBoxRef} onScroll={trackMessagesScroll}>
      {historyStart>0&&<div className="messages-history-more">
        <button type="button" className="ghost-button" onClick={()=>void loadOlderMessages()} disabled={historyLoading}>
          {t(historyLoading?"agent.history.loading":"agent.history.loadOlder")}
        </button>
      </div>}
      {(feed.byAnchor.get(-1)??[]).filter(group=>!archiveView.hiddenGroups.has(group.id)).map(group=><AgentActionGroup key={group.id} group={group} headless={feed.archivedGroups.has(group.id)}/>)}
      {visibleMessages.map((_,i)=>{
        if(archiveView.hiddenMessages.has(i))return null;
        const archive=feed.archives.get(i);
        return <Fragment key={i}>
          {archive&&<RunWorkedToggle durationMs={archive.durationMs} open={archiveView.openRuns.has(i)} onToggle={()=>archiveView.toggleRun(i)}/>}
          {archive&&archiveView.openRuns.has(i)&&<RunArchiveBody archive={archive} feed={feed} renderMessage={index=>renderRow(index,true)}/>}
          {renderRow(i)}
          {(feed.byAnchor.get(i)??[]).filter(group=>!archiveView.hiddenGroups.has(group.id)).map(group=><AgentActionGroup key={group.id} group={group} headless={feed.archivedGroups.has(group.id)}/>)}
        </Fragment>;
      })}
      {liveUiBlocks.length>0&&<div className="message-row assistant ui-live-row">
        <div className="message-content">
          <UiBlocks blocks={liveUiBlocks} projectId={projectId} busy={running} onAction={sendUiAction}/>
        </div>
      </div>}
    </div>
    <ChatBookmarks
      containerRef={messagesBoxRef}
      items={bookmarks}
      onJump={jumpToMessage}
    />
    {/* Мгновенный возврат к концу переписки. Стоит внизу правой рельсы, по той же вертикали,
        что и её точки: не занимает место в строке вкладок и не перекрывает текст. */}
    {showScroll&&onScrollBottom&&<button type="button" className={"chat-scroll-bottom"+(writing?" is-live":"")} onClick={onScrollBottom} title={t("agent.scroll.title")} aria-label={t("agent.scroll.aria")}>
      <ArrowDownToLine size={14}/>
      {writing&&<i className="chat-scroll-bottom-dot" aria-hidden="true"/>}
    </button>}
    </div>

    {/* Ключ и доступ — прямо в переписке, над полем ввода: агент остановился на этом шаге,
        и человек должен видеть, что именно он ждёт. Значения отсюда уходят только на сервер. */}
    {secretPrompt&&<section className="chat-credential" role="group" aria-labelledby="chat-secret-title">
      <header className="chat-credential-head">
        <span className="chat-credential-icon"><KeyRound size={15}/></span>
        <div className="chat-credential-title">
          <span className="eyebrow">{t("agent.secret.eyebrow")}</span>
          <strong id="chat-secret-title">{secretPrompt.variable}</strong>
        </div>
        <button type="button" className="icon-button" onClick={()=>void cancelSecret()} title={t("agent.request.cancel")} aria-label={t("agent.request.cancel")}><X size={14}/></button>
      </header>
      <p className="chat-credential-lead">{secretPrompt.purpose||t("agent.secret.lead")}</p>
      <div className="chat-credential-target"><KeyRound size={12}/><code>{secretPrompt.variable}</code><span>→ {secretPrompt.file}</span></div>
      <label className="secret-field">
        <span>{t("agent.secret.value")}</span>
        <input
          type={secretVisible?"text":"password"}
          autoFocus
          autoComplete="new-password"
          spellCheck={false}
          value={secretValue}
          onChange={event=>setSecretValue(event.target.value)}
          onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();void saveSecret()}if(event.key==="Escape")void cancelSecret()}}
          placeholder={t("agent.secret.placeholder")}
          aria-label={secretPrompt.variable}
        />
        <button type="button" className="secret-toggle" onClick={()=>setSecretVisible(value=>!value)} title={t(secretVisible?"agent.secret.hide":"agent.secret.show")} aria-label={t(secretVisible?"agent.secret.hide":"agent.secret.show")} tabIndex={-1}>{secretVisible?<EyeOff size={14}/>:<Eye size={14}/>}</button>
      </label>
      <p className="chat-credential-note"><ShieldCheck size={12}/><span>{t("agent.secret.note.before")}<code>process.env</code>{t("agent.secret.note.after")}</span></p>
      {secretError&&<div className="connector-notice">{secretError}</div>}
      <footer className="chat-credential-actions">
        <span className="chat-credential-wait"><Sparkles size={11}/> {t(secretPrompt.recovered?"agent.secret.stopped":"agent.waiting")}</span>
        <button type="button" className="ghost-button" onClick={()=>void cancelSecret()} disabled={secretBusy}>{t("agent.question.skip")}</button>
        <button type="button" className="send-button chat-credential-save" onClick={()=>void saveSecret()} disabled={secretBusy||!secretValue.trim()}>{t(secretBusy?"common.saving":secretPrompt.recovered?"agent.secret.save":"agent.saveContinue")}</button>
      </footer>
    </section>}

    {accessPrompt&&<section className="chat-credential access-card" role="group" aria-labelledby="chat-access-title">
      <header className="chat-credential-head">
        <span className="chat-credential-icon access"><KeyRound size={15}/></span>
        <div className="chat-credential-title">
          <span className="eyebrow">{t("agent.access.eyebrow")}</span>
          <strong id="chat-access-title">{accessPrompt.name}</strong>
        </div>
        <button type="button" className="icon-button" onClick={()=>void cancelAccess()} title={t("agent.request.cancel")} aria-label={t("agent.request.cancel")}><X size={14}/></button>
      </header>
      <p className="chat-credential-lead">{accessPrompt.purpose}</p>
      {accessPrompt.steps.length>0&&<ol className="access-steps">
        {accessPrompt.steps.map((step,index)=><li key={index}>{step}</li>)}
      </ol>}
      {(accessPrompt.keyUrl||accessPrompt.docsUrl)&&<div className="access-links">
        {accessPrompt.keyUrl&&<a href={accessPrompt.keyUrl} target="_blank" rel="noreferrer">{t("agent.access.whereKey")} <ExternalLink size={10}/></a>}
        {accessPrompt.docsUrl&&<a href={accessPrompt.docsUrl} target="_blank" rel="noreferrer">{t("agent.access.docs")} <ExternalLink size={10}/></a>}
      </div>}
      <div className="access-fields">
        {accessPrompt.fields.map(field=>{
          const secret=Boolean(field.secret);
          const visible=Boolean(accessVisible[field.key]);
          return <label className="access-field" key={field.key}>
            <span>{field.label}{field.optional&&<small>{t("agent.access.optional")}</small>}</span>
            {field.multiline
              ? <textarea
                  rows={4}
                  autoComplete="off"
                  spellCheck={false}
                  value={accessValues[field.key]??""}
                  onChange={event=>setAccessValues(current=>({...current,[field.key]:event.target.value}))}
                  placeholder={field.placeholder}
                  aria-label={field.label}
                />
              : <span className="access-input-wrap">
                  <input
                    type={secret&&!visible?"password":"text"}
                    autoComplete="off"
                    spellCheck={false}
                    value={accessValues[field.key]??""}
                    onChange={event=>setAccessValues(current=>({...current,[field.key]:event.target.value}))}
                    placeholder={field.placeholder}
                    aria-label={field.label}
                  />
                  {secret&&<button type="button" className="secret-toggle" onClick={()=>setAccessVisible(current=>({...current,[field.key]:!current[field.key]}))} title={t(visible?"agent.secret.hide":"agent.secret.show")} aria-label={t(visible?"agent.secret.hide":"agent.secret.show")} tabIndex={-1}>{visible?<EyeOff size={14}/>:<Eye size={14}/>}</button>}
                </span>}
          </label>;
        })}
      </div>
      {accessPrompt.writes&&<label className="access-writes">
        <input type="checkbox" checked={accessWrites} onChange={event=>setAccessWrites(event.target.checked)}/>
        <span><strong>{t("agent.access.writesTitle")}</strong><small>{t("agent.access.writesHint")}</small></span>
      </label>}
      <p className="chat-credential-note"><ShieldCheck size={12}/><span>{accessPrompt.verificationNote||t("agent.access.note")}</span></p>
      {accessError&&<div className="connector-notice">{accessError}</div>}
      <footer className="chat-credential-actions">
        <span className="chat-credential-wait"><Sparkles size={11}/> {t("agent.waiting")}</span>
        <button type="button" className="ghost-button" onClick={()=>void cancelAccess()} disabled={accessBusy}>{t("agent.access.cancel")}</button>
        <button type="button" className="send-button chat-credential-save" onClick={()=>void saveAccess()} disabled={accessBusy}>{t(accessBusy?"agent.access.checking":"agent.saveContinue")}</button>
      </footer>
    </section>}

    {/* План и действия — у поля ввода: они относятся к тому, что происходит сейчас, и не должны
        уезжать вверх вместе с длинной перепиской. */}
    {plan&&plan.items.length>0
      ?<div className="chat-status chat-status-bottom">
        <PlanPanel plan={plan} collapsed={panels} onToggle={togglePanel}/>
        {mode==="planner"&&!running&&<div className="plan-approve">
          <div><strong>{t("agent.plan.ready")}</strong><span>{t("agent.plan.readyHint")}</span></div>
          <button className="send-button" onClick={approvePlan}><Play size={13}/> {t("agent.plan.approve")}</button>
        </div>}
      </div>
      :null}

    {/* Очередь — у поля ввода, а не в конце переписки: чат открывается с начала диалога, поэтому
        сообщение, вставшее в очередь, оказывалось за пределами видимой области и появлялось на
        экране только вместе с отправкой (то есть «через время»). Здесь оно видно сразу. */}
    {queue.length>0&&<div className="message-queue message-queue-dock">
      <div className="message-queue-head"><ListPlus size={13}/> {t("agent.queue.title",{count:queue.length})}</div>
      <ul>{queue.map(item=><li key={item.id}>
        <div className="message-queue-text">
          <span>{shownUserMessage(item.text).text}</span>
          {item.attachments.length>0&&<div className="message-queue-attachments">
            {item.attachments.map(attachment=>{
              if(!attachment.image)return <small key={attachment.id}>{attachment.name}</small>;
              const url=attachment.remote?attachment.path:projectAssetUrl(projectId,attachment.path);
              return <a key={attachment.id} href={url} target="_blank" rel="noreferrer" title={t("agent.image.open")}><img src={url} alt="" loading="lazy"/></a>;
            })}
          </div>}
        </div>
        <button className="ghost-button message-queue-send" onClick={()=>sendQueuedNow(item.id)} title={t(running?"agent.queue.sendNowTitle":"agent.queue.sendTitle")}>{t("agent.queue.sendNow")}</button>
        <button className="icon-button" onClick={()=>removeQueued(item.id)} title={t("agent.queue.remove")} aria-label={t("agent.queue.remove")}><X size={13}/></button>
      </li>)}</ul>
    </div>}

    <div className="composer-wrap">
      {readOnly&&<div className="composer-notice collaboration-readonly" role="status">{t("collaboration.agent.readOnly")}</div>}
      {!readOnly&&operationBlocked&&<div className="composer-notice collaboration-busy" role="status">{t("collaboration.agent.busy")}{operation?.email?" ("+operation.email+")":""}</div>}
      {resume&&!running&&!readOnly&&!operationBlocked&&<div className="resume-bar" role="status">
        <span className="resume-text"><RotateCcw size={13}/> {resume.label}</span>
        <button className="send-button resume-button" onClick={continueRun} title={t("agent.resume.title")} aria-label={t("agent.resume.aria")}><Play size={13}/> {t("agent.resume.button")}</button>
      </div>}
      {reconnect&&<div className="composer-notice reconnecting">{t("agent.reconnect",{attempt:reconnect.attempt,max:reconnect.max})}</div>}
      <div className={"composer"+(dragActive?" dropping":"")}
        onDragOver={event=>{if(!event.dataTransfer?.types.includes("Files"))return;event.preventDefault();if(loaded&&!uploading)setDragActive(true)}}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDragActive(false)}}
        onDrop={dropFiles}>
        <textarea ref={promptBoxRef} disabled={!loaded||Boolean(readOnly)||Boolean(operationBlocked)} value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(composerKeyAction(e,isCoarsePointer())==="send"){e.preventDefault();send()}}} placeholder={t(readOnly?"collaboration.agent.readOnly":operationBlocked?"collaboration.agent.busy":loaded?"agent.composer.placeholder":"agent.composer.loading")} rows={3}/>

        {attachments.length>0&&<div className="composer-attachments">
          {attachments.map(attachment=>{
            const url=attachment.remote?attachment.path:projectAssetUrl(projectId,attachment.path);
            return attachment.image
              ? <span className="attachment-thumb" key={attachment.id}>
                  <a href={url} target="_blank" rel="noreferrer" title={t("agent.image.open")}>
                    <img src={url} alt="" loading="lazy"/>
                  </a>
                  <button className="icon-button attachment-remove" onClick={()=>void removeAttachment(attachment)} title={t("agent.attach.removeImage")} aria-label={t("agent.attach.removeImage")+": "+attachment.name}><X size={11}/></button>
                </span>
              : <span className="attachment-chip" key={attachment.id}>
                  <FileText size={12}/>
                  <span className="attachment-name" title={attachment.path}>{attachment.name}{attachment.remote?t("agent.attach.link"):""}</span>
                  <small>{formatBytes(attachment.bytes)}</small>
                  <button className="icon-button attachment-remove" onClick={()=>void removeAttachment(attachment)} title={t("agent.attach.removeFile")} aria-label={t("agent.attach.removeFile")+": "+attachment.name}><X size={12}/></button>
                </span>;
          })}
        </div>}

        <div className="composer-footer">
          <div className="composer-tools">
            <button className="icon-button" onClick={()=>fileRef.current?.click()} disabled={!loaded||uploading||readOnly||operationBlocked} title={t("agent.attach.add")} aria-label={t("agent.attach.add")}><Paperclip size={14}/></button>
            <input ref={fileRef} type="file" multiple hidden onChange={e=>void pickFiles(e.target.files)}/>
            {/* Режим, глубина размышления, поиск и браузерная проверка — один компактный контрол. */}
            <AgentModeControl
              mode={mode}
              reasoning={reasoning}
              webSearch={webSearch}
              browserCheck={browserCheck}
              reasoningAvailable={!reasoningSupport||(reasoningSupport.enabled&&reasoningSupport.status!=="rejected")}
              onMode={chooseMode}
              onReasoning={chooseReasoning}
              onWebSearch={chooseWebSearch}
              onBrowserCheck={chooseBrowserCheck}
            />
            <ModelPicker
              name={modelName}
              options={modelInfo?.source==="platform"?platformModels:[]}
              canChoose={modelInfo?.source==="platform"}
              freeModel={freeModel}
              title={modelTitle}
              onSelect={choosePlatformModel}
              onLocked={()=>onOpenAccountSettings?.()}
              onOpenSettings={()=>onOpenModelSettings?.()}
            />
          </div>
          <div className="composer-buttons">
            {/* Поддержка стоит рядом с отправкой — там, где человек уже пишет, и её не нужно искать в меню. */}
            <SupportButton variant="composer" projectId={projectId}/>
            {running&&<button className="send-button stop-button" onClick={stop} title={t("agent.stop")} aria-label={t("agent.stop")}><Square size={14}/></button>}
            <button className="send-button" disabled={!loaded||!prompt.trim()||readOnly||operationBlocked} onClick={send} title={t(running?"agent.queue.button":"agent.send")} aria-label={t(running?"agent.queue.button":"agent.send")}>{running?<ListPlus size={15}/>:<Send size={15}/>}</button>
          </div>
        </div>
        {(dragActive||uploading||mode==="planner")&&<div className="composer-hint">{t(dragActive?"agent.hint.drop":uploading?"agent.hint.uploading":"agent.hint.planner")}</div>}
      </div>
      <ComposerNotice notice={notice} onDismiss={clearNotice}/>
    </div>

    {/* Вопрос агента — отдельное модальное окно: оно не спорит с перепиской и не зависит от того,
        какая панель открыта, а на телефоне занимает экран целиком и прокручивается внутри себя. */}
    {questionPrompt&&<QuestionSheet
      key={questionPrompt.requestId}
      prompt={questionPrompt}
      busy={questionBusy}
      error={questionError}
      onAnswer={answer=>void answerQuestion(answer)}
      onSkip={()=>void skipQuestion()}
    />}



    {quotaNotice&&<div className="modal-backdrop" role="presentation" onMouseDown={()=>setQuotaNotice(null)}>
      <section className="modal quota-modal" role="dialog" aria-modal="true" aria-label={t("agent.quota.aria")} onMouseDown={event=>event.stopPropagation()}>
        <header className="modal-head">
          <div><span className="eyebrow">{t("agent.quota.eyebrow")}</span><h2>{t(quotaNotice==="storage"?"agent.quota.storageTitle":quotaNotice==="credits"?"agent.quota.creditsTitle":"agent.quota.dailyTitle")}</h2></div>
          <button className="icon-button" onClick={()=>setQuotaNotice(null)} aria-label={t("agent.quota.close")} title={t("agent.quota.close")}><X size={16}/></button>
        </header>
        <div className="modal-body">
          <div className="quota-modal-icon"><AlertTriangle size={18}/></div>
          <p className="modal-lead">{t(quotaNotice==="storage"?"agent.quota.storage":quotaNotice==="credits"?"agent.quota.credits":"agent.quota.daily")}</p>
        </div>
        <footer className="modal-foot">
          <button className="ghost-button" onClick={()=>setQuotaNotice(null)}>{t("agent.quota.ok")}</button>
          <button className="send-button" onClick={()=>{
            if(quotaNotice==="credits"){
              try{
                localStorage.setItem("webnestdev.openBillingTab","1");
                localStorage.setItem("webnestdev.openCreditTopUp","1");
              }catch{}
            }
            setQuotaNotice(null);onOpenAccountSettings?.();
          }}>{t(quotaNotice==="credits"?"agent.quota.topUp":"agent.quota.upgrade")}</button>
        </footer>
      </section>
    </div>}
  </section>;
}
