import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { findUserByEmail } from "../auth/auth-store.js";
import { ProjectTransferError, transferProjects } from "../account/project-transfer.js";
import { createProject, createProjectWithinLimit, ProjectLimitError, getProject, createConversation, getConversation, conversationMeta, loadConversationHistory, listConversations, listProjects, deleteProject, deleteConversation, updateProject, saveConversationPlan } from "../project-store.js";
import { appendOrgAudit, attachOrgProject, getOrgMember, getOrganization, getOrganizationProject, listOrgProjects } from "../organizations/store.js";
import { companyRestrictedReason } from "../organizations/billing.js";
import { companyLimits } from "../organizations/billing-state.js";
import { getCompanyBillingSettings } from "../organizations/billing-settings.js";
import { isProjectIcon } from "../project-icon.js";
import { canvasPromptComment } from "../canvas/prompt.js";
import type { Conversation } from "../project-store.js";
import { limitsForPlan } from "../account/plans.js";
import { accountPlanFor } from "../billing/store.js";
import { forgetProjectStorage } from "../account/storage-quota.js";
import { archiveProject, deleteProjectArchive, projectArchiveInfo, startProjectRestore } from "../storage/project-archive.js";
import { cancelProjectRestore, projectRestoreJob, restoreJobActive } from "../storage/restore-jobs.js";
import { recordArchiveFailure } from "../storage/archive-health.js";
import { consumeRateLimit, type RateLimitVerdict } from "../storage/rate-limit-store.js";
import { abortConversationRun, isConversationRunning, touchConversationRun } from "../agent/active-runs.js";
import { isRunActiveAnywhere } from "../agent/run-activity.js";
import { hydratePreview } from "../preview/preview-store.js";
import { stopPreview } from "../preview-manager.js";
import { recordAudit } from "../security/audit-journal.js";
import { deleteProjectMedia, mediaConfigFromEnv } from "../media/media-store.js";
import { requireProjectAccess, accessRefusal, listAccessibleProjects, roleForProject, type ProjectRole } from "../collaboration/access.js";
import { clearProjectRuntimeState } from "../collaboration/presence.js";
import { removeProjectCollaboration } from "../collaboration/store.js";
import { publicProject } from "../projects/public-project.js";
import { filterProjectsBySearch } from "../projects/project-search.js";

/** How many chats the picker shows. Older sessions stay stored and reachable by id. */
const CONVERSATION_LIST_LIMIT = 50;

/** Восстановление из архива запускает тяжёлую распаковку: не чаще трёх раз в час на проект. */
const RESTORE_RATE_LIMIT = { limit: 3, windowMs: 60 * 60 * 1000 } as const;

/** Общее состояние архива и задания restore для `GET .../archive` и `GET .../restore/status`. */
async function projectRestoreState(projectId: string, ownerId: string) {
  const record = await projectArchiveInfo(projectId, ownerId);
  // `job` живёт на этой машине: после перезапуска сервера панель увидит только отметку архива,
  // и первый же доступ к песочнице поставит восстановление заново.
  const job = projectRestoreJob(projectId);
  const restoring = job ? restoreJobActive(job) : false;
  return {
    archived: Boolean(record),
    bytes: record?.bytes ?? job?.bytesTotal ?? 0,
    archivedAt: record?.archivedAt ?? null,
    restoring,
    bytesDone: job?.bytesDone ?? 0,
    bytesTotal: job?.bytesTotal ?? record?.bytes ?? 0,
    phase: restoring && job ? job.state : null,
    jobId: job?.id ?? null,
    error: job?.state === "failed" ? job.error : null,
  };
}

/** One line, trimmed: a chat title and a preview are read in a narrow row, not as text. */
function firstLine(value:string|undefined,max:number){
  const text=(value??"").split("\n").find(line=>line.trim())?.trim()??"";
  return text.length>max?text.slice(0,max)+"…":text;
}

/** Текст реплики для списка чатов: у задачи канваса видна только просьба, без селектора и координат. */
function readableMessage(content:string|undefined){
  return content===undefined?undefined:canvasPromptComment(content)??content;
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
      label:firstLine(readableMessage(firstUser?.content),80)||conversation.title,
      preview:firstLine(readableMessage(last?.content),120),
      messageCount:visible.length,
      createdAt:conversation.createdAt,
      updatedAt:conversation.updatedAt,
    };
  });
}

