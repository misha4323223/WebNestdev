import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, readdir, rename, rm, stat } from "node:fs/promises";
import { discardTempFile } from "./storage/temp-file.js";
import path from "node:path";
import { sandboxMemoryMb, sandboxRootPath, workspaceDiskMb } from "./sandbox/config.js";
import { isLocalWorkspace, ownerRoutingEnabled, workspaceMode } from "./sandbox/workspace-mode.js";
import { chooseProjectNode, NoSandboxNodeError } from "./nodes/placement.js";
import { nodeId } from "./nodes/identity.js";
import type { ChatMessage, PlanState, ReasoningBlock } from "./types.js";
import { initializeStorage, isPostgresEnabled, ydbQuery, getTable } from "./storage/ydb.js";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "./storage/secret-crypto.js";
import type { YdbQueryTag } from "./storage/pg.js";
import { detachOrgProject, getOrganizationProject, listAllOrganizationProjectIds } from "./organizations/store.js";

export type RepositoryProvider = "github" | "gitlab" | "gitverse" | "sourcecraft";
export type GitHubRepositoryRef = {
  /** Старые записи без поля — это GitHub; GitLab появился позже. */
  provider?: RepositoryProvider;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  url: string;
  /** Адрес для git clone/push, когда он отличается от ссылки в браузере (GitLab). */
  cloneUrl?: string;
};

export type Project = {
  id:string;
  name:string;
  /** Иконка продукта: идентификатор из `project-icon.ts`; пусто — не выбрана. */
  icon?:string;
  createdAt:string;
  updatedAt:string;
  github?:GitHubRepositoryRef;
  userId: string;
  /** Execution node the project is pinned to; empty on projects created before stage 3.1. */
  node?: string;
  /** `shared` — Gluster, `local` — only this project's node. */
  workspaceMode?: "shared" | "local";
  /** Monotonic generation used to fence stale writers after migration. */
  workspaceEpoch?: number;
  snapshotKey?: string;
  snapshotAt?: string;
  workspaceBytes?: number;
};
export type Conversation = { id:string; projectId:string; title:string; messages:ChatMessage[]; /** Время каждого сообщения: по нему чекпоинт возвращается к своему ответу. */ messageTimes?:string[]; plan?:PlanState|null; /** Главы рабочей памяти прошлых запусков (сырой JSON, разбирает agent/conversation-memory.ts). */ memoryJson?:string; createdAt:string; updatedAt:string };
export type ProjectProviderConfig = { provider:string; baseUrl:string; model:string; token?:string };
const root=process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");

export async function ensureDataDir(){await mkdir(root,{recursive:true})}

export async function getProject(projectId:string):Promise<Project|null>{
  if(isPostgresEnabled()){
    // The `node` column is added by initializeStorage's migration. Waiting here is what keeps a
    // request that arrives immediately after deploy from selecting a column that does not exist yet.
    await initializeStorage();
    const [rows]=await ydbQuery()<Array<{id:string;name:string;created_at:string;updated_at:string;github_json:string;user_id:string;node:string;icon:string;workspace_mode:string;workspace_epoch:number|string;snapshot_key:string;snapshot_at:string|null;workspace_bytes:number|string}>>`
      SELECT id,name,icon,created_at,updated_at,github_json,user_id,node,
             workspace_mode,workspace_epoch,snapshot_key,snapshot_at,workspace_bytes
      FROM ${ydbQuery().identifier(getTable("projects"))}
      WHERE id = ${projectId}
      LIMIT 1
    `;
    const row=rows?.[0];
    if(!row)return null;
    return {
      id:row.id,name:row.name,createdAt:row.created_at,updatedAt:row.updated_at,userId:row.user_id,
      ...(row.github_json ? {github:JSON.parse(row.github_json) as GitHubRepositoryRef} : {}),
      ...(row.node ? {node:row.node} : {}),
      ...(row.icon ? {icon:row.icon} : {}),
      workspaceMode:row.workspace_mode==="local"?"local":"shared",
      workspaceEpoch:Number(row.workspace_epoch??0)||0,
      ...(row.snapshot_key?{snapshotKey:row.snapshot_key}:{}),
      ...(row.snapshot_at?{snapshotAt:row.snapshot_at}:{}),
      workspaceBytes:Number(row.workspace_bytes??0)||0
    };
  }
  try{return JSON.parse(await readFile(path.join(root,"projects",projectId+".json"),"utf8")) as Project}catch{return null}
}

