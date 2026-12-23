import type { FastifyRequest } from "fastify";
import { createSession, deleteSession, getSession, getUser, sessionTtlMs } from "./auth-store.js";
import { getProject } from "../project-store.js";
import { isBlocked } from "../account/restriction-store.js";
import { accessRefusal, actionForMethod, roleForProject } from "../collaboration/access-core.js";
import { projectBillingSubject } from "../organizations/subject.js";
import { enterpriseSessionNeedsTwoFactor } from "./enterprise-two-factor.js";

/**
 * Аккаунт временного публичного доступа, открывавшего сайт для проверки Робокассы.
 * Демо-вход удалён после одобрения, но старые cookie могли остаться в браузерах
 * проверяющих — их сессии отзываются при первом же запросе.
 */
const RETIRED_REVIEW_EMAIL = "review@webnestdev.local";

export const SESSION_COOKIE = "webnestdev_session";
/**
 * На HTTPS сессия панели получает префикс `__Host-`. Это не косметика: сайты хостинга живут
 * на поддомене того же registrable domain, и без префикса пользовательский JavaScript мог бы
 * выставить родительскую cookie `webnestdev_session` (cookie tossing) и влиять на вход в
 * панель. `__Host-` требует Secure, Path=/ и отсутствие Domain; такую cookie поддомен не
 * может подменить для родителя.
 *
 * Старое имя читается только по http — в локальной разработке. На https fallback намеренно
 * отсутствует: иначе поддомен снова мог бы прислать старую cookie, и защита была бы ложной.
 */
export const SECURE_SESSION_COOKIE = "__Host-webnestdev_session";

export function sessionCookieName(request?:FastifyRequest){
  return sessionCookieSecure(request) ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

export async function getCurrentUser(request:FastifyRequest){
  const secure = sessionCookieSecure(request);
  const sessionId = secure
    ? request.cookies?.[SECURE_SESSION_COOKIE]
    : request.cookies?.[SESSION_COOKIE];
  if(!sessionId) return null;
  const session = await getSession(sessionId);
  if(!session) return null;
  const user = await getUser(session.userId);
  if(!user) return null;
  // Демо-вход удалён; сессии служебного аккаунта больше не должны открывать сайт.
  if(user.email.trim().toLowerCase() === RETIRED_REVIEW_EMAIL){
    await deleteSession(sessionId);
    return null;
  }
  // Заблокированный аккаунт не проходит ни в один закрытый маршрут — даже если его сессия
  // пережила блокировку (её отзывает само действие в админке). Сессию убираем сразу: иначе
  // каждый следующий запрос снова читал бы блокировку.
  if(await isBlocked(user.id)){
    await deleteSession(sessionId);
    return null;
  }
  // «Интерпрайз» без включённого TOTP не может пользоваться сессией: старую сессию
  // (например, выданную до повышения тарифа) убираем сразу — новый вход проведёт через настройку кода.
  if(await enterpriseSessionNeedsTwoFactor(user.id)){
    await deleteSession(sessionId);
    return null;
  }
  return user;
}
export async function requireUser(request:FastifyRequest, reply:any){
  const user = await getCurrentUser(request);
  if(!user){
    await reply.code(401).send({error:"Требуется вход в аккаунт"});
    return null;
  }
  return user;
}
export type ProjectUser = {
  /** Технический id владельца: от него работают песочница, секреты и архив. */
  id: string;
  /** Биллинговый субъект: `org:<id>` для проекта компании, иначе id владельца. */
  billingSubjectId: string;
  organizationId: string | null;
  email: string;
  /** Роль текущего пользователя в проекте. */
  role: "owner" | "editor" | "viewer";
  actorId: string;
  actorEmail: string;
};

/**
 * Доступ к проекту с учётом совместной работы. Возвращает id владельца в `id`,
 * чтобы внутренние подсистемы (песочница, тариф, секреты, запуски) продолжали
 * работать от аккаунта владельца, а `actorId`/`actorEmail` хранят настоящего
 * пользователя для авторства и аудита.
 *
 * Наблюдателю разрешены только чтение и «читающие» POST превью (ticket/touch);
 * остальные не-GET запросы получают 403 VIEWER_READ_ONLY.
 */
export async function requireProjectUser(request:FastifyRequest, reply:any, projectId:string):Promise<ProjectUser|null>{
  const user=await requireUser(request,reply);
  if(!user)return null;
  const project=await getProject(projectId);
  if(!project){
    await reply.code(404).send({error:"Проект не найден"});
    return null;
  }
  const role=await roleForProject(project,user.id);
  if(!role){
    await reply.code(404).send({error:"Проект не найден"});
    return null;
  }
  const action=actionForMethod(request.method,request.url);
  const refusal=accessRefusal(role,action);
  if(refusal){
    await reply.code(refusal.status).send({error:refusal.error,code:refusal.code});
    return null;
  }
  const billing=await projectBillingSubject(project);
  return {id:project.userId,billingSubjectId:billing.subject,organizationId:billing.organizationId,email:user.email,role,actorId:user.id,actorEmail:user.email};
}
/**
 * Флаг Secure у cookie сессии — ровно тогда, когда соединение действительно идёт по https.
 *
 * Раньше это решал NODE_ENV: в production флаг ставился всегда. На сервере, открытом по http
 * (например `http://<адрес>:8787`), браузер такую cookie не сохраняет вовсе — код из SMS
 * подходил, а вход «не запоминался», и экран снова просил код. Схема берётся у самого запроса:
 * сначала `X-Forwarded-Proto` (так её сообщает TLS-прокси, см. docs/PRODUCTION_DEPLOYMENT.md),
 * иначе — шифрование сокета. `WEBNESTDEV_COOKIE_SECURE` остаётся жёстким переопределением на
 * случай нестандартной схемы.
 */
export function sessionCookieSecure(request?:FastifyRequest){
  const configured = process.env.WEBNESTDEV_COOKIE_SECURE;
  if (configured !== undefined) return configured === "true";
  const forwarded = request?.headers["x-forwarded-proto"];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (value) return value.split(",")[0].trim().toLowerCase() === "https";
  return request?.protocol === "https";
}

// Один раз на процесс, а не на каждый вход: по http cookie идёт без Secure, и это стоит
// увидеть в логе сервера, а не выяснять по «вход не запоминается».
let plainHttpWarned = false;

/**
 * Выдаёт cookie сессии. `false` — аккаунт заблокирован: сессия не создаётся, и вызывающий маршрут
 * отвечает 403. Проверка стоит здесь, а не в каждом входе, потому что входов четыре (пароль,
 * регистрация, телефон, Яндекс ID), и забыть один значило бы оставить открытую дверь.
 */
export async function attachSession(reply:any,userId:string,request?:FastifyRequest){
  if(await isBlocked(userId)) return false;
  const session = await createSession(userId);
  const secure = sessionCookieSecure(request);
  if (!secure && process.env.NODE_ENV === "production" && !plainHttpWarned) {
    plainHttpWarned = true;
    console.warn("[auth] соединение по http: cookie сессии без флага Secure — поставьте TLS перед сервисом (docs/PRODUCTION_DEPLOYMENT.md)");
  }
  // Cookie живёт ровно столько же, сколько разрешён абсолютный срок сессии: idle-таймаут
  // проверяет сервер по отметке активности, а не браузер по сроку cookie.
  const name = secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
  reply.setCookie(name, session.id, {httpOnly:true,sameSite:"lax",secure,path:"/",maxAge:Math.max(1,Math.floor(sessionTtlMs()/1000))});
  return true;
}