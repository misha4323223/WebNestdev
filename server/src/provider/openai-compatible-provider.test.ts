import assert from "node:assert/strict";
import test from "node:test";
import { OpenAICompatibleProvider, reasoningDelta, reasoningSupport, resetReasoningProbes, toWireMessages } from "./openai-compatible-provider.js";
import { ProviderHttpError } from "./provider-errors.js";
import type { ProviderChunk } from "./provider-types.js";
import type { ChatMessage } from "../types.js";

test("converts assistant tool calls to Chat Completions wire format",()=>{
  const messages:ChatMessage[]=[
    {role:"user",content:"create a file"},
    {
      role:"assistant",
      content:"",
      tool_calls:[{
        id:"call_123",
        name:"fs.write",
        arguments:{path:"src/test.ts",content:"export const ok=true;"}
      }]
    },
    {role:"tool",tool_call_id:"call_123",content:"ok"}
  ];

  assert.deepEqual(toWireMessages(messages),[
    {role:"user",content:"create a file"},
    {
      role:"assistant",
      content:"",
      tool_calls:[{
        id:"call_123",
        type:"function",
        function:{
          name:"fs.write",
          arguments:'{"path":"src/test.ts","content":"export const ok=true;"}'
        }
      }]
    },
    {role:"tool",tool_call_id:"call_123",content:"ok"}
  ]);
});

// Размышления приходят под разными именами и в разной упаковке, и промах здесь тихий: ответ
// стримится, а цепочка рассуждений просто пропадает. Поэтому принимаем все известные формы.
test("рассуждение читается из любого поля, которым шлюз его называет",()=>{
  assert.equal(reasoningDelta({reasoning_content:"шаг 1"}),"шаг 1");
  assert.equal(reasoningDelta({reasoning:"шаг 2"}),"шаг 2");
  // Шлюзы, которые упаковывают рассуждение в объект, а не в строку.
  assert.equal(reasoningDelta({reasoning:{text:"шаг 3"}}),"шаг 3");
  assert.equal(reasoningDelta({reasoning_details:[{text:"а"},{content:"б"}]}),"аб");
  assert.equal(reasoningDelta({reasoning_details:{summary:"итог"}}),"итог");
  // Обычный ответ и служебные поля не должны превращаться в размышления.
  assert.equal(reasoningDelta({content:"ответ"}),"");
  assert.equal(reasoningDelta({reasoning:{enabled:true}}),"");
  assert.equal(reasoningDelta(null),"");
});

test("keeps ordinary assistant messages unchanged in meaning",()=>{
  assert.deepEqual(
    toWireMessages([{role:"assistant",content:"done"}]),
    [{role:"assistant",content:"done"}]
  );
});

// Размышления шлюз отдаёт только по просьбе, поэтому проверяется весь путь: просьба уходит в запрос,
// поток мыслей превращается в чанки `reasoning`, а шлюз, который такого поля не знает, не ломает
// запуск — он получает повтор без просьбы. Шлюзы здесь разные адресами: отказ помнится по адресу.
const REASONING_DISABLED=/^(off|0|false|no)$/i.test((process.env.WEBNESTDEV_AI_REASONING??"").trim());

type CapturedRequest={url:string;body:Record<string,unknown>};

function sseBody(chunks:unknown[]){
  return chunks.map(chunk=>"data: "+JSON.stringify(chunk)+"\n\n").join("")+"data: [DONE]\n\n";
}

function streamResponse(chunks:unknown[]){
  return new Response(sseBody(chunks),{status:200,headers:{"content-type":"text/event-stream"}});
}

type FetchHandler=(request:CapturedRequest,index:number)=>Response;

function stubFetch(handler:FetchHandler){
  const captured:CapturedRequest[]=[];
  const original=globalThis.fetch;
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const request={url:String(input),body:JSON.parse(String(init?.body??"{}")) as Record<string,unknown>};
    captured.push(request);
    return handler(request,captured.length-1);
  }) as typeof globalThis.fetch;
  return {captured,restore:()=>{globalThis.fetch=original}};
}