export async function listProjects(userId:string){
  if(isPostgresEnabled()){
    await initializeStorage();
    const projectsTable=ydbQuery().identifier(getTable("projects"));
    const orgProjectsTable=ydbQuery().identifier(getTable("organization_projects"));
    const [rows]=await ydbQuery()<Array<{id:string;name:string;created_at:string;updated_at:string;github_json:string;user_id:string;node:string;icon:string;workspace_mode:string;workspace_epoch:number|string;snapshot_key:string;snapshot_at:string|null;workspace_bytes:number|string}>>`
      SELECT p.id,p.name,p.icon,p.created_at,p.updated_at,p.github_json,p.user_id,p.node,
             p.workspace_mode,p.workspace_epoch,p.snapshot_key,p.snapshot_at,p.workspace_bytes
      FROM ${projectsTable} p
      WHERE p.user_id = ${userId}
        AND NOT EXISTS (SELECT 1 FROM ${orgProjectsTable} op WHERE op.project_id = p.id)
      ORDER BY p.updated_at DESC
    `;
    return rows.map(row=>({
      id:row.id,name:row.name,createdAt:row.created_at,updatedAt:row.updated_at,userId:row.user_id,
      ...(row.github_json ? {github:JSON.parse(row.github_json) as GitHubRepositoryRef} : {}),
      ...(row.node ? {node:row.node} : {}),
      ...(row.icon ? {icon:row.icon} : {}),
      workspaceMode:row.workspace_mode==="local"?"local" as const:"shared" as const,
      workspaceEpoch:Number(row.workspace_epoch??0)||0,
      ...(row.snapshot_key?{snapshotKey:row.snapshot_key}:{}),
      ...(row.snapshot_at?{snapshotAt:row.snapshot_at}:{}),
      workspaceBytes:Number(row.workspace_bytes??0)||0
    }));
  }
  const result:Project[]=[];
  // Проекты компаний не входят в личный список: их владелец — компания, а не создатель.
  const orgProjectIds=new Set(await listAllOrganizationProjectIds().catch(()=>[]));
  try{
    await mkdir(path.join(root,"projects"),{recursive:true});
    for(const n of await readdir(path.join(root,"projects"))){
      if(!n.endsWith(".json"))continue;
      try{
        const p=JSON.parse(await readFile(path.join(root,"projects",n),"utf8")) as Project;
        if(p.userId===userId&&!orgProjectIds.has(p.id))result.push(p);
      }catch{/* битый файл проекта не должен ронять список */}
    }
  }catch{/* каталога projects ещё нет — список пуст */}
  return result.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Проекты, чей workspace лежит на этом узле. В shared-режиме это все проекты; в локальном —
 * только проекты с `workspace_mode=local`, закреплённые за этой нодой. Фоновые задачи обязаны
 * использовать этот список, иначе планировщик одной ноды попытается архивировать/удалить
 * локальный каталог другой.
 */
export async function listProjectOwnersOnThisNode(): Promise<ProjectOwner[]> {
  const local = nodeId();
  return (await listProjectOwners()).filter(project =>
    project.workspaceMode !== "local" || (project.node?.trim() || local) === local,
  );
}

/**
 * Все проекты без содержимого — только владение. Нужно сверке хранилища: она обходит диск и
 * должна знать, какому аккаунту принадлежит каталог, не загружая диалоги и секреты проектов.
 */
export type ProjectOwner = {
  id:string; name:string; userId:string; updatedAt:string; node?:string;
  workspaceMode?:"shared"|"local"; workspaceEpoch?:number;
};

export async function listProjectOwners():Promise<ProjectOwner[]>{
  if(isPostgresEnabled()){
    await initializeStorage();
    const [rows]=await ydbQuery()<Array<{id:string;name:string;user_id:string;updated_at:string;node:string;workspace_mode:string;workspace_epoch:number|string}>>`
      SELECT id,name,user_id,updated_at,node,workspace_mode,workspace_epoch
      FROM ${ydbQuery().identifier(getTable("projects"))}
    `;
    return rows.map(row=>({
      id:row.id,name:row.name,userId:row.user_id,updatedAt:row.updated_at,
      ...(row.node?{node:row.node}:{}),
      workspaceMode:row.workspace_mode==="local"?"local" as const:"shared" as const,
      workspaceEpoch:Number(row.workspace_epoch??0)||0,
    }));
  }
  const result:ProjectOwner[]=[];
  try{
    for(const name of await readdir(path.join(root,"projects"))){
      if(!name.endsWith(".json"))continue;
      try{
        const project=JSON.parse(await readFile(path.join(root,"projects",name),"utf8")) as Project;
        if(!project?.id||!project.userId)continue;
        result.push({
          id:project.id,name:project.name,userId:project.userId,updatedAt:project.updatedAt,
          ...(project.node?{node:project.node}:{}),
          ...(project.workspaceMode?{workspaceMode:project.workspaceMode}:{}),
          ...(project.workspaceEpoch!==undefined?{workspaceEpoch:project.workspaceEpoch}:{}),
        });
      }catch{/* битый файл проекта пропускаем */}
    }
  }catch{/* каталог ещё не создан — список пуст */}
  return result;
}

function newProject(name:string,github:GitHubRepositoryRef|undefined,userId:string,node:string):Project{
  const now=new Date().toISOString();
  return {
    id:randomUUID(),name:name.trim()||"Новый проект",github,userId,node,createdAt:now,updatedAt:now,
    workspaceMode:workspaceMode(),workspaceEpoch:0,workspaceBytes:0,
  };
}
async function persistProject(project:Project){
  if(isPostgresEnabled()){
    await ydbQuery()`
      INSERT INTO ${ydbQuery().identifier(getTable("projects"))}
        (id,name,created_at,updated_at,github_json,user_id,node,workspace_mode,workspace_epoch,workspace_bytes,icon)
      VALUES (${project.id},${project.name},${project.createdAt},${project.updatedAt},${project.github ? JSON.stringify(project.github) : ""},${project.userId},${project.node ?? ""},${project.workspaceMode ?? "shared"},${project.workspaceEpoch ?? 0},${project.workspaceBytes ?? 0},${project.icon ?? ""})
    `;
    return project;
  }
  await mkdir(path.join(root,"projects"),{recursive:true});
  await writeFile(path.join(root,"projects",project.id+".json"),JSON.stringify(project,null,2),{flag:"wx"});
  return project;
}
function assertNodeWorkspace(node:{id:string}){
  if(node.id===nodeId())return;
  if(workspaceMode()==="local"){
    // Локальный workspace на другой ноде допустим только если запрос к нему умеет дойти до
    // владельца. Без owner-routing создавать проект там означало бы создать его в никуда.
    if(ownerRoutingEnabled())return;
    throw new NoSandboxNodeError(
      "Выбран удалённый узел " + node.id + ", но owner-routing выключен: " +
        "в локальном режиме запрос к проекту обязан доходить до ноды-владельца. " +
        "Включите WEBNESTDEV_OWNER_ROUTING или выведите узел из обслуживания.",
    );
  }
  if(process.env.WEBNESTDEV_SHARED_SANDBOX!=="1"){
    throw new NoSandboxNodeError(
      "Выбран удалённый узел " + node.id + ", но WEBNESTDEV_SHARED_SANDBOX не включён: " +
        "API и runner должны видеть один SANDBOX_DIR. Включите общий каталог или выведите узел из обслуживания.",
    );
  }
}

function placementRequest(){
  return {
    requiredMemoryMb: sandboxMemoryMb(),
    ...(workspaceMode() === "local" ? { requiredDiskMb: workspaceDiskMb() } : {}),
  };
}

export async function createProject(name:string,github:GitHubRepositoryRef|undefined,userId:string,options:{node?:string}={}):Promise<Project>{
  // Обычно проект уходит на самую свободную ноду. Вызывающий может закрепить его за собой —
  // так делает eval: проект создаётся и проверяется в одном процессе, и чужая нода для него
  // недоступна.
  const node=await chooseProjectNode({...placementRequest(),...(options.node?{requiredNode:options.node}:{})});
  assertNodeWorkspace(node);
  return persistProject(newProject(name,github,userId,node.id));
}

export class WorkspaceMigrationRequiredError extends Error {
  readonly statusCode=409;
  readonly code="WORKSPACE_MIGRATION_REQUIRED";
  constructor(message:string){
    super(message);
    this.name="WorkspaceMigrationRequiredError";
  }
}

export class ProjectLimitError extends Error {
  readonly statusCode=403;
  constructor(readonly limit:number,readonly used:number){
    super("Достигнут лимит проектов");
    this.name="ProjectLimitError";
  }
}
const projectLocks=new Map<string,Promise<unknown>>();
async function withProjectLock<T>(userId:string,action:()=>Promise<T>):Promise<T>{
  const previous=projectLocks.get(userId)??Promise.resolve();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve});
  const current=previous.then(()=>gate);
  projectLocks.set(userId,current);
  await previous;
  try{return await action()}
  finally{release();if(projectLocks.get(userId)===current)projectLocks.delete(userId)}
}
export async function createProjectWithinLimit(
  name:string,
  github:GitHubRepositoryRef|undefined,
  userId:string,
  limit:number,
  options:{node?:string}={},
):Promise<Project>{
  // Placement happens before the project row exists: the project must be pinned in the same
  // transaction that creates it, otherwise a failed insert leaves a node decision with no project.
  // Импорт передаёт `node`: файлы пишутся в ответ на этот же запрос, поэтому проект должен
  // оказаться на той ноде, которая его создаёт, а не на самой свободной в кластере.
  const node=await chooseProjectNode({...placementRequest(),...(options.node?{requiredNode:options.node}:{})});
  assertNodeWorkspace(node);
  const project=newProject(name,github,userId,node.id);
  if(isPostgresEnabled()){
    const sql=ydbQuery();
    const projectCountersTable=sql.identifier(getTable("project_counters"));
    const projectsTable=sql.identifier(getTable("projects"));
    const orgProjectsTable=sql.identifier(getTable("organization_projects"));
    await sql.transaction({idempotent:true},async tx=>{
      const [counterRows]=await tx<Array<{project_count:number|string|bigint}>>`
        SELECT project_count FROM ${projectCountersTable}
        WHERE user_id=${userId} LIMIT 1
      `;
      let used:number;
      if(counterRows[0]){
        used=Number(counterRows[0].project_count);
      }else{
        const [countRows]=await tx<Array<{project_count:number|string|bigint}>>`
          SELECT COUNT(*) AS project_count FROM ${projectsTable} p
          WHERE p.user_id=${userId}
            AND NOT EXISTS (SELECT 1 FROM ${orgProjectsTable} op WHERE op.project_id=p.id)
        `;
        used=Number(countRows[0]?.project_count??0);
      }
      if(used>=limit)throw new ProjectLimitError(limit,used);
      await tx`
        UPSERT INTO ${projectCountersTable}(user_id,project_count)
        VALUES(${userId},${used+1})
      `;
      await tx`
        INSERT INTO ${projectsTable}
          (id,name,created_at,updated_at,github_json,user_id,node,workspace_mode,workspace_epoch,workspace_bytes,icon)
        VALUES (${project.id},${project.name},${project.createdAt},${project.updatedAt},${project.github?JSON.stringify(project.github):""},${project.userId},${project.node??""},${project.workspaceMode??"shared"},${project.workspaceEpoch??0},${project.workspaceBytes??0},${project.icon??""})
      `;
    });
    return project;
  }
  return withProjectLock(userId,async()=>{
    const projects=await listProjects(userId);
    if(projects.length>=limit)throw new ProjectLimitError(limit,projects.length);
    return persistProject(project);
  });
}