async function projectView(projectId: string, ownerId: string, role: ProjectRole, archived = false) {
  const project = await getProject(projectId);
  if (!project) return null;
  const link = await getOrganizationProject(projectId).catch(() => null);
  const org = link ? await getOrganization(link.orgId).catch(() => null) : null;
  const base = publicProject(project, {
    accessRole: role,
    shared: Boolean(link) || role !== "owner",
    ownerId,
    organizationId: link?.orgId ?? null,
    organizationName: org?.name ?? null,
  });
  return { ...base, archived: Boolean(archived) };
}

type ConversationAccess = {
  user: { id: string; email: string };
  conversation: Conversation;
  project: { id: string; userId: string };
  role: ProjectRole;
  ownerId: string;
};

/** Доступ к разговору через его проект: чтение — всем участникам, изменение — редактору. */
async function requireConversationAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  conversationId: string,
  action: "read" | "edit",
): Promise<ConversationAccess | null> {
  const user = await requireUser(request, reply);
  if (!user) return null;
  const conversation = await getConversation(conversationId);
  if (!conversation) {
    void reply.code(404).send({ error: "Сессия не найдена" });
    return null;
  }
  const project = await getProject(conversation.projectId);
  if (!project) {
    void reply.code(404).send({ error: "Сессия не найдена" });
    return null;
  }
  const role = await roleForProject(project, user.id);
  if (!role) {
    void reply.code(404).send({ error: "Сессия не найдена" });
    return null;
  }
  const refusal = accessRefusal(role, action);
  if (refusal) {
    void reply.code(refusal.status).send({ error: refusal.error, code: refusal.code });
    return null;
  }
  return { user, conversation, project: { id: project.id, userId: project.userId }, role, ownerId: project.userId };
}

