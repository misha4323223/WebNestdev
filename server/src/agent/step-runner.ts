import type { ChatMessage } from "../types.js";
import type { Provider,ProviderToolCall } from "../provider.js";
import { getToolDefinitionsFor } from "../tool-registry.js";
import { ContextBudgetError,MIN_MAX_MESSAGES,calibrateCharsPerToken,estimateTokens,trimMessagesToBudget } from "./context-budget.js";
import type { CutChapter } from "./context-budget.js";
import type { ContextBudgetReport } from "./context-budget.js";
import { ProviderHttpError,describeProviderFailure } from "../provider/provider-errors.js";
import { providerRetryPolicy,withProviderRetry } from "../provider/provider-retry.js";
import { promptCacheKey } from "../provider/prompt-caching.js";
import type { AgentContext } from "./types.js";
import { createReasoningBlock, reasoningBlockParts, reasoningBlockTitle } from "./reasoning-blocks.js";
import { collectInlineImages, describeImages, dropInlineImages, isImageRejection, markModelTextOnly, withImageDescription } from "./attachments.js";
import { agentSafetySwitch } from "./features.js";
import { forgetReadPaths } from "../tools/read-cache.js";

export type StepUsage={promptTokens:number;completionTokens:number;cachedPromptTokens:number;cacheWritePromptTokens:number;estimated:boolean};
export type StepResult={text:string;reasoning:string;calls:ProviderToolCall[];usage:StepUsage;/** Причина остановки модели: `length` — ответ обрезан лимитом вывода (agent/output-limit.ts). */finishReason?:string;/** Идентичность live-блока: по ней история получает тот же узел, а не второй. */reasoningBlock?:{id:string;startedAt:string}};

/** Rough fallback for providers that do not report streaming usage. */
const estimateTokensOfText=(text:string)=>Math.max(1,Math.ceil(text.length/4));

/**
 * Пути `fs.read`, чей результат обрезка выбросила или сократила.
 *
 * Кэш чтения отдаёт повтору маркер и 800 символов начала — это экономит контекст, пока первый
 * ответ ещё в истории. После обрезки этого текста в истории нет, и маркер заставляет модель
 * петлять: она видит `cached:true` и не видит содержимого. Рантайм сбрасывает кэш по этим путям,
 * и повторное чтение снова полноценное.
 */
