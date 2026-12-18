import { useEffect,useRef,useState } from "react";
import { AlertTriangle,Check,Info,Loader2,Sparkles,X } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";

export type ComposerNoticeTone="info"|"success"|"warning"|"error"|"action"|"progress";

type NoticeOptions={tone?:ComposerNoticeTone;sticky?:boolean};

export type ComposerNoticeState={
  id:number;
  text:string;
  tone:ComposerNoticeTone;
  sticky:boolean;
};

/** Время жизни обычного уведомления: хватает прочитать короткую строку и не мешает работе. */
const NOTICE_LIFETIME_MS=5000;

/**
 * Состояние строки под чатом: короткие итоги и подсказки гаснут сами, ошибки, статусы
 * запуска и прогресс загрузки держатся до следующего события или закрытия человеком.
 */
export function useComposerNotice(){
  const [notice,setNoticeState]=useState<ComposerNoticeState|null>(null);
  const idRef=useRef(0);
  function setNotice(text:string,options?:NoticeOptions){
    if(!text){setNoticeState(null);return;}
    setNoticeState({
      id:++idRef.current,
      text,
      tone:options?.tone??"info",
      sticky:options?.sticky??false,
    });
  }
  function clearNotice(){setNoticeState(null);}
  return [notice,setNotice,clearNotice] as const;
}

/**
 * Плашка уведомления в стиле рабочей области: тёплый тёмный фон, золотой акцент и тонкая
 * полоска таймера. Наведение или фокус ставит таймер на паузу, чтобы текст успели дочитать.
 */
export function ComposerNotice({notice,onDismiss}:{notice:ComposerNoticeState|null;onDismiss:()=>void}){
  const { t }=useI18n();
  const [paused,setPaused]=useState(false);
  const pausedRef=useRef(false);
  const remainingRef=useRef(NOTICE_LIFETIME_MS);
  const startedRef=useRef(0);
  const timerRef=useRef<number|null>(null);
  const dismissRef=useRef(onDismiss);
  dismissRef.current=onDismiss;

  const noticeId=notice?.id;
  const sticky=notice?.sticky;
  useEffect(()=>{
    pausedRef.current=false;
    setPaused(false);
    if(timerRef.current!==null){window.clearTimeout(timerRef.current);timerRef.current=null;}
    if(!noticeId||sticky)return;
    remainingRef.current=NOTICE_LIFETIME_MS;
    startedRef.current=Date.now();
    timerRef.current=window.setTimeout(()=>dismissRef.current(),NOTICE_LIFETIME_MS);
    return ()=>{
      if(timerRef.current!==null){window.clearTimeout(timerRef.current);timerRef.current=null;}
    };
  },[noticeId,sticky]);

  if(!notice)return null;

  function pause(){
    if(!notice||notice.sticky||pausedRef.current)return;
    if(timerRef.current!==null){window.clearTimeout(timerRef.current);timerRef.current=null;}
    remainingRef.current=Math.max(0,remainingRef.current-(Date.now()-startedRef.current));
    pausedRef.current=true;
    setPaused(true);
  }

  function resume(){
    if(!notice||notice.sticky||!pausedRef.current)return;
    pausedRef.current=false;
    setPaused(false);
    startedRef.current=Date.now();
    timerRef.current=window.setTimeout(()=>dismissRef.current(),remainingRef.current);
  }

  const Icon=notice.tone==="error"||notice.tone==="warning"
    ? AlertTriangle
    : notice.tone==="success"
      ? Check
      : notice.tone==="progress"
        ? Loader2
        : notice.tone==="action"
          ? Sparkles
          : Info;

  return <div
    className={`composer-notice tone-${notice.tone}${notice.sticky?" is-sticky":" is-auto"}`}
    role={notice.tone==="error"?"alert":"status"}
    aria-live={notice.tone==="error"?"assertive":"polite"}
    onMouseEnter={pause}
    onMouseLeave={resume}
    onFocus={pause}
    onBlur={resume}>
    <span className="composer-notice-icon" aria-hidden="true"><Icon size={13} className={notice.tone==="progress"?"is-spin":undefined}/></span>
    <span className="composer-notice-text">{notice.text}</span>
    <button type="button" className="composer-notice-close" onClick={onDismiss} aria-label={t("agent.notice.close")} title={t("agent.notice.close")}><X size={13}/></button>
    {!notice.sticky&&<span key={notice.id} className={"composer-notice-timer"+(paused?" is-paused":"")} aria-hidden="true"/>}
  </div>;
}
