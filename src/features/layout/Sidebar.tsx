import { useEffect,useMemo,useState } from "react";
import { ArrowUpRight,CreditCard,Download,HardDrive,Pencil,Pin,Plus,Smartphone,Trash2 } from "lucide-react";
import { SidebarAccount } from "./SidebarAccount";
import { AppDownloadConfirm } from "../mobile-app/AppDownload";
import { SidebarBanner } from "./SidebarBanner";
import { NestLoader } from "../../components/NestLoader";
import { ProjectRenameForm } from "../home/ProjectRename";
import { ProjectIcon } from "../../components/ProjectIcon";
import { bytesLabel, getBilling } from "../../lib/billing-api";
import { activePlanId, chosenPlanId, isPendingChoice, planName, usePlanChoice } from "../../lib/plan-choice";
import { formatSessionTime, groupChats, readPinnedChats, writePinnedChats } from "../agent/ChatSessions";
import { publicUserMessage } from "../../lib/agent-kickoff";
import type { ConversationSummary } from "../../lib/project-api";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

/** Подписи групп чатов: ключи лежат в словаре, чтобы «Сегодня» переводилось вместе с колонкой. */
const GROUP_KEYS: Record<"pinned" | "today" | "yesterday" | "week" | "older", MessageKey> = {
  pinned: "layout.sidebar.group.pinned",
  today: "layout.sidebar.group.today",
  yesterday: "layout.sidebar.group.yesterday",
  week: "layout.sidebar.group.week",
  older: "layout.sidebar.group.older",
};

/**
 * Тариф в колонке, над баннером. Раньше капсула стояла в шапке рядом с названием проекта и спорила
 * с ним за место; здесь она рядом с баннером, а смена тарифа открывается тем же путём — настройками.
 */
type SidebarPlanInfo={name:string;chosen:string|null;planId:string;used:number;limit:number|null;storageUsed:number;storageLimit:number};

/**
 * Бесплатный лимит в колонке. Считать «шаги» человеку неудобно: внутри одного запуска агент делает
 * много шагов, а ограничение — 10 запусков на встроенной модели за календарный день. Поэтому
 * показывается доля израсходованного: 4 из 10 — это 40 %, без токенов и без арифметики в голове.
 * Цвет шкалы — не украшение: к концу лимита он плавно уходит от хаки к красному.
 */
function stepsAccent(ratio:number){
  const t=Math.max(0,Math.min(1,ratio));
  // 0–60 %: хаки → янтарь, 60–100 %: янтарь → красный.
  const stops:[number,[number,number,number]][] = [[0,[202,184,152]],[0.6,[223,176,105]],[1,[224,100,92]]];
  const upper=t<=0.6?1:2;
  const [fromAt,from]=stops[upper-1];
  const [toAt,to]=stops[upper];
  const k=Math.max(0,Math.min(1,(t-fromAt)/Math.max(0.0001,toAt-fromAt)));
  // Шестнадцатеричный формат: к нему можно дописать альфу для тени (`…55`).
  return "#"+from.map((value,index)=>Math.round(value+(to[index]-value)*k).toString(16).padStart(2,"0")).join("");
}

/**
 * Тариф и расход читаются один раз на колонку: полоска запусков стоит сверху, карточка тарифа —
 * внизу, и два отдельных запроса к биллингу показывали бы два разных состояния одновременно.
 */
function usePlanInfo(){
  const [plan,setPlan]=useState<SidebarPlanInfo|null>(null);
  const planChoice=usePlanChoice();
  // Действующий тариф приходит с сервера, а выбранный — общее состояние: человек видит и то,
  // что у него есть, и то, на что он собирается перейти, не открывая тарифы. Расход обновляется
  // при возврате на вкладку: запуск агента заканчивается, пока человек смотрит на результат.
  useEffect(()=>{
    let active=true;
    const load=()=>void getBilling()
      .then(data=>{
        if(!active)return;
        const current=data.plans.find(item=>item.id===activePlanId(data));
        setPlan({
          name:current?.name??"Старт",
          chosen:isPendingChoice(planChoice,data)?planName(data,chosenPlanId(planChoice)):null,
          planId:activePlanId(data),
          used:data.usage.agentRuns ?? 0,
          limit:data.limits.agentRunsPerDay ?? null,
          storageUsed:data.storage?.usedBytes ?? 0,
          storageLimit:data.limits.storageBytes ?? 0,
        });
      })
      .catch(()=>{});
    load();
    window.addEventListener("focus",load);
    return ()=>{active=false;window.removeEventListener("focus",load)}
  },[planChoice]);
  return plan;
}

