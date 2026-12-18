/**
 * Runs currently in flight, per project. A preview must not be stopped for idleness while the
 * agent is still working on that project: the run may be mid-thought and only touch the
 * preview a minute later during verification. The runtime is the only place that knows a run
 * exists, so it reports here.
 *
 * The same report is kept per conversation. Deleting a chat is a normal action, but deleting
 * the one the agent is appending to would pull the stored session out from under the run.
 */
const active=new Map<string,number>();
const activeConversations=new Map<string,number>();
/** Остановка запусков по чату: нужна, когда вкладка закрыта и сокета для кнопки «Стоп» нет. */
const conversationAborts=new Map<string,Set<()=>void>>();
/** Последний раз, когда открытая вкладка спрашивала статус запуска этого чата. */
const conversationTouches=new Map<string,number>();
/** Всего запусков в процессе: по нему дренаж при SIGTERM понимает, кого ещё ждать. */
let total=0;

export function beginRun(projectId:string,conversationId?:string){
  total++;
  active.set(projectId,(active.get(projectId)??0)+1);
  if(conversationId)activeConversations.set(conversationId,(activeConversations.get(conversationId)??0)+1);
}

export function endRun(projectId:string,conversationId?:string){
  total=Math.max(0,total-1);
  const next=(active.get(projectId)??0)-1;
  if(next>0)active.set(projectId,next);
  else active.delete(projectId);
  if(!conversationId)return;
  const chats=(activeConversations.get(conversationId)??0)-1;
  if(chats>0)activeConversations.set(conversationId,chats);
  else activeConversations.delete(conversationId);
}

export function activeRunTotal(){
  return total;
}

export function isRunActive(projectId:string){
  return (active.get(projectId)??0)>0;
}

export function isConversationRunning(conversationId:string){
  return (activeConversations.get(conversationId)??0)>0 || (conversationAborts.get(conversationId)?.size??0)>0;
}

/** Регистрирует способ остановить запуск чата; возвращает функцию снятия регистрации. */
export function registerConversationRunAbort(conversationId:string,abort:()=>void):()=>void{
  let set=conversationAborts.get(conversationId);
  if(!set){set=new Set();conversationAborts.set(conversationId,set)}
  set.add(abort);
  return ()=>{
    const current=conversationAborts.get(conversationId);
    if(!current)return;
    current.delete(abort);
    if(!current.size){
      conversationAborts.delete(conversationId);
      conversationTouches.delete(conversationId);
    }
  };
}

/** Отмечает, что вкладка снова смотрит на запуск: пока идут опросы, он не обрывается по таймеру. */
export function touchConversationRun(conversationId:string){
  conversationTouches.set(conversationId,Date.now());
}

/** Время последнего опроса статуса запуска; 0 — вкладка его не запрашивала. */
export function conversationRunTouchedAt(conversationId:string):number{
  return conversationTouches.get(conversationId)??0;
}

/** Останавливает запуск чата, даже если его сокет уже закрыт. */
export function abortConversationRun(conversationId:string):boolean{
  const set=conversationAborts.get(conversationId);
  if(!set?.size)return false;
  for(const abort of [...set]){
    try{abort()}catch{}
  }
  return true;
}