/**
 * Пересчитывает личный счётчик проектов без проектов компаний. Нужен после привязки
 * или отвязки проекта: лимит личных проектов не должен уменьшаться из-за компании.
 */
export async function syncProjectCounter(userId:string):Promise<void>{
  if(!isPostgresEnabled())return;
  await initializeStorage();
  const sql=ydbQuery();
  const projectsTable=sql.identifier(getTable("projects"));
  const countersTable=sql.identifier(getTable("project_counters"));
  const orgProjectsTable=sql.identifier(getTable("organization_projects"));
  await sql`
    INSERT INTO ${countersTable} (user_id, project_count)
    SELECT CAST(${userId} AS TEXT), CAST(COUNT(*) AS INTEGER)
      FROM ${projectsTable} p
     WHERE p.user_id=${userId}
       AND NOT EXISTS (SELECT 1 FROM ${orgProjectsTable} op WHERE op.project_id=p.id)
    ON CONFLICT (user_id) DO UPDATE SET project_count = EXCLUDED.project_count
  `;
  await sql`DELETE FROM ${countersTable} WHERE user_id=${userId} AND project_count <= 0`;
}

/**
 * Передаёт владение проектами другому аккаунту. Меняется только `user_id`:
 * песочница, диалоги, провайдеры и секреты привязаны к `projectId` и остаются на месте.
 *
 * `tx` передаётся из общей транзакции переноса: в PostgreSQL смена владельца проекта,
 * сайта, размера и архива должна быть атомарной. Без него функция работает самостоятельно.
 * Возвращает число действительно переданных проектов — вызывающий сверяет его с запрошенным
 * списком и откатывает перенос, если проект успели удалить.
 */
export async function transferProjectOwners(
  projectIds:string[],
  fromUserId:string,
  toUserId:string,
  tx?:YdbQueryTag,
):Promise<number>{
  if(!projectIds.length)return 0;
  if(isPostgresEnabled()){
    const sql=tx??ydbQuery();
    const [rows]=await sql<Array<{id:string}>>`
      UPDATE ${sql.identifier(getTable("projects"))}
      SET user_id=${toUserId}
      WHERE user_id=${fromUserId} AND id = ANY(${projectIds})
      RETURNING id
    `;
    return rows.length;
  }
  let moved=0;
  await mkdir(path.join(root,"projects"),{recursive:true});
  for(const projectId of projectIds){
    const project=await getProject(projectId);
    if(!project||project.userId!==fromUserId)continue;
    await writeFile(path.join(root,"projects",projectId+".json"),JSON.stringify({...project,userId:toUserId},null,2));
    moved++;
  }
  return moved;
}

/**
 * Deletes a project together with everything that belongs to it: conversations,
 * provider credentials and the sandbox directory. Returns false when the project
 * does not exist or belongs to another account.
 */