async function collect(provider:OpenAICompatibleProvider,model:string,options?:{reasoning?:"low"|"medium"|"high";cacheKey?:string}){
  const chunks:ProviderChunk[]=[];
  for await(const chunk of provider.stream([{role:"user",content:"привет"}],model,undefined,undefined,options))chunks.push(chunk);
  return chunks;
}

test("явный upstream-провайдер уходит в provider.only и запрещает fallback шлюза",async()=>{
  const stub=stubFetch(()=>streamResponse([
    {provider:"morph/fp8",choices:[{delta:{content:"Готово"}}]}
  ]));
  try{
    const chunks:ProviderChunk[]=[];
    for await(const chunk of new OpenAICompatibleProvider("https://polza.ai/api/v1").stream(
      [{role:"user",content:"привет"}],
      "deepseek/deepseek-v4.1-flash-1017",
      undefined,
      undefined,
      {upstream:{only:["morph/fp8"],allowFallbacks:false,maxPrice:{prompt:10,completion:30}}},
    ))chunks.push(chunk);
    assert.deepEqual(stub.captured[0].body.provider,{
      only:["morph/fp8"],
      allow_fallbacks:false,
      max_price:{prompt:10,completion:30},
    });
    assert.deepEqual(chunks.filter(chunk=>chunk.type==="text"),[{type:"text",text:"Готово"}]);
  }finally{stub.restore()}
});

test("SSE-ошибка шлюза превращается в отказ провайдера, а не в пустой ответ",async()=>{
  const stub=stubFetch(()=>streamResponse([
    {provider:"unknown",error:{code:"TOO_MANY_REQUESTS",message:"Превышен лимит запросов к провайдеру"},choices:[{delta:{content:""},finish_reason:"error"}]}
  ]));
  try{
    await assert.rejects(
      collect(new OpenAICompatibleProvider("https://polza.ai/api/v1"),"deepseek/deepseek-v4.1-flash-1017"),
      error=>error instanceof ProviderHttpError&&error.code==="RATE_LIMIT",
    );
  }finally{stub.restore()}
});

test("размышление просят у модели и показывают в ответе",{skip:REASONING_DISABLED},async()=>{
  const stub=stubFetch(()=>streamResponse([
    {choices:[{delta:{reasoning_content:"сначала посмотрю файлы"}}]},
    {choices:[{delta:{content:"Готово"}}]}
  ]));
  try{
    const chunks=await collect(new OpenAICompatibleProvider("https://gateway-reasoning.example/v1"),"reasoning-model");
    assert.equal(stub.captured.length,1,"просьба о размышлении не должна стоить второго запроса");
    assert.equal(stub.captured[0].body.reasoning_effort,"medium");
    assert.deepEqual(chunks.filter(chunk=>chunk.type==="reasoning"),[{type:"reasoning",text:"сначала посмотрю файлы"}]);
    assert.deepEqual(chunks.filter(chunk=>chunk.type==="text"),[{type:"text",text:"Готово"}]);
  }finally{stub.restore()}
});

