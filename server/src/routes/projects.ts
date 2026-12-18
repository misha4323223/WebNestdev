import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { findUserByEmail } from "../auth/auth-store.js";
import { ProjectTransferError, transferProjects } from "../account/project-transfer.js";
import { createProjectWithinLimit, ProjectLimitError, getProject, createConversation, getConversation, conversationMeta, listConversations, listProjects, deleteProject, deleteConversation, updateProject, saveConversationPlan } from "../project-store.js";
import { isProjectIcon } from "../project-icon.js";
import type { Conversation } from "../project-store.js";
import { limitsForPlan } from "../account/plans.js";
import { accountPlanFor } from "../billing/store.js";
import { forgetProjectStorage } from "../account/storage-quota.js";
import { archiveProject, deleteProjectArchive, projectArchiveInfo, startProjectRestore } from "../storage/project-archive.js";
import { cancelProjectRestore, projectRestoreJob, restoreJobActive } from "../storage/restore-jobs.js";
import { recordArchiveFailure } from "../storage/archive-health.js";
import { abortConversationRun, isConversationRunning, touchConversationRun } from "../agent/active-runs.js";
import { isRunActiveAnywhere } from "../agent/run-activity.js";
import { hydratePreview } from "../preview/preview-store.js";
import { stopPreview } from "../preview-manager.js";
import { recordAudit } from "../security/audit-journal.js";
import { deleteProjectMedia, mediaConfigFromEnv } from "../media/media-store.js";
/** How many chats the picker shows. Older sessions stay stored and reachable by id. */
const CONVERSATION_LIST_LIMIT = 50;

/** One line, trimmed: a chat title and a preview are read in a narrow row, not as text. */
function firstLine(value:string|undefined,max:number){
  const text=(value??"").split("\n").find(line=>line.trim())?.trim()??"";
  return text.length>max?text.slice(0,max)+"…":text;
}

/**
 * The chat list answers "which sessions does this project have", so it carries a label
 * and a short preview instead of the stored turns: a long run holds hundreds of tool
 * results, and no picker needs them. Conversation titles stay "Новая сессия" until the
 * user renames them, so the first question the user asked is what the row is called.
 */
export function conversationSummaries(conversations:Conversation[],limit=CONVERSATION_LIST_LIMIT){
  return conversations.slice(0,limit).map(conversation=>{
    const visible=conversation.messages.filter(message=>message.role==="user"||message.role==="assistant");
    const firstUser=visible.find(message=>message.role==="user");
    const last=visible.at(-1);
    return {
      id:conversation.id,
      projectId:conversation.projectId,
      title:conversation.title,
      label:firstLine(firstUser?.content,80)||conversation.title,
      preview:firstLine(last?.content,120),
      messageCount:visible.length,
      createdAt:conversation.createdAt,
      updatedAt:conversation.updatedAt,
    };
  });
}