export async function deleteProject(projectId:string,userId:string):Promise<boolean>{
  const project=await getProject(projectId);
  if(!project||project.userId!==userId)return false;
  // Проект компании не занимает личный счётчик создателя, а связь с компанией удаляется вместе с ним.
  const orgLink=await getOrganizationProject(projectId).catch(()=>null);
  if((project.workspaceMode==="local"||isLocalWorkspace(projectId)) && (project.node?.trim()||nodeId())!==nodeId()){
    throw new WorkspaceMigrationRequiredError(
      "Удалять проект нужно на ноде-владельце " + (project.node||nodeId()) + ": запрос не был маршрутизирован.",
    );
  }
  if(isPostgresEnabled()){
    const sql=ydbQuery();
    await sql.transaction({idempotent:true},async tx=>{
      await tx`DELETE FROM ${sql.identifier(getTable("conversation_messages"))} WHERE project_id=${projectId}`;
      await tx`DELETE FROM ${sql.identifier(getTable("conversations"))} WHERE project_id=${projectId}`;
      await tx`DELETE FROM ${sql.identifier(getTable("providers"))} WHERE project_id=${projectId}`;
      await tx`DELETE FROM ${sql.identifier(getTable("organization_projects"))} WHERE project_id=${projectId}`;
      await tx`DELETE FROM ${sql.identifier(getTable("projects"))} WHERE id=${projectId}`;
      if(!orgLink)await tx`UPDATE ${sql.identifier(getTable("project_counters"))} SET project_count=CASE WHEN project_count>0 THEN project_count-1 ELSE 0 END WHERE user_id=${userId}`;
    });
  }else{
    await rm(path.join(root,"projects",projectId+".json"),{force:true});
    await rm(path.join(root,"providers",projectId+".json"),{force:true});
    const conversations=path.join(root,"conversations");
    try{
      for(const name of await readdir(conversations)){
        if(!name.endsWith(".json"))continue;
        const file=path.join(conversations,name);
        try{
          const conversation=JSON.parse(await readFile(file,"utf8")) as Conversation;
          if(conversation.projectId===projectId)await rm(file,{force:true});
        }catch{/* битый файл разговора не мешает удалить остальные */}
      }
    }catch{/* каталога conversations может не быть */}
  }
  // Фоновые команды и секреты живут вне каталога проекта: контейнер задания продолжает
  // писать в примонтированную папку, а шифрованный файл секретов остался бы навсегда.
  // Убираем их до удаления каталога, чтобы процессы не успели вернуть файлы обратно.
  try {
    const { listSandboxJobs, stopSandboxJob } = await import("./sandbox/jobs.js");
    for (const job of listSandboxJobs(projectId)) await stopSandboxJob(projectId, userId, job.jobId);
  } catch (error) {
    console.warn("[sandbox] не удалось остановить задания удалённого проекта", error);
  }
  try {
    const { saveStoredSecretValues } = await import("./secrets/secret-store.js");
    await saveStoredSecretValues(projectId, {});
  } catch (error) {
    console.warn("[secrets] не удалось удалить секреты удалённого проекта", error);
  }
  await rm(sandboxRootPath(projectId),{recursive:true,force:true});
  // Горячий snapshot больше не нужен и продолжал бы занимать бакет после удаления проекта.
  if (project.snapshotKey) {
    try {
      const { deleteProjectSnapshot } = await import("./storage/workspace-snapshot.js");
      await deleteProjectSnapshot(projectId, project.snapshotKey);
    } catch (error) {
      console.warn("[storage] не удалось удалить snapshot удалённого проекта", error);
    }
  }
  // Сайт — отдельная запись и отдельный каталог релизов, поэтому удаление проекта не
  // удаляет его каскадом. Снимаем public-состояние и файлы здесь, чтобы после удаления
  // проекта не остался оплачиваемый диск и живой адрес. Динамический импорт не создаёт
  // цикл: site-store сам не импортирует project-store.
  try {
    const { getSiteByProject, markSiteDeleted } = await import("./hosting/site-store.js");
    const site = await getSiteByProject(projectId);
    if (site && site.status !== "deleted") {
      await markSiteDeleted(site.id);
      const { reconcileSite } = await import("./hosting/reconcile.js");
      await reconcileSite(site.id);
    }
  } catch (error) {
    console.warn("[hosting] не удалось удалить сайт проекта", error);
  }
  // Совместный доступ живёт отдельно от проекта: без очистки старые участники и
  // приглашения пережили бы удаление и могли бы открыть новый проект с тем же id.
  try {
    const [{ removeProjectCollaboration }, { clearProjectRuntimeState }] = await Promise.all([
      import("./collaboration/store.js"),
      import("./collaboration/presence.js"),
    ]);
    await removeProjectCollaboration(projectId);
    clearProjectRuntimeState(projectId);
  } catch (error) {
    console.warn("[collaboration] не удалось очистить доступ удалённого проекта", error);
  }
  // Задачи канваса переживают вкладку, поэтому после удаления проекта не должны оставаться.
  try {
    const { removeProjectCanvasTasks } = await import("./canvas/store.js");
    await removeProjectCanvasTasks(projectId);
  } catch (error) {
    console.warn("[canvas] не удалось удалить задачи канваса удалённого проекта", error);
  }
  if (orgLink) {
    await detachOrgProject(orgLink.orgId, projectId).catch(error =>
      console.warn("[organizations] не удалось удалить связь удалённого проекта с компанией", error),
    );
  }
  return true;
}

/**
 * Массовый перенос закреплений на один узел: либо переехали все перечисленные проекты, либо ни
 * один. В PostgreSQL это одна транзакция с `RETURNING`; в JSON-режиме — проверка всех проектов
 * до первой записи, чтобы половина списка не уехала при ошибке на середине.
 *
 * Бросает `PROJECT_CHANGED`, если набор изменился между чтением и записью: вызывающий отвечает
 * 409 и просит обновить карточку, а не сообщает о частичном успехе.
 */
export async function reassignProjectNodesAtomic(projectIds:string[],userId:string,node:string):Promise<number>{
  const ids=[...new Set(projectIds)];
  if(!ids.length)return 0;
  const now=new Date().toISOString();
  if(isPostgresEnabled()){
    const sql=ydbQuery();
    let moved=0;
    await sql.transaction({idempotent:true},async tx=>{
      const [rows]=await tx<Array<{id:string}>>`
        UPDATE ${tx.identifier(getTable("projects"))}
           SET node=${node},updated_at=${now}
         WHERE user_id=${userId} AND id = ANY(${ids})
        RETURNING id
      `;
      moved=rows.length;
      if(moved!==ids.length)throw new Error("PROJECT_CHANGED");
    });
    return moved;
  }
  const selected:Project[]=[];
  for(const projectId of ids){
    const project=await getProject(projectId);
    if(!project||project.userId!==userId)throw new Error("PROJECT_CHANGED");
    selected.push(project);
  }
  await mkdir(path.join(root,"projects"),{recursive:true});
  for(const project of selected){
    await writeFile(path.join(root,"projects",project.id+".json"),JSON.stringify({...project,node,updatedAt:now},null,2));
  }
  return selected.length;
}

/**
 * Привязывает проект к репозиторию GitHub. Так проект, созданный в приложении, получает
 * место, куда «Изменения» отправляют коммиты.
 */
export async function linkProjectGithub(projectId:string,userId:string,github:GitHubRepositoryRef):Promise<Project|null>{
  const project=await getProject(projectId);
  if(!project||project.userId!==userId)return null;
  const updated:Project={...project,github,updatedAt:new Date().toISOString()};
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("projects"))}
      SET github_json=${JSON.stringify(github)},updated_at=${updated.updatedAt}
      WHERE id=${projectId}
    `;
    return updated;
  }
  await mkdir(path.join(root,"projects"),{recursive:true});
  await writeFile(path.join(root,"projects",projectId+".json"),JSON.stringify(updated,null,2));
  return updated;
}

/**
 * Move a project pin without touching its files. Used only after a node is declared offline
 * and the caller has proved that no live preview/job still owns a container there. The hot
 * workspace is shared, so the new runner sees the same directory; the cold archive is untouched.
 */
export async function reassignProjectNode(projectId:string,userId:string,node:string):Promise<Project|null>{
  const project=await getProject(projectId);
  if(!project||project.userId!==userId)return null;
  if(project.workspaceMode==="local"||isLocalWorkspace(projectId)){
    throw new WorkspaceMigrationRequiredError(
      "В локальном режиме pin нельзя менять без переноса файлов: используйте миграцию проекта через snapshot.",
    );
  }
  const updated:Project={...project,node,updatedAt:new Date().toISOString()};
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("projects"))}
      SET node=${node},updated_at=${updated.updatedAt}
      WHERE id=${projectId}
    `;
    return updated;
  }
  await mkdir(path.join(root,"projects"),{recursive:true});
  await writeFile(path.join(root,"projects",projectId+".json"),JSON.stringify(updated,null,2));
  return updated;
}