test("глубина размышления выбирается для конкретного запуска",{skip:REASONING_DISABLED},async()=>{
  const stub=stubFetch(()=>streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{
    const provider=new OpenAICompatibleProvider("https://gateway-depth.example/v1");
    await collect(provider,"depth-model",{reasoning:"high"});
    assert.equal(stub.captured[0].body.reasoning_effort,"high","выбор пользователя важнее настройки сервера");
    await collect(provider,"depth-model",{reasoning:"low"});
    assert.equal(stub.captured[1].body.reasoning_effort,"low","глубина меняется от запуска к запуску");
  }finally{stub.restore()}
});

// Индикатор в настройках провайдера не может спросить шлюз напрямую: о поддержке глубины известно
// только по фактическим ответам. Поэтому проверяется, что наблюдения различают три разных случая —
// пришедшие рассуждения, принятое но проигнорированное поле и отказ формы.
test("индикатор глубины различает рассуждения, молчание и отказ",{skip:REASONING_DISABLED},async()=>{
  resetReasoningProbes();

  const reasoningBase="https://gateway-probe-reasoning.example/v1";
  let stub=stubFetch(()=>streamResponse([{choices:[{delta:{reasoning_content:"шаг"}}]}]));
  try{await collect(new OpenAICompatibleProvider(reasoningBase),"probe-reasoning")}finally{stub.restore()}
  assert.equal(reasoningSupport(reasoningBase,"probe-reasoning").status,"confirmed");

  const silentBase="https://gateway-probe-silent.example/v1";
  stub=stubFetch(()=>streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{await collect(new OpenAICompatibleProvider(silentBase),"probe-silent")}finally{stub.restore()}
  const silent=reasoningSupport(silentBase,"probe-silent");
  assert.equal(silent.status,"silent","принятое поле без рассуждений — не подтверждённая поддержка");
  assert.equal(silent.effort,"medium");
  assert.ok(silent.checkedAt);

  const strictBase="https://gateway-probe-strict.example/v1";
  stub=stubFetch((_request,index)=>index===0
    ? new Response("unknown field reasoning_effort",{status:422})
    : streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{await collect(new OpenAICompatibleProvider(strictBase),"probe-strict")}finally{stub.restore()}
  assert.equal(reasoningSupport(strictBase,"probe-strict").status,"rejected");
  // Отказ помнится по модели: соседняя модель того же шлюза не считается неподдерживающей.
  assert.equal(reasoningSupport(strictBase,"probe-other").status,"unknown");
  assert.equal(reasoningSupport("https://gateway-probe-untested.example/v1","probe-untested").status,"unknown");
});

test("шлюз, не знающий reasoning_effort, получает повтор без просьбы и запоминается",{skip:REASONING_DISABLED},async()=>{
  const stub=stubFetch((_request,index)=>index===0
    ? new Response("unknown field reasoning_effort",{status:400})
    : streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{
    const provider=new OpenAICompatibleProvider("https://gateway-strict.example/v1");
    const first=await collect(provider,"strict-model");
    assert.equal(stub.captured.length,2,"отказ должен стоить одного повтора");
    assert.equal(stub.captured[0].body.reasoning_effort,"medium");
    assert.ok(!("reasoning_effort" in stub.captured[1].body),"повтор идёт без поля, которого шлюз не знает");
    assert.deepEqual(first.filter(chunk=>chunk.type==="text"),[{type:"text",text:"Ответ"}]);
    // Второй шаг того же запуска уже не платит за отказ: адрес запомнен.
    await collect(provider,"strict-model");
    assert.equal(stub.captured.length,3);
    assert.ok(!("reasoning_effort" in stub.captured[2].body));
  }finally{stub.restore()}
});

test("DSML в content превращается в tool_call, а не в текст ответа",async()=>{
  const bar="\uFF5C";
  const open=(name:string)=>`<${bar}DSML${bar}${name}>`;
  const close=(name:string)=>`</${bar}DSML${bar}${name}>`;
  const param=`<${bar}DSML${bar}parameter name="path" string="true">src/a.ts</${bar}DSML${bar}parameter>`;
  const raw="Готово\n"+open("tool_calls")+`<${bar}DSML${bar}invoke name="fs.write">`+param+close("invoke")+close("tool_calls");
  const stub=stubFetch(()=>streamResponse([{choices:[{delta:{content:raw},finish_reason:"stop"}]}]));
  try{
    const chunks:ProviderChunk[]=[];
    for await(const chunk of new OpenAICompatibleProvider("https://gateway-dsml.example/v1").stream(
      [{role:"user",content:"создай файл"}],
      "deepseek-v4",
      [{type:"function",function:{name:"fs.write"}}]
    ))chunks.push(chunk);
    const calls=chunks.filter(chunk=>chunk.type==="tool_call");
    assert.equal(calls.length,1);
    const call=calls[0];
    assert.equal(call?.type,"tool_call");
    if(call?.type!=="tool_call")return;
    assert.equal(call.call.name,"fs.write");
    assert.deepEqual(call.call.arguments,{path:"src/a.ts"});
    assert.ok(!chunks.some(chunk=>chunk.type==="text"&&chunk.text.includes("DSML")),"сырая разметка не должна доходить до чата");
  }finally{stub.restore()}
});

test("Polza получает ключ серии кэша и отдаёт cached tokens в usage",async()=>{
  const stub=stubFetch(()=>streamResponse([
    {choices:[],usage:{prompt_tokens:1000,completion_tokens:10,prompt_tokens_details:{cached_tokens:800}}}
  ]));
  try{
    const chunks=await collect(
      new OpenAICompatibleProvider("https://polza.ai/api/v1"),
      "deepseek/deepseek-v4.1-flash",
      {cacheKey:"nestdev-series"},
    );
    assert.equal(stub.captured[0].body.prompt_cache_key,"nestdev-series");
    assert.deepEqual(chunks.find(chunk=>chunk.type==="usage"),{
      type:"usage",promptTokens:1000,completionTokens:10,cachedPromptTokens:800,cacheWritePromptTokens:0
    });
  }finally{stub.restore()}
});

test("прямой DeepSeek не получает незнакомое поле, а Claude получает точки кэша",async()=>{
  let stub=stubFetch(()=>streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{
    await collect(new OpenAICompatibleProvider("https://api.deepseek.com/v1"),"deepseek-flash",{cacheKey:"nestdev-series"});
    assert.ok(!("prompt_cache_key" in stub.captured[0].body));
  }finally{stub.restore()}

  stub=stubFetch(()=>streamResponse([{choices:[{delta:{content:"Ответ"}}]}]));
  try{
    const provider=new OpenAICompatibleProvider("https://polza.ai/api/v1");
    for await(const _chunk of provider.stream([
      {role:"system",content:"инструкции"},
      {role:"user",content:"привет"}
    ],"anthropic/claude-sonnet-4.6",undefined,undefined,{cacheKey:"nestdev-series"})){}
    assert.equal(stub.captured[0].body.prompt_cache_key,"nestdev-series");
    const messages=stub.captured[0].body.messages as Array<{role:string;content:unknown}>;
    assert.ok(Array.isArray(messages[0].content),"системный блок размечен как content-части");
    assert.deepEqual((messages[0].content as Array<{cache_control?:unknown}>)[0].cache_control,{type:"ephemeral"});
  }finally{stub.restore()}
});

// V4.1-Flash просит несколько инструментов за один ход. Два одинаковых чтения — это два чтения
// (модель могла специально попросить оба), а вот копия того же вызова из сырой разметки DSML —
// это один вызов, а не второй.
test("одинаковые вызовы одного хода остаются разными, а копия из DSML убирается",async()=>{
  let stub=stubFetch(()=>streamResponse([
    {choices:[{delta:{tool_calls:[
      {index:0,id:"c1",type:"function",function:{name:"fs_read",arguments:'{"path":"src/a.ts"}'}},
      {index:1,id:"c2",type:"function",function:{name:"fs_read",arguments:'{"path":"src/a.ts"}'}}
    ]},finish_reason:"tool_calls"}]}
  ]));
  try{
    const chunks=await collect(new OpenAICompatibleProvider("https://gateway-multi.example/v1"),"deepseek-v4.1-flash");
    const calls=chunks.filter(chunk=>chunk.type==="tool_call");
    assert.equal(calls.length,2,"два одинаковых вызова модели не склеиваются");
  }finally{stub.restore()}

  const bar="\uFF5C";
  const open=(name:string)=>`<${bar}DSML${bar}${name}>`;
  const close=(name:string)=>`</${bar}DSML${bar}${name}>`;
  const param=`<${bar}DSML${bar}parameter name="path" string="true">src/a.ts</${bar}DSML${bar}parameter>`;
  const raw=open("tool_calls")+`<${bar}DSML${bar}invoke name="fs.read">`+param+close("invoke")+close("tool_calls");
  stub=stubFetch(()=>streamResponse([
    {choices:[{delta:{tool_calls:[{index:0,id:"c1",type:"function",function:{name:"fs_read",arguments:'{"path":"src/a.ts"}'}}]}}]},
    {choices:[{delta:{content:raw},finish_reason:"tool_calls"}]}
  ]));
  try{
    const chunks=await collect(new OpenAICompatibleProvider("https://gateway-dsml-copy.example/v1"),"deepseek-v4.1-flash");
    const calls=chunks.filter(chunk=>chunk.type==="tool_call");
    assert.equal(calls.length,1,"копия структурного вызова из разметки не дублируется");
  }finally{stub.restore()}
});
