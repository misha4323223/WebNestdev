import { getTool,toolNames } from "../tool-registry.js";
import type { ProviderToolCall } from "../provider.js";
import type { AgentContext } from "./types.js";
import { consumeUsageForCurrentPlan } from "../account/usage-store.js";
import { assertWithinCurrentPlan, recordStorageMutation } from "../account/storage-quota.js";
import { assertDiskCanGrow } from "../sandbox/disk-guard.js";
import { commandMayGrowDisk } from "../sandbox/disk-growth.js";
import { captureToolException, captureToolResultFailure } from "../platform-errors/auto-capture.js";

/**
 * Инструменты, которые могут выйти за квоту хранилища. `terminal.start` и `git.pull` здесь не
 * для красоты: фоновая сборка пишет файлы после ответа, а выгрузка из репозитория добавляет их
 * целой веткой — без проверки обе проходили мимо тарифа, потому что не были в списке.
 */
const storagePreCheckTools = new Set(["fs.write", "fs.edit", "terminal.exec", "terminal.start", "git.pull", "npm.install", "pip.install", "net.download", "image.generate", "video.generate"]);
const storagePostRecordTools = new Set([
  "fs.write",
  "fs.edit",
  "fs.delete",
  "fs.rename",
  "terminal.exec",
  "terminal.start",
  "npm.install",
  "pip.install",
  "net.download",
  // Картинка весит сотни килобайт, ролик — мегабайты: без записи в учёт размер проекта после
  // генерации не обновлялся.
  "image.generate",
  "video.generate",
  "git.add",
  "git.commit",
  "deploy.plan",
]);
const heavyStorageMutationTools = new Set(["terminal.exec", "terminal.start", "npm.install", "pip.install", "net.download"]);
/**
 * Инструменты, которые добавляют байты на диск ноды. Проверяются на заполненность отдельно от
 * квоты аккаунта: квота ограничивает одного пользователя, а диск — всех вместе.
 * `fs.write` и `fs.edit` здесь намеренно нет: сохранение работы и правка должны работать и на
 * заполненном диске, иначе освободить место нечем. `terminal.exec` — произвольная оболочка,
 * поэтому он проверяется по тексту команды: уборка проходит, установка и сборка — нет.
 */
const growthTools = new Set(["npm.install", "pip.install", "net.download", "git.pull", "terminal.start", "image.generate", "video.generate"]);
/**
 * Эти инструменты запускают Chromium. Браузерная проверка — режим запуска, а не квота тарифа,
 * поэтому без включённого переключателя они не работают: решение человека важнее, а браузерная
 * проверка тратит его токены.
 */
const browserCheckTools = new Set(["browser.runtime", "browser.scenario", "browser.screenshot", "browser.perf"]);