/**
 * Меняет название и иконку проекта и поднимает время обновления: по нему список на главной
 * сортируется. `undefined` оставляет поле как есть, пустая иконка — «не выбрана». Возвращает
 * null, если проект не найден или принадлежит другому аккаунту.
 */
export async function updateProject(
  projectId:string,
  userId:string,
  patch:{name?:string;icon?:string},
):Promise<Project|null>{
  const project=await getProject(projectId);
  if(!project||project.userId!==userId)return null;
  const updated:Project={...project,updatedAt:new Date().toISOString()};
  if(patch.name!==undefined)updated.name=patch.name.trim().slice(0,120)||project.name;
  if(patch.icon!==undefined){
    if(patch.icon)updated.icon=patch.icon;
    else delete updated.icon;
  }
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("projects"))}
      SET name=${updated.name},icon=${updated.icon??""},updated_at=${updated.updatedAt}
      WHERE id=${projectId}
    `;
    return updated;
  }
  await mkdir(path.join(root,"projects"),{recursive:true});
  await writeFile(path.join(root,"projects",projectId+".json"),JSON.stringify(updated,null,2));
  return updated;
}

/** Переименование без смены иконки: прежний вызов для остальных мест. */
export async function renameProject(projectId:string,userId:string,name:string):Promise<Project|null>{
  return updateProject(projectId,userId,{name});
}

async function writeSecretJsonAtomic(file:string,value:unknown){
  await mkdir(path.dirname(file),{recursive:true});
  const temp=file+"."+randomUUID()+".tmp";
  try { await writeFile(temp,JSON.stringify(value,null,2),{mode:0o600}); await rename(temp,file); }
  catch(error){ await discardTempFile(temp); throw error; }
}

export async function getProjectProvider(projectId:string):Promise<ProjectProviderConfig|null>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{project_id:string;provider:string;base_url:string;model:string;token:string}>>`
      SELECT project_id,provider,base_url,model,token
      FROM ${ydbQuery().identifier(getTable("providers"))}
      WHERE project_id = ${projectId}
      LIMIT 1
    `;
    const row=rows?.[0];
    if(!row)return null;
    let token=row.token || undefined;
    if(token && !isEncryptedSecret(token)){
      const plaintext=token;
      token=encryptSecret(token);
      await ydbQuery()`
        UPSERT INTO ${ydbQuery().identifier(getTable("providers"))}
          (project_id,provider,base_url,model,token)
        VALUES (${projectId},${row.provider},${row.base_url},${row.model},${token})
      `;
      token=plaintext;
    } else if(token) token=decryptSecret(token);
    return {provider:row.provider,baseUrl:row.base_url,model:row.model,...(token ? {token} : {})};
  }
  const file=path.join(root,"providers",projectId+".json");
  try{
    const config=JSON.parse(await readFile(file,"utf8")) as ProjectProviderConfig;
    if(!config.token)return config;
    if(!isEncryptedSecret(config.token)){
      const plaintext=config.token;
      await writeSecretJsonAtomic(file,{...config,token:encryptSecret(plaintext)});
      return {...config,token:plaintext};
    }
    return {...config,token:decryptSecret(config.token)};
  }catch(error){
    if((error as NodeJS.ErrnoException).code==="ENOENT")return null;
    throw error;
  }
}

export async function saveProjectProvider(projectId:string,config:ProjectProviderConfig){
  if(!await getProject(projectId))throw new Error("Проект не найден");
  const token=config.token ? encryptSecret(config.token) : "";
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPSERT INTO ${ydbQuery().identifier(getTable("providers"))}
        (project_id,provider,base_url,model,token)
      VALUES (${projectId},${config.provider},${config.baseUrl},${config.model},${token})
    `;
    return config;
  }
  const persisted={...config,...(config.token ? {token} : {})};
  await writeSecretJsonAtomic(path.join(root,"providers",projectId+".json"),persisted);
  return config;
}

export async function removeProjectProvider(projectId:string){
  if(!await getProject(projectId))throw new Error("Проект не найден");
  if(isPostgresEnabled()){
    await ydbQuery()`
      DELETE FROM ${ydbQuery().identifier(getTable("providers"))}
      WHERE project_id=${projectId}
    `;
    return;
  }
  await rm(path.join(root,"providers",projectId+".json"),{force:true});
}

async function conversationsDir(){const d=path.join(root,"conversations");await mkdir(d,{recursive:true});return d}

/**
 * Старые строки и повреждённый JSON не должны ронять историю. Каждый узел приводится к полному
 * виду с безопасными значениями: клиент ждёт обязательные поля, а не частичный объект из БД.
 */
function normalizeReasoningBlock(value:unknown):ReasoningBlock|null{
  if(!value||typeof value!=="object")return null;
  const block=value as Partial<ReasoningBlock>;
  if(typeof block.id!=="string"||!block.id||typeof block.text!=="string")return null;
  const step=typeof block.step==="number"&&Number.isFinite(block.step)?block.step:1;
  return {
    id:block.id,
    runId:typeof block.runId==="string"?block.runId:"",
    ...(typeof block.parentId==="string"&&block.parentId?{parentId:block.parentId}:{}),
    kind:block.kind==="subagent"?"subagent":"step",
    title:typeof block.title==="string"&&block.title.trim()?block.title:"Шаг "+step,
    ...(typeof block.label==="string"&&block.label.trim()?{label:block.label}:{}),
    ...(typeof block.repeats==="number"&&Number.isFinite(block.repeats)&&block.repeats>0?{repeats:Math.floor(block.repeats)}:{}),
    text:block.text,
    step,
    status:block.status==="running"||block.status==="error"?block.status:"done",
    startedAt:typeof block.startedAt==="string"&&block.startedAt?block.startedAt:new Date(0).toISOString(),
    ...(typeof block.finishedAt==="string"&&block.finishedAt?{finishedAt:block.finishedAt}:{}),
  };
}
function parseReasoningBlocks(value:string|undefined):ReasoningBlock[]|undefined{
  if(!value)return undefined;
  try{
    const parsed=JSON.parse(value) as unknown;
    if(!Array.isArray(parsed))return undefined;
    const blocks=parsed.map(normalizeReasoningBlock).filter((block):block is ReasoningBlock=>Boolean(block));
    return blocks.length?blocks:undefined;
  }catch{return undefined}
}
function messageFromRow(row:{created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning?:string;reasoning_blocks?:string;author_json?:string}):ChatMessage{
  const base={role:row.role as ChatMessage["role"],content:row.content};
  if(row.role==="assistant"){
    const reasoningBlocks=parseReasoningBlocks(row.reasoning_blocks);
    return {
      ...base,role:"assistant",
      ...(row.tool_calls_json ? {tool_calls:JSON.parse(row.tool_calls_json) as Extract<ChatMessage,{role:"assistant"}>["tool_calls"]}: {}),
      ...(row.reasoning ? {reasoning:row.reasoning}: {}),
      ...(reasoningBlocks ? {reasoningBlocks}: {}),
    } as ChatMessage;
  }
  if(row.role==="tool")return {...base,role:"tool",tool_call_id:row.tool_call_id};
  if(row.role==="user"&&row.author_json){
    try{
      const author=JSON.parse(row.author_json) as {id?:unknown;email?:unknown};
      if(typeof author.id==="string"&&typeof author.email==="string")return {...base,role:"user",author:{id:author.id,email:author.email}};
    }catch{/* повреждённый автор не должен ломать чтение чата */}
  }
  return {...base,role:row.role as "user"|"system"};
}
/**
 * Tool output can be megabytes of logs, and a stored conversation is not a log archive:
 * the row keeps enough for the user to read what happened (and for the action list to
 * be rebuilt after a reload), while the model's own context keeps the full output.
 */
