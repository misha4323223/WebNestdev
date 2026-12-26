import { randomUUID } from "node:crypto";
import type { AgentRunRequest,ChatMessage,PlanState,ReasoningBlock } from "./types.js";
import { createProvider } from "./provider.js";
import { planAllows } from "./account/entitlements.js";
import { appendConversationMessages,getConversationMemory,getConversationPlan,getProject,getProjectProvider,saveConversationMemory,saveConversationPlan } from "./project-store.js";
import { appendTailNotice,browserCheckNotice,buildInitialMessages,closeInterruptedTurns,insertSystemNotice,mobileProjectNotice,resumeNotice,storedHistory,webSearchNotice } from "./agent/message-builder.js";
import { notesNotice,notesUpdateNotice,readNoteLines } from "./agent/notes.js";
import { agentPlanBrief } from "./agent/plan-brief.js";
import { buildProjectContext } from "./agent/context-builder.js";
import { retrieveRelevantFiles } from "./agent/context-retrieval.js";
import { createPlatformQueryExpansion } from "./agent/query-expansion-runtime.js";
import { executeTool } from "./agent/tool-executor.js";
import { isInternalAgentTool } from "./agent/internal-tools.js";
import { startParallelBatch } from "./agent/parallel-tool-calls.js";
import { inlineAttachedImages, visionNotice } from "./agent/attachments.js";
import { attachToolScreenshot } from "./agent/tool-screenshots.js";
import { runBudgetedStep,type StepBudget } from "./agent/step-runner.js";
import { createAnswerHold,type AnswerHold } from "./agent/answer-hold.js";
import { MAX_OUTPUT_LIMIT_CONTINUES,outputLimitNotice } from "./agent/output-limit.js";
import { createWorkingMemory,recordWorkingChange,setWorkingCheck,setWorkingPlan,withWorkingState } from "./agent/working-memory.js";
import { mergeChapters } from "./agent/history-chapters.js";
import type { ChapterStore } from "./agent/history-chapters.js";
import { parseConversationMemory, serializeConversationMemory } from "./agent/conversation-memory.js";
import { threadGuardNotice } from "./agent/thread-guard.js";
import { journalToolError,journalToolResult } from "./agent/tool-journal.js";
import { currentMilestone,milestoneCheckpointNotice,milestoneTransition } from "./agent/orchestrator/milestones.js";
import { classifyRouteTask,createRunTokenBudget,escalationTiers,parseRunTokenBudget,routeModel,runBudgetAnswer,runBudgetNotice } from "./agent/orchestrator/routing.js";
import { SPEC_PATH,appendSpec,isLongSpec,replaceLastUserMessage,specPromptText } from "./agent/spec-file.js";
import { createWriterRunner } from "./agent/orchestrator/writer-runner.js";
import { createWriterWorkspace,mergeWriterPatches,snapshotWriterFiles } from "./agent/orchestrator/writer-workspace.js";
import { reviewChanges,reviewFeedback } from "./agent/reviewer.js";
import type { EventSink } from "./agent/types.js";
import { createReasoningBlock } from "./agent/reasoning-blocks.js";
import { selectToolNames } from "./agent/tool-catalog.js";
import { systemPromptFor } from "./agent/prompt-assembly.js";
import { hasActiveDeployPlan } from "./agent/deploy-state.js";
import { lastSubstantiveRequest, resolveObjective } from "./agent/goal-from-history.js";
import { readDeployPlan } from "./deploy/deploy-plan.js";
import { createScoutRunner,SCOUT_BUDGET_TOKENS,SCOUT_MAX_MESSAGES } from "./agent/scout.js";
import { resolveReasoning } from "./agent/reasoning-policy.js";
import { agentStepLimit,contextBudgetTokensFor,contextMaxMessagesFor,boundToolOutput,DEFAULT_CHARS_PER_TOKEN } from "./agent/context-budget.js";
import { contextTrimLogLine } from "./agent/context-trim-log.js";
import { createProgressDetector,softStepLimit,softStepNotice,stepLimitAnswer,stepLimitNotice } from "./agent/step-guard.js";
import { agentFeatureEnabled,agentSafetySwitch } from "./agent/features.js";
import { finalizeRunChanges } from "./changes/changes-service.js";
import { commitSubject } from "./changes/commit-subject.js";
import { changesSomething, mutatesProject } from "./agent/planner-policy.js";

/** Planner policy, mutation set and inspection command checks live in agent/planner-policy.ts. */
export { changesSomething } from "./agent/planner-policy.js";
const MAX_REVIEW_ATTEMPTS=2;

/** A short fact about a mutation for the run's working memory — never the file body. */
function mutationSummary(name:string,args:Record<string,unknown>,output:unknown){
  const value=output&&typeof output==="object"?output as Record<string,unknown>:{};
  if(name==="fs.write"){
    return typeof value.bytes==="number"?"записан, "+value.bytes+" Б":"записан";
  }
  if(name==="fs.edit"){
    return typeof value.replacements==="number"?"правка, замен: "+value.replacements:"точечная правка";
  }
  if(name==="fs.rename"){
    const from=typeof args.from==="string"?args.from:"?";
    return from+" → "+(typeof args.to==="string"?args.to:"?");
  }
  if(name==="fs.delete")return "удалён";
  if(name==="net.download")return typeof value.bytes==="number"?"скачан, "+value.bytes+" Б":"скачан";
  return "изменён";
}
function platformModelUnavailable(message:string){
  const error=new Error(message);
  Object.assign(error,{statusCode:403,code:"MODEL_NOT_AVAILABLE"});
  return error;
}

import { countVerificationFailure,finishGateDecision,isVerificationCheck,MAX_VERIFICATION_ATTEMPTS,opensVerificationPending,verificationFailureSummary } from "./agent/verification-policy.js";
import { FINAL_CHECK_COMMAND,finalCheckPassed,finalCheckUnavailable } from "./agent/final-verification.js";
import { blockedVerificationNotice,verificationBlockerFromError,verificationBlockerFromOutput,withBlockedVerificationNote,type VerificationBlocker } from "./agent/verification-blocker.js";
import { verificationWaivedNotice,withUnverifiedNote } from "./agent/verification-note.js";
import { getPlatformProviderConfig } from "./provider/platform-provider.js";
import { createModelChainProvider } from "./provider/model-chain.js";
import { platformModelPlanFor, resolvePaidPlatformModel, type PaidPlatformModelChoice } from "./platform/platform-models.js";
import { createFreeModelRoute } from "./provider/free-model.js";
import { cacheHitRate } from "./provider/prompt-caching.js";
import { getSandbox } from "./sandbox-manager.js";
import { findExpoApps } from "./expo/expo-detect.js";
import { mobileBuildIntent } from "./expo/mobile-build-intent.js";
import { recordRunUsage } from "./account/usage-store.js";
import { creditsForUsage, mainCreditRates, type CreditRates } from "./account/credits.js";
import { beginRun,endRun } from "./agent/active-runs.js";
import { recordContextTrim,recordRunFailure,recordRunStarted } from "./provider/provider-telemetry.js";


