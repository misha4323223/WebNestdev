import { lazy,Suspense,useCallback,useEffect,useRef,useState } from "react";
import { getAuth } from "../../lib/auth-api";
import { refreshPreferences } from "../../lib/preferences";
import { rememberedScreen,rememberScreen } from "../../lib/screen";
import { AuthScreen } from "./AuthScreen";
import { LandingScreen } from "../landing/LandingScreen";
import { NestLoader } from "../../components/NestLoader";
import { HeartbeatLine } from "../../components/HeartbeatLine";
import { ideaKickoff } from "../../lib/agent-kickoff";
import { onboardingBrief, type OnboardingAnswers } from "../../lib/onboarding";
import { startProjectWithAgent } from "../../lib/start-project";
import { clearLandingFile,clearLandingKickoff,readLandingFile,readLandingKickoff,type LandingKickoff } from "../../lib/landing-kickoff";
import { useI18n } from "../../lib/i18n/use-i18n";
import { reachGoal } from "../../lib/analytics";

// Гость на входе не должен загружать интерфейс проекта. Главная и рабочая область получают
// собственные чанки: они появятся только после входа и открытия проекта соответственно.
const HomeScreen = lazy(() => import("../home/HomeScreen").then(module => ({ default: module.HomeScreen })));
const WorkspaceShell = lazy(() => import("../workspace/WorkspaceShell").then(module => ({ default: module.WorkspaceShell })));
const OnboardingFlow = lazy(() => import("../onboarding/OnboardingFlow").then(module => ({ default: module.OnboardingFlow })));
const InviteScreen = lazy(() => import("../collaboration/InviteScreen").then(module => ({ default: module.InviteScreen })));
// Отдельная вкладка канваса предпросмотра: тянется своим чанком только по своему адресу.
const CanvasEditorPage = lazy(() => import("../canvas/CanvasEditorPage").then(module => ({ default: module.CanvasEditorPage })));
// Вход в «Бизнес» по ссылке из письма: отдельная страница, грузится своим чанком.
const EnterpriseAccessScreen = lazy(() => import("../enterprise/EnterpriseAccessScreen").then(module => ({ default: module.EnterpriseAccessScreen })));

function PaneFallback({label}:{label:string}){
  return <div className="app-loading"><HeartbeatLine width={400}/><span>{label}…</span></div>;
}

function OnboardingFallback(){
  const { t } = useI18n();
  return <div className="onboarding"><div className="onboarding-card"><div className="app-loading"><NestLoader size={46} label={t("common.loadingOnboarding")}/></div></div></div>;
}

/**
 * Every connector that authorizes in its own window returns through one query
 * parameter. Keeping them in one table means a new service only adds a row here,
 * in its own card and on the server.
 */
const oauthReturns = [
  { param: "github", message: "webnestdev.github", windowName: "webnestdev-github", returnFlag: "webnestdev.githubReturn", noticeFlag: "webnestdev.githubNotice" },
  { param: "gitlab", message: "webnestdev.gitlab", windowName: "webnestdev-gitlab", returnFlag: "webnestdev.gitlabReturn", noticeFlag: "webnestdev.gitlabNotice" },
  { param: "yandex", message: "webnestdev.yandex", windowName: "webnestdev-yandex", returnFlag: "webnestdev.yandexReturn", noticeFlag: "webnestdev.yandexNotice" },
] as const;

/**
 * Какая поверхность была на экране до перезагрузки. Без этого адреса у страницы нет (роутера
 * в приложении нет), и F5 всегда возвращал на главную, хотя человек стоял в проекте.
 */
function restoreScreen():"workspace"|"home"{
  const savedProject=localStorage.getItem("webnestdev.projectId")??"";
  // `openWorkspace` — одноразовый флаг импорта; `screen` — постоянное место, где стоит человек.
  if(!savedProject)return "home";
  if(localStorage.getItem("webnestdev.openWorkspace")||rememberedScreen()==="workspace")return "workspace";
  return "home";
}

