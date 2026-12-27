import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { useCollaboration } from "../collaboration/useCollaboration";
import { useProjectEvents, type ProjectEvent } from "../collaboration/useProjectEvents";
import { LayoutShell } from "../layout/LayoutShell";
import { PreviewPanel } from "../preview/PreviewPanel";
import { readPreviewCollapsed, usePreviewDrawer, writePreviewCollapsed } from "../preview/preview-panel-state";
import { conversationMemoryKey, useWorkspace } from "./useWorkspace";
import { WorkspaceNav,type WorkspaceView } from "./WorkspaceNav";
import { WorkspaceContent } from "./WorkspaceContent";
import { useProjectWake } from "./useProjectWake";
import { ProjectWakeCard } from "./ProjectWakeCard";
import { useChatSessions } from "../agent/ChatSessions";
import { composeAgentPrompt } from "../../lib/agent-compose";
import { NestLoader } from "../../components/NestLoader";
import { HeartbeatLine } from "../../components/HeartbeatLine";
import { createConversation, deleteConversation, type ConversationSummary } from "../../lib/project-api";
import { getEntitlements, type PlanEntitlements } from "../../lib/entitlements-api";
import { useI18n } from "../../lib/i18n/use-i18n";

// Настройки и мастер развёртывания открываются поверх рабочей области и не нужны при каждом
// входе в проект. Их код приезжает только по нажатию, а до этого рабочая область остаётся легче.
const SettingsHub = lazy(() => import("../settings/SettingsHub").then(module => ({ default: module.SettingsHub })));
const DeploymentWizard = lazy(() => import("../deployment/DeploymentWizard").then(module => ({ default: module.DeploymentWizard })));