const MAX_STORED_TOOL_CHARS=16000;
/**
 * The chain of thought is shown in the panel and, for DeepSeek thinking mode, sent back with the
 * history when tools are in play. Four thousand characters cut the thread of a long reasoning step
 * exactly where the model had decided what to do; sixteen thousand keeps a real step readable while
 * still bounding what a long chat carries in the database.
 */
const MAX_STORED_REASONING_CHARS=16000;
/** Один шаг не должен съесть весь бюджет истории: длинная мысль режется, но остаётся читаемой. */
const MAX_STORED_REASONING_BLOCKS=24;
function clipStored(text:string,limit:number,label:string){
  return text.length<=limit?text:text.slice(0,limit)+'\n…['+label+']';
}
function boundReasoningBlocks(blocks:ReasoningBlock[]|undefined):ReasoningBlock[]|undefined{
  if(!blocks?.length)return blocks;
  let remaining=MAX_STORED_REASONING_CHARS;
  const bounded:ReasoningBlock[]=[];
  for(const block of blocks.slice(0,MAX_STORED_REASONING_BLOCKS)){
    if(remaining<=0)break;
    const text=block.text.length>remaining
      ? clipStored(block.text,remaining,"размышление обрезано при сохранении")
      : block.text;
    bounded.push({...block,text});
    remaining-=text.length;
  }
  return bounded.length?bounded:undefined;
}
function boundMessage(message:ChatMessage):ChatMessage{
  if(message.role==="tool"){
    if(message.content.length<=MAX_STORED_TOOL_CHARS)return message;
    return {...message,content:clipStored(message.content,MAX_STORED_TOOL_CHARS,"вывод обрезан при сохранении")};
  }
  if(message.role!=="assistant")return message;
  const reasoning=message.reasoning&&message.reasoning.length>MAX_STORED_REASONING_CHARS
    ? clipStored(message.reasoning,MAX_STORED_REASONING_CHARS,"размышление обрезано при сохранении")
    : message.reasoning;
  const reasoningBlocks=boundReasoningBlocks(message.reasoningBlocks);
  if(reasoning===message.reasoning&&reasoningBlocks===message.reasoningBlocks)return message;
  return {
    ...message,
    ...(reasoning?{reasoning}:{}),
    ...(reasoningBlocks?{reasoningBlocks}:{}),
  };
}
function messageRow(projectId:string,conversationId:string,message:ChatMessage,createdAt:string){
  return {
    conversationId,projectId,messageId:randomUUID(),createdAt,
    role:message.role,content:message.content,
    toolCallsJson:message.role==="assistant"&&message.tool_calls ? JSON.stringify(message.tool_calls):"",
    reasoningJson:message.role==="assistant"&&message.reasoning ? message.reasoning:"",
    reasoningBlocksJson:message.role==="assistant"&&message.reasoningBlocks?.length ? JSON.stringify(message.reasoningBlocks):"",
    authorJson:message.role==="user"&&message.author ? JSON.stringify(message.author):"",
    toolCallId:message.role==="tool" ? message.tool_call_id:""
  };
}

export async function createConversation(projectId:string,title="Новая сессия"){
  if(!await getProject(projectId))throw new Error("Проект не найден");
  const now=new Date().toISOString();
  const c:Conversation={id:randomUUID(),projectId,title:title.trim()||"Новая сессия",messages:[],createdAt:now,updatedAt:now};
  if(isPostgresEnabled()){
    await ydbQuery()`
      INSERT INTO ${ydbQuery().identifier(getTable("conversations"))}
        (id,project_id,title,messages_json,plan_json,created_at,updated_at)
      VALUES (${c.id},${c.projectId},${c.title},"","",${c.createdAt},${c.updatedAt})
    `;
    return c;
  }
  await writeFile(path.join(await conversationsDir(),c.id+".json"),JSON.stringify(c,null,2));
  return c;
}