function isAppPath(pathname:string){return (pathname.replace(/\/+$/,"")||"/")==="/app"}
/** Отдельная страница входа в «Бизнес»: `/enterprise` (с токеном в `?token=`). */
function isEnterprisePath(pathname:string){return (pathname.replace(/\/+$/,"")||"/")==="/enterprise"}
function enterpriseTokenFromUrl(){
  if(!isEnterprisePath(window.location.pathname))return null;
  return new URLSearchParams(window.location.search).get("token");
}
/** Отдельная вкладка канваса: `/canvas/<projectId>`. */
function canvasProjectFromPath(pathname:string){
  const match=pathname.match(/^\/canvas\/([a-z0-9][a-z0-9-]{0,62})\/?$/i);
  return match?match[1]:null;
}
/** Ссылка-приглашение в проект: `/invite/<token>`. */
function inviteTokenFromPath(){
  const match=window.location.pathname.match(/^\/invite\/([^/]+)\/?$/);
  if(!match)return null;
  try{return decodeURIComponent(match[1])}catch{return null}
}

/** Прямые адреса `/register`, `/login` и `/?auth=register|login` открывают отдельную страницу входа —
 * она остаётся для SEO. Кнопки на лендинге открывают модальное окно и адрес не меняют. */
function authModeFromUrl():"login"|"register"|null{
  const pathname=window.location.pathname.replace(/\/+$/,"")||"/";
  if(pathname==="/register")return "register";
  if(pathname==="/login")return "login";
  const value=new URLSearchParams(window.location.search).get("auth");
  return value==="register"||value==="login"?value:null;
}