/**
 * Бесплатные запуски — над «Новым чатом»: лимит виден до того, как человек начнёт работу, а не
 * после того, как запуск не стартовал. Полоса показывается только на бесплатном тарифе.
 */
function SidebarRuns({plan}:{plan:SidebarPlanInfo|null}){
  const { t } = useI18n();
  if(!plan)return null;
  const limit=plan.limit;
  if(plan.planId!=="free"||limit==null||limit<=0)return null;
  const ratio=Math.max(0,Math.min(1,plan.used/limit));
  const percent=Math.round(ratio*100);
  const accent=stepsAccent(ratio);
  const left=Math.max(0,limit-plan.used);
  return <div className="sidebar-steps" title={left>0?t("layout.sidebar.freeRunsLeft",{used:plan.used,limit,left}):t("layout.sidebar.freeRunsGone")}>
    <div className="sidebar-steps-head"><span>{t("layout.sidebar.freeRuns")}</span><strong style={{color:accent}}>{percent}%</strong></div>
    <div className="sidebar-steps-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={percent+"%"} aria-label={t("layout.sidebar.freeRunsAria")}>
      <span style={{width:percent+"%",background:"linear-gradient(90deg,#876832,"+accent+")",boxShadow:percent>0?"0 0 6px "+accent+"55":"none"}}/>
    </div>
  </div>;
}

function SidebarPlan({plan,onPlan}:{plan:SidebarPlanInfo|null;onPlan:()=>void}){
  const { t } = useI18n();
  if(!plan)return null;
  // Хранилище показывается только когда оно близко к концу: в спокойном состоянии это
  // лишняя строка, а на 80% и 100% — новость, которую нельзя пропустить.
  const storageRatio=plan.storageLimit>0?plan.storageUsed/plan.storageLimit:0;
  const storageState=storageRatio>=1?"full":storageRatio>=0.8?"warn":"";
  return <>
    <button className={"sidebar-plan"+(plan.chosen?" sidebar-plan-upgrade":"")} onClick={onPlan} title={plan.chosen?t("layout.sidebar.planTitleChosen",{name:plan.name,chosen:plan.chosen}):t("layout.sidebar.planTitle",{name:plan.name})}>
      <span className="sidebar-plan-icon"><CreditCard size={12}/></span>
      <span className="sidebar-plan-copy"><small>{t("layout.sidebar.plan")}</small><strong>{plan.name}</strong></span>
      {plan.chosen&&<span className="sidebar-plan-next"><ArrowUpRight size={11}/>{plan.chosen}</span>}
    </button>
    {storageState&&<button className={"sidebar-storage "+storageState} onClick={onPlan} title={storageState==="full"?t("layout.sidebar.storageFullTitle"):t("layout.sidebar.storageHint",{used:bytesLabel(plan.storageUsed),limit:bytesLabel(plan.storageLimit)})}>
      <HardDrive size={11}/>
      <span>{storageState==="full"?t("layout.sidebar.storageFull"):t("layout.sidebar.storagePercent",{percent:Math.round(storageRatio*100)})}</span>
      <small>{bytesLabel(plan.storageUsed)}</small>
    </button>}
  </>;
}

/** Всё, что колонке нужно знать о чатах проекта: список и три действия над ним. */
export type SidebarChats={
  projectId:string;
  activeId:string;
  sessions:ConversationSummary[]|null;
  error:string;
  onNew:()=>Promise<void>;
  onOpen:(id:string)=>void;
  onDelete:(session:ConversationSummary)=>Promise<void>;
};

/**
 * Колонка рабочей области — чаты проекта, как в чат-интерфейсах: сверху «Новый чат», ниже
 * закреплённые и остальные по датам, внизу тариф, баннер поддержки и аккаунт. Разделы (агент,
 * файлы, Git, терминал) живут строкой вкладок над содержимым, поэтому здесь их нет: колонка
 * отвечает только за то, какой чат открыт.
 *
 * Название проекта под «Новым чатом» — кнопка переименования: в шапке оно спорило за место с
 * действиями и на телефоне обрезалось, а здесь видно, в каком проекте открыт чат.
 *
 * Закрепление поднимает чат над датами: у долгой работы бывает один главный разговор, к
 * которому возвращаются чаще остальных.
 */