export async function registerProjectRoutes(app:FastifyInstance){
  app.get("/api/projects",async(request,reply)=>{const user=await requireUser(request,reply);if(!user)return;return {projects:await listProjects(user.id)};});
  app.get("/api/projects/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    return {...project,archived:Boolean(await projectArchiveInfo(p.id,project.userId))};
  });
  app.post("/api/projects",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const body=z.object({name:z.string().max(120).optional()}).parse(request.body);
    // IP не ограничивает число проектов: счётчик по адресу бил бы по общим сетям, а от фермы
    // аккаунтов защищает недельная квота запусков и обычный rate limit регистрации.
    const plan = await accountPlanFor(user.id);
    const limit=limitsForPlan(plan).projects;
    try{
      return reply.code(201).send(await createProjectWithinLimit(body.name??"Новый проект",undefined,user.id,limit));
    }catch(error){
      if(error instanceof ProjectLimitError)return reply.code(403).send({error:error.message,code:"PROJECT_LIMIT_REACHED",limit:error.limit,used:error.used,plan});
      throw error;
    }
  });
  app.patch("/api/projects/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    // Иконка меняется тем же запросом, что и название: в интерфейсе это одна форма.
    const body=z.object({
      name:z.string().trim().min(1,"Название не может быть пустым").max(120).optional(),
      icon:z.string().trim().max(40).optional(),
    }).refine(value=>value.name!==undefined||value.icon!==undefined,{message:"Нечего сохранять"}).parse(request.body);
    if(body.icon&&!isProjectIcon(body.icon))return reply.code(400).send({error:"Неизвестная иконка проекта"});
    const project=await updateProject(p.id,user.id,body);
    if(!project)return reply.code(404).send({error:"Проект не найден"});
    return project;
  });
  /**
   * Перенос проекта другому аккаунту по почте получателя. Меняется только владелец:
   * файлы, чаты, секреты и опубликованный сайт остаются в проекте. Получатель должен
   * существовать и иметь свободное место по своему тарифу; аккаунтные свойства (тариф,
   * платежи, подключения GitHub) не переносятся. Работающий агент отменяет перенос.
   */
  app.post("/api/projects/:id/transfer",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const parsed=z.object({
      email:z.string().trim().email("Проверьте адрес почты").max(200),
      confirm:z.literal(true),
    }).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:parsed.error.issues[0]?.message??"Нужно подтверждение: { email, confirm: true }"});
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    const target=await findUserByEmail(parsed.data.email);
    if(!target)return reply.code(404).send({error:"Аккаунт с такой почтой не найден",code:"USER_NOT_FOUND"});
    if(target.id===user.id)return reply.code(400).send({error:"Проект уже принадлежит этому аккаунту",code:"SAME_USER"});
    const plan=await accountPlanFor(target.id);
    const targetProjects=await listProjects(target.id);
    if(targetProjects.length>=limitsForPlan(plan).projects){
      return reply.code(409).send({error:"У аккаунта-получателя нет свободного места для проекта",code:"TARGET_PROJECT_LIMIT"});
    }
    try{
      await transferProjects({fromUserId:user.id,toUserId:target.id,projectIds:[project.id]});
    }catch(error){
      if(error instanceof ProjectTransferError)return reply.code(error.statusCode).send({error:error.message,code:error.code});
      throw error;
    }
    await recordAudit({
      action:"project.transferred",
      actorType:"user",
      actorId:user.id,
      actorLabel:user.email,
      target:project.id,
      targetLabel:project.name,
      ip:request.ip,
      details:{fromUserId:user.id,toUserId:target.id,toEmail:target.email},
    });
    return {transferred:true,project:{id:project.id,name:project.name},to:{id:target.id,email:target.email}};
  });
  app.delete("/api/projects/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    // Имя нужно журналу после удаления: в записи останется и id, и человекочитаемое название.
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    // Агент может дописать файлы уже после удаления каталога — тогда удалённый проект
    // вернулся бы на диск и снова занял место. Удаление начинается только после остановки.
    if(await isRunActiveAnywhere(p.id))return reply.code(409).send({error:"Агент ещё работает в проекте — дождитесь окончания запуска или остановите его",code:"PROJECT_BUSY"});
    // Всё, что пишет в папку проекта, останавливается ДО `rm`: иначе распаковка архива или
    // контейнер предпросмотра могли вернуть каталог уже после удаления.
    cancelProjectRestore(p.id);
    await stopPreview(p.id).catch(error=>console.warn("[preview] не удалось остановить предпросмотр удаляемого проекта",error));
    if(!await deleteProject(p.id,user.id))return reply.code(404).send({error:"Проект не найден"});
    await recordAudit({
      action:"project.deleted",
      actorType:"user",
      actorId:user.id,
      actorLabel:user.email,
      target:p.id,
      targetLabel:project?.name??"",
      ip:request.ip,
    });
    // Размер удалённого проекта больше не существует: без этого квота помнила бы его
    // навсегда, а список проектов показывал бы место, которого нет. Проект уже удалён,
    // поэтому сбой учёта не должен превращать успешное удаление в ошибку.
    await forgetProjectStorage(p.id,user.id)
      .catch(error=>console.warn("[storage] не удалось очистить размер удалённого проекта",error));
    // Архив в бакете пережил бы удаление проекта и оплачивался бы дальше.
    await deleteProjectArchive(p.id,user.id)
      .catch(error=>console.warn("[storage] не удалось удалить архив проекта из хранилища",error));
    // Медиа из чата лежат в отдельном публичном бакете и не входят в архив проекта. Без этой
    // очистки после удаления проекта оставались бы оплачиваемые объекты, на которые больше
    // никто не ссылается. Сбой уборки не отменяет уже выполненное удаление проекта.
    let mediaDeleted=0;
    let mediaFailed=0;
    try{
      const config=mediaConfigFromEnv();
      if(config){
        const result=await deleteProjectMedia(config,user.id,p.id);
        mediaDeleted=result.deleted;
        mediaFailed=result.failed;
      }
    }catch(error){
      mediaFailed+=1;
      console.warn("[media] не удалось очистить медиа удалённого проекта",error);
    }
    return {deleted:true,mediaDeleted,mediaFailed};
  });
  /**
   * Холодный ярус: рабочая папка уезжает в объектное хранилище и освобождает диск ВМ. Открытие
   * проекта возвращает её само (`getSandbox`), поэтому эта пара ручек нужна панели и оператору,
   * а не обычному пути пользователя.
   */
  app.post("/api/projects/:id/archive",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    if(await isRunActiveAnywhere(p.id))return reply.code(409).send({error:"Агент ещё работает в проекте — дождитесь окончания запуска",code:"PROJECT_BUSY"});
    if(await hydratePreview(p.id))return reply.code(409).send({error:"Остановите предпросмотр: он держит файлы проекта открытыми",code:"PREVIEW_RUNNING"});
    try{
      const result=await archiveProject(p.id,user.id);
      return {archived:true,bytes:result.bytes,alreadyArchived:result.alreadyArchived};
    }catch(error){
      recordArchiveFailure();
      const message=error instanceof Error?error.message:String(error);
      return reply.code(400).send({error:message,code:"ARCHIVE_FAILED"});
    }
  });
  /**
   * Восстановление больше не держит запрос: проект в 200 МБ скачивается и распаковывается
   * десятки секунд, а HTTP отвечает сразу `202` и `jobId`. Дальше панель опрашивает
   * `GET .../archive` — там же `restoring`, `bytesDone` и `bytesTotal`.
   */
  app.post("/api/projects/:id/restore",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    try{
      const job=await startProjectRestore(p.id,user.id);
      // Архива нет — восстанавливать нечего; это не ошибка и не задание.
      if(!job)return {archived:false,restored:false,restoring:false,jobId:null,bytesDone:0,bytesTotal:0,phase:null};
      return reply.code(202).send({
        archived:true,
        restored:false,
        restoring:true,
        jobId:job.id,
        bytesDone:job.bytesDone,
        bytesTotal:job.bytesTotal,
        phase:job.state,
      });
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      return reply.code(502).send({error:message,code:"RESTORE_FAILED"});
    }
  });
  app.get("/api/projects/:id/archive",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    const record=await projectArchiveInfo(p.id,project.userId);
    // `job` живёт на этой машине: после перезапуска сервера панель увидит только отметку архива,
    // и первый же доступ к песочнице поставит восстановление заново.
    const job=projectRestoreJob(p.id);
    const restoring=job?restoreJobActive(job):false;
    return {
      archived:Boolean(record),
      bytes:record?.bytes??job?.bytesTotal??0,
      archivedAt:record?.archivedAt??null,
      restoring,
      bytesDone:job?.bytesDone??0,
      bytesTotal:job?.bytesTotal??record?.bytes??0,
      phase:restoring&&job?job.state:null,
      jobId:job?.id??null,
      error:job?.state==="failed"?job.error:null,
    };
  });
  /** Проектный маршрут чата: он попадает к ноде-владельцу проекта, где и живёт запуск. */
  app.get("/api/projects/:id/conversations/:conversationId",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    const conversation=await getConversation(p.conversationId);
    if(!conversation||conversation.projectId!==project.id)return reply.code(404).send({error:"Сессия не найдена"});
    return {...conversation,running:isConversationRunning(conversation.id)};
  });
  /** Только признак работы запуска: панель опрашивает его часто, не читая всю переписку. */
  app.get("/api/projects/:id/conversations/:conversationId/status",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    const meta=await conversationMeta(p.conversationId);
    if(!meta||meta.projectId!==project.id)return reply.code(404).send({error:"Сессия не найдена"});
    const running=isConversationRunning(meta.id);
    // Вкладка вернулась в чат и смотрит за работой: пока она опрашивает статус, запуск
    // не обрывается по пятиминутному таймеру после ухода. Пропал опрос — таймер снова идёт.
    if(running)touchConversationRun(meta.id);
    return {running};
  });
  app.post("/api/projects/:id/conversations/:conversationId/stop",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    const conversation=await getConversation(p.conversationId);
    if(!conversation||conversation.projectId!==project.id)return reply.code(404).send({error:"Сессия не найдена"});
    return {stopped:abortConversationRun(conversation.id)};
  });
  app.get("/api/projects/:id/conversations",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    return {conversations:conversationSummaries(await listConversations(p.id))};
  });
  app.post("/api/projects/:id/conversations",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const body=z.object({title:z.string().max(120).optional()}).parse(request.body);
    const project=await getProject(p.id);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Проект не найден"});
    return reply.code(201).send(await createConversation(p.id,body.title));
  });
  app.delete("/api/conversations/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const conversation=await getConversation(p.id);
    if(!conversation)return reply.code(404).send({error:"Сессия не найдена"});
    const project=await getProject(conversation.projectId);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Сессия не найдена"});
    // Удалить чат, в который агент прямо сейчас пишет, значит выдернуть сессию из-под запуска.
    // Остальные чаты проекта удаляются свободно — блокируется именно этот, а не весь проект.
    if(isConversationRunning(p.id))return reply.code(409).send({error:"Агент ещё работает в этом чате — дождитесь окончания запуска",code:"CONVERSATION_BUSY"});
    if(!await deleteConversation(p.id))return reply.code(404).send({error:"Сессия не найдена"});
    return {deleted:true};
  });
  /**
   * Правка резюме в окне планирования: человек переписывает шаги, добавляет и убирает их до того,
   * как агент начнёт работу. План лежит с чатом, поэтому правка переживает перезагрузку и видна
   * с другого устройства; кнопка «Переключиться на разработчика» отправляет этот же список.
   */
  app.patch("/api/conversations/:id/plan",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const body=z.object({items:z.array(z.object({
      title:z.string().trim().min(1).max(200),
      note:z.string().trim().max(1000).optional(),
      status:z.enum(["pending","in_progress","done"]).optional(),
    })).min(1).max(24)}).parse(request.body);
    const conversation=await getConversation(p.id);
    if(!conversation)return reply.code(404).send({error:"Сессия не найдена"});
    const project=await getProject(conversation.projectId);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Сессия не найдена"});
    // Работающий агент публикует свой план через plan.update: чужая правка под ним пропадёт.
    if(isConversationRunning(p.id))return reply.code(409).send({error:"Агент ещё работает в этом чате",code:"CONVERSATION_BUSY"});
    return saveConversationPlan(p.id,{
      items:body.items.map(item=>({title:item.title,status:item.status??"pending",...(item.note?{note:item.note}:{})})),
      updatedAt:new Date().toISOString(),
    });
  });
  app.get("/api/conversations/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const conversation=await getConversation(p.id);
    if(!conversation)return reply.code(404).send({error:"Сессия не найдена"});
    const project=await getProject(conversation.projectId);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Сессия не найдена"});
    // Панель по этому флагу понимает, что запуск продолжает работать в фоне после закрытия
    // вкладки или ухода со страницы, и ждёт готовый ответ вместо кнопки «Продолжить».
    return {...conversation,running:isConversationRunning(conversation.id)};
  });
  /** Остановка запуска этого чата без открытого сокета: кнопка «Стоп» после возврата в чат. */
  app.post("/api/conversations/:id/stop",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const conversation=await getConversation(p.id);
    if(!conversation)return reply.code(404).send({error:"Сессия не найдена"});
    const project=await getProject(conversation.projectId);
    if(!project||project.userId!==user.id)return reply.code(404).send({error:"Сессия не найдена"});
    return {stopped:abortConversationRun(p.id)};
  });
}