export function AuthGate(){
  const { t } = useI18n();
  const [state,setState]=useState<"loading"|"authenticated"|"guest">("loading");
  const [route,setRoute]=useState<"landing"|"home">(()=>isAppPath(window.location.pathname)?"home":"landing");
  const [inviteToken,setInviteToken]=useState<string|null>(()=>inviteTokenFromPath());
  const [canvasProject,setCanvasProject]=useState<string|null>(()=>canvasProjectFromPath(window.location.pathname));
  const [enterprise,setEnterprise]=useState(()=>isEnterprisePath(window.location.pathname));
  const [enterpriseToken,setEnterpriseToken]=useState<string|null>(()=>enterpriseTokenFromUrl());
  const [authMode,setAuthMode]=useState<"login"|"register"|null>(()=>authModeFromUrl());
  const [home,setHome]=useState(()=>restoreScreen()!=="workspace");
  /**
   * Проект, для которого смонтирована рабочая область, или null, если она ещё не открывалась.
   * Уход на главную её больше не размонтирует: запуск агента живёт, пока открыт сокет панели,
   * поэтому «выйти из проекта» не значит «остановить агента». Второй проект — другая область
   * (key пересоздаёт её), тот же проект продолжается с того же места.
   */
  const [workspaceProject,setWorkspaceProject]=useState<string|null>(()=>restoreScreen()==="workspace"?localStorage.getItem("webnestdev.projectId")??"":null);
  // Идёт ли запуск прямо сейчас: главная показывает это, пока пользователь вне проекта.
  const [agentRun,setAgentRun]=useState<{running:boolean;projectName:string}|null>(null);
  /**
   * Знакомство поверх обеих поверхностей: аккаунт, который после входа сразу попадает в свой
   * проект, тоже должен увидеть первый экран. Внутри главной он был бы скрыт вместе с её панелью.
   */
  const [onboardingOpen,setOnboardingOpen]=useState(false);
  const [onboardingDone,setOnboardingDone]=useState(false);
  const [onboardingEmail,setOnboardingEmail]=useState("");
  // Главная пересоздаётся после знакомства: проект, созданный им, должен попасть в список сразу.
  const [homeVersion,setHomeVersion]=useState(0);
  // Запрос с главной, с которым человек вошёл: пока проект создаётся, вместо главной идёт загрузка.
  const [kickoffStarting,setKickoffStarting]=useState(false);
  const [kickoffError,setKickoffError]=useState("");
  const kickoffTried=useRef(false);
  const reportAgentState=useCallback((next:{running:boolean;projectName:string}|null)=>setAgentRun(next),[]);
  const openWorkspace=useCallback((projectId:string)=>{
    setWorkspaceProject(projectId);setHome(false);rememberScreen("workspace");
  },[]);
  /** Принятое приглашение: проект становится активным, адрес меняется на `/app`. */
  const inviteAccepted=useCallback((projectId:string,projectName:string)=>{
    try{
      localStorage.setItem("webnestdev.projectId",projectId);
      if(projectName)localStorage.setItem("webnestdev.projectName",projectName);
      else localStorage.removeItem("webnestdev.projectName");
      localStorage.removeItem("webnestdev.conversationId");
    }catch{}
    window.history.replaceState(null,"","/app");
    setInviteToken(null);
    setRoute("home");
    setOnboardingOpen(false);
    openWorkspace(projectId);
  },[openWorkspace]);
  /** Уход на главную запоминается так же, как вход в проект: F5 не должен менять место. */
  const goHome=useCallback(()=>{
    setHome(true);rememberScreen("home");setRoute("home");
    if(!isAppPath(window.location.pathname))window.history.pushState(null,"","/app");
    // Если знакомство ещё не пройдено, после выхода из рабочей комнаты оно откроется на главной.
    if(!onboardingDone)setOnboardingOpen(true);
  },[onboardingDone]);
  const inviteHome=useCallback(()=>{
    setInviteToken(null);
    window.history.replaceState(null,"","/app");
    goHome();
  },[goHome]);
  // Account preferences are fetched only after the session is confirmed: the caller is a guest
  // on this screen often enough that asking first would answer 401 in the browser console.
  /** Запускает проект с запросом, который гость написал на главной до входа. */
  async function startFromLandingKickoff(kickoff:LandingKickoff){
    try{
      const context=kickoff.kind?`Формат проекта: ${kickoff.kind}`:undefined;
      const attached=await readLandingFile();
      const project=await startProjectWithAgent({
        name:kickoff.prompt.slice(0,80),
        plannerPrompt:ideaKickoff(kickoff.prompt,context),
        title:kickoff.prompt.slice(0,60),
        attachments:attached?[attached]:[],
      });
      clearLandingKickoff();
      void clearLandingFile();
      try{localStorage.removeItem("webnestdev.ideaDraft")}catch{}
      setKickoffStarting(false);
      setHomeVersion(version=>version+1);
      openWorkspace(project.id);
    }catch(e){
      setKickoffStarting(false);
      setKickoffError(e instanceof Error?e.message:t("home.projects.createFailed"));
    }
  }
  const refresh=()=>{
    setState("loading");
    void getAuth().then(result=>{
      if(!result.authenticated){setState("guest");setOnboardingOpen(false);return;}
      // Контакты приходят вместе с сессией, поэтому первый экран не мигает главной: он либо
      // нужен аккаунту, либо нет. Проверка серверная — так его увидят и те, кто вошёл до
      // появления знакомства, и на любом устройстве, а не только в одном браузере.
      setOnboardingEmail(result.user?.email??"");
      const hasProfile=Boolean(result.onboarding?.profile);
      setOnboardingDone(hasProfile);
      void refreshPreferences();
      const kickoff=readLandingKickoff();
      if(kickoff&&!kickoffTried.current){
        // Запрос с главной важнее знакомства: человек уже описал задачу и ждёт начала работы.
        kickoffTried.current=true;
        setOnboardingOpen(false);
        setState("authenticated");
        setKickoffStarting(true);
        void startFromLandingKickoff(kickoff);
        return;
      }
      setState("authenticated");
      setOnboardingOpen(!hasProfile);
    }).catch(()=>{setState("guest");setOnboardingOpen(false);});
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: session is checked once on mount; refresh is a local loader
  useEffect(()=>{refresh()},[]);
  useEffect(()=>{localStorage.removeItem("webnestdev.openWorkspace")},[]);
  useEffect(()=>{
    const onPop=()=>{
      setAuthMode(authModeFromUrl());
      setInviteToken(inviteTokenFromPath());
      setCanvasProject(canvasProjectFromPath(window.location.pathname));
      setEnterprise(isEnterprisePath(window.location.pathname));
      setEnterpriseToken(enterpriseTokenFromUrl());
      setRoute(isAppPath(window.location.pathname)?"home":"landing");
    };
    window.addEventListener("popstate",onPop);
    return ()=>window.removeEventListener("popstate",onPop);
  },[]);
  function closeAuth(){
    const path=window.location.pathname.replace(/\/+$/,"")||"/";
    if(path==="/app")window.history.replaceState(null,"","/app");
    else if(path==="/"||path==="/register"||path==="/login")window.history.replaceState(null,"","/");
    setAuthMode(null);
  }
  // После входа домашняя живёт на `/app`: лендинг остаётся на `/`, а параметр `auth` больше не нужен.
  useEffect(()=>{
    if(state!=="authenticated")return;
    // Ссылку-приглашение обрабатывает InviteScreen: до принятия адрес `/invite/<token>` не трогаем.
    if(inviteToken||inviteTokenFromPath())return;
    // Вкладка канваса остаётся на своём адресе `/canvas/<projectId>`.
    if(canvasProject||canvasProjectFromPath(window.location.pathname))return;
    // Страница входа в «Бизнес» остаётся на `/enterprise`: токен читает она сама.
    if(enterprise||isEnterprisePath(window.location.pathname))return;
    setRoute("home");
    const path=window.location.pathname.replace(/\/+$/,"")||"/";
    const params=new URLSearchParams(window.location.search);
    const hadAuth=params.has("auth");
    params.delete("auth");
    const query=params.toString();
    if(path!=="/app"||hadAuth){
      window.history.replaceState(null,"","/app"+(query?"?"+query:"")+window.location.hash);
    }
    }, [state,inviteToken,canvasProject,enterprise]);
  // Гость на `/app` (старая закладка, истёкшая сессия) видит публичную главную: адрес
  // возвращается на `/`, чтобы в строке браузера не оставался адрес кабинета.
  useEffect(()=>{
    if(state!=="guest"||route!=="home")return;
    window.history.replaceState(null,"","/"+window.location.search+window.location.hash);
    setRoute("landing");
  },[state,route]);
  // A successful OAuth sign-in never mounts AuthScreen, so its query parameter is
  // cleaned here; a failed one is left for the sign-in screen to explain and remove.
  useEffect(()=>{
    if(state!=="authenticated")return;
    const params=new URLSearchParams(window.location.search);
    if(params.get("yandex_login")!=="ok"&&params.get("vk_login")!=="ok")return;
    reachGoal("login");
    params.delete("yandex_login");
    params.delete("vk_login");
    const query=params.toString();
    window.history.replaceState(null,"",window.location.pathname+(query?"?"+query:""));
  },[state]);
  // An OAuth callback returns with ?<provider>=<status>: drop the query from the
  // address bar and send the user back to the integrations list that started it.
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    const provider=oauthReturns.find(item=>params.has(item.param));
    if(!provider)return;
    const status=params.get(provider.param)??"error";
    params.delete(provider.param);
    const query=params.toString();
    window.history.replaceState(null,"",window.location.pathname+(query?"?"+query:""));
    // A connector opens the provider in its own named window: that window only reports
    // the result by closing, so it must not take over the app state the main window keeps.
    if(window.name===provider.windowName){
      try{ window.opener?.postMessage({type:provider.message,status},window.location.origin) }catch{}
      window.close();
      return;
    }
    // A blocked popup falls back to this full-page return: reopen the same surface.
    const returnTo=localStorage.getItem(provider.returnFlag);
    localStorage.removeItem(provider.returnFlag);
    localStorage.setItem(provider.noticeFlag,status);
    if(returnTo==="workspace"){
      // Отдельный ключ для вкладки: `openIntegrations` читает ещё и главная, которая
      // смонтирована даже позади рабочей области, и съедала бы флаг до SettingsHub.
      localStorage.setItem("webnestdev.openSettings","1");
      localStorage.setItem("webnestdev.openSettingsTab","integrations");
      openWorkspace(localStorage.getItem("webnestdev.projectId")??"");
      return;
    }
    localStorage.setItem("webnestdev.openIntegrations","1");
    goHome();
  },[goHome,openWorkspace]);
  /** Контакты знакомства к этому моменту уже сохранены на сервере; здесь создаётся проект. */
  async function startFromOnboarding(answers:OnboardingAnswers){
    const project=await startProjectWithAgent({
      name:answers.projectName.trim().slice(0,80)||t("project.defaultName"),
      plannerPrompt:ideaKickoff(answers.idea,onboardingBrief(answers)),
      title:t("project.defaultName"),
    });
    setOnboardingOpen(false);
    setOnboardingDone(true);
    setHomeVersion(version=>version+1);
    openWorkspace(project.id);
  }

  // Экран после выкатки: вкладка перезагружается на новую сборку, и это первое, что видит человек.
  // По центру экрана стоит кардиограмма, подпись объясняет, что происходит и сколько ждать.
  if(state==="loading"||kickoffStarting) return <div className="app-loading app-loading--boot">
    <HeartbeatLine width={640} stretch className="app-loading__heartbeat"/>
    <strong>{kickoffStarting?t("common.startingProject"):t("common.checkingSession")}…</strong>
    <span>{t("common.bootNote")}</span>
  </div>;
  if(state==="guest"){
    // Гость по ссылке-приглашению сначала входит (или регистрируется), затем InviteScreen
    // принимает приглашение под его аккаунтом.
    if(inviteToken||canvasProject) return <AuthScreen onAuthenticated={refresh} initialMode="login"/>;
    // Гость по ссылке в «Бизнес» сначала входит или регистрируется под нужной почтой.
    if(enterprise) return <AuthScreen onAuthenticated={refresh} initialMode="login"/>;
    if(authMode) return <AuthScreen onAuthenticated={refresh} initialMode={authMode} onBack={closeAuth}/>;
    // Гость никогда не видит кабинет: на `/` и на `/app` показываем публичную главную.
    return <LandingScreen onAuthenticated={refresh}/>;
  }
  if(inviteToken) return <Suspense fallback={<PaneFallback label={t("collaboration.inviteScreen.title")}/>}>
    <InviteScreen token={inviteToken} onAccepted={inviteAccepted} onHome={inviteHome}/>
  </Suspense>;
  // Вкладка канваса — самостоятельная поверхность: рабочая область и главная рядом не монтируются.
  if(canvasProject) return <Suspense fallback={<PaneFallback label={t("canvas.editor.loading")}/>}>
    <CanvasEditorPage projectId={canvasProject}/>
  </Suspense>;
  // Страница входа в «Бизнес»: без главной и знакомства, чтобы не мешать активации доступа.
  if(enterprise) return <Suspense fallback={<PaneFallback label={t("common.loadingHome")}/>}>
    <EnterpriseAccessScreen token={enterpriseToken} onOpenOrganizations={()=>{
      try{localStorage.setItem("webnestdev.openOrganizations","1")}catch{}
      window.location.assign("/app");
    }}/>
  </Suspense>;
  // Обе поверхности живут в дереве одновременно, а показывается одна: скрытая рабочая область
  // продолжает держать сокет запуска, поэтому агент не останавливается на главной.
  return <>
    {kickoffError&&<div className="landing-kickoff-error" role="alert">
      <span>{kickoffError}</span>
      <button type="button" aria-label={t("common.cancel")} onClick={()=>setKickoffError("")}>×</button>
    </div>}
    <div className="app-pane" hidden={!home}>
      <Suspense fallback={<PaneFallback label={t("common.loadingHome")}/>}>
        <HomeScreen key={homeVersion} onOpenWorkspace={openWorkspace} activeRun={agentRun?.running?{projectId:workspaceProject??"",projectName:agentRun.projectName}:null}/>
      </Suspense>
    </div>
    {workspaceProject!==null&&<div className="app-pane" hidden={home}>
              <Suspense fallback={<PaneFallback label={t("common.loadingWorkspace")}/>}>
        <WorkspaceShell key={workspaceProject} onHome={goHome} onAgentState={reportAgentState} active={!home}/>
      </Suspense>
    </div>}
    {onboardingOpen&&<Suspense fallback={<OnboardingFallback/>}>
      <OnboardingFlow accountEmail={onboardingEmail} onStart={startFromOnboarding}/>
    </Suspense>}
  </>;
}