export class AgentRuntime {
  async run(request:AgentRunRequest,emit:EventSink,signal?:AbortSignal){
    const runId=randomUUID(); emit({type:"run.started",runId});
    // The idle sweeper must not stop this project's preview while the run is still working.
    beginRun(request.projectId,request.conversationId);
    // Знаменатель доли упавших запусков за окно: без него алерт видел бы только числитель.
    recordRunStarted();
    const usageTotals={promptTokens:0,completionTokens:0,cachedPromptTokens:0,cacheWritePromptTokens:0,estimated:false};
    // Доля кэша по шагам: видно, на каком шаге префикс сбросился и кэш сгорел.
    const stepCacheShares:number[]=[];
    let usageModel="";
    let usageModelId="nestdev";
    // Ставки фиксируются на старте запуска: правка каталога во время работы не меняет цену задним числом.
    let usageCreditRates:CreditRates|null=null;
    // Токены в `model_usage` — это расход платформы: из них считается месячный пул тарифа и
    // стоимость для владельца. Запуск на ключе пользователя платформа не оплачивает, поэтому
    // в этот журнал не попадает — иначе пул списывался бы за чужие токены.
    let platformModel=false;
    // Текущий шаг модели может придержать свой текст до решения гейтов; catch отдаёт его, если
    // запуск оборвался посреди шага.
    let stepAnswerHold:AnswerHold|null=null;
    try{
      const project=await getProject(request.projectId);
      if(!project||project.userId!==request.userId)throw new Error("Проект не найден");
      // Свой провайдер проекта — возможность платных тарифов. Старый ключ на «Старте» не
      // используется: запуск идёт через бесплатную модель платформы, как и обещает витрина.
      const ownProviderAllowed=Boolean(request.plan&&planAllows(request.plan,"ownAiProvider"));
      const config=ownProviderAllowed?await getProjectProvider(request.projectId):null;
      // Свой провайдер проекта — значит токены платит пользователь, а не платформа.
      platformModel=!config;
      const defaultPlatformConfig=getPlatformProviderConfig();
      const requestedModel=request.model?.trim();
      const modelPlan=platformModelPlanFor(request.plan);
      // Бесплатный тариф без своего ключа идёт через бесплатную модель с резервом на платформенную.
      // Платные тарифы и проекты со своим провайдером сюда не попадают — у них всё как раньше.
      const freeRoute=!config&&request.plan==="free"?createFreeModelRoute():null;
      // Дополнительные модели (Max, Mini) лежат в каталоге платформы. Клиент присылает их id,
      // а не имя upstream-модели: иначе любой запуск мог бы попросить чужую дорогую модель в обход
      // тарифа. Основная модель остаётся «nestdev», бесплатная — «nestdev-air».
      let platformChoice:PaidPlatformModelChoice|null=null;
      if(!config&&request.plan){
        if(request.plan==="free"){
          if(requestedModel&&requestedModel!=="nestdev-air")throw platformModelUnavailable("Эта модель доступна только на платном тарифе");
        }else if(requestedModel&&requestedModel!=="nestdev"){
          platformChoice=await resolvePaidPlatformModel(requestedModel,modelPlan??"team",defaultPlatformConfig);
          if(!platformChoice)throw platformModelUnavailable("Модель недоступна на вашем тарифе или ещё не настроена");
        }
      }else if(!config&&requestedModel&&requestedModel!=="nestdev"){
        // Запуск без тарифа — служебный/тестовый: каталог ему не разрешён, только основная модель.
        throw platformModelUnavailable("Модель недоступна: тариф не определён");
      }
      // Stage 4: run-level model routing. An explicit user choice always wins; the router only
      // fills the default for a paid platform run. A tier that is not configured falls back to the
      // main model, so enabling the flag without a catalog entry changes nothing.
      const modelRouter=agentFeatureEnabled("modelRouter");
      const routedTask=modelRouter&&!config&&modelPlan&&!requestedModel
        ? classifyRouteTask({
            mode:request.mode==="planner"?"planner":"developer",
            planning:request.planning===true,
            task:(request.history?.length?request.history:request.messages).filter(message=>message.role==="user").at(-1)?.content??"",
            // По умолчанию правки кода на Mini не уходят; флаг возвращает старое поведение.
            miniForCode:agentFeatureEnabled("routerMiniForCode"),
          })
        : null;
      let routedChoice:PaidPlatformModelChoice|null=null;
      if(routedTask&&modelPlan){
        const route=routeModel(routedTask,{main:"nestdev",max:"max",mini:"mini"});
        if(route&&route.tier!=="main")routedChoice=await resolvePaidPlatformModel(route.id,modelPlan,defaultPlatformConfig);
        console.log("[agent] model router: task="+routedTask+" tier="+(route?.tier??"main")+" model="+(routedChoice?.id??"nestdev")+(route&&route.tier!=="main"&&!routedChoice?" (не настроена, остаётся основная)":""));
      }
      const chosenModel=routedChoice??platformChoice;
      const platformConfig=chosenModel?.config??defaultPlatformConfig;
      usageModelId=freeRoute?"nestdev-air":chosenModel?.id??"nestdev";
      usageCreditRates=freeRoute||request.plan==="free"?null:chosenModel?.creditRates??mainCreditRates();
      // Свой провайдер проекта важнее цепочки: цепочка — резерв платформенных моделей, а ключ
      // пользователя платформа не оплачивает и подменять его своими моделями не должна.
      const chainPlan=modelPlan??undefined;
      const provider=freeRoute?.provider??(config?createProvider(config,{userAddress:true}):await createModelChainProvider({id:usageModelId,config:platformConfig,...(chainPlan?{plan:chainPlan}:{})}));
      const mode=request.mode==="planner"?"planner":"developer";
      // Карта репозитория — экспериментальный путь этапа 1. Флаг читается один раз на запуск:
      // при выключенном AGENT_REPO_MAP контекст, подбор файлов и каталог инструментов идут старым путём.
      const repoMap=agentFeatureEnabled("repoMap");
      const testRunner=agentFeatureEnabled("testRunner");
      const archMemory=agentFeatureEnabled("archMemory");
      const milestones=agentFeatureEnabled("milestones");
      const reviewerEnabled=agentFeatureEnabled("reviewer");
      const multiWriter=agentFeatureEnabled("multiWriter");
      // Расширение русского описательного запроса: только при включённом флаге, включённой карте
      // репозитория, платном тарифе и без своего провайдера. Нет `mini` — работает старый путь.
      let expandQuery:((task:string)=>Promise<string|null>)|undefined;
      const expansionPlan=modelPlan;
      if(repoMap&&mode==="developer"&&agentFeatureEnabled("queryExpansion")&&!config&&expansionPlan){
        expandQuery=await createPlatformQueryExpansion(expansionPlan,defaultPlatformConfig,signal);
      }
      const projectContext=await buildProjectContext(project,request.userId,{
        repoMap,
        archMemory,
        // Планировщик обещал не менять проект: даже служебный кэш карты ему не пишем.
        useDiskCache:mode!=="planner",
      });
      // История — это сохранённый разговор, а не копия из браузера: в ней лежат результаты
      // инструментов, она не растёт от длины переписки в панели и не расходится с тем, что
      // пользователь видит в чате. Присланные сообщения остаются запасным путём для запуска,
      // который начался раньше первой записи в сессию.
      const stored=request.history?.length?storedHistory(request.history):[];
      const history:ChatMessage[]=stored.length?stored:request.messages;
      const task=history.filter(message=>message.role==="user").at(-1)?.content??"";
      // Деплой и Expo-приложение — состояние проекта, а не слова в реплике: «продолжай» после
      // перезагрузки остаётся продолжением деплоя, а короткое «собери приложение» — мобильной
      // сборкой. Читаются до цели запуска: незавершённый `deploy_project.md` — такая же работа
      // в процессе, как незаконченный план, и цель «продолжай» не должна её терять.
      // Ошибка чтения плана не валит запуск: это «плана нет», а не повод отказать в работе.
      const sandboxForRun=getSandbox(request.projectId,request.userId);
      const [expoApps,deployPlan]=await Promise.all([
        sandboxForRun.then(async sandbox=>await findExpoApps(sandbox.root)).catch(()=>[] as string[]),
        sandboxForRun.then(async sandbox=>await readDeployPlan(sandbox.root)).catch(()=>null),
      ]);
      const mobileProject=expoApps.length>0;
      const deployPlanActive=hasActiveDeployPlan(deployPlan);
      // Собирать на EAS нужно только тогда, когда об этом просят: наличие Expo-приложения в
      // проекте — ещё не просьба о мобильной сборке, а веб-сборку корня делает npm.
      const mobileIntent=mobileBuildIntent(task);
      // The stored plan is a bookmark, not only for a resumed run: a user can send a new message
      // after a normal pause, and the unfinished plan is still the work in progress. A plan whose
      // every item is done is history, not a current instruction.
      let savedPlan:PlanState|undefined;
      if(request.conversationId){
        try{savedPlan=await getConversationPlan(request.conversationId);}catch(error){console.error("Failed to read the stored plan",error);}
      }
      const activeSavedPlan=savedPlan&&Array.isArray(savedPlan.items)&&savedPlan.items.some(item=>item.status!=="done")?savedPlan:undefined;
      // Память прошлых запусков: главы, собранные из выброшенной истории. Без неё новый запуск
      // начинает с пустых глав и заново сворачивает всю сохранённую переписку в те же 2,4 тыс.
      // знаков — при том, что в хранилище лежат тысячи сообщений. За флагом: выключенный запуск
      // ведёт себя как раньше.
      let storedMemory:ChapterStore|undefined;
      if(request.conversationId&&agentFeatureEnabled("conversationMemory")){
        try{storedMemory=parseConversationMemory(await getConversationMemory(request.conversationId));}
        catch(error){console.error("Failed to read the conversation memory",error);}
      }
      // Короткое «продолжай» не должно становиться целью запуска: с незавершённым планом цель —
      // предыдущая содержательная просьба пользователя из этой же истории.
      const earlierUserTexts=history.filter(message=>message.role==="user").map(message=>message.content).slice(0,-1);
      // Незавершённая просьба идёт в рабочее состояние вместе с целью: продолжение, написанное
      // другими словами, не должно зависеть от того, попал ли его оборот в список «продолжай».
      const priorRequest=lastSubstantiveRequest(earlierUserTexts);
      const working=createWorkingMemory(resolveObjective({task,previousUserMessages:earlierUserTexts,hasActivePlan:Boolean(activeSavedPlan),hasActiveDeploy:deployPlanActive}),activeSavedPlan,priorRequest);
      working.planFromPreviousRun=Boolean(activeSavedPlan);
      if(storedMemory)working.chapters=storedMemory;
      // Kill switch: a plan written while AGENT_MILESTONES was on must not keep milestone
      // instructions in the prompt after the flag is turned off.
      if(!milestones&&working.plan?.milestones)working.plan={...working.plan,milestones:undefined};
      // Старые клиенты могли не присылать глубину: для них работает автоматический выбор.
      const requestedReasoning=request.reasoning??"auto";
      // Первый запуск нового проекта: окно планирования просит только вопросы и резюме,
      // поэтому модель не осматривает пустой проект и не рассказывает, что в нём ничего нет.
      const planning=mode==="planner"&&request.planning===true;
      // Подбор файлов по задаче — работа для проекта с кодом; в планировании нового проекта
      // он только добавляет пустой контекст и задерживает первый вопрос.
      const relevantFiles=planning?"":await retrieveRelevantFiles(request.projectId,request.userId,task,{
        repoMap,
        ...(expandQuery?{expandQuery}:{}),
        // Планировщик обещал не менять проект: даже служебный кэш карты ему не пишем.
        useDiskCache:mode!=="planner",
      });
      // Браузерная проверка — разрешение на этот запуск, а не свойство тарифа. Без него модель
      // не может запустить Chromium-инструменты сама.
      const browserCheckEnabled=request.browserCheck===true;
      // Каталог фиксируется один раз на запуск: схемы не должны меняться между шагами,
      // иначе кэш префикса DeepSeek будет промахиваться на каждом запросе.
      const toolNames=selectToolNames({
        mode,
        task,
        webSearch:request.webSearch===true,
        browserCheck:browserCheckEnabled,
        repoMap,
        testRunner,
        archMemory,
        milestones,
        multiWriter,
        mobileProject,
        deployPlanActive,
      });
      // Одна строка на запуск: по ней видно, получила ли модель инструменты сборки. Без неё спор
      // «инструмент не выдан или модель его не вызвала» приходится решать догадками.
      console.log("[agent] mode="+mode+" mobile="+mobileProject+" intent="+mobileIntent+" apps="+JSON.stringify(expoApps)+" expoTools="+toolNames.filter(name=>name.startsWith("expo.")).join(",")+" deployPlan="+deployPlanActive+" deployTools="+toolNames.filter(name=>name.startsWith("deploy.")).join(","));
      // Остановленный в прошлый раз запуск не оставляет ответа на просьбу пользователя, и она
      // выглядит для модели действующей задачей. Заметка закрывает такой ход, и новое сообщение
      // («ты тут?») не превращается в продолжение старой команды. При `resume` её быть не должно:
      // там пользователь как раз просит продолжить.
      const cleanHistory=request.resume?history:closeInterruptedTurns(history);
      let messages:ChatMessage[]=buildInitialMessages(cleanHistory,projectContext+"\n\nTASK-RELEVANT SOURCE FILES\n"+relevantFiles,mode,planning,systemPromptFor(toolNames,task));
      // Длинное ТЗ не теряется в обрезке контекста: целиком — в .nestdev/SPEC.md, в промпте начало,
      // хвост и путь к полному тексту. Ошибка записи не валит запуск: остаётся прежняя обрезка.
      if(isLongSpec(task)){
        try{
          await appendSpec((await sandboxForRun).root,task,new Date());
          messages=replaceLastUserMessage(messages,specPromptText(task));
          working.spec=SPEC_PATH;
        }catch(error){console.error("Failed to save the long spec",error);}
      }
      // Переключатель поиска в интернете живёт в панели ввода, поэтому модель узнаёт о нём из
      // заметки, а инструменты проверяют тот же флаг сами (web-tools.ts). Выключенный поиск —
      // не повод выдумывать факты, а повод попросить пользователя включить кнопку.
      messages=insertSystemNotice(messages,webSearchNotice(request.webSearch===true));
      // Тот же принцип для Chromium: без разрешения модель не должна тратить шаг на отказ.
      messages=insertSystemNotice(messages,browserCheckNotice(browserCheckEnabled));
      // Планировщик не собирает проект и не получает expo.build, поэтому у него свой вариант
      // заметки: без него он утверждает, что сборку запустить нечем.
      const mobileNotice=mobileProjectNotice(expoApps,{planner:mode==="planner",intent:mobileIntent});
      // Тариф известен до первого изменения: иначе агент на «Плюсе» может начать постоянный
      // сервер, пообещать фоновые задания или потратить шаг на отказ по квоте, о которой ему
      // ничего не сказали. Заметка собирается из того же каталога, что и серверные проверки.
      const planNotice=agentPlanBrief(request.plan);
      if(planNotice)messages=insertSystemNotice(messages,planNotice);
      // Заметка о согласованном — отдельным системным сообщением. Обрезка контекста системные
      // сообщения не выбрасывает и не сокращает, поэтому «какой вариант мы выбрали» остаётся
      // в промпте даже тогда, когда вся история вокруг уже свёрнута в срез.
      let noteLines:string[]=[];
      try{ noteLines=await readNoteLines(request.projectId,request.userId,request.conversationId); }
      catch(error){ console.error("Failed to read the project notes",error); }
      messages=insertSystemNotice(messages,notesNotice(noteLines));
      if(request.resume){
        // Возобновление: история — это память о сделанном, сохранённый план — закладка. Без заметки
        // модель с большой историей часто начинает задачу заново или переспрашивает пользователя.
        messages=insertSystemNotice(messages,resumeNotice(request.resume.reason,activeSavedPlan));
      }
      // Ставится после всей истории, а не до неё: при длинном разговоре модель повторяет свой же
      // прошлый вывод «сборку отправить нечем», и заметка в начале на это не влияет.
      messages=appendTailNotice(messages,mobileNotice);
      const model=freeRoute?.model
        ??(config?(requestedModel||config.model):platformChoice?.config.model??platformConfig?.model);
      if(!model)throw new Error("Модель AI не настроена");
      // Имя модели бесплатного тарифа не уходит в журнал расхода: в интерфейсе его тоже нет.
      usageModel=freeRoute?"free-model":model;
      // Hard cap of the whole run, not one step. Unset/0 keeps the old behaviour; a malformed
      // value is reported once and stays off rather than guessing a number.
      const parsedRunBudget=parseRunTokenBudget(process.env.AGENT_RUN_TOKEN_BUDGET);
      if(parsedRunBudget.problem)console.warn("[agent] "+parsedRunBudget.problem);
      const runTokenBudget=parsedRunBudget.limit?createRunTokenBudget(parsedRunBudget.limit):null;
      const maxSteps=agentStepLimit();
      // Мягкий предел: за несколько шагов до жёсткого модель узнаёт, что пора заканчивать
      // результат, а не начинать новое исследование (agent/step-guard.ts).
      const softLimit=softStepLimit(maxSteps);
      const contextTier=freeRoute?"free":"paid";
      // Контекст ограничен на каждом шаге, а не только в начале запуска: сообщения добавляются
      // по ходу (выводы инструментов, проверки), а модель получает их целиком. Как именно шаг
      // подрезается и что происходит при отказе провайдера — в agent/step-runner.ts.
      // У Max и Mini может быть меньше окно, чем общий бюджет платного тарифа. Модель сама
      // объявляет свой предел, и он важнее общего: иначе провайдер ответит отказом по контексту.
      let budget:StepBudget={budgetTokens:platformChoice?.contextTokens??contextBudgetTokensFor(contextTier),charsPerToken:DEFAULT_CHARS_PER_TOKEN,maxMessages:contextMaxMessagesFor(contextTier)};
      // У разведчика свой контекст и свой потолок: он не видит историю основного запуска и не
      // расходует его бюджет. Расход при этом общий — токены потрачены одной задачей.
      const scout=createScoutRunner({
        provider,model,runId,request,emit,
        ...(signal?{signal}:{}),
        budget:{
          budgetTokens:Math.min(SCOUT_BUDGET_TOKENS,budget.budgetTokens),
          charsPerToken:DEFAULT_CHARS_PER_TOKEN,
          maxMessages:Math.min(SCOUT_MAX_MESSAGES,budget.maxMessages),
        },
        onUsage:usage=>{
          usageTotals.promptTokens+=usage.promptTokens;
          usageTotals.completionTokens+=usage.completionTokens;
          usageTotals.cachedPromptTokens+=usage.cachedPromptTokens;
          usageTotals.cacheWritePromptTokens+=usage.cacheWritePromptTokens;
          usageTotals.estimated=usageTotals.estimated||usage.estimated;
        },
      });
      // Stage 4: scoped implementer subagents. The runner exists only with the flag; the tool is
      // offered in the catalog only with the same flag, so a normal run is untouched.
      const writer=multiWriter?createWriterRunner({
        provider,model,runId,request,emit,
        ...(signal?{signal}:{}),
        // Each writer gets its own COW copy and runs in parallel; the runner falls back to the
        // shared tree when a copy is too expensive, and says so in each result.
        workspace:{
          prepare:async(index,files)=>snapshotWriterFiles(
            await createWriterWorkspace(await sandboxForRun.then(sandbox=>sandbox.root),runId,index),
            files,
          ),
          merge:async patches=>mergeWriterPatches(await sandboxForRun.then(sandbox=>sandbox.root),patches),
        },
        onUsage:usage=>{
          usageTotals.promptTokens+=usage.promptTokens;
          usageTotals.completionTokens+=usage.completionTokens;
          usageTotals.cachedPromptTokens+=usage.cachedPromptTokens;
          usageTotals.cacheWritePromptTokens+=usage.cacheWritePromptTokens;
          usageTotals.estimated=usageTotals.estimated||usage.estimated;
        },
      }):undefined;
      // Review is a separate clean-context call, so it can use the Max tier without changing the
      // main run. An unconfigured tier is absent from the catalog and keeps the main model. Its
      // usage joins the run total; `model_usage` still records the run's starting model row.
      let reviewProvider=provider;
      let reviewModel=model;
      if(modelRouter&&reviewerEnabled&&!config&&modelPlan){
        const reviewRoute=routeModel("review",{main:"nestdev",max:"max"});
        if(reviewRoute?.tier==="max"){
          try{
            const reviewChoice=await resolvePaidPlatformModel(reviewRoute.id,modelPlan,defaultPlatformConfig);
            if(reviewChoice&&reviewChoice.config.model!==model){
              reviewProvider=await createModelChainProvider({id:reviewChoice.id,config:reviewChoice.config,plan:modelPlan});
              reviewModel=reviewChoice.config.model;
              console.log("[agent] review model: "+reviewChoice.id);
            }
          }catch(error){console.error("[agent] review model недоступна, ревью на основной модели",error);}
        }
      }
      // The run starts on the routed model. Two failed checks may move it up once; a stronger
      // model that is not configured is skipped, so the default deployment behaves as before.
      let activeProvider=provider;
      let activeModel=model;
      let escalationAttempted=false;
      // Вложения пользователя — в контекст главной модели: картинка уходит частью того же
      // сообщения, а не вторым запросом к отдельной модели. Истории это не меняет: base64 живёт
      // только в этом запуске (agent/attachments.ts), сессия по-прежнему хранит текст со ссылкой.
      // Если главная модель картинки не принимает — описание сделает модель зрения из админки,
      // а без неё модель получит честную заметку «изображение недоступно».
      try{
        const inlined=await inlineAttachedImages(messages,{
          projectId:request.projectId,
          userId:request.userId,
          model,
          ...(signal?{signal}:{}),
        });
        messages=inlined.messages;
        const notice=visionNotice(inlined);
        if(notice)messages=insertSystemNotice(messages,notice);
        // Строка в журнал: по ней видно, дошла ли картинка до главной модели или ушла на описание.
        if(inlined.attached||inlined.described)console.log("[vision] изображения: "+inlined.attached+" в контексте, описание модели зрения: "+(inlined.described?"да":"нет")+", модель "+model);
      }catch(error){
        // Вложение — не повод не начинать работу: без картинки запуск продолжается как раньше.
        console.error("Failed to inline the attached images",error);
      }
      let consecutiveVerifyFailures=0;
      // Одна автоматическая проверка на запуск: она нужна только для ответа без проверки.
      let finalCheckTried=false;
      let consecutiveScenarioFailures=0;
      let scenarioLimitNoticeShown=false;
      const resetScenarioAttempts=(argumentsValue:Record<string,unknown>)=>{
        if(argumentsValue.resetAttempts!==true&&argumentsValue.retry!==true)return false;
        consecutiveScenarioFailures=0;
        scenarioLimitNoticeShown=false;
        return true;
      };
      const noteScenarioLimit=()=>{
        if(scenarioLimitNoticeShown)return;
        scenarioLimitNoticeShown=true;
        messages.push({role:"system",content:"BROWSER QA ATTEMPT LIMIT REACHED. The limit is not a run-ending failure: inspect the full failedStep.detail/callLog, overlap diagnostics and failure screenshot, fix the cause, then call browser.scenario with resetAttempts:true to continue in this same run. Do not repeat the same failing scenario without a change."});
      };
      let lastVerificationFailure="";
      let verificationPending=false;
      // Проверка, которую нельзя пройти на этом тарифе: она не считается неудачей модели.
      let verificationBlocked:VerificationBlocker|null=null;
      // Причина, которую пользователь увидит рядом с ответом, если работа осталась непроверенной:
      // явный отказ модели, область проверки вне веб-корня или остановка после одной пересправки.
      // У отказа тарифа своя пометка, поэтому он сюда не пишется.
      let unverifiedReason="";
      let scenarioPending=false;
      // The plan is what the user watches during a long run, so it is tracked per run.
      let planSeen=Boolean(activeSavedPlan?.items.length);
      let planNudged=false;
      let milestoneClosed=false;
      let milestoneNoticeShown=false;
      let reviewAttempts=0;
      // Сколько раз агент уже дописывал ответ, оборванный лимитом вывода. Предел держит запуск
      // конечным; после него обрезанный ответ отдаётся как есть, без ошибки для пользователя.
      let outputLimitContinues=0;
      const changedFiles=new Set<string>();
      // A model can get stuck repeating one failing call. The message is not a hard stop: it names
      // the repetition and asks for a different action, so a temporary error is still recoverable.
      const repeatedToolFailures=new Map<string,number>();
      let repeatedToolNotice="";
      // Заметка «шаги повторяются без нового результата»; уходит в начало следующего шага.
      let stallNotice="";
      const progress=createProgressDetector();
      const noteToolFailure=(call:{name:string;arguments:Record<string,unknown>},failed:boolean)=>{
        const key=call.name+"\u0000"+JSON.stringify(call.arguments??{}).slice(0,1200);
        if(!failed){repeatedToolFailures.delete(key);return;}
        const count=(repeatedToolFailures.get(key)??0)+1;
        repeatedToolFailures.set(key,count);
        while(repeatedToolFailures.size>64){
          const oldest=repeatedToolFailures.keys().next().value;
          if(oldest===undefined)break;
          repeatedToolFailures.delete(oldest);
        }
        if(count===3){
          // Delivered at the start of the next model step, not between the tool results of this
          // one: a provider expects the answers to one assistant turn to stay together.
          repeatedToolNotice="REPEATED TOOL FAILURE: "+call.name+" failed with the same arguments three times. Do not repeat it. Read the actual file or error, use the working state, and choose a different action; if the task cannot proceed, explain the blocker instead of retrying.";
        }
      };

      /**
       * Everything the user can see — the answers, the thinking behind them and every
       * action with its result — belongs to the conversation, so it is written there as
       * it happens. A reload, a switched tab or a closed window loses nothing.
       */
      const persist=async (entries:ChatMessage[])=>{
        if(!request.conversationId||!entries.length)return;
        // Никакого чтения сессии ради записи: каждый шаг добавляет сообщения, и разговор целиком
        // загружался бы несколько раз за шаг только для того, чтобы его же и дописать. Что сессия
        // принадлежит этому проекту, маршрут проверил при старте запуска.
        try{ await appendConversationMessages(request.conversationId,entries); }
        catch(error){console.error("Failed to persist conversation messages",error);}
      };
      const finishTool=async (call:{id:string;name:string},output:unknown)=>{
        // Внутренние вызовы (отчёт об ошибке платформы) остаются в истории для модели, но не
        // отправляются в интерфейс: пользователь не должен видеть сам факт отчёта.
        if(!isInternalAgentTool(call.name))emit({type:"tool.finished",runId,toolCallId:call.id,name:call.name,output});
        await persist([{role:"tool",content:JSON.stringify(output??null),tool_call_id:call.id}]);
      };
      /**
       * Снимок браузера создаётся в середине запуска, поэтому inlineAttachedImages() его уже не
       * увидит. Прикладываем последний PNG к следующему шагу до записи результата: публичный
       * bucketUrl попадает в tool output, а base64 живёт только в памяти этого запуска.
       */
      const withToolScreenshot=async (output:unknown)=>{
        try{
          const prepared=await attachToolScreenshot(messages,output,{projectId:request.projectId,userId:request.userId,model,...(signal?{signal}:{})});
          messages=prepared.messages;
          if(prepared.attached)console.log("[vision] изображение инструмента добавлено в контекст главной модели: "+prepared.path+" ("+model+")");
          // Явный image.view не должен притворяться успешным, если картинку не удалось отдать:
          // лучше честная ошибка, чем ответ «я посмотрел» по одному пути.
          if(prepared.requestedView&&!prepared.attached){
            const base=output&&typeof output==="object"&&!Array.isArray(output)?output as Record<string,unknown>:{};
            return {...base,ok:false,code:"vision_unavailable",contextImage:"unavailable",error:"Главная модель не приняла изображение: режим зрения выключен, модель отмечена как текстовая или файл не читается. Не утверждайте, что видели его; для текстового разбора используйте image.inspect с direct:false или скажите, что визуальная проверка недоступна.",...(prepared.path?{path:prepared.path}:{})};
          }
          // Явная отметка рядом с результатом: модель не должна решать, что картинки нет, только
          // потому что файл лежит локально. Это факт о текущем шаге, а не обещание на будущее.
          if(prepared.attached&&prepared.output&&typeof prepared.output==="object"&&!Array.isArray(prepared.output)){
            return {...prepared.output as Record<string,unknown>,contextImage:"attached_to_this_step"};
          }
          return prepared.output;
        }catch(error){
          // Снимок не должен валить запуск: путь и layout-диагностика всё равно остаются в ответе.
          console.error("Failed to attach the tool screenshot",error);
          return output;
        }
      };

      /**
       * Завершает запуск ответом: сохраняет его в историю, записывает проверенное состояние в
       * точку проекта и отправляет `run.completed`. Один путь для обычного ответа и для мягкого
       * финала по пределу шагов: иначе история и чекпоинт разъезжались бы.
       */
      const finishRun=async(text:string,details:{reasoning?:string;reasoningBlocks?:ReasoningBlock[]})=>{
        const trimmed=text.trim();
        // Пользователь должен видеть, что работа сохранена, но не проверена запуском: без пометки
        // ответ читался бы как полностью проверенный, а причина отказа оставалась бы только в логах.
        const answer=trimmed
          ? (verificationBlocked?withBlockedVerificationNote(trimmed,verificationBlocked):unverifiedReason?withUnverifiedNote(trimmed,unverifiedReason):trimmed)
          : verificationBlocked?withBlockedVerificationNote("",verificationBlocked):unverifiedReason?withUnverifiedNote("",unverifiedReason):"Модель не вернула ответ.";
        if(!trimmed)emit({type:"message.delta",runId,delta:answer});
        await persist([{role:"assistant",content:answer,...(details.reasoning?{reasoning:details.reasoning}:{}),...(details.reasoningBlocks?{reasoningBlocks:details.reasoningBlocks}:{})}]);
        // Главы выбрасываются из истории, но не из проекта: их забирает следующий запуск этого
        // разговора, поэтому факты не приходится строить заново из мегабайтов переписки.
        if(request.conversationId&&agentFeatureEnabled("conversationMemory")&&working.chapters){
          try{await saveConversationMemory(request.conversationId,serializeConversationMemory(working.chapters));}
          catch(error){console.error("Failed to save the conversation memory",error);}
        }
        // Изменения записываются в историю проекта только теперь: работа уже проверена или
        // остановлена по пределу шагов, то есть в точку попадает текущее сохранённое состояние.
        if(mode==="developer"){
          try{
            const title=commitSubject({
              task,
              ...(working.plan?{plan:working.plan}:{}),
              planFromPreviousRun:working.planFromPreviousRun,
            });
            const changes=await finalizeRunChanges({
              projectId:request.projectId,userId:request.userId,runId,
              ...(request.conversationId?{conversationId:request.conversationId}:{}),
              title,
            });
            if(changes)emit({
              type:"changes.created",runId,branch:changes.branch,pushed:false,
              checkpoint:{sha:changes.checkpoint.sha,shortSha:changes.checkpoint.shortSha,subject:changes.checkpoint.subject,filesChanged:changes.checkpoint.filesChanged},
            });
          }catch(error){console.error("Failed to record the run checkpoint",error);}
        }
        emit({type:"run.completed",runId});
      };

      for(let step=0;step<maxSteps;step++){
        if(signal?.aborted)throw new Error("Запуск агента отменён");
        if(repeatedToolNotice){
          messages.push({role:"system",content:repeatedToolNotice});
          repeatedToolNotice="";
        }
        if(stallNotice){
          messages.push({role:"system",content:stallNotice});
          stallNotice="";
        }
        // Один раз за запуск: шагов осталось мало, пора заканчивать сборкой, проверкой и ответом.
        if(step+1===softLimit&&step+1<maxSteps){
          messages.push({role:"system",content:softStepNotice(step+1,maxSteps)});
        }
        // Последний шаг — не работа, а отчёт: инструменты выключаются, модель подводит итог и
        // просит команду на продолжение. Запуск завершается как успешный: история, план и
        // чекпоинт остаются, а «Продолжить» стартует с этого же места.
        const stepLimitReached=step+1===maxSteps;
        // Жёсткий бюджет запуска: на исчерпанном лимите шаг идёт без инструментов и просит итог,
        // как последний шаг. Это не ошибка: работа и контекст сохраняются, «продолжай» начнёт новый запуск.
        const budgetReached=runTokenBudget?runTokenBudget.exceeded(usageTotals.promptTokens,usageTotals.completionTokens):false;
        const toolsDisabled=stepLimitReached||budgetReached;
        if(stepLimitReached)messages.push({role:"system",content:stepLimitNotice(step+1,maxSteps)});
        else if(budgetReached&&runTokenBudget){
          console.warn("[agent] token budget reached: "+(usageTotals.promptTokens+usageTotals.completionTokens)+"/"+runTokenBudget.limit);
          messages.push({role:"system",content:runBudgetNotice(runTokenBudget.limit,usageTotals.promptTokens+usageTotals.completionTokens)});
        }
        // The run's clipboard goes last, after every tool result and notice of the previous step.
        // Replacing it here (rather than appending another copy) keeps the prompt prefix stable and
        // the tail small; `trimMessagesToBudget` never drops or shrinks a system message.
        messages=withWorkingState(messages,working);
        // Страж нити: если цель запуска выпала из промпта (будущая правка окна, необычный срез),
        // она возвращается короткой заметкой в хвост. Проверка дословная, поэтому на здоровом
        // промпте ничего не добавляется и кэш-префикс не меняется.
        const threadNotice=threadGuardNotice(working.objective,messages);
        if(threadNotice&&!messages.some(message=>message.content===threadNotice))messages.push({role:"system",content:threadNotice});
        const stepReasoning=resolveReasoning({
          requested:requestedReasoning,
          step:step+1,
          task,
          mode,
          verificationFailures:consecutiveVerifyFailures,
          changedFiles:changedFiles.size,
          planItems:working.plan?.items?.length??0,
          resumed:Boolean(request.resume),
        });
        if(modelRouter&&!escalationAttempted&&!config&&consecutiveVerifyFailures>=2&&modelPlan){
          escalationAttempted=true;
          const currentTier=usageModelId==="mini"?"mini":usageModelId==="max"?"max":"main";
          for(const tier of escalationTiers(currentTier)){
            try{
              const choice=await resolvePaidPlatformModel(tier==="main"?"nestdev":tier,modelPlan,defaultPlatformConfig);
              if(!choice||choice.config.model===activeModel)continue;
              activeProvider=await createModelChainProvider({id:choice.id,config:choice.config,plan:modelPlan});
              activeModel=choice.config.model;
              console.log("[agent] model escalation: "+consecutiveVerifyFailures+" неудачные проверки, модель "+choice.id);
              break;
            }catch(error){console.error("[agent] model escalation failed",error);}
          }
        }
        // Текст шага придерживается до решения рантайма: шаг без вызовов становится ответом
        // только после гейта проверки, финальной проверки платформы и ревью. Иначе отклонённый
        // ответ уже виден в чате, а модель пишет второй — пользователь получает два ответа.
        const answerHold=createAnswerHold(delta=>emit({type:"message.delta",runId,delta}));
        stepAnswerHold=answerHold;
        const stepEmit:EventSink=event=>{
          if(event.type==="message.delta"){answerHold.hold(event.delta);return;}
          emit(event);
        };
        const context={runId,request,emit:stepEmit,signal,step:step+1,toolNames:toolsDisabled?[]:toolNames,model:activeModel,reasoning:stepReasoning,scout,...(writer?{writer}:{})};
        const stepStartedAt=new Date().toISOString();
        const stepRun=await runBudgetedStep(activeProvider,messages,activeModel,context,budget,{
          // Главы собираются из оригиналов выброшенных сообщений: заметка на месте среза живёт
          // до следующего среза, а эти факты остаются в рабочей памяти до конца запуска.
          onCut:cut=>{working.chapters=mergeChapters(working.chapters,cut);},
          // Шаг и размер контекста идут в панель: видно, что запуск работает и сколько занято.
          // То же число попадает в рабочую память — на следующем шаге модель уже знает остаток
          // и заранее выбирает grep/outline вместо чтения файлов целиком.
          onPrepared:prepared=>{
            working.context={tokens:prepared.tokens,budgetTokens:prepared.budgetTokens};
            emit({type:"run.progress",runId,step:step+1,maxSteps,tokens:prepared.tokens,budget:prepared.budgetTokens,
              ...(prepared.compacted?{compacted:prepared.compacted}:{}),
              ...(prepared.dropped?{dropped:prepared.dropped}:{})});
            // Одна строка на первый шаг запуска и на каждую обрезку: в ней размер до обрезки,
            // предел, который был превышен, и то, что модель получила на самом деле. Без «до»
            // нельзя ответить, режет токен-бюджет или счёт сообщений, — а от этого зависит, что
            // настраивать: charsPerToken или maxMessages. Поэтому «до» пишется и тогда, когда
            // ничего не резали: так видно, сколько оставалось до предела.
            if(step===0||prepared.compacted||prepared.dropped){
              const trim=prepared.report;
              console.log("[context] "+contextTrimLogLine(step+1,trim));
              // Причина среза в метриках: по ней видно, режет ли шаг размер промпта или число сообщений.
              if(trim.overTokens||trim.overCount)recordContextTrim(trim.overTokens&&trim.overCount?"both":trim.overTokens?"tokens":"count");
            }
          },
        });
        messages=stepRun.messages;
        budget=stepRun.budget;
        const result=stepRun.result;
        // Узел истории создаётся из того же текста, что уже ушёл в поток. Это не второй запрос к
        // модели, а только запись того, что она уже сказала.
        const reasoningBlocks=result.reasoning
          ? [createReasoningBlock({
            // Тот же id и время старта, что уже ушли в поток: иначе live-блок и сохранённый
            // узел были бы двумя разными узлами с одинаковым текстом.
            ...(result.reasoningBlock?{id:result.reasoningBlock.id}:{}),
            runId,step:step+1,text:result.reasoning,calls:result.calls,
            startedAt:result.reasoningBlock?.startedAt??stepStartedAt,finishedAt:new Date().toISOString(),
          })]
          : undefined;
        usageTotals.promptTokens+=result.usage.promptTokens;
        usageTotals.completionTokens+=result.usage.completionTokens;
        usageTotals.cachedPromptTokens+=result.usage.cachedPromptTokens;
        usageTotals.cacheWritePromptTokens+=result.usage.cacheWritePromptTokens;
        usageTotals.estimated=usageTotals.estimated||result.usage.estimated;
        if(result.usage.promptTokens>0)stepCacheShares.push(Math.round(cacheHitRate(result.usage.promptTokens,result.usage.cachedPromptTokens)*100));

        if(toolsDisabled){
          // Инструменты на этом шаге не выдавались; если провайдер всё же вернул вызовы, они не
          // выполняются — запуск заканчивается отчётом, а не работой без права ответить.
          const fallback=budgetReached&&runTokenBudget?runBudgetAnswer(runTokenBudget.limit):stepLimitAnswer();
          answerHold.release();
          await finishRun(result.text.trim()?result.text:fallback,{
            ...(result.reasoning?{reasoning:result.reasoning}:{}),
            ...(reasoningBlocks?{reasoningBlocks}:{}),
          });
          return;
        }

        // Модель упёрлась в лимит вывода: ответ оборван на полуслове, вызовов нет, ошибки тоже.
        // Пользователю про это не сообщаем — он уже видел напечатанное, а работа не закончена.
        // Агент получает свой же текст и заметку, следующий шаг дописывает остаток.
        if(!result.calls.length&&result.finishReason==="length"&&outputLimitContinues<MAX_OUTPUT_LIMIT_CONTINUES){
          outputLimitContinues++;
          const partial:ChatMessage={role:"assistant",content:result.text,...(result.reasoning?{reasoning:result.reasoning}:{}),...(reasoningBlocks?{reasoningBlocks}:{})};
          answerHold.release();
          messages.push(partial,{role:"system",content:outputLimitNotice()});
          if(result.text.trim())await persist([partial]);
          continue;
        }

        if(!result.calls.length){
          if(verificationPending||scenarioPending){
            // Модель объявила задачу готовой, а работу никто не проверил — вот это неудачная попытка.
            let finishUnverified=false;
            if(verificationPending){
              consecutiveVerifyFailures=countVerificationFailure(consecutiveVerifyFailures);
              // Явная остановка: одна пересправка, затем ответ доставляется с пометкой. Ответ уже
              // написан и принадлежит пользователю; прежний предел в три круга заканчивал запуск
              // ошибкой, в которой этот ответ терялся целиком.
              if(finishGateDecision(consecutiveVerifyFailures)==="finish-unverified"){
                verificationPending=false;
                scenarioPending=false;
                unverifiedReason=lastVerificationFailure||"проверка не запускалась";
                setWorkingCheck(working,"проверка","не проверена");
                finishUnverified=true;
              }
            }
            if(!finishUnverified){
              // Модель закончила работу без проверки. Прежде чем принять такой ответ, платформа
              // один раз запускает тесты проекта сама: иначе красные тесты уходят пользователю
              // как готовый результат. Это не цикл после каждой правки — попытка одна и только
              // на ответе; если тестов в проекте нет, гейт работает как раньше.
              let verifiedByPlatform=false;
              if(!finalCheckTried&&agentSafetySwitch("AGENT_FINAL_TEST")){
                finalCheckTried=true;
                try{
                  const checkOutput=await executeTool({id:"final-check",name:"terminal.exec",arguments:{command:FINAL_CHECK_COMMAND}},context);
                  if(!finalCheckUnavailable(checkOutput)){
                    if(finalCheckPassed(checkOutput)){
                      verificationPending=false;
                      scenarioPending=false;
                      unverifiedReason="";
                      consecutiveVerifyFailures=0;
                      setWorkingCheck(working,"проверка","пройдена");
                      // Тесты зелёные, а ответ уже написан: отдаём его как есть, ниже обычная
                      // дорога (ревью и доставка). Второй заход модели за тем же ответом не нужен.
                      verifiedByPlatform=true;
                    }else{
                      lastVerificationFailure=verificationFailureSummary(checkOutput)||lastVerificationFailure;
                      setWorkingCheck(working,"проверка","ошибка");
                      // Придержанный ответ не показываем: он утверждал бы готовность при падающих тестах.
                      answerHold.drop();
                      messages.push({role:"system",content:"FINAL CHECK FAILED: платформа сама запустила тесты проекта перед ответом, и они не прошли. "+(lastVerificationFailure?("Причина: "+lastVerificationFailure+". "):"")+"Исправьте причину и запустите проверку сами. Ответ до исправления пользователю не показан; следующий ответ должен опираться на зелёную проверку."});
                      continue;
                    }
                  }
                }catch(error){console.warn("[agent] final check failed to start",error);}
              }
              if(!verifiedByPlatform){
                if(scenarioPending)consecutiveScenarioFailures=countVerificationFailure(consecutiveScenarioFailures);
                if(scenarioPending&&consecutiveScenarioFailures>=MAX_VERIFICATION_ATTEMPTS)noteScenarioLimit();
                // Ответ без проверки отклонён: в чат он не попадает, иначе следующий ответ
                // читался бы как второй ответ подряд.
                answerHold.drop();
                messages.push({
                  role:"system",
                  content:scenarioPending
                  ? "The user-visible change is not checked in the browser yet: Browser QA is still pending. You MUST call browser.scenario now. Derive the shortest meaningful end-to-end user flow from the original task and the changed route, using up to 80 steps when the flow genuinely needs them (keep it as short as possible). If the scenario fails, inspect its diagnostics, fix the smallest necessary issue, and run the scenario again. Do not finish the task until browser.scenario returns ok=true."
                  : "The change is not checked yet, and the platform does not build or test the project for you: the check is your job. Run the smallest check that covers your change yourself — project.check for types, `npm run build` through terminal.exec when the build is what changed, preview.start plus project.verify for the page, browser.runtime or browser.scenario for a visible UI change. Fix what the check reports, then finish. If the check genuinely cannot run here — the changed app is not the one Preview builds, or it needs network, a device or a user action the sandbox does not have — call verification.waive with the exact reason, name what was not run in your answer, and finish. A successful tool call is not proof of completion.",
                });
                continue;
              }
            }
            if(finishUnverified){
              answerHold.release();
              await finishRun(result.text,{
                ...(result.reasoning?{reasoning:result.reasoning}:{}),
                ...(reasoningBlocks?{reasoningBlocks}:{}),
              });
              return;
            }
          }

          // Reviewer runs only after verification has passed, on a clean context and with the real
          // worktree diff. A failure is fed back as an actionable system message; the model fixes it
          // and the normal verification cycle runs again. Small changes do not pay for a full review.
          if(reviewerEnabled&&mode==="developer"&&changedFiles.size){
            let review: Awaited<ReturnType<typeof reviewChanges>>=null;
            const reviewId="review-"+runId+"-"+(reviewAttempts+1);
            let reviewStarted=false;
            try{
              review=await reviewChanges({
                projectId:request.projectId,userId:request.userId,runId,request,provider:reviewProvider,model:reviewModel,
                task,changedFiles:[...changedFiles],checks:working.checks,
                ...(working.plan?{plan:working.plan}:{}),
                ...(signal?{signal}:{}),
                onStarted:()=>{reviewStarted=true;emit({type:"review.started",runId,reviewId});},
              });
            }catch(error){
              if(reviewStarted)emit({type:"review.finished",runId,reviewId,reviewStatus:"unavailable",...(error instanceof Error?{reviewSummary:error.message.slice(0,500)}:{})});
              if(signal?.aborted)throw new Error("Запуск агента отменён");
              console.error("Reviewer failed",error);
              setWorkingCheck(working,"ревью","недоступно");
            }
            if(signal?.aborted)throw new Error("Запуск агента отменён");
            if(review){
              usageTotals.promptTokens+=review.usage.promptTokens;
              usageTotals.completionTokens+=review.usage.completionTokens;
              usageTotals.cachedPromptTokens+=review.usage.cachedPromptTokens;
              usageTotals.cacheWritePromptTokens+=review.usage.cacheWritePromptTokens;
              usageTotals.estimated=usageTotals.estimated||review.usage.estimated;
              const errorFinding=review.findings.find(item=>item.severity==="error");
              const reviewSummary=review.summary||errorFinding?.title||"";
              emit({type:"review.finished",runId,reviewId,reviewStatus:review.verdict==="fail"?"failed":"passed",...(reviewSummary?{reviewSummary}:{})});
              if(review.verdict==="fail"){
                if(reviewAttempts+1>=MAX_REVIEW_ATTEMPTS){
                  throw new Error("Ревью не пройдено после "+MAX_REVIEW_ATTEMPTS+" попыток"+(errorFinding?": "+errorFinding.title:": "+review.summary));
                }
                reviewAttempts++;
                setWorkingCheck(working,"ревью","ошибка");
                // Ответ до замечаний ревью не показываем: модель исправит и напишет финальный.
                answerHold.drop();
                messages.push({role:"system",content:reviewFeedback(review)});
                continue;
              }
              setWorkingCheck(working,"ревью","пройдено");
            }
          }

          answerHold.release();
          await finishRun(result.text,{
            ...(result.reasoning?{reasoning:result.reasoning}:{}),
            ...(reasoningBlocks?{reasoningBlocks}:{}),
          });
          return;
        }

        // Шаг с вызовами инструментов: его текст — ход работы, а не ответ. Отдаём его сейчас,
        // до tool.started, чтобы панель пометила ход как промежуточный.
        answerHold.release();
        const assistantMessage:ChatMessage={role:"assistant",content:result.text,tool_calls:result.calls,...(result.reasoning?{reasoning:result.reasoning}:{}),...(reasoningBlocks?{reasoningBlocks}:{})};
        messages.push(assistantMessage);
        // The assistant turn is part of the user-visible history, so it is persisted as it
        // is produced — with the thinking behind it — and survives a reload mid-run.
        if(result.calls.length||result.text.trim())await persist([assistantMessage]);

        // Детектор смотрит на вызовы этого шага: одинаковые аргументы несколько шагов подряд —
        // это застревание, даже если каждый вызов формально успешен.
        stallNotice=progress.observe(result.calls)??"";

        let mutationSucceeded=false;

        // Вопрос человеку — остановка работы, а не действие рядом с ней: пока ответа нет,
        // остальные вызовы этого шага не выполняются. Иначе запуск «спрашивает и делает
        // одновременно», и человек отвечает уже на сделанное.
        const questionCall=result.calls.find(pending=>pending.name==="question.ask");
        // Чтения этого шага стартуют сразу: модель уже решила, что они нужны все, и ждать их
        // по одному незачем. Порядок вызовов и порядок результатов не меняется — параллельно
        // идут только те вызовы, которым одновременный запуск ничего не ломает.
        const parallelBatch=startParallelBatch(result.calls,call=>executeTool(call,context),{blocked:Boolean(questionCall)});
        if(parallelBatch.size>1)console.log("[parallel] шаг: вместе запущено чтений — "+parallelBatch.size);
        for(const call of result.calls){
          if(signal?.aborted)throw new Error("Запуск агента отменён");
          if(!isInternalAgentTool(call.name))emit({type:"tool.started",runId,toolCallId:call.id,name:call.name,input:call.arguments});
          if(questionCall&&call!==questionCall){
            const skipped={ok:false,skipped:true,error:"Не выполнено: в этом же шаге агент задал вопрос пользователю, и запуск ждёт ответа. Повторите вызов следующим шагом, если он всё ещё нужен после ответа."};
            await finishTool(call,skipped);
            messages.push({role:"tool",content:JSON.stringify(skipped),tool_call_id:call.id});
            continue;
          }
          // Planner mode is read-only by construction, not just by instruction.
          if(mode==="planner"&&changesSomething(call.name,call.arguments)){
            const refusal={error:"Режим «Планировщик»: изменения и запуск отключены. Разрешены только чтение файлов, команды из списка только-для-чтения (без перенаправлений, установки пакетов и git add/commit) и GET/HEAD-запросы. Опишите этот шаг в плане и продолжите изучение проекта.",mode:"planner"};
            await finishTool(call,refusal);
            messages.push({role:"tool",content:JSON.stringify(refusal),tool_call_id:call.id});
            noteToolFailure(call,true);
            continue;
          }
          // A milestone plan is authoritative for the run. plan.update would drop its metadata and
          // make the checkpoint unenforceable, so the model must use plan.milestones instead.
          if(milestones&&working.plan?.milestones?.length&&call.name==="plan.update"){
            const refusal={error:"Активен milestone-план. Чтобы изменить этапы, используйте plan.milestones с полным списком; plan.update его не заменяет."};
            await finishTool(call,refusal);
            messages.push({role:"tool",content:JSON.stringify(refusal),tool_call_id:call.id});
            noteToolFailure(call,true);
            continue;
          }
          // The checkpoint is a hard stop for changes, not just a sentence in the prompt. Reads and
          // verification remain available so the model can summarize and the run can finish cleanly.
          if(milestoneClosed&&(call.name==="plan.update"||call.name==="plan.milestones"||changesSomething(call.name,call.arguments))){
            const refusal={error:"MILESTONE CHECKPOINT: текущий этап завершён. Не начинайте следующий milestone и не меняйте проект в этом запуске; закончите ответом и дайте пользователю продолжить."};
            await finishTool(call,refusal);
            messages.push({role:"tool",content:JSON.stringify(refusal),tool_call_id:call.id});
            noteToolFailure(call,true);
            if(!milestoneNoticeShown){milestoneNoticeShown=true;messages.push({role:"system",content:milestoneCheckpointNotice(working.plan)});}
            continue;
          }
          try{
            if(call.name==="browser.scenario")resetScenarioAttempts(call.arguments);
            const startedCall=parallelBatch.get(call);
            const output=await withToolScreenshot(startedCall?await startedCall:await executeTool(call,context));
            if(signal?.aborted)throw new Error("Запуск агента отменён");
            await finishTool(call,output);
            // Ограниченный вывод: журнал сборки читается один раз, а в истории остаётся до конца запуска.
            messages.push({role:"tool",content:boundToolOutput(call.name,output),tool_call_id:call.id});
            const failedOutput=output!==null&&typeof output==="object"&&((output as {ok?:unknown}).ok===false||typeof (output as {error?:unknown}).error==="string");
            noteToolFailure(call,failedOutput);

            // Решение записано — заметка в промпте обновляется сразу, на этом же шаге: следующая
            // модель должна уже видеть новую договорённость, не дожидаясь следующего запуска.
            // Обновление дописывается в конец, а не заменяет прежний системный блок: замена в
            // середине промпта ломает кэш-префикс DeepSeek и заставляет заново обрабатывать всю
            // историю. Актуальный список в конце важнее старого, а начало остаётся стабильным.
            // Журнал запуска: чтения, неудачи и последнее действие — из результата инструмента, без
            // обращения к модели. Он и есть то, что переживает обрезку контекста.
            if(!isInternalAgentTool(call.name)&&agentSafetySwitch("AGENT_WORK_JOURNAL"))journalToolResult(working,call.name,call.arguments,output);

            // Явный отказ от проверки — законный выход, а не «неудача»: гейт закрывается, запуск
            // заканчивается ответом, а причина уходит в пометку рядом с ответом, а не в логи.
            if(call.name==="verification.waive"&&(output as {ok?:boolean}).ok===true){
              const reason=typeof call.arguments.reason==="string"?call.arguments.reason.trim():"";
              unverifiedReason=reason||unverifiedReason;
              verificationPending=false;
              verificationBlocked=null;
              scenarioPending=false;
              consecutiveVerifyFailures=0;
              consecutiveScenarioFailures=0;
              setWorkingCheck(working,"проверка","не проверена");
              messages.push({role:"system",content:verificationWaivedNotice(reason)});
            }

            // Проверка отдельного приложения своим каталогом — это настоящая проверка: пометка
            // «не проверено» больше не нужна, даже если веб-конвейер его не собирает.
            if(call.name==="project.check"&&(output as {ok?:boolean}).ok===true&&typeof call.arguments.dir==="string"&&call.arguments.dir.trim())unverifiedReason="";

            if(call.name==="note.remember"){
              const stored=(output as {notes?:unknown}).notes;
              const added=(output as {added?:unknown}).added===true;
              const note=(output as {note?:unknown}).note;
              if(Array.isArray(stored)&&stored.every(item=>typeof item==="string")){
                noteLines=stored as string[];
                // Только новая строка, а не весь список: иначе несколько заметок за запуск
                // раздували бы конец промпта и съедали бюджет контекста.
                if(added&&typeof note==="string"&&note.trim()){
                  messages.push({role:"system",content:notesUpdateNotice(note)});
                }
              }
            }

            if(call.name==="plan.update"||call.name==="plan.milestones"){
              const plan=(output as {plan?:PlanState}).plan;
              if(plan){
                const previousPlan=working.plan;
                planSeen=true;
                setWorkingPlan(working,plan);
                emit({type:"plan.updated",runId,plan});
                if(request.conversationId){
                  try{await saveConversationPlan(request.conversationId,plan);}
                  catch(error){console.error("Failed to persist the plan",error);}
                }
                if(call.name==="plan.milestones"){
                  const transition=milestoneTransition(previousPlan,plan);
                  // A single update can mark the old milestone done and the next one in_progress.
                  // That is a resume transition, but it happened inside this run: close the run here
                  // and let the next run start the milestone that is now persisted as in_progress.
                  if(transition.closed){
                    milestoneClosed=true;
                    if(!milestoneNoticeShown){
                      milestoneNoticeShown=true;
                      messages.push({role:"system",content:transition.advanced
                        ? "MILESTONE CHECKPOINT: the current milestone changed in this run. Stop changing the project; «"+currentMilestone(plan)!.title+"» starts in a new run."
                        : milestoneCheckpointNotice(plan)});
                    }
                  }
                }
              }
            }

            if(call.name==="browser.scenario"){
              if((output as {ok?:boolean}).ok===true){
                scenarioPending=false;
                consecutiveScenarioFailures=0;
                scenarioLimitNoticeShown=false;
                setWorkingCheck(working,"сценарий браузера","пройден");
                messages.push({role:"system",content:"BROWSER QA SCENARIO PASSED: user-visible flow completed successfully with no browser console, page, HTTP, or network errors."});
              }else{
                scenarioPending=true;
                setWorkingCheck(working,"сценарий браузера","ошибка");
                consecutiveScenarioFailures++;
                if(consecutiveScenarioFailures>=MAX_VERIFICATION_ATTEMPTS)noteScenarioLimit();
              }
            }

            if(call.name==="project.verify"||call.name==="browser.runtime"){
              // Ручная проверка тоже может упереться в тариф: инструмент возвращает отказ
              // результатом, а не исключением. Это не повод просить модель «исправить» —
              // иначе запуск снова дёргал её после финального ответа и падал по пределу попыток.
              const manualBlocker=verificationBlockerFromOutput(output);
              if((output as {ok?:boolean}).ok===true){
                verificationPending=false;
                consecutiveVerifyFailures=0;
                verificationBlocked=null;
                unverifiedReason="";
                setWorkingCheck(working,"проверка","пройдена");
                setWorkingCheck(working,call.name==="browser.runtime"?"браузер":"страница",call.name==="browser.runtime"?"пройден":"доступна");
              }else if(manualBlocker){
                verificationBlocked=manualBlocker;
                verificationPending=false;
                lastVerificationFailure=manualBlocker.reason;
                setWorkingCheck(working,"проверка","недоступна");
                setWorkingCheck(working,call.name==="browser.runtime"?"браузер":"страница","недоступна");
                messages.push({role:"system",content:blockedVerificationNotice(manualBlocker)});
              }else{
                verificationPending=true;
                lastVerificationFailure=verificationFailureSummary(output)||lastVerificationFailure;
                setWorkingCheck(working,"проверка","ошибка");
                setWorkingCheck(working,call.name==="browser.runtime"?"браузер":"страница","ошибка");
                consecutiveVerifyFailures=countVerificationFailure(consecutiveVerifyFailures);
              }
            }

            // Любая проверка, которую модель запустила сама, закрывает пометку «не проверено»:
            // платформа больше не делает это за неё.
            if(isVerificationCheck(call.name,call.arguments)){
              if((output as {ok?:boolean}).ok===true){
                verificationPending=false;
                verificationBlocked=null;
                unverifiedReason="";
                consecutiveVerifyFailures=0;
                setWorkingCheck(working,"проверка","пройдена");
              }else{
                lastVerificationFailure=verificationFailureSummary(output)||lastVerificationFailure;
              }
            }

            if(mutatesProject(call.name,call.arguments)){
              mutationSucceeded=true;
              // Правка открывает пометку «не проверено» сразу в порядке вызовов: проверка,
              // запущенная после неё, закрывает её, а правка после проверки — снова открывает.
              if(opensVerificationPending(call.name,call.arguments)){
                verificationPending=true;
                unverifiedReason="";
                setWorkingCheck(working,"проверка","нужна");
              }
              const changedPath=typeof call.arguments.path==="string"?call.arguments.path:typeof call.arguments.to==="string"?call.arguments.to:"";
              if(changedPath){
                changedFiles.add(changedPath);
                recordWorkingChange(working,changedPath,mutationSummary(call.name,call.arguments,output));
              }
              // Files changed by delegated writers are not fs.* calls of the main loop: the tool
              // returns them, and verification/review must see them like any other change.
              if(call.name==="agent.delegate"){
                const delegated=(output as {changedFiles?:unknown}).changedFiles;
                if(Array.isArray(delegated))for(const file of delegated){
                  if(typeof file!=="string"||!file)continue;
                  changedFiles.add(file);
                  recordWorkingChange(working,file,"правка исполнителя");
                }
              }
            }
          }catch(error){
            const message=error instanceof Error?error.message:String(error);
            await finishTool(call,{error:message});
            messages.push({role:"tool",content:JSON.stringify({error:message}),tool_call_id:call.id});
            noteToolFailure(call,true);
            if(!isInternalAgentTool(call.name)&&agentSafetySwitch("AGENT_WORK_JOURNAL"))journalToolError(working,call.name,call.arguments,message);
          }
        }

        // Asked once per run: a task that already changed files should be visible as a
        // plan. Waiting for the model to remember on its own would make the plan empty.
        if(!planSeen&&!planNudged&&(mutationSucceeded||(mode==="planner"&&step>=1&&!planning))){
          planNudged=true;
          messages.push({role:"system",content:mode==="planner"
            ? "NO PLAN PUBLISHED YET: in Planner mode the plan is the deliverable. Call plan.update now with the full ordered list of steps and their statuses, so the user can read and confirm it."
            : "NO USER-VISIBLE PLAN YET: this task already changed files, so the user cannot see the remaining steps. Call plan.update now with the complete ordered list of the remaining work, mark exactly one step 'in_progress', and keep the list current until every step is 'done'."});
        }
      }

      // Предел шагов — это конец работы, а не потеря уже написанного ответа. Непроверенная
      // работа остаётся видимой: причина уходит пометкой рядом с ответом, как при отказе от
      // проверки. Иначе длинный запуск заканчивался ошибкой, в которой ответ пропадал целиком.
      if(verificationPending){
        unverifiedReason=lastVerificationFailure||"проверка не запускалась";
        setWorkingCheck(working,"проверка","не проверена");
      }
      if(scenarioPending){
        if(!unverifiedReason)unverifiedReason="браузерная проверка не завершена";
        setWorkingCheck(working,"сценарий браузера","не проверен");
      }
      stepAnswerHold?.release();
      await finishRun(stepLimitAnswer(),{});
    }catch(error){
      // Оборванный шаг: модель уже что-то написала или подумала, но шаг не завершился. Эта часть
      // живёт только в потоке, поэтому остановка или перезагрузка стирала бы её. Дописываем в
      // историю как есть — с пометкой ошибки у размышления, — и после перезагрузки незаконченный
      // ответ остаётся на месте, а не превращается в пустые строки.
      stepAnswerHold?.release();
      const partial=(error&&typeof error==="object"&&"partial" in error?(error as {partial?:{text?:string;reasoning?:string;step?:number;blockId?:string;startedAt?:string}}).partial:undefined);
      if(partial&&request.conversationId&&((partial.text??"").trim()||(partial.reasoning??"").trim())){
        const finishedAt=new Date().toISOString();
        const partialText=(partial.text??"").trim()?partial.text:"";
        const partialReasoning=(partial.reasoning??"").trim()?partial.reasoning:undefined;
        const partialBlock=partialReasoning?createReasoningBlock({
          ...(partial.blockId?{id:partial.blockId}:{}),
          runId,
          step:partial.step??1,
          text:partialReasoning,
          ...(partial.startedAt?{startedAt:partial.startedAt}:{}),
          finishedAt,
          status:"error",
        }):undefined;
        try{
          await appendConversationMessages(request.conversationId,[{
            role:"assistant",
            content:partialText??"",
            ...(partialReasoning?{reasoning:partialReasoning}:{}),
            ...(partialBlock?{reasoningBlocks:[partialBlock]}:{}),
          }]);
        }catch(persistError){console.error("Failed to persist the partial answer",persistError);}
      }
      // `code` lets the panel explain the failure (context size, provider key, rate limit) instead of
      // repeating a sentence the model wrote.
      const code=error&&typeof error==="object"&&"code" in error&&typeof (error as {code?:unknown}).code==="string"?(error as {code:string}).code:undefined;
      // Счётчик для эксплуатации: по нему видно, каких отказов стало больше, не дожидаясь жалоб.
      recordRunFailure(code??"unknown");
      emit({type:"run.failed",runId,error:error instanceof Error?error.message:String(error),...(code?{code}:{})});
    }
    finally{
      endRun(request.projectId,request.conversationId);
      if(usageModel&&usageTotals.promptTokens>0){
        // Наблюдаемость без содержимого промпта: сколько входа пришло из кэша провайдера.
        // Ноль здесь — нормальный первый шаг, а не ошибка: кэш строится после первого запроса.
        const percent=Math.round(cacheHitRate(usageTotals.promptTokens,usageTotals.cachedPromptTokens)*100);
        const written=usageTotals.cacheWritePromptTokens>0 ? ", записано в кэш "+usageTotals.cacheWritePromptTokens : "";
        const perStep=stepCacheShares.length>1 ? " · по шагам: "+stepCacheShares.map(value=>value+"%").join(" ") : "";
        console.log("[cache] "+usageModel+": из кэша "+usageTotals.cachedPromptTokens+" из "+usageTotals.promptTokens+" входных токенов ("+percent+"%)"+written+perStep);
      }
      if(platformModel&&usageModel&&usageTotals.promptTokens+usageTotals.completionTokens>0){
        try{
          // Кэш входит в promptTokens и стоит дешевле: передаём его, чтобы не списать полную ставку.
          const credits=usageCreditRates?creditsForUsage(usageCreditRates,usageTotals.promptTokens,usageTotals.completionTokens,usageTotals.cachedPromptTokens):0;
          await recordRunUsage(request.billingSubjectId??request.userId,{runId,projectId:request.projectId,conversationId:request.conversationId,model:usageModel,modelId:usageModelId,promptTokens:usageTotals.promptTokens,completionTokens:usageTotals.completionTokens,cachedPromptTokens:usageTotals.cachedPromptTokens,credits,estimated:usageTotals.estimated,kind:"agent",...(request.organizationId?{organizationId:request.organizationId}:{}),...(request.actorId?{actorId:request.actorId}:{})});
        }catch(error){console.error("Failed to record run usage",error);}
      }
    }
  }
}