export function WorkspaceShell({onHome,onAgentState,active=true}:{onHome:()=>void;onAgentState?:(state:{running:boolean;projectName:string}|null)=>void;active?:boolean}){
  const { t } = useI18n();
  const {projectId,conversationId,projectName,projectIcon,loading,error,retry,openConversation,renameCurrentProject}=useWorkspace();
  // Совместная работа: роль, присутствие и занятая операция. Heartbeat идёт, пока рабочая
  // область активна; на главной он молчит, а сервер убирает участника из онлайна по TTL.
  const collaboration=useCollaboration(projectId,active);
  const [view,setView]=useState<WorkspaceView>("agent");
  // Право на терминал — серверное, здесь только подсказка интерфейсу. Пока ответ не пришёл,
  // вкладку не показываем: иначе на Плюсе она мигнёт и исчезнет после загрузки.
  const [entitlements,setEntitlements]=useState<PlanEntitlements|null>(null);
  useEffect(()=>{
    if(!active)return;
    let live=true;
    void getEntitlements()
      .then(data=>{if(live)setEntitlements(data.entitlements)})
      .catch(()=>{if(live)setEntitlements(null)});
    return ()=>{live=false};
  },[active]);
  useEffect(()=>{
    if(view==="terminal"&&!entitlements?.interactiveTerminal)setView("agent");
  },[view,entitlements]);
  // Рабочая область остаётся смонтированной, когда пользователь уходит на главную, поэтому
  // запуск продолжается; состояние поднимается наверх, чтобы главная сказала, над чем идёт работа.
  const [agentRunning,setAgentRunning]=useState(false);
  const [settingsOpen,setSettingsOpen]=useState(false);
  // Квиз развёртывания — отдельное окно поверх рабочей области: собрав параметры, оно
  // закрывается и передаёт агенту готовый бриф, а не оставляет пользователя в форме.
  const [deployOpen,setDeployOpen]=useState(false);
  // Переписка живёт в AgentPanel, а кнопка «вниз» — в строке вкладок: сигнал идёт вверх числом,
  // а панель сообщает наверх, осталось ли что-то ниже видимой области.
  const [scrollSignal,setScrollSignal]=useState(0);
  const [chatAtEnd,setChatAtEnd]=useState(true);
  const scrollChatToBottom=useCallback(()=>setScrollSignal(value=>value+1),[]);
  const reportChatEnd=useCallback((atEnd:boolean)=>setChatAtEnd(atEnd),[]);
  // Список чатов принадлежит рабочей области, а показывает его колонка слева: она видна и в
  // «Агенте», и в «Файлах», поэтому вкладка остаётся там, где человек работает.
  const {sessions,sessionsError,reload:sessionsReload}=useChatSessions(projectId,conversationId);
  // Живые события проекта: чужое сообщение или шаг агента сразу обновляет открытый чат,
  // список чатов и состояние совместной работы — без перезагрузки страницы.
  const [conversationRevision,setConversationRevision]=useState(0);
  // Задача из канваса предпросмотра: панель агента сразу забирает ожидающие задачи и запускает агента.
  // Счётчик, а не сама задача: если чат ещё не открыт, задача ждёт на сервере до его открытия.
  const [canvasTaskRevision,setCanvasTaskRevision]=useState(0);
  const refreshCollaboration=collaboration.refresh;
  const onProjectEvent=useCallback((event:ProjectEvent)=>{
    if(event.type==="conversation.changed"){
      if(event.conversationId&&event.conversationId===conversationId)setConversationRevision(value=>value+1);
      if(event.reason==="user"||event.reason==="run-finished")void sessionsReload();
      void refreshCollaboration();
    }else if(event.type==="collaboration.changed"){
      void refreshCollaboration();
    }else if(event.type==="canvas.task"){
      setCanvasTaskRevision(value=>value+1);
    }
  },[conversationId,sessionsReload,refreshCollaboration]);
  useProjectEvents(projectId,active,onProjectEvent);
  /** Новый чат проекта: пустая сессия сразу открывается, колонка перечитывает список. */
  const newChat=useCallback(async()=>{
    if(collaboration.readOnly)return;
    const created=await createConversation(projectId);
    openConversation(created.id);
    await sessionsReload();
  },[projectId,openConversation,sessionsReload,collaboration.readOnly]);
  /**
   * Удаление чата не трогает проект. Если удалён открытый чат, рабочая область переходит к
   * следующему, а когда других нет — сразу создаёт новый, иначе панель осталась бы с
   * идентификатором несуществующей сессии.
   */
  const deleteChat=useCallback(async(session:ConversationSummary)=>{
    if(collaboration.readOnly)return;
    await deleteConversation(session.id);
    try{
      localStorage.removeItem("webnestdev.pendingStart."+session.id);
      if(session.id===conversationId){
        localStorage.removeItem("webnestdev.conversationId");
        localStorage.removeItem(conversationMemoryKey(projectId));
      }
    }catch{}
    if(session.id===conversationId){
      const remaining=(sessions??[]).filter(item=>item.id!==session.id);
      openConversation(remaining[0]?.id??(await createConversation(projectId)).id);
    }
    await sessionsReload();
  },[conversationId,projectId,sessions,openConversation,sessionsReload,collaboration.readOnly]);
  // Incremented when the sidebar asks for a specific settings tab while the overlay is already
  // open: the hub reads its one-shot tab flag on mount, so it has to be remounted to react.
  const [settingsKey,setSettingsKey]=useState(0);

  // On a phone the preview is a drawer that slides over the workspace, opened from the top bar.
  const [previewOpen,setPreviewOpen]=useState(false);
  // Режим панели слушается, а не спрашивается один раз: от него зависит и что делает кнопка
  // в шапке, и как она выглядит.
  const previewDrawer=usePreviewDrawer();
  const [previewRunning,setPreviewRunning]=useState(false);
  // На десктопе правая колонка скрывается и раскрывается кнопкой в шапке — как колонка слева
  // на телефоне. Выбор запоминается: место под чат обычно нужно дольше одной сессии.
  const [previewCollapsed,setPreviewCollapsed]=useState(readPreviewCollapsed);
  // Every finished run bumps this: the preview panel re-reads the status and reloads the
  // frame, so the app the agent just changed is what the user sees, without a restart.
  const [previewReload,setPreviewReload]=useState(0);
  /**
   * Автооткрытие шторки — один раз за запуск агента: preview.start нередко вызывается подряд
   * (сборка, проверка, повторный старт), и каждый вызов раньше снова накрывал экран после того,
   * как человек его закрыл. Флаг закрытия сильнее всех последующих preview.start до конца задачи.
   * Новый запуск — новый один шанс: следующий запрос снова может показать превью сам.
   */
  const previewAutoAllowed=useRef(true);
  const previewAutoShown=useRef(false);
  const previewRunActive=useRef(false);
  // Куда смотрит человек в момент preview.start. На телефоне шторка не должна выезжать поверх
  // файлов, терминала или настроек: туда её открывают только кнопкой в шапке.
  const previewPlace=useRef({view,settingsOpen,deployOpen});
  previewPlace.current={view,settingsOpen,deployOpen};
  const closePreview=useCallback(()=>{
    previewAutoAllowed.current=false;
    setPreviewOpen(false);
  },[]);
  const togglePreview=useCallback(()=>{
    if(previewDrawer){
      setPreviewOpen(value=>{
        if(value)previewAutoAllowed.current=false;
        return !value;
      });
      return;
    }
    // На десктопе шторки нет, поэтому её флаг снимается: иначе он оставался бы от телефона
    // и кнопка в шапке продолжала бы считать панель открытой.
    setPreviewOpen(false);
    setPreviewCollapsed(value=>{
      const next=!value;
      writePreviewCollapsed(next);
      if(next)previewAutoAllowed.current=false;
      return next;
    });
  },[previewDrawer]);
  // Крестик в самой панели прячет её тем же способом: на телефоне закрывает шторку, на десктопе
  // сворачивает колонку. Остальные закрытия (настройки, «Изменения») колонку не трогают: из них
  // человек возвращается туда же, где работал.
  const hidePreview=useCallback(()=>{
    if(previewDrawer){closePreview();return}
    previewAutoAllowed.current=false;
    setPreviewOpen(false);
    setPreviewCollapsed(true);
    writePreviewCollapsed(true);
  },[closePreview,previewDrawer]);
  // preview.start из агента открывает панель и просит её перечитать статус. На телефоне это
  // шторка поверх чата, на десктопе — уже видимая колонка; в обоих случаях кадр появляется сам.
  const previewStarted=useCallback(()=>{
    setPreviewReload(value=>value+1);
    const place=previewPlace.current;
    if(place.view!=="agent"||place.settingsOpen||place.deployOpen)return;
    if(!previewAutoAllowed.current||previewAutoShown.current)return;
    previewAutoShown.current=true;
    setPreviewOpen(true);
    // Скрытую колонку запуск предпросмотра раскрывает сам: иначе кадр появился бы за краем экрана.
    setPreviewCollapsed(value=>{if(value)writePreviewCollapsed(false);return false});
  },[]);
  // Новый запуск агента снова разрешает один автоматический показ. Внутри запуска закрытие
  // остаётся флагом: повторные preview.start не перекрывают экран.
  const reportAgentState=useCallback((running:boolean)=>{
    if(running&&!previewRunActive.current){
      previewRunActive.current=true;
      previewAutoAllowed.current=true;
      previewAutoShown.current=false;
    }else if(!running){
      previewRunActive.current=false;
    }
    setAgentRunning(running);
  },[]);
  // Каждый законченный запуск может переписать TASKS.md: вкладка задач перечитывает файл,
  // когда её откроют, и не показывает список прошлого хода.
  const [taskReload,setTaskReload]=useState(0);
  // Проект после долгого простоя лежит в бакете: пока файлы едут обратно, рабочая область
  // показывает прогресс, а не пустые списки и 409 от каждого запроса. Готовность поднимает
  // счётчик предпросмотра — он перечитывает статус и кадр уже на живой папке.
  const wakeReady=useCallback(()=>setPreviewReload(value=>value+1),[]);
  const wake=useProjectWake(projectId,wakeReady);
  // Вкладка могла простоять открытой всю ночь: при возврате проверяем, не уехал ли проект в
  // холодный ярус, и если да — показываем пробуждение вместо ошибок в панелях.
  const recheckWake=wake.recheck;
  const waking=wake.phase==="waking"||wake.phase==="failed";
  // Смена вкладки — ещё один момент, когда проект мог уехать в архив, пока панель стояла
  // открытой. Живой проект отвечает одним чтением отметки, поэтому проверка дешёвая.
  const firstViewCheck=useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: view is a trigger: a tab switch is another moment when the project may have moved to the cold tier
  useEffect(()=>{
    if(firstViewCheck.current){firstViewCheck.current=false;return}
    if(!waking)void recheckWake();
  },[view,waking,recheckWake]);
  // Главная и рабочая область живут одновременно: возврат из главной не перемонтирует панель,
  // поэтому это отдельный повод проверить, не уехал ли проект в архив, пока его не было на экране.
  const firstActive=useRef(true);
  useEffect(()=>{
    if(firstActive.current){firstActive.current=false;return}
    if(active)void recheckWake();
  },[active,recheckWake]);
  useEffect(()=>{
    const onVisible=()=>{if(document.visibilityState==="visible")void recheckWake()};
    window.addEventListener("focus",onVisible);
    document.addEventListener("visibilitychange",onVisible);
    return ()=>{
      window.removeEventListener("focus",onVisible);
      document.removeEventListener("visibilitychange",onVisible);
    };
  },[recheckWake]);

  useEffect(()=>{onAgentState?.(agentRunning?{running:true,projectName}:null)},[agentRunning,projectName,onAgentState]);
  // Пока рабочая область жива, главная не имеет своего запуска: уходя, она снимает свой статус.
  useEffect(()=>()=>{onAgentState?.(null)},[onAgentState]);

  // A GitHub OAuth return asks for the settings overlay with the Integrations tab.
  // Read in an effect: state initializers run twice under StrictMode.
  useEffect(()=>{
    if(!localStorage.getItem("webnestdev.openSettings"))return;
    localStorage.removeItem("webnestdev.openSettings");
    setSettingsOpen(true);
  },[]);

  if(loading)return <div className="app-loading"><HeartbeatLine width={400}/><span>{t("workspace.shell.loadingText")}</span></div>;
  if(error)return <div className="app-loading"><strong>{t("workspace.shell.apiUnavailable")}</strong><span>{error}</span><button className="ghost-button" onClick={()=>void retry()}>{t("workspace.shell.retry")}</button></div>;
  if(!projectId||!conversationId)return <div className="app-loading">{t("workspace.shell.notCreated")}</div>;

  // Облатка заменяет рабочую область, поэтому шторка закрывается, а не висит поверх неё.
  const openSettings=()=>{closePreview();setSettingsOpen(true)};
  // The sidebar opens the same settings overlay, but on the project secrets tab.
  const openSecrets=()=>{
    if(collaboration.readOnly)return;
    try{localStorage.setItem("webnestdev.openSecretsTab","1")}catch{}
    if(settingsOpen)setSettingsKey(value=>value+1);
    else openSettings();
  };
  // Клик по модели открывает настройки AI-провайдера только на платных тарифах. На «Старте»
  // свой провайдер недоступен, поэтому ведём в аккаунт и тарифы, а не в скрытую вкладку.
  const openModelSettings=()=>{
    if(entitlements&&!entitlements.ownAiProvider){openSettings();return}
    try{localStorage.setItem("webnestdev.openProviderTab","1")}catch{}
    openSettings();
  };

  // Ветка и история в шапке открывают тот же раздел, поэтому сначала закрывается облатка настроек:
  // иначе «Изменения» монтировались бы под ней и клик выглядел бы как пустой.
  const openChanges=()=>{setSettingsOpen(false);closePreview();setView("changes")};
  // «Компании и отделы» из настроек аккаунта: главная остаётся смонтированной, поэтому
  // ставим флаг, будим её событием, закрываем настройки и показываем главную.
  const openOrganizationsFromSettings=()=>{
    try{localStorage.setItem("webnestdev.openOrganizations","1")}catch{}
    setSettingsOpen(false);
    window.dispatchEvent(new Event("webnestdev:open-organizations"));
    onHome();
  };

  // Пока проект просыпается, панели не монтируются: файлы, терминал и предпросмотр всё равно
  // получили бы 409, а панель агента открыла бы сокет на полупустой каталог.
  return <LayoutShell projectId={projectId} projectName={projectName} projectIcon={projectIcon} onRenameProject={renameCurrentProject} onSettings={openSettings} onSecrets={openSecrets} onDeploy={()=>{if(!collaboration.readOnly)setDeployOpen(true)}} onHome={onHome} onOpenChanges={openChanges} agentRunning={agentRunning} previewOpen={previewDrawer?previewOpen:!previewCollapsed} previewRunning={previewRunning} onPreviewToggle={togglePreview} sidebarHidden={settingsOpen} readOnly={collaboration.readOnly} chats={{projectId,activeId:conversationId,sessions,error:sessionsError,onNew:newChat,onOpen:openConversation,onDelete:deleteChat}}>
    <main className={"main"+(previewCollapsed?" preview-collapsed":"")}>
      <div className="workspace-main">
        {collaboration.readOnly&&<div className="collaboration-viewer-banner" role="status"><Lock size={13}/><span>{t("collaboration.banner.viewer")}</span></div>}
        {waking?<ProjectWakeCard progress={wake.progress} error={wake.error} onRetry={wake.retry}/>:settingsOpen?<div className="workspace-overlay-panel">
          <Suspense fallback={<div className="app-loading"><NestLoader size={42} label={t("workspace.shell.loadingSettings")}/></div>}>
            <SettingsHub key={settingsKey} projectId={projectId} projectName={projectName} onClose={()=>setSettingsOpen(false)} canUseOwnProvider={entitlements?.ownAiProvider===true} onOpenOrganizations={openOrganizationsFromSettings}/>
          </Suspense>
        </div>:<><WorkspaceNav view={view} onChange={setView} onSecrets={collaboration.readOnly?undefined:openSecrets} canUseTerminal={entitlements?.interactiveTerminal===true} onlineCount={collaboration.onlineCount}/><WorkspaceContent view={view} canUseTerminal={entitlements?.interactiveTerminal===true} projectId={projectId} projectName={projectName} conversationId={conversationId} onRunFinished={()=>{setPreviewReload(value=>value+1);setTaskReload(value=>value+1);void sessionsReload()}} onFileSaved={()=>setPreviewReload(value=>value+1)} taskReload={taskReload} onOpenModelSettings={openModelSettings} onOpenAccountSettings={openSettings} onRunningChange={reportAgentState} onOpenChanges={()=>{setSettingsOpen(false);setView("changes")}} onPreviewStarted={previewStarted} remoteRevision={conversationRevision} canvasTaskRevision={canvasTaskRevision} scrollSignal={scrollSignal} onChatEndChange={reportChatEnd} onScrollBottom={scrollChatToBottom} showScroll={view==="agent"&&!chatAtEnd} writing={view==="agent"&&!chatAtEnd&&agentRunning} agentRunning={agentRunning} readOnly={collaboration.readOnly} collaboration={collaboration} onLeft={onHome}/></>}
      </div>
      {!waking&&<PreviewPanel projectId={projectId} reloadToken={previewReload} open={previewOpen} onClose={closePreview} onHide={hidePreview} onRunningChange={setPreviewRunning}/>}
      {deployOpen&&<Suspense fallback={<div className="app-loading"><NestLoader size={42} label={t("workspace.shell.loadingDeploy")}/></div>}>
        <DeploymentWizard
          projectId={projectId}
          onClose={()=>setDeployOpen(false)}
          onStarted={brief=>{setDeployOpen(false);setSettingsOpen(false);closePreview();setView("agent");composeAgentPrompt(brief)}}
          onOpenHosting={()=>{setDeployOpen(false);setSettingsOpen(false);closePreview();setView("hosting")}}
        />
      </Suspense>}
    </main>
  </LayoutShell>;
}