export async function getConversation(id:string):Promise<Conversation|null>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{id:string;project_id:string;title:string;messages_json:string;plan_json:string;memory_json:string;created_at:string;updated_at:string}>>`
      SELECT id,project_id,title,messages_json,plan_json,memory_json,created_at,updated_at
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    const row=rows?.[0];
    if(!row)return null;
    const [messageRows]=await ydbQuery()<Array<{created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning:string;reasoning_blocks:string;author_json?:string}>>`
      SELECT created_at,message_id,role,content,tool_calls_json,tool_call_id,reasoning,reasoning_blocks,author_json
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE conversation_id = ${id}
      ORDER BY created_at,message_id
    `;
    const messages=messageRows.length ? messageRows.map(messageFromRow) : JSON.parse(row.messages_json || "[]") as ChatMessage[];
    const messageTimes=messageRows.length ? messageRows.map(messageRow => messageRow.created_at) : undefined;
    return {id:row.id,projectId:row.project_id,title:row.title,messages,...(messageTimes?{messageTimes}:{}),plan:row.plan_json ? JSON.parse(row.plan_json) as PlanState : null,...(row.memory_json ? {memoryJson:row.memory_json} : {}),createdAt:row.created_at,updatedAt:row.updated_at};
  }
  try{return JSON.parse(await readFile(path.join(root,"conversations",id+".json"),"utf8")) as Conversation}catch{return null}
}

export async function listConversations(projectId:string){
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{id:string;project_id:string;title:string;messages_json:string;created_at:string;updated_at:string}>>`
      SELECT id,project_id,title,messages_json,created_at,updated_at
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE project_id = ${projectId}
      ORDER BY updated_at DESC
    `;
    const result=rows.map(row=>({id:row.id,projectId:row.project_id,title:row.title,messages:[] as ChatMessage[],createdAt:row.created_at,updatedAt:row.updated_at}));
    const [messageRows]=await ydbQuery()<Array<{conversation_id:string;created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning:string;reasoning_blocks:string;author_json?:string}>>`
      SELECT conversation_id,created_at,message_id,role,content,tool_calls_json,tool_call_id,reasoning,reasoning_blocks,author_json
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE project_id = ${projectId}
      ORDER BY created_at,message_id
    `;
    const byId=new Map(result.map(item=>[item.id,item]));
    for(const row of messageRows)byId.get(row.conversation_id)?.messages.push(messageFromRow(row));
    for(const item of result){
      if(item.messages.length===0 && rows.find(row=>row.id===item.id)?.messages_json) item.messages=JSON.parse(rows.find(row=>row.id===item.id)?.messages_json ?? "[]") as ChatMessage[];
    }
    return result;
  }
  const result:Conversation[]=[];
  try{
    for(const n of await readdir(await conversationsDir())){
      if(!n.endsWith(".json"))continue;
      const c=await getConversation(n.slice(0,-5));
      if(c?.projectId===projectId)result.push(c);
    }
  }catch{/* каталог ещё не создан — список пуст */}
  return result.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Deletes one saved chat with its messages. The project stays: a chat is a working session,
 * not the project itself. Returns false when the chat is already gone, so the route can answer
 * 404 instead of claiming a deletion that did not happen.
 */
export async function deleteConversation(id:string):Promise<boolean>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{id:string}>>`
      SELECT id
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    if(!rows?.[0])return false;
    await ydbQuery().transaction({idempotent:true},async tx=>{
      await tx`DELETE FROM ${ydbQuery().identifier(getTable("conversation_messages"))} WHERE conversation_id=${id}`;
      await tx`DELETE FROM ${ydbQuery().identifier(getTable("conversations"))} WHERE id=${id}`;
    });
    return true;
  }
  const file=path.join(await conversationsDir(),id+".json");
  try{
    if(!(await stat(file)).isFile())return false;
  }catch{return false}
  await rm(file,{force:true});
  return true;
}

/**
 * The conversation row without its messages. A run appends a message per tool call, so the append
 * path must not read the chat it appends to: loading a session of a thousand messages to add one is
 * what made a long dialog pay for its own length on every step, and the messages are exactly the part
 * the append does not need. The JSON backend keeps a whole conversation in one file and has to
 * rewrite it anyway, so there the cheap read only saves the parse of what is about to be written.
 */
export async function conversationMeta(id:string):Promise<{id:string;projectId:string}|null>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{id:string;project_id:string}>>`
      SELECT id,project_id
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    const row=rows?.[0];
    return row?{id:row.id,projectId:row.project_id}:null;
  }
  const c=await getConversation(id);
  return c?{id:c.id,projectId:c.projectId}:null;
}

/**
 * Только реплики пользователя: по ним считается, какие из присланных сообщений новые.
 * Полная история для этого не нужна — результаты инструментов её не участвуют и составляют
 * основную часть объёма.
 */
export async function loadConversationUserMessages(id:string):Promise<ChatMessage[]>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning:string;reasoning_blocks:string;author_json?:string}>>`
      SELECT created_at,message_id,role,content,tool_calls_json,tool_call_id,reasoning,reasoning_blocks,author_json
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE conversation_id = ${id} AND role = 'user'
      ORDER BY created_at,message_id
    `;
    return rows.map(messageFromRow);
  }
  return ((await getConversation(id))?.messages ?? []).filter(message=>message.role==="user");
}

/** What an append reports back: which conversation grew and by how much. */
export type AppendedConversation={id:string;projectId:string;updatedAt:string;appended:number};

/** Appends turns to a stored conversation. The value it returns is a receipt, not the chat. */
export async function appendConversationMessages(id:string,messages:ChatMessage[]):Promise<AppendedConversation>{
  // Bounding happens here, once, so both backends store the same readable copy.
  const bounded=messages.map(boundMessage);
  const updatedAt=new Date().toISOString();
  if(isPostgresEnabled()){
    const meta=await conversationMeta(id);
    if(!meta)throw new Error("Сессия не найдена");
    const now=Date.now();
    for(let index=0;index<bounded.length;index++){
      const row=messageRow(meta.projectId,id,bounded[index],new Date(now+index).toISOString());
      await ydbQuery()`
        UPSERT INTO ${ydbQuery().identifier(getTable("conversation_messages"))}
          (conversation_id,created_at,message_id,project_id,role,content,tool_calls_json,reasoning,reasoning_blocks,tool_call_id,author_json)
        VALUES (${row.conversationId},${row.createdAt},${row.messageId},${row.projectId},${row.role},${row.content},${row.toolCallsJson},${row.reasoningJson},${row.reasoningBlocksJson},${row.toolCallId},${row.authorJson})
      `;
    }
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("conversations"))}
      SET updated_at=${updatedAt}
      WHERE id=${id}
    `;
    return {id,projectId:meta.projectId,updatedAt,appended:bounded.length};
  }
  const c=await getConversation(id);
  if(!c)throw new Error("Сессия не найдена");
  const knownTimes=c.messageTimes?.length===c.messages.length
    ? c.messageTimes
    : c.messages.map((_,index)=>new Date(Date.parse(c.createdAt)+index).toISOString());
  const now=Date.now();
  c.messages.push(...bounded);
  c.messageTimes=[...knownTimes,...bounded.map((_,index)=>new Date(now+index).toISOString())];
  c.updatedAt=updatedAt;
  await writeFile(path.join(await conversationsDir(),id+".json"),JSON.stringify(c,null,2));
  return {id,projectId:c.projectId,updatedAt,appended:bounded.length};
}

/**
 * The stored plan on its own: a resumed run needs the bookmark, not the chat it is written in, and a
 * long conversation is not worth loading to read one field. The JSON backend has no separate column,
 * so there the whole file is read anyway.
 */
export async function getConversationPlan(id:string):Promise<PlanState|undefined>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{plan_json:string}>>`
      SELECT plan_json
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    const value=rows?.[0]?.plan_json;
    return value?JSON.parse(value) as PlanState:undefined;
  }
  return (await getConversation(id))?.plan??undefined;
}

/**
 * The plan belongs to the conversation, not to the browser: it is what the user watches
 * during a long run, so it is stored with the messages and comes back after a reload.
 */
export async function saveConversationPlan(id:string,plan:PlanState){
  const updatedAt=new Date().toISOString();
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("conversations"))}
      SET plan_json=${JSON.stringify(plan)},updated_at=${updatedAt}
      WHERE id=${id}
    `;
    return plan;
  }
  const c=await getConversation(id);
  if(!c)throw new Error("Сессия не найдена");
  c.plan=plan;
  c.updatedAt=updatedAt;
  await writeFile(path.join(root,"conversations",id+".json"),JSON.stringify(c,null,2));
  return plan;
}