export function Sidebar({open,projectName,projectIcon,projectRunning,chats,onSettings,onSecrets,onRenameProject,readOnly}:{open:boolean;projectName:string;projectIcon?:string;projectRunning?:boolean;chats:SidebarChats;onSettings:()=>void;onSecrets:()=>void;onRenameProject:(name:string,icon:string)=>Promise<unknown>;readOnly?:boolean}){
  const { t } = useI18n();
  const plan=usePlanInfo();
  const [pinned,setPinned]=useState<string[]>(()=>readPinnedChats(chats.projectId));
  const [busy,setBusy]=useState(false);
  const [deleting,setDeleting]=useState("");
  const [actionError,setActionError]=useState("");
  const [renaming,setRenaming]=useState(false);
  const [renameError,setRenameError]=useState("");
  const [appConfirm,setAppConfirm]=useState(false);
  // Другой проект — другие закрепления: они хранятся по проекту, а не на всю учётную запись.
  useEffect(()=>{setPinned(readPinnedChats(chats.projectId));setActionError("");setRenaming(false);setRenameError("")},[chats.projectId]);

  const groups=useMemo(()=>groupChats(chats.sessions??[],pinned),[chats.sessions,pinned]);

  function togglePin(id:string){
    const next=pinned.includes(id)?pinned.filter(item=>item!==id):[...pinned,id];
    setPinned(next);
    writePinnedChats(chats.projectId,next);
  }

  async function startChat(){
    if(busy||readOnly)return;
    setBusy(true);
    setActionError("");
    try{await chats.onNew()}
    catch(error){setActionError(error instanceof Error?error.message:t("layout.sidebar.createFailed"))}
    finally{setBusy(false)}
  }

  /** Enter сохраняет, Escape отменяет; ошибка остаётся у формы, чтобы название не потерялось. */
  async function submitRename(name:string,icon:string){
    setRenameError("");
    try{
      await onRenameProject(name,icon);
      setRenaming(false);
    }catch(error){
      setRenameError(error instanceof Error?error.message:t("layout.sidebar.renameFailed"));
    }
  }

  /**
   * Удаление чата не трогает проект: файлы, настройки и остальные переписки остаются. Что
   * открыть вместо удалённого, решает рабочая область — колонка только спрашивает подтверждение.
   */
  async function removeChat(session:ConversationSummary){
    if(deleting||readOnly)return;
    const label=publicUserMessage(session.label||session.title).text;
    if(!window.confirm(t("layout.sidebar.deleteConfirm",{label})))return;
    setDeleting(session.id);
    setActionError("");
    try{
      await chats.onDelete(session);
      if(pinned.includes(session.id)){
        const next=pinned.filter(item=>item!==session.id);
        setPinned(next);
        writePinnedChats(chats.projectId,next);
      }
    }catch(error){
      setActionError(error instanceof Error?error.message:t("layout.sidebar.deleteFailed"));
    }finally{setDeleting("")}
  }

  const notice=actionError||chats.error;

  return <aside id="workspace-sidebar" className={"sidebar chats-sidebar"+(open?" open":"")}>
    <div className="chat-side-top">
      <SidebarRuns plan={plan}/>
      {!readOnly&&<button className="chat-side-new" onClick={()=>void startChat()} disabled={busy} title={t("layout.sidebar.newChatTitle")}>
        {busy?<NestLoader size={14}/>:<Plus size={14}/>}
        <span>{t("layout.sidebar.newChat")}</span>
      </button>}
      {/* Название проекта под кнопкой: в шапке оно делит место с действиями и на телефоне
          обрезается, а в колонке видно, в каком проекте открыт чат. Клик открывает
          переименование на месте — уходить для этого на главную больше не нужно. */}
      <div className="chat-side-project">
        <small>{t("layout.sidebar.project")}</small>
        {readOnly
          ? <div className="chat-side-project-static">
              <span className="chat-side-project-icon" aria-hidden="true"><ProjectIcon icon={projectIcon} size={11}/></span>
              <strong>{projectName}</strong>
              <span className={"chat-side-project-dot"+(projectRunning?" is-live":"")} aria-hidden="true"/>
            </div>
          : renaming
          ? <div className="chat-side-rename">
              <ProjectRenameForm initial={projectName} initialIcon={projectIcon} onSubmit={(name,icon)=>void submitRename(name,icon)} onCancel={()=>{setRenaming(false);setRenameError("")}}/>
              {renameError&&<span className="chat-side-rename-error" role="alert">{renameError}</span>}
            </div>
          : <button
              type="button"
              className="chat-side-project-button"
              onClick={()=>{setRenaming(true);setRenameError("")}}
              title={t("layout.sidebar.renameProject",{name:projectName})}
              aria-label={t("layout.sidebar.renameProject",{name:projectName})}
            >
              <span className="chat-side-project-icon" aria-hidden="true"><ProjectIcon icon={projectIcon} size={11}/></span>
              <strong>{projectName}</strong>
              <span className={"chat-side-project-dot"+(projectRunning?" is-live":"")} aria-hidden="true"/>
              <Pencil size={10} className="chat-side-project-pencil" aria-hidden="true"/>
            </button>}
      </div>
    </div>

    <nav className="chat-side-scroll" aria-label={t("layout.sidebar.chatsLabel")}>
      {notice&&<div className="chat-side-error" role="alert">{notice}</div>}
      {chats.sessions===null&&!chats.error&&<div className="chat-side-state"><NestLoader size={20}/><span>{t("layout.sidebar.loadingChats")}</span></div>}
      {chats.sessions?.length===0&&!notice&&<div className="chat-side-state">{t("layout.sidebar.noChats")}</div>}
      {groups.map(group=><div className="chat-side-group-wrap" key={group.id}>
        <div className="chat-side-group">{t(GROUP_KEYS[group.id])}</div>
        {group.items.map(session=>{
          // Название приходит из сохранённых сообщений, а первое из них бывает автозапуском с
          // инструкциями агенту. Человеку показывается тот же очищенный текст, что и в переписке.
          const label=publicUserMessage(session.label||session.title).text;
          const active=session.id===chats.activeId;
          const isPinned=pinned.includes(session.id);
          return <div key={session.id} className={"chat-side-row"+(active?" active":"")+(isPinned?" pinned":"")}>
            <button className="chat-side-open" onClick={()=>chats.onOpen(session.id)} title={label} aria-current={active?true:undefined}>
              <span className="chat-side-title">
                {isPinned&&<Pin size={9} className="chat-side-mark"/>}
                <span className="chat-side-label">{label}</span>
              </span>
              <span className="chat-side-time">{formatSessionTime(session.updatedAt)}</span>
            </button>
            <div className="chat-side-tools">
              <button
                className={"chat-side-tool"+(isPinned?" is-on":"")}
                onClick={()=>togglePin(session.id)}
                title={isPinned?t("layout.sidebar.unpin"):t("layout.sidebar.pin")}
                aria-pressed={isPinned}
                aria-label={isPinned?t("layout.sidebar.unpinNamed",{label}):t("layout.sidebar.pinNamed",{label})}
              ><Pin size={11}/></button>
              {!readOnly&&<button
                className="chat-side-tool danger"
                onClick={()=>void removeChat(session)}
                disabled={Boolean(deleting)}
                title={t("layout.sidebar.deleteChat")}
                aria-label={t("layout.sidebar.deleteChatNamed",{label})}
              >{deleting===session.id?<NestLoader size={11}/>:<Trash2 size={11}/>}</button>}
            </div>
          </div>;
        })}
      </div>)}
    </nav>

    <div className="sidebar-footer">
      <SidebarPlan plan={plan} onPlan={onSettings}/>
      <SidebarBanner/>
      <SidebarAccount onSettings={onSettings} onSecrets={onSecrets}/>
      {/* Приложение — ниже аккаунта, последней строкой колонки: скачать APK для Android. */}
      <button
        type="button"
        className="sidebar-app-link"
        title={t("layout.sidebar.appTitle")}
        onClick={()=>setAppConfirm(true)}
      >
        <span className="sidebar-app-icon" aria-hidden="true"><Smartphone size={14}/></span>
        <span className="sidebar-app-copy">
          <strong>{t("layout.sidebar.app")}</strong>
          <small>{t("layout.sidebar.appNote")}</small>
        </span>
        <Download size={13} className="sidebar-app-go" aria-hidden="true"/>
      </button>
    </div>
    {appConfirm&&<AppDownloadConfirm onClose={()=>setAppConfirm(false)}/>}
  </aside>;
}