export async function registerProjectRoutes(app:FastifyInstance){
  app.get("/api/projects",async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return;
    const query=z.object({search:z.string().trim().max(100).optional()}).parse(request.query);
    // Фильтр по названию и id идёт в памяти: строка поиска не попадает в SQL.
    return {projects:filterProjectsBySearch(await listAccessibleProjects(user.id),query.search)};
  });
  app.get("/api/projects/:id",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    const project=access.project;
    const view=await projectView(project.id,access.ownerId,access.role,Boolean(await projectArchiveInfo(p.id,project.userId)));
    if(!view)return reply.code(404).send({error:"Проект не найден"});
    return view;
  });
  app.post("/api/projects",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const body=z.object({name:z.string().max(120).optional(),organizationId:z.string().min(1).max(120).optional()}).parse(request.body);
    // Проект компании: принадлежит компании, лимит считается по её тарифу, а личный
    // счётчик проектов создателя не расходуется.
    if(body.organizationId){
      const org=await getOrganization(body.organizationId);
      const member=org?await getOrgMember(org.id,user.id):null;
      if(!org||!member)return reply.code(404).send({error:"Компания не найдена"});
      const restricted=await companyRestrictedReason(org);
      if(restricted)return reply.code(403).send({error:restricted,code:"ORG_PAYMENT_REQUIRED"});
      const settings=await getCompanyBillingSettings();
      const limits=companyLimits(org,settings);
      const attached=await listOrgProjects(org.id);
      if(limits.projects>0&&attached.length>=limits.projects){
        return reply.code(409).send({error:`На текущем тарифе компании доступно проектов: ${limits.projects}. Чтобы создать ещё, перейдите на тариф больше.`,code:"ORG_PROJECT_LIMIT",limit:limits.projects});
      }
      const created=await createProject(body.name??"Новый проект",undefined,user.id);
      try{
        await attachOrgProject({orgId:org.id,projectId:created.id,addedBy:user.id});
      }catch(error){
        await deleteProject(created.id,user.id).catch(()=>false);
        throw error;
      }
      await appendOrgAudit({orgId:org.id,actorId:user.id,actorEmail:user.email,action:"project.created",target:created.id,details:{name:created.name}});
      const role:ProjectRole=member.role==="member"?"editor":"owner";
      return reply.code(201).send(await projectView(created.id,created.userId,role));
    }
    // IP не ограничивает число проектов: счётчик по адресу бил бы по общим сетям, а от фермы
    // аккаунтов защищает дневная квота запусков и обычный rate limit регистрации.
    const plan = await accountPlanFor(user.id);
    const limit=limitsForPlan(plan).projects;
    try{
      const created=await createProjectWithinLimit(body.name??"Новый проект",undefined,user.id,limit);
      return reply.code(201).send(publicProject(created,{accessRole:"owner",shared:false,ownerId:created.userId,organizationId:null,organizationName:null}));
    }catch(error){
      if(error instanceof ProjectLimitError)return reply.code(403).send({error:error.message,code:"PROJECT_LIMIT_REACHED",limit:error.limit,used:error.used,plan});
      throw error;
    }
  });
  app.patch("/api/projects/:id",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    // Иконка меняется тем же запросом, что и название: в интерфейсе это одна форма.
    const body=z.object({
      name:z.string().trim().min(1,"Название не может быть пустым").max(120).optional(),
      icon:z.string().trim().max(40).optional(),
    }).refine(value=>value.name!==undefined||value.icon!==undefined,{message:"Нечего сохранять"}).parse(request.body);
    if(body.icon&&!isProjectIcon(body.icon))return reply.code(400).send({error:"Неизвестная иконка проекта"});
    const access=await requireProjectAccess(request,reply,p.id,"edit"); if(!access)return;
    const project=await updateProject(p.id,access.ownerId,body);
    if(!project)return reply.code(404).send({error:"Проект не найден"});
    // Карточка собирается тем же способом, что и при чтении: компания проекта и владелец
    // не теряются после переименования.
    const view=await projectView(p.id,access.ownerId,access.role);
    if(!view)return reply.code(404).send({error:"Проект не найден"});
    return view;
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
    const access=await requireProjectAccess(request,reply,p.id,"owner"); if(!access)return;
    const project=access.project;
    // Проект компании нельзя унести в личный аккаунт: сначала его отвязывают от компании.
    if(await getOrganizationProject(project.id).catch(()=>null)){
      return reply.code(409).send({error:"Проект принадлежит компании: отвяжите его от компании в разделе «Компании», затем переносите в личный аккаунт.",code:"ORG_PROJECT_TRANSFER"});
    }
    const target=await findUserByEmail(parsed.data.email);
    if(!target)return reply.code(404).send({error:"Аккаунт с такой почтой не найден",code:"USER_NOT_FOUND"});
    if(target.id===access.ownerId)return reply.code(400).send({error:"Проект уже принадлежит этому аккаунту",code:"SAME_USER"});
    const plan=await accountPlanFor(target.id);
    const targetProjects=await listProjects(target.id);
    if(targetProjects.length>=limitsForPlan(plan).projects){
      return reply.code(409).send({error:"У аккаунта-получателя нет свободного места для проекта",code:"TARGET_PROJECT_LIMIT"});
    }
    try{
      await transferProjects({fromUserId:access.ownerId,toUserId:target.id,projectIds:[project.id]});
    }catch(error){
      if(error instanceof ProjectTransferError)return reply.code(error.statusCode).send({error:error.message,code:error.code});
      throw error;
    }
    // Старые участники и приглашения не должны перейти новому владельцу.
    await removeProjectCollaboration(project.id).catch(error=>console.warn("[collaboration] не удалось очистить доступ после переноса",error));
    clearProjectRuntimeState(project.id);
    await recordAudit({
      action:"project.transferred",
      actorType:"user",
      actorId:user.id,
      actorLabel:user.email,
      target:project.id,
      targetLabel:project.name,
      ip:request.ip,
      details:{fromUserId:access.ownerId,toUserId:target.id,toEmail:target.email},
    });
    return {transferred:true,project:{id:project.id,name:project.name},to:{id:target.id,email:target.email}};
  });
  app.delete("/api/projects/:id",async(request,reply)=>{
    const user=await requireUser(request,reply); if(!user)return;
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"owner"); if(!access)return;
    const project=access.project;
    // Агент может дописать файлы уже после удаления каталога — тогда удалённый проект
    // вернулся бы на диск и снова занял место. Удаление начинается только после остановки.
    if(await isRunActiveAnywhere(p.id))return reply.code(409).send({error:"Агент ещё работает в проекте — дождитесь окончания запуска или остановите его",code:"PROJECT_BUSY"});
    // Всё, что пишет в папку проекта, останавливается ДО `rm`: иначе распаковка архива или
    // контейнер предпросмотра могли вернуть каталог уже после удаления.
    cancelProjectRestore(p.id);
    await stopPreview(p.id).catch(error=>console.warn("[preview] не удалось остановить предпросмотр удаляемого проекта",error));
    if(!await deleteProject(p.id,access.ownerId))return reply.code(404).send({error:"Проект не найден"});
    await removeProjectCollaboration(p.id).catch(error=>console.warn("[collaboration] не удалось очистить доступ удалённого проекта",error));
    clearProjectRuntimeState(p.id);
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
    await forgetProjectStorage(p.id,access.billingSubjectId)
      .catch(error=>console.warn("[storage] не удалось очистить размер удалённого проекта",error));
    // Архив в бакете пережил бы удаление проекта и оплачивался бы дальше.
    await deleteProjectArchive(p.id,access.ownerId)
      .catch(error=>console.warn("[storage] не удалось удалить архив проекта из хранилища",error));
    // Медиа из чата лежат в отдельном публичном бакете и не входят в архив проекта. Без этой
    // очистки после удаления проекта оставались бы оплачиваемые объекты, на которые больше
    // никто не ссылается. Сбой уборки не отменяет уже выполненное удаление проекта.
    let mediaDeleted=0;
    let mediaFailed=0;
    try{
      const config=mediaConfigFromEnv();
      if(config){
        // Медиа проекта компании лежат под префиксом `org:<id>`, личного — под id владельца:
        // чистим оба, иначе старые файлы пережили бы удаление проекта.
        for(const subject of new Set([access.billingSubjectId,access.ownerId])){
          const result=await deleteProjectMedia(config,subject,p.id);
          mediaDeleted+=result.deleted;
          mediaFailed+=result.failed;
        }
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
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"owner"); if(!access)return;
    if(await isRunActiveAnywhere(p.id))return reply.code(409).send({error:"Агент ещё работает в проекте — дождитесь окончания запуска",code:"PROJECT_BUSY"});
    if(await hydratePreview(p.id))return reply.code(409).send({error:"Остановите предпросмотр: он держит файлы проекта открытыми",code:"PREVIEW_RUNNING"});
    try{
      const result=await archiveProject(p.id,access.ownerId);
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
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"owner"); if(!access)return;
    let limit:RateLimitVerdict;
    try{
      limit=await consumeRateLimit("project-restore:"+p.id,RESTORE_RATE_LIMIT.limit,RESTORE_RATE_LIMIT.windowMs);
    }catch(error){
      console.warn("[restore] счётчик частоты недоступен",error);
      return reply.code(503).send({error:"Не удалось проверить лимит восстановлений. Попробуйте позже.",code:"RESTORE_LIMIT_UNAVAILABLE"});
    }
    if(!limit.allowed){
      reply.header("Retry-After",String(limit.retryAfter));
      return reply.code(429).send({
        error:"Слишком много восстановлений проекта: не более 3 в час. Попробуйте позже.",
        code:"RESTORE_RATE_LIMITED",
        retryAfter:limit.retryAfter,
      });
    }
    try{
      const job=await startProjectRestore(p.id,access.ownerId);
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
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    return await projectRestoreState(p.id,access.ownerId);
  });
  /** Статус задания восстановления: тот же прогресс, плюс машинное состояние и время шагов. */
  app.get("/api/projects/:id/restore/status",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    const current=await projectRestoreState(p.id,access.ownerId);
    const job=projectRestoreJob(p.id);
    return {
      ...current,
      state:job?.state??null,
      startedAt:job?.startedAt??null,
      finishedAt:job?.finishedAt??null,
    };
  });
  /** Проектный маршрут чата: он попадает к ноде-владельцу проекта, где и живёт запуск. */
  app.get("/api/projects/:id/conversations/:conversationId",async(request,reply)=>{
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    // Длинный чат открывается хвостом: последние сообщения и окна старше по `before`.
    // Без параметров маршрут отдаёт всю сессию, как и раньше.
    const page=z.object({limit:z.coerce.number().int().min(1).max(500).optional(),before:z.coerce.number().int().min(0).optional()}).parse(request.query);
    if(page.limit!==undefined||page.before!==undefined){
      const history=await loadConversationHistory(p.conversationId,{limit:page.limit??200,...(page.before!==undefined?{before:page.before}:{})});
      if(!history||history.projectId!==access.project.id)return reply.code(404).send({error:"Сессия не найдена"});
      return {...history,running:isConversationRunning(history.id)};
    }
    const conversation=await getConversation(p.conversationId);
    if(!conversation||conversation.projectId!==access.project.id)return reply.code(404).send({error:"Сессия не найдена"});
    return {...conversation,running:isConversationRunning(conversation.id)};
  });
  /** Только признак работы запуска: панель опрашивает его часто, не читая всю переписку. */
  app.get("/api/projects/:id/conversations/:conversationId/status",async(request,reply)=>{
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    const meta=await conversationMeta(p.conversationId);
    if(!meta||meta.projectId!==access.project.id)return reply.code(404).send({error:"Сессия не найдена"});
    const running=isConversationRunning(meta.id);
    // Вкладка вернулась в чат и смотрит за работой: пока она опрашивает статус, запуск
    // не обрывается по пятиминутному таймеру после ухода. Наблюдатель не продлевает запуск.
    if(running&&access.role!=="viewer")touchConversationRun(meta.id);
    return {running};
  });
  app.post("/api/projects/:id/conversations/:conversationId/stop",async(request,reply)=>{
    const p=z.object({id:z.string().min(1),conversationId:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"edit"); if(!access)return;
    const conversation=await getConversation(p.conversationId);
    if(!conversation||conversation.projectId!==access.project.id)return reply.code(404).send({error:"Сессия не найдена"});
    return {stopped:abortConversationRun(conversation.id)};
  });
  app.get("/api/projects/:id/conversations",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireProjectAccess(request,reply,p.id,"read"); if(!access)return;
    return {conversations:conversationSummaries(await listConversations(p.id))};
  });
  app.post("/api/projects/:id/conversations",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const body=z.object({title:z.string().max(120).optional()}).parse(request.body);
    const access=await requireProjectAccess(request,reply,p.id,"edit"); if(!access)return;
    return reply.code(201).send(await createConversation(p.id,body.title));
  });
  app.delete("/api/conversations/:id",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireConversationAccess(request,reply,p.id,"edit"); if(!access)return;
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
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const body=z.object({items:z.array(z.object({
      title:z.string().trim().min(1).max(200),
      note:z.string().trim().max(1000).optional(),
      status:z.enum(["pending","in_progress","done"]).optional(),
    })).min(1).max(24)}).parse(request.body);
    const access=await requireConversationAccess(request,reply,p.id,"edit"); if(!access)return;
    // Работающий агент публикует свой план через plan.update: чужая правка под ним пропадёт.
    if(isConversationRunning(p.id))return reply.code(409).send({error:"Агент ещё работает в этом чате",code:"CONVERSATION_BUSY"});
    return saveConversationPlan(p.id,{
      items:body.items.map(item=>({title:item.title,status:item.status??"pending",...(item.note?{note:item.note}:{})})),
      updatedAt:new Date().toISOString(),
    });
  });
  app.get("/api/conversations/:id",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireConversationAccess(request,reply,p.id,"read"); if(!access)return;
    // Панель по этому флагу понимает, что запуск продолжает работать в фоне после закрытия
    // вкладки или ухода со страницы, и ждёт готовый ответ вместо кнопки «Продолжить».
    return {...access.conversation,running:isConversationRunning(access.conversation.id)};
  });
  /** Остановка запуска этого чата без открытого сокета: кнопка «Стоп» после возврата в чат. */
  app.post("/api/conversations/:id/stop",async(request,reply)=>{
    const p=z.object({id:z.string().min(1)}).parse(request.params);
    const access=await requireConversationAccess(request,reply,p.id,"edit"); if(!access)return;
    return {stopped:abortConversationRun(p.id)};
  });
}