export function trimmedReadPaths(before: ChatMessage[], after: ChatMessage[]): string[] {
  const paths = new Map<string, string>();
  for (const message of before) {
    if (message.role !== "assistant") continue;
    for (const call of message.tool_calls ?? []) {
      if (call.name !== "fs.read") continue;
      const value = call.arguments?.path;
      // Один и тот же файл приходит как `./src/App.tsx` и `src/App.tsx` — кэш живёт по одному пути.
      if (typeof value === "string" && value.trim()) {
        paths.set(call.id, value.trim().replace(/^\.\//, "").replace(/\\/g, "/"));
      }
    }
  }
  if (!paths.size) return [];
  const contentBefore = new Map<string, string>();
  const contentAfter = new Map<string, string>();
  for (const message of before) if (message.role === "tool") contentBefore.set(message.tool_call_id, message.content);
  for (const message of after) if (message.role === "tool") contentAfter.set(message.tool_call_id, message.content);
  const touched = new Set<string>();
  for (const [id, file] of paths) {
    const previous = contentBefore.get(id);
    // Результата не было и до обрезки (вызов без ответа) — сбрасывать нечего.
    if (previous === undefined) continue;
    const current = contentAfter.get(id);
    if (current === undefined || current.length < previous.length) touched.add(file);
  }
  return [...touched];
}

export async function runAgentStep(provider:Provider,messages:ChatMessage[],model:string,context:AgentContext):Promise<StepResult>{
  let text="";let reasoning="";const calls:ProviderToolCall[]=[];let reported:StepUsage|null=null;let finishReason="";
  const step=context.step??1;
  // Блок открывается только тогда, когда провайдер действительно прислал мысль. Модель без
  // reasoning не создаёт пустой узел в дереве.
  let reasoningBlock:{id:string;startedAt:string}|null=null;
  /** Whether any of this step reached the panel already. */
  let streamed=false;
  // Один и тот же ключ на всех шагах разговора: шлюз держит серию у одного провайдера,
  // поэтому следующий шаг попадает в тот же кэш префикса, а не в соседний аккаунт.
  const cacheKey=promptCacheKey({projectId:context.request.projectId,conversationId:context.request.conversationId,runId:context.runId},model);
  // `auto` — это решение рантайма, а не значение для провайдера. Если шаг не получил
  // конкретную глубину, оставляем провайдеру его собственный default.
  const requestedReasoning=context.reasoning ?? (context.request.reasoning === "auto" ? undefined : context.request.reasoning);
  try{
    for await(const chunk of provider.stream(messages,model,getToolDefinitionsFor(context.toolNames),context.signal,{reasoning:requestedReasoning,cacheKey})){
      if(context.signal?.aborted)throw new Error("Запуск агента отменён");
      if(chunk.type==="text"){text+=chunk.text;streamed=true;context.emit({type:"message.delta",runId:context.runId,delta:chunk.text});}
      else if(chunk.type==="reasoning"){
        if(!reasoningBlock){
          const block=createReasoningBlock({runId:context.runId,step,text:""});
          reasoningBlock={id:block.id,startedAt:block.startedAt};
          context.emit({type:"reasoning.start",runId:context.runId,blockId:block.id,step,title:block.title,label:block.label,repeats:block.repeats,startedAt:block.startedAt,blockKind:"step"});
        }
        reasoning+=chunk.text;streamed=true;
        context.emit({type:"reasoning.delta",runId:context.runId,delta:chunk.text,blockId:reasoningBlock.id,step});
      }
      else if(chunk.type==="tool_call")calls.push(chunk.call);
      else if(chunk.type==="finish")finishReason=chunk.reason;
      else if(chunk.type==="usage")reported={promptTokens:chunk.promptTokens,completionTokens:chunk.completionTokens,cachedPromptTokens:chunk.cachedPromptTokens??0,cacheWritePromptTokens:chunk.cacheWritePromptTokens??0,estimated:false};
    }
  }catch(error){
    // Модель успела подумать и оборвалась: узел закрывается как ошибочный, чтобы в дереве не
    // осталась вечно бегущая строка.
    const parts=reasoningBlockParts(calls);
    if(reasoningBlock)context.emit({type:"reasoning.end",runId:context.runId,blockId:reasoningBlock.id,status:"error",finishedAt:new Date().toISOString(),label:parts.label,repeats:parts.repeats,text:reasoning});
    // Отказ посреди потока: часть ответа уже показана и в панели, и в сессии, поэтому повтор прислал
    // бы её второй раз. Такой сбой остаётся ошибкой запуска (у пользователя есть «Продолжить»),
    // а повторяются только отказы до первого байта — их и лечит provider-retry.ts.
    // Незаконченный текст и размышление уходят вместе с ошибкой: рантайм дописывает их в историю,
    // чтобы остановка не стирала уже написанное после перезагрузки.
    if(streamed&&error&&typeof error==="object")Object.assign(error,{partialStreamed:true,partial:{
      ...(text?{text}:{}),
      ...(reasoning?{reasoning}:{}),
      ...(reasoningBlock?{blockId:reasoningBlock.id,startedAt:reasoningBlock.startedAt}:{}),
      step,
    }});
    throw error;
  }
  const endParts=reasoningBlockParts(calls);
  if(reasoningBlock)context.emit({type:"reasoning.end",runId:context.runId,blockId:reasoningBlock.id,status:"done",finishedAt:new Date().toISOString(),title:reasoningBlockTitle(step,calls),label:endParts.label,repeats:endParts.repeats,text:reasoning});
  const usage:StepUsage=reported??{
    promptTokens:estimateTokens(messages),
    completionTokens:estimateTokensOfText(text+JSON.stringify(calls)),
    cachedPromptTokens:0,
    cacheWritePromptTokens:0,
    estimated:true
  };
  return {text,reasoning,calls,usage,...(finishReason?{finishReason}:{}),...(reasoningBlock?{reasoningBlock}:{})};
}

/** How much of the model's window this run is allowed to use, how characters map to tokens, and how
 * many messages one request may carry — a gateway can refuse the second limit while the first one is
 * nowhere near reached. */
export type StepBudget={budgetTokens:number;charsPerToken:number;maxMessages:number};

export type BudgetedStep={result:StepResult;messages:ChatMessage[];budget:StepBudget;estimatedTokens:number};

/**
 * The tool schemas are part of every request, and they are not small: a dozen tools with real
 * parameter schemas are tens of kilobytes. Leaving them out of the estimate is exactly how a
 * "120000 token" budget sent the gateway a 932489-token prompt.
 */
export function toolDefinitionChars(names?: readonly string[]){
  try{return JSON.stringify(getToolDefinitionsFor(names)).length}catch{return 0}
}

/**
 * One step of the model, with the context bounded on every call.
 *
 * The messages this run builds grow step by step — tool output is appended as it arrives — while the
 * model always receives the whole list, so the size has to be decided here rather than once at the
 * start. Two things can go wrong and both are handled here instead of in the run loop:
 *
 * - the running estimate is optimistic: the provider's own `prompt_tokens` calibrates it after every
 *   step, and a prompt that turns out to be larger than the budget shrinks the budget for the next one;
 * - the provider refuses the request as too large: the budget is halved, the conversation is trimmed
 *   again — closest history kept — and the step is retried exactly once. A refusal on the *number* of
 *   messages is the same kind of refusal and is answered the same way, by halving the cap on how many
 *   messages may go (a gateway that states its own cap gets a little less than that, and the reduced
 *   cap stays for the rest of the run, so no later step walks into it again). A second refusal becomes
 *   a `ContextBudgetError` with the numbers, which is a sentence the user can act on, not a 400 body.
 *
 * A refusal to serve the request *at all* — the 429 and the 503 — is not answered by sending less: the
 * step waits out the window the provider asked for and sends the very same request again, up to the
 * budget in provider-retry.ts. Every wait is announced to the panel (`run.retrying`), so a rate-limited
 * run reads as "waits and keeps going" instead of an interruption the user has to restart by hand.
 */
export async function runBudgetedStep(
  provider:Provider,
  messages:ChatMessage[],
  model:string,
  context:AgentContext,
  budget:StepBudget,
  hooks:{onPrepared?:(prepared:{tokens:number;budgetTokens:number;compacted:number;dropped:number;report:ContextBudgetReport})=>void;onCut?:(cut:CutChapter)=>void}={},
):Promise<BudgetedStep>{
  let current:StepBudget={...budget};
  const overheadChars=toolDefinitionChars(context.toolNames);
  const trim=(list:ChatMessage[],keepRecent?:number)=>trimMessagesToBudget(list,{budgetTokens:current.budgetTokens,charsPerToken:current.charsPerToken,maxMessages:current.maxMessages,overheadChars,...(keepRecent?{keepRecent}:{}),
    // Заметку о срезе можно заменить только если получатель забирает её факты в главы.
    replaceCutNotes:Boolean(hooks.onCut)});
  /** Факты выброшенной истории уходят в главы рабочей памяти сразу, а не только в заметку. */
  const noteCut=(report:ContextBudgetReport)=>{if(report.cut)hooks.onCut?.(report.cut);};
  /** Массив, который пришёл до обрезки: по нему видно, чьи результаты вырезаны. */
  const incoming=messages;
  const forgetTrimmedReads=(preparedMessages:ChatMessage[])=>{
    if(!agentSafetySwitch("AGENT_READ_CACHE_TRIM_RESET"))return;
    const touched=trimmedReadPaths(incoming,preparedMessages);
    if(touched.length)forgetReadPaths(context.request.projectId,context.runId,touched);
  };
  let prepared=trim(messages);
  forgetTrimmedReads(prepared.messages);
  noteCut(prepared.report);
  // Сколько сообщений пришлось сжать и выбросить — такая же часть наблюдения, как токены:
  // без неё не отличить «шаг большой» от «история не помещается и её режут каждый шаг».
  hooks.onPrepared?.({tokens:prepared.report.estimatedTokens,budgetTokens:current.budgetTokens,compacted:prepared.report.compacted,dropped:prepared.report.dropped,report:prepared.report});

  /**
   * Откат с изображений на текст — единожды за шаг.
   *
   * Два разных вида одного и того же отказа: шлюз либо отвечает 400 на часть `image_url`, либо
   * молча возвращает шаг без текста и вызовов. В обоих случаях модель объявляется текстовой
   * (``markModelTextOnly``), картинки снимаются, а вместо них в сообщение вставляется описание
   * отдельной модели зрения — если она настроена. Без описания шаг всё равно повторяется текстом:
   * лучше честная заметка «изображение недоступно», чем пустой ответ и падение запуска.
   */
  const retryWithoutImages=async(images:ReturnType<typeof collectInlineImages>,reason:string)=>{
    markModelTextOnly(model);
    console.error("[agent] главная модель не приняла изображение ("+reason+"), повторяю шаг без картинок и с описанием");
    const description=await describeImages(images,context.signal?{signal:context.signal}:{});
    prepared=trim(withImageDescription(dropInlineImages(prepared.messages),description));
    forgetTrimmedReads(prepared.messages);
    noteCut(prepared.report);
    // Сколько сообщений пришлось сжать и выбросить — такая же часть наблюдения, как токены:
  // без неё не отличить «шаг большой» от «история не помещается и её режут каждый шаг».
  hooks.onPrepared?.({tokens:prepared.report.estimatedTokens,budgetTokens:current.budgetTokens,compacted:prepared.report.compacted,dropped:prepared.report.dropped,report:prepared.report});
  };

  for(let attempt=0;attempt<2;attempt++){
    try{
      // Отказ по лимиту частоты или временная недоступность лечится ожиданием и тем же запросом:
      // шаг переживает 429 сам, а панель получает строку «жду и продолжаю». Если провайдер держит
      // лимит дольше бюджета, шаг падает с понятной фразой (ProviderRetryExhaustedError).
      const result=await withProviderRetry(()=>runAgentStep(provider,prepared.messages,model,context),{
        ...providerRetryPolicy(),
        ...(context.signal?{signal:context.signal}:{}),
        onWait:info=>context.emit({type:"run.retrying",runId:context.runId,attempt:info.attempt,attempts:info.attempts,waitSeconds:Math.max(1,Math.round(info.waitMs/1000)),...(info.code?{code:info.code}:{})}),
      });
      // Пустой шаг при картинках в запросе — тот самый «vision-провайдер вернул пустой ответ»:
      // шлюз проглотил изображение и вернул ничего. Это не конец запуска, а повод снять картинки.
      if(!result.text.trim()&&!result.calls.length&&!result.reasoning.trim()){
        const images=collectInlineImages(prepared.messages);
        if(images.length&&attempt===0){
          await retryWithoutImages(images,"пустой ответ на запрос с изображением");
          continue;
        }
        // Пустой шаг без изображений — сбой провайдера, а не «задача готова». Один повтор
        // переживает случайный пустой ответ; второй подряд останавливает запуск с понятной
        // причиной, иначе агент молча завершался бы без ответа пользователю.
        if(attempt===0){
          console.warn("[agent] провайдер вернул пустой шаг без изображений — повторяю запрос");
          continue;
        }
        throw new Error("Модель вернула пустой ответ. Запуск остановлен — повторите задачу.");
      }
      if(!result.usage.estimated&&result.usage.promptTokens>0){
        // The provider counted the real prompt, so it says how many characters a token really is.
        current.charsPerToken=calibrateCharsPerToken(prepared.report.chars,result.usage.promptTokens);
        // A prompt larger than the budget means the estimate was still optimistic. The budget stays
        // the ceiling — it is never raised — while the calibration makes the next trim send less.
        if(result.usage.promptTokens>current.budgetTokens)current.budgetTokens=Math.max(4_000,Math.min(current.budgetTokens,result.usage.promptTokens));
      }
      return {result,messages:prepared.messages,budget:current,estimatedTokens:prepared.report.estimatedTokens};
    }catch(error){
      if(error instanceof ProviderHttpError&&error.code==="BAD_REQUEST"&&isImageRejection(error.detail)){
        const images=collectInlineImages(prepared.messages);
        if(!images.length||attempt>0)throw error;
        await retryWithoutImages(images,describeProviderFailure(error));
        continue;
      }
      // Шлюз иногда отвечает 400 без внятной причины («Некорректный запрос.») на нормальный
      // запрос: это сбой на его стороне, а не отказ по содержимому. Один повтор тем же запросом
      // переживает такой сбой; второй подряд уже уходит пользователю как настоящий отказ.
      if(error instanceof ProviderHttpError&&error.code==="BAD_REQUEST"&&attempt===0){
        console.warn("[agent] провайдер отклонил запрос без причины — повторяю шаг один раз: "+describeProviderFailure(error));
        continue;
      }
      if(!(error instanceof ProviderHttpError)||(error.code!=="CONTEXT_OVERFLOW"&&error.code!=="TOO_MANY_MESSAGES"))throw error;
      const tooMany=error.code==="TOO_MANY_MESSAGES";
      if(attempt>0)throw new ContextBudgetError(
        error.inputTokens??estimateTokens(prepared.messages,current.charsPerToken),
        error.limitTokens??current.budgetTokens,
        tooMany?{messages:prepared.messages.length,maxMessages:error.limitMessages??current.maxMessages}:undefined,
      );
      console.error("[agent] провайдер отказал по "+(tooMany?"числу сообщений":"размеру контекста")+", сокращаю и повторяю шаг: "+describeProviderFailure(error));
      if(tooMany){
        // Отказ по числу сообщений: уменьшается не бюджет токенов, а предел длины запроса. Названный
        // самим провайдером предел берётся с запасом, иначе — половина своего: и то и другое остаётся
        // на весь запуск, чтобы следующий шаг не наткнулся на тот же отказ.
        const stated=error.limitMessages?Math.max(MIN_MAX_MESSAGES,error.limitMessages-4):undefined;
        current.maxMessages=Math.max(MIN_MAX_MESSAGES,Math.min(stated??current.maxMessages,Math.floor(current.maxMessages/2)));
      }else{
        current.budgetTokens=Math.max(4_000,Math.min(Math.floor(current.budgetTokens/2),Math.floor((error.limitTokens??current.budgetTokens)*0.7)));
      }
      prepared=trim(prepared.messages,tooMany?undefined:4);
      forgetTrimmedReads(prepared.messages);
      noteCut(prepared.report);
      // Сколько сообщений пришлось сжать и выбросить — такая же часть наблюдения, как токены:
  // без неё не отличить «шаг большой» от «история не помещается и её режут каждый шаг».
  hooks.onPrepared?.({tokens:prepared.report.estimatedTokens,budgetTokens:current.budgetTokens,compacted:prepared.report.compacted,dropped:prepared.report.dropped,report:prepared.report});
    }
  }
  throw new ContextBudgetError(estimateTokens(prepared.messages,current.charsPerToken),current.budgetTokens);
}