/**
 * Память разговора отдельным чтением: длинный диалог не нужно грузить целиком, чтобы узнать,
 * что агент уже помнит из прошлых запусков. Сырой JSON: разбор и квоты — в
 * `agent/conversation-memory.ts`, здесь только хранение.
 */
export async function getConversationMemory(id:string):Promise<string>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{memory_json:string}>>`
      SELECT memory_json
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    return rows?.[0]?.memory_json ?? "";
  }
  return (await getConversation(id))?.memoryJson ?? "";
}

/** Память переживает перезагрузку и новый запуск: она лежит рядом с планом разговора. */
export async function saveConversationMemory(id:string,memoryJson:string){
  const updatedAt=new Date().toISOString();
  if(isPostgresEnabled()){
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("conversations"))}
      SET memory_json=${memoryJson},updated_at=${updatedAt}
      WHERE id=${id}
    `;
    return;
  }
  const c=await getConversation(id);
  if(!c)throw new Error("Сессия не найдена");
  c.memoryJson=memoryJson;
  c.updatedAt=updatedAt;
  await writeFile(path.join(root,"conversations",id+".json"),JSON.stringify(c,null,2));
}

export type ConversationHeader = { id:string; projectId:string; title:string; plan:PlanState|null; createdAt:string; updatedAt:string };
export type ConversationHistoryPage = ConversationHeader & {
  messages:ChatMessage[]; messageTimes?:string[]; totalMessages:number; start:number; hasMore:boolean;
};

/**
 * Заголовок разговора без сообщений: длинный чат открывается хвостом, и читать ради этого
 * весь `messages_json` и все строки истории не нужно.
 */
export async function conversationHeader(id:string):Promise<ConversationHeader|null>{
  if(isPostgresEnabled()){
    const [rows]=await ydbQuery()<Array<{id:string;project_id:string;title:string;plan_json:string;created_at:string;updated_at:string}>>`
      SELECT id,project_id,title,plan_json,created_at,updated_at
      FROM ${ydbQuery().identifier(getTable("conversations"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    const row=rows?.[0];
    if(!row)return null;
    return {id:row.id,projectId:row.project_id,title:row.title,plan:row.plan_json?JSON.parse(row.plan_json) as PlanState:null,createdAt:row.created_at,updatedAt:row.updated_at};
  }
  const c=await getConversation(id);
  return c?{id:c.id,projectId:c.projectId,title:c.title,plan:c.plan??null,createdAt:c.createdAt,updatedAt:c.updatedAt}:null;
}

/**
 * Страница истории разговора: последние `limit` сообщений или окно перед индексом `before`.
 * `before` — сколько сообщений истории идёт перед окном, считая от самого старого: новые
 * сообщения дописываются в конец, поэтому начало уже прочитанного не сдвигается.
 * Без `limit` отдаётся вся история — так работают прежние вызовы и тесты.
 */
export async function loadConversationHistory(id:string,options:{limit?:number;before?:number}={}):Promise<ConversationHistoryPage|null>{
  const header=await conversationHeader(id);
  if(!header)return null;
  const requested=options.limit!==undefined&&Number.isFinite(options.limit)?Math.floor(options.limit):undefined;
  const limit=requested===undefined?undefined:Math.max(1,Math.min(500,requested));
  const requestedBefore=options.before!==undefined&&Number.isFinite(options.before)?Math.max(0,Math.floor(options.before)):undefined;
  if(isPostgresEnabled()){
    const [countRows]=await ydbQuery()<Array<{total:number|string}>>`
      SELECT COUNT(*) AS total
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE conversation_id = ${id}
    `;
    const total=Number(countRows?.[0]?.total ?? 0);
    const end=limit===undefined?total:Math.min(total,requestedBefore??total);
    const start=limit===undefined?0:Math.max(0,end-limit);
    const size=end-start;
    let messages:ChatMessage[]=[];
    let messageTimes:string[]|undefined;
    if(size>0){
      const [rows]=await ydbQuery()<Array<{created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning:string;reasoning_blocks:string;author_json?:string}>>`
        SELECT created_at,message_id,role,content,tool_calls_json,tool_call_id,reasoning,reasoning_blocks,author_json
        FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
        WHERE conversation_id = ${id}
        ORDER BY created_at, message_id
        LIMIT ${size} OFFSET ${start}
      `;
      messages=rows.map(messageFromRow);
      messageTimes=rows.map(row=>row.created_at);
    }
    return {...header,messages,...(messageTimes?{messageTimes}:{}),totalMessages:total,start,hasMore:start>0};
  }
  const conversation=await getConversation(id);
  if(!conversation)return null;
  const total=conversation.messages.length;
  const end=limit===undefined?total:Math.min(total,requestedBefore??total);
  const start=limit===undefined?0:Math.max(0,end-limit);
  const messages=conversation.messages.slice(start,end);
  const times=conversation.messageTimes?.length===total?conversation.messageTimes.slice(start,end):undefined;
  return {...header,messages,...(times?{messageTimes:times}:{}),totalMessages:total,start,hasMore:start>0};
}

/**
 * Хвост разговора и его полный размер.
 *
 * Окно читается из базы в обратном порядке и разворачивается: `ORDER BY … DESC LIMIT n` берёт
 * последние n записей по индексу `(conversation_id, created_at, message_id)`, вместо выборки
 * тысяч строк ради тех же последних сообщений. Файловый бэкенд хранит разговор одним файлом,
 * поэтому там хвост — это просто последние записи уже прочитанного.
 */
export async function loadConversationTail(id:string,limit:number):Promise<{messages:ChatMessage[];total:number}>{
  const size=Math.max(1,Math.min(5_000,Math.floor(limit)));
  if(isPostgresEnabled()){
    const [countRows]=await ydbQuery()<Array<{total:number|string}>>`
      SELECT COUNT(*) AS total
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE conversation_id = ${id}
    `;
    const [rows]=await ydbQuery()<Array<{created_at:string;message_id:string;role:string;content:string;tool_calls_json:string;tool_call_id:string;reasoning:string;reasoning_blocks:string;author_json?:string}>>`
      SELECT created_at,message_id,role,content,tool_calls_json,tool_call_id,reasoning,reasoning_blocks,author_json
      FROM ${ydbQuery().identifier(getTable("conversation_messages"))}
      WHERE conversation_id = ${id}
      ORDER BY created_at DESC, message_id DESC
      LIMIT ${size}
    `;
    return {messages:rows.slice().reverse().map(messageFromRow),total:Number(countRows?.[0]?.total ?? rows.length)};
  }
  const conversation=await getConversation(id);
  if(!conversation)return {messages:[],total:0};
  return {messages:conversation.messages.slice(-size),total:conversation.messages.length};
}