export async function executeTool(call:ProviderToolCall,context:AgentContext){
  // Набор схем уже сужен под запуск. Та же граница нужна и здесь: модель не должна обойти её
  // вызовом инструмента, которого нет в каталоге, — иначе экономия контекста была бы только
  // косметической.
  if(context.toolNames&&!context.toolNames.includes(call.name)){
    throw new Error("Инструмент "+call.name+" не входит в набор этого запуска. Доступные инструменты: "+context.toolNames.join(", "));
  }
  const tool=getTool(call.name);
  // The list is what turns a wrong tool name into a corrected next step instead of a dead end —
  // a model that guessed a tool name (and told the user it was "unavailable") can pick a real one.
  if(!tool){
    // The one place this is visible: a run that reports a "missing" capability the platform never
    // had is a guessed tool name, and the name is what the next fix needs.
    console.error("[agent] модель вызвала неизвестный инструмент: "+call.name);
    throw new Error("Неизвестный инструмент: "+call.name+". Доступные инструменты: "+toolNames().join(", "));
  }
  const handler=tool.execute??tool.async;
  if(!handler)throw new Error("У инструмента нет обработчика: "+call.name);
  // По логам нельзя было убедиться, что модель действительно пользуется картой репозитория:
  // вызовы инструментов нигде не отмечались. Логируем только эти два, остальные видны в истории
  // разговора, а журнал должен оставаться коротким.
  if(call.name==="repo.map"||call.name==="repo.find")
    console.log("[repo] "+call.name+" "+JSON.stringify(call.arguments??{}).slice(0,300));
  // Memory read/diff/skeleton are reads; only write touches project bytes and must count toward
  // the storage quota just like fs.write.
  const projectMemoryWrite=call.name==="project.memory"&&(call.arguments as {action?:unknown}|null)?.action==="write";
  if(browserCheckTools.has(call.name)){
    if(context.request.browserCheck!==true){
      throw new Error("Браузерная проверка выключена. Включите «Браузерную проверку» в меню «Режимы» у поля ввода: без этого Chromium-инструменты недоступны.");
    }
    // Счётчик браузерных проверок остаётся для аналитики. Дневной квоты у него больше нет:
    // расход ограничивают кредиты, лимит шагов и очередь Chromium.
    await consumeUsageForCurrentPlan(context.request.billingSubjectId??context.request.userId,"browserChecks");
  }
  if(storagePreCheckTools.has(call.name)||projectMemoryWrite){
    await assertWithinCurrentPlan(context.request.billingSubjectId??context.request.userId);
  }
  // Тормоз по свободному месту хоста: при занятости выше порога установка, сборка и скачивание
  // не начинаются вовсе. `terminal.exec` проверяется по тексту команды: `rm`, `find -delete` и
  // чтение проходят, а узнанная установка или сборка — нет, иначе это был бы обход тормоза.
  const terminalCommand=typeof (call.arguments as {command?:unknown}|null)?.command==="string"?(call.arguments as {command:string}).command:"";
  if(growthTools.has(call.name)||(call.name==="terminal.exec"&&commandMayGrowDisk(terminalCommand))){
    await assertDiskCanGrow();
  }
  // Разговоры с пользователем (модальное окно секретов) идут через тот же поток событий запуска,
  // а остановка запуска передаётся внутрь инструмента, чтобы ожидание закрылось вместе с ним.
  // Поиск в интернете разрешён только при включённом переключателе в панели ввода: флаг читается
  // здесь, поэтому его видят и web.search, и web.read, и ни один из них не обходит решение человека.
  let result:unknown;
  try{
    result=await handler(call.arguments,{projectId:context.request.projectId,runId:context.runId,userId:context.request.userId,...(context.request.billingSubjectId?{billingSubjectId:context.request.billingSubjectId}:{}),...(context.request.organizationId?{organizationId:context.request.organizationId}:{}),...(context.request.actorId?{actorId:context.request.actorId}:{}),request:context.request,...(context.request.conversationId?{conversationId:context.request.conversationId}:{}),...(context.root?{root:context.root}:{}),emit:context.emit,...(context.request.plan?{plan:context.request.plan}:{}),...(context.model?{model:context.model}:{}),webSearchEnabled:context.request.webSearch===true,browserCheckEnabled:context.request.browserCheck===true,...(context.signal?{signal:context.signal}:{}),...(context.scout?{scout:context.scout}:{}),...(context.writer?{writer:context.writer}:{})});
    if(storagePostRecordTools.has(call.name)||projectMemoryWrite){
      await recordStorageMutation(context.request.projectId, context.request.billingSubjectId??context.request.userId, {
        heavy: heavyStorageMutationTools.has(call.name),
      });
    }
  }catch(error){
    // Неожиданное исключение инструмента платформы уходит во внутренний канал сам, даже если
    // агент не позвал platform.report. Ошибка не подменяется и не задерживается.
    captureToolException(call.name,error,context);
    throw error;
  }
  // Явная внутренняя ошибка в результате инструмента (internal_*/platform_*) — тот же канал.
  captureToolResultFailure(call.name,result,context);
  return result;
}
