import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRightLeft, ArrowUpRight, ChevronLeft, ChevronRight, Code2, CreditCard, FolderGit2, Home, Lock, Paperclip, Pencil, Plug, Settings, Sparkles, Trash2 } from "lucide-react";
import { TemplatePreview } from "./TemplatePreview";
import { starterFilters, starterItemsFor, templateKickoff, templateKickoffTitle, templateTier, tierLabel, type Template, type TemplateGroup } from "./starters";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";
import { deleteProject, listProjects, renameProject, type Project } from "../../lib/project-api";
import type { PlanId } from "../../lib/billing-api";
import { getEntitlements, type AccountEntitlements } from "../../lib/entitlements-api";
import { logout } from "../../lib/auth-api";
import { HomeRail, type RailSection } from "./HomeRail";
import { AccountSettingsPanel } from "../settings/AccountSettingsPanel";
import { NestLoader } from "../../components/NestLoader";
import { FooterGroup } from "../../components/FooterGroup";
import { ProjectRenameForm } from "./ProjectRename";
import { TransferProjectDialog } from "./TransferProjectDialog";
import { ProjectIcon } from "../../components/ProjectIcon";
import { PlanPickerModal } from "../billing/PlanPickerModal";
import { SubscriptionPage } from "../billing/SubscriptionPage";
import { OrganizationsHub } from "../organizations/OrganizationsHub";
import { conversationMemoryKey } from "../workspace/useWorkspace";
import { SELLER, legalDoc, legalPath } from "../../lib/legal";
import { ideaKickoff } from "../../lib/agent-kickoff";
import { startProjectWithAgent } from "../../lib/start-project";
import { trackPaidInvoice } from "../../lib/metrika-billing";
import { NotificationsBell } from "../notifications/NotificationsBell";
import { DevNotice } from "../notice/DevNotice";
import { demoProjects } from "./demo-projects";
import { useWallTail } from "./use-wall-tail";
import { HomeAttachmentList, useHomeAttachments } from "./HomeComposerFiles";
import { HomeAppDownload } from "../mobile-app/AppDownload";


const activeProjectKey = "webnestdev.projectId";
/** Черновик идеи на главной: страница открывается с нуля, а написанное должно остаться. */
const ideaDraftKey = "webnestdev.ideaDraft";

/** На телефоне та же колонка, что на ПК, но вкладками: главная страница плюс её разделы. */
type HomeTab = "home" | RailSection;

const homeTabs: Array<{ id: HomeTab; labelKey: MessageKey; icon: typeof Home }> = [
  { id: "home", labelKey: "home.tab.home", icon: Home },
  { id: "integrations", labelKey: "home.tab.integrations", icon: Plug },
  { id: "projects", labelKey: "home.tab.projects", icon: FolderGit2 },
  { id: "account", labelKey: "home.tab.account", icon: Settings },
  { id: "billing", labelKey: "home.tab.billing", icon: CreditCard },
];

export function HomeScreen({onOpenWorkspace,activeRun}:{onOpenWorkspace:(projectId:string)=>void;activeRun:{projectId:string;projectName:string}|null}){
  const { t, formatDate } = useI18n();
  const [idea,setIdea]=useState(()=>{try{return localStorage.getItem(ideaDraftKey)??""}catch{return ""}});
  const [projects,setProjects]=useState<Project[]>([]);
  const [busy,setBusy]=useState(false);
  const attachments=useHomeAttachments(busy);
  const [deleting,setDeleting]=useState("");
  const [renaming,setRenaming]=useState("");
  const [transferring,setTransferring]=useState<Project|null>(null);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [page,setPage]=useState<"home"|"subscription"|"organizations">("home");
  // Какая карточка открыта на странице тарифов: обзор и описание — один маршрут,
  // поэтому переход из окна выбора не теряет загруженный биллинг и работает без перезагрузки.
  const [planDetail,setPlanDetail]=useState<PlanId|null>(null);
  const [plansOpen,setPlansOpen]=useState(false);
  // Вкладка телефона и раздел колонки: выбор раздела на телефоне показывает его сразу,
  // а на ПК та же колонка остаётся рядом с главной страницей.
  const [tab,setTab]=useState<HomeTab>("home");
  // Все категории колонки свёрнуты при открытии: человек сначала видит оглавление, а не его раздел.
  const [section,setSection]=useState<RailSection|null>(null);
  // Полка шаблонов открыта на «Все»: видны все шаблоны, а фильтры переключают
  // направление, не раскрывая блок заново (как список стартов в референсе).
  const [starterFilter,setStarterFilter]=useState("all");
  const [account,setAccount]=useState<AccountEntitlements|null>(null);
  const [templateNotice,setTemplateNotice]=useState("");
  const entitlements=account?.entitlements??null;
  // Возврат со страницы оплаты: платёжная система переводит браузер сюда с отметкой в адресе.
  const [paymentReturn,setPaymentReturn]=useState<"success"|"fail"|null>(null);

  // «Компании и отделы» из настроек рабочей области, со страницы входа в «Бизнес» или с главной:
  // кто-то из них ставит флаг и будит главную событием, а главная открывает экран компаний.
  useEffect(()=>{
    const open=()=>{
      try{localStorage.removeItem("webnestdev.openOrganizations")}catch{}
      setPage("organizations");
    };
    try{if(localStorage.getItem("webnestdev.openOrganizations"))open()}catch{}
    const onOpen=()=>open();
    window.addEventListener("webnestdev:open-organizations",onOpen);
    return ()=>window.removeEventListener("webnestdev:open-organizations",onOpen);
  },[]);

  const tabsRef = useRef<HTMLDivElement | null>(null);
  // Каждая смена фильтра открывает полку с начала: иначе после прокрутки вправо новая
  // категория выглядит пустой, потому что её карточки остались левее видимой части.
  const galleryRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const deckRef = useRef<HTMLDivElement | null>(null);
  useWallTail(mainRef, deckRef);

  // Стрелки у полки показываются только пока есть что листать: в начале ряда гаснет
  // левая, в конце — правая. Границы пересчитываются при прокрутке и смене фильтра.
  const [galleryEdges,setGalleryEdges]=useState({prev:false,next:false});
  const syncGalleryEdges=useCallback(()=>{
    const gallery=galleryRef.current;
    if(!gallery)return;
    // Запас в несколько пикселей: scroll-snap ставит первую карточку на 2 px от края,
    // и без допуска левая стрелка горела бы активной в самом начале ряда.
    setGalleryEdges({
      prev:gallery.scrollLeft>8,
      next:gallery.scrollLeft+gallery.clientWidth<gallery.scrollWidth-8,
    });
  },[]);
  useEffect(()=>{
    const gallery=galleryRef.current;
    if(!gallery)return;
    const sync=()=>syncGalleryEdges();
    gallery.addEventListener("scroll",sync,{passive:true});
    const observer=new ResizeObserver(sync);
    observer.observe(gallery);
    return ()=>{gallery.removeEventListener("scroll",sync);observer.disconnect()};
  },[syncGalleryEdges]);

  // Каждая смена фильтра открывает полку с начала: иначе после прокрутки вправо новая
  // категория выглядит пустой, потому что её карточки остались левее видимой части.
  // Ширина ряда тоже меняется, а ResizeObserver видит только размер самой полки.
  // biome-ignore lint/correctness/useExhaustiveDependencies: фильтр — это триггер: смена набора карточек возвращает полку в начало
  useEffect(()=>{
    galleryRef.current?.scrollTo({left:0});
    syncGalleryEdges();
  },[starterFilter]);

  // Колесо мыши над полкой листает её вбок, а не страницу: горизонтального скроллбара
  // нет, и без этого карточки на десктопе оставались недоступными. Слушатель нативный:
  // React вешает onWheel пассивно, а preventDefault здесь нужен, чтобы страница не ехала.
  useEffect(()=>{
    const gallery=galleryRef.current;
    if(!gallery)return;
    const onWheel=(event:WheelEvent)=>{
      // Горизонтальный жест трекпада и масштабирование оставляем браузеру.
      if(event.ctrlKey||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
      const max=gallery.scrollWidth-gallery.clientWidth;
      if(max<=0)return;
      const delta=event.deltaMode===1?event.deltaY*16:event.deltaY;
      // На краях ряда прокручивается страница: полка не должна «залипать» под курсором.
      if((delta<0&&gallery.scrollLeft<=0)||(delta>0&&gallery.scrollLeft>=max-1))return;
      event.preventDefault();
      gallery.scrollLeft=Math.max(0,Math.min(max,gallery.scrollLeft+delta));
    };
    gallery.addEventListener("wheel",onWheel,{passive:false});
    return ()=>gallery.removeEventListener("wheel",onWheel);
  },[]);

  /** Шаг полки — ровно одна карточка с зазором, чтобы ряд листался карточка за карточкой. */
  function scrollGallery(direction:1|-1){
    const gallery=galleryRef.current;
    if(!gallery)return;
    const card=gallery.querySelector<HTMLElement>(".starter-card");
    const step=(card?.offsetWidth??196)+10;
    gallery.scrollBy({left:direction*step,behavior:"smooth"});
  }

  function pick(next:HomeTab){
    setTab(next);
    if(next!=="home")setSection(next);
  }

  /** Категория колонки — переключатель: повторное нажатие сворачивает её обратно. */
  function toggleSection(next:RailSection){
    const closing=section===next;
    setSection(closing?null:next);
    // На телефоне колонки нет, но вкладка должна оставаться согласованной с разделом.
    setTab(closing?"home":next);
  }

  // Строка вкладок на телефоне прокручивается: выбранный раздел подъезжает в видимую часть.
  // Важно двигать только сам трек: scrollIntoView мог прокрутить ещё и страницу по горизонтали,
  // из-за чего контент оплаты/аккаунта уезжал вбок.
  useEffect(() => {
    const track = tabsRef.current;
    const active = track?.querySelector<HTMLElement>(".home-tab.active");
    if (!track || !active) return;
    const trackRect = track.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const left = track.scrollLeft + activeRect.left - trackRect.left - (track.clientWidth - activeRect.width) / 2;
    track.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
    // Новый раздел открываем с начала, а не с той высоты, на которой осталась предыдущая
    // страница. На ПК это особенно важно для полной страницы аккаунта.
    if (tab === "account" || window.matchMedia("(max-width: 900px)").matches) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [tab]);

  // Идея сохраняется на каждое нажатие, поэтому перезагрузка страницы не теряет написанное.
  useEffect(()=>{
    try{
      if(idea)localStorage.setItem(ideaDraftKey,idea);
      else localStorage.removeItem(ideaDraftKey);
    }catch{}
  },[idea]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the payment return is handled once on mount; pick only calls setters
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    const status=params.get("payment");
    if(status!=="success"&&status!=="fail")return;
    const inv=Number(params.get("inv"));
    setPaymentReturn(status);
    // Успешная оплата открывает раздел подписки: там видно новый срок и платёж.
    if(status==="success"){
      pick("billing");
      // Цель «Оплата прошла» — только после подтверждения сервером, а не по адресу возврата.
      if(Number.isSafeInteger(inv)&&inv>0)void trackPaidInvoice(inv);
    }
    params.delete("payment");params.delete("inv");
    const query=params.toString();
    window.history.replaceState({},"",window.location.pathname+(query?"?"+query:""));
  },[]);

  const reload=useCallback(async()=>{
    try{setProjects((await listProjects()).projects)}
    catch{if(import.meta.env.DEV)setProjects(demoProjects)}
  },[]);
  useEffect(()=>{void reload()},[reload]);

  // Тарифные подсказки у шаблонов должны совпадать с тем, что сервер реально разрешает.
  // Если запрос не удался, карточки не блокируем: ограничение проверит агент и сам сервер.
  useEffect(()=>{
    let active=true;
    void getEntitlements()
      .then(data=>{if(active)setAccount(data)})
      .catch(()=>{})
    return ()=>{active=false}
  },[]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: page is a trigger: a new page starts at the top
  useEffect(()=>{window.scrollTo({top:0})},[page]);

  function open(project:Project){
    localStorage.setItem("webnestdev.projectId",project.id);
    localStorage.setItem("webnestdev.projectName",project.name);
    // Возврат в проект открывает тот чат, в котором человек был, а не создаёт новый.
    // Если проект ещё ни разу не открывался в этом браузере, идентификатор не подставляется —
    // рабочая область выберет последний чат с перепиской сама (useWorkspace).
    const remembered=localStorage.getItem(conversationMemoryKey(project.id));
    if(remembered)localStorage.setItem("webnestdev.conversationId",remembered);
    else localStorage.removeItem("webnestdev.conversationId");
    onOpenWorkspace(project.id);
  }

  /** Returns true when the new name was stored, so inline forms know to close. */
  async function rename(project:Project,name:string,icon?:string):Promise<boolean>{
    // Проект компании правит её владелец или администратор (accessRole === "owner").
    if(project.shared&&!(project.organizationId&&project.accessRole==="owner"))return false;
    setError("");
    try{
      const updated=await renameProject(project.id,name,icon);
      setProjects(current=>current.map(item=>item.id===updated.id?updated:item));
      // Keep the open workspace label in sync when the renamed project is the active one.
      if(localStorage.getItem(activeProjectKey)===updated.id){
        localStorage.setItem("webnestdev.projectName",updated.name);
        localStorage.setItem("webnestdev.projectIcon",updated.icon??"");
      }
      setRenaming("");
      return true;
    }catch(e){
      setError(e instanceof Error?e.message:t("home.projects.renameFailed"));
      return false;
    }
  }

  async function remove(project:Project){
    if(project.shared&&!(project.organizationId&&project.accessRole==="owner"))return;
    if(!window.confirm(t("home.projects.deleteConfirm",{name:project.name})))return;
    setDeleting(project.id);
    setError("");
    try{
      const result=await deleteProject(project.id);
      setProjects(current=>current.filter(item=>item.id!==project.id));
      if(result.mediaFailed){
        setError(t("home.projects.mediaFailed"));
      }
      if(localStorage.getItem(activeProjectKey)===project.id){
        localStorage.removeItem(activeProjectKey);
        localStorage.removeItem("webnestdev.conversationId");
        localStorage.removeItem("webnestdev.projectName");
      }
    }catch(e){
      setError(e instanceof Error?e.message:t("home.projects.deleteFailed"));
    }finally{
      setDeleting("");
    }
  }

  function transferred(project:Project,email:string){
    setProjects(current=>current.filter(item=>item.id!==project.id));
    if(localStorage.getItem(activeProjectKey)===project.id){
      localStorage.removeItem(activeProjectKey);
      localStorage.removeItem("webnestdev.conversationId");
      localStorage.removeItem("webnestdev.projectName");
      localStorage.removeItem("webnestdev.projectIcon");
    }
    setTransferring(null);
    setError("");
    setNotice(t("home.projects.transferDone",{name:project.name,email}));
  }

  /** Creates the project and opens it. Failures (for example a reached project
   *  limit) are reported instead of the button appearing to do nothing. Возвращает признак
   *  успеха: по нему отправившая идею форма убирает свой черновик. Если передан `plannerPrompt`,
   *  рабочая область сразу запустит агента в режиме планирования. */
  async function start(name:string,options:{plannerPrompt?:string;title?:string;attachments?:File[]}={}):Promise<boolean>{
    setBusy(true);
    setError("");
    try{
      const project=await startProjectWithAgent({name,...options});
      onOpenWorkspace(project.id);
      return true;
    }catch(e){
      setError(e instanceof Error?e.message:t("home.projects.createFailed"));
      return false;
    }finally{setBusy(false);}
  }

  async function submit(event:FormEvent){
    event.preventDefault();
    const value=idea.trim();
    const files=attachments.files;
    if((!value&&!files.length)||busy)return;
    // Идея уходит агенту целиком: рабочая область открывается с уже начатым планировщиком,
    // который задаёт уточняющие вопросы и показывает план, поэтому повторять идею в чате не нужно.
    // Прикреплённые файлы загружаются в проект до запуска агента. Если текста нет,
    // агент получает короткую задачу разобрать вложения. Черновик убирается только после успеха.
    const prompt=value||t("home.composer.filePrompt");
    const title=value||t("home.composer.fileTitle");
    const name=value||t("home.composer.fileName");
    if(await start(name.slice(0,80),{plannerPrompt:ideaKickoff(prompt),title:title.slice(0,60),attachments:files})){
      setIdea("");
      attachments.clear();
    }
  }

  async function exit(){
    try{await logout()}finally{window.location.assign("/")}
  }

  const openPlans=()=>setPlansOpen(true);
  const openPlanDetails=(plan:PlanId)=>{setPlansOpen(false);setPlanDetail(plan);setPage("subscription")};

  function templateAvailable(template:Template){
    if(!entitlements)return true;
    const tier=templateTier(template);
    if(tier==="team")return entitlements.containerPreview;
    if(tier==="pro")return entitlements.serverlessFunctions;
    return true;
  }

  function chooseTemplate(group:TemplateGroup,template:Template){
    if(!templateAvailable(template)){
      const tier=templateTier(template);
      setTemplateNotice(t("home.starters.lockedNotice",{name:t(template.nameKey),tier:tierLabel(tier),why:template.whyKey?t(template.whyKey):t("home.starters.lockedWhy")}));
      openPlans();
      return;
    }
    setTemplateNotice("");
    void start(t(template.nameKey),{plannerPrompt:templateKickoff(group,template),title:templateKickoffTitle(template)});
  }

  if(page==="organizations")return <OrganizationsHub onBack={()=>setPage("home")}/>;

  if(page==="subscription")return <>
    <SubscriptionPage
      onBack={()=>{setPlanDetail(null);setPage("home")}}
      selectedPlanId={planDetail}
      onSelectPlan={setPlanDetail}
    />
    <PlanPickerModal open={plansOpen} onClose={()=>setPlansOpen(false)} onChoosePlan={openPlanDetails}/>
  </>;

  const activeProjectId=localStorage.getItem(activeProjectKey);
  const activeProject=projects.find(project=>project.id===activeProjectId)??null;
  const starterItems=starterItemsFor(starterFilter);
  // Свежие проекты справа: берём шесть последних изменённых и ставим самый новый крайним справа.
  const recentProjects=[...projects]
    .sort((a,b)=>(Date.parse(b.updatedAt)||0)-(Date.parse(a.updatedAt)||0))
    .slice(0,6)
    .reverse();

  return <>
    <main className="home-screen">
      <div className="home-layout" data-tab={tab}>
        {/* Только на телефоне: там разделы переключаются вкладками, как колонка рядом с ПК. */}
        <nav className="home-tabs" aria-label={t("home.tabs.aria")}>
          <div className="home-tabs-track" ref={tabsRef}>
            {homeTabs.map(item => {
              const Icon = item.icon;
              return <button key={item.id} className={"home-tab" + (tab === item.id ? " active" : "")} onClick={() => pick(item.id)} aria-current={tab === item.id ? true : undefined}>
                <span className="home-tab-icon"><Icon size={14}/></span>
                <span className="home-tab-label">{t(item.labelKey)}</span>
              </button>;
            })}
          </div>
          {/* На телефоне колонки нет: колокольчик занимает место, где раньше был выход.
              Сам выход теперь живёт в разделе «Аккаунт». */}
          <NotificationsBell variant="tab"/>
        </nav>

        <div className={"home-main" + (activeRun ? " has-run" : "")} ref={mainRef}>
          {/* Уведомление о состоянии сервиса: полоса в потоке страницы, ничего не перекрывает. */}
          <DevNotice/>
          {/* Аккаунт — не краткая справка в узкой колонке, а тот же полный раздел
              «Настройки аккаунта», что и в рабочем кабинете: профиль, тарифы, база, безопасность. */}
          {tab === "account" && <div className="home-account-view">
            <AccountSettingsPanel projectId={activeProject?.id} projectName={activeProject?.name} onLogout={()=>void exit()} onOpenOrganizations={()=>setPage("organizations")}/>
          </div>}

          {/* Рабочая область живёт дальше на главной, поэтому запуск виден и здесь. */}
          {activeRun && <div className="home-run" role="status">
            <NestLoader size={24} label={t("home.run.label")}/>
            <div><strong>{t("home.run.text",{name:activeRun.projectName})}</strong></div>
            <button className="ghost-button home-run-open" onClick={() => onOpenWorkspace(activeRun.projectId)}>{t("home.run.open")}</button>
          </div>}

          {/* Одна панель запуска: шапка с заголовком плюс поле идеи. Шаблоны и обзоры
              живут ниже, вне панели: так панель читается как пульт, а не как страница целиком. */}
          <div className="home-launch">
          <section className="home-stage">
          <div className="home-hero">
            <div className="home-hero-copy">
              <h1 className="home-title">{t("home.hero.lead")} <em>{t("home.hero.accent")}</em></h1>
            </div>
          </div>
          </section>

          {/* Тело панели — одна плита под шапкой: шаблоны, рукав и поле идеи. Карточки
              стоят внутри неё, поэтому панель читается как пульт, а не как рамка
              вокруг пустоты; рукав тянется на их высоту. */}
          <div className="home-deck" ref={deckRef}>
          <section className="home-starters" aria-labelledby="home-starters-title">
            <div className="starter-dock">
            <div className="starter-dock-head">
              <h2 id="home-starters-title">{t("home.starters.title")}</h2>
            </div>
            <div className="starter-filters" role="group" aria-label={t("home.starters.filtersAria")}>
              {starterFilters.map(filter=><button
                key={filter.id}
                type="button"
                className={"starter-filter"+(starterFilter===filter.id?" is-active":"")}
                aria-pressed={starterFilter===filter.id}
                onClick={()=>{setStarterFilter(filter.id);setTemplateNotice("")}}
              >{t(filter.labelKey)}</button>)}
            </div>
            </div>
            {templateNotice&&<div className="starter-notice" role="status"><Lock size={13}/><span>{templateNotice}</span><button type="button" onClick={()=>setTemplateNotice("")} aria-label={t("home.starters.closeNotice")}>×</button></div>}
            <div className="starter-shelf">
            <div
              className="starter-gallery"
              role="region"
              aria-label={t("home.starters.region")}
              ref={galleryRef}
              tabIndex={0}
              onKeyDown={event=>{
                if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;
                event.preventDefault();
                scrollGallery(event.key==="ArrowRight"?1:-1);
              }}
            >
              {starterItems.map(({group,template})=>{
                const tier=templateTier(template);
                const available=templateAvailable(template);
                return <button
                  key={group.id+"-"+template.id}
                  type="button"
                  className={"starter-card"+(available?"":" is-locked")}
                  onClick={()=>chooseTemplate(group,template)}
                >
                  <span className="starter-shot"><TemplatePreview kind={template.preview}/></span>
                  <span className="starter-card-foot">
                    <strong className="starter-card-name">{t(template.nameKey)}</strong>
                    <span className={"starter-tier tier-"+tier}>{tier==="team"?<Lock size={9}/>:tier==="pro"?<Sparkles size={9}/>:<Code2 size={9}/>}{tierLabel(tier)}</span>
                  </span>
                  <span className="starter-card-note">{available?t(template.noteKey):(template.whyKey?t(template.whyKey):t("home.starters.lockedTitle"))}</span>
                </button>;
              })}
            </div>
            <button type="button" className="gallery-arrow is-prev" onClick={()=>scrollGallery(-1)} disabled={!galleryEdges.prev} aria-label={t("home.starters.scrollLeft")} title={t("home.starters.scrollLeftTitle")}><ChevronLeft size={16}/></button>
            <button type="button" className="gallery-arrow is-next" onClick={()=>scrollGallery(1)} disabled={!galleryEdges.next} aria-label={t("home.starters.scrollRight")} title={t("home.starters.scrollRightTitle")}><ChevronRight size={16}/></button>
            </div>
          </section>

          {/* Тонкий рукав у правого края экрана — декоративная стенка плиты. */}
          <div className="home-bridge" aria-hidden="true"/>

          <div className="home-composer-wrap">
            {/* has-text включает золотую рамку, как только в поле появилась идея или файл. */}
            <form
              className={"home-composer"+((idea.trim()||attachments.items.length)?" has-text":"")+(attachments.dragActive?" is-dropping":"")}
              onSubmit={submit}
              {...attachments.dropProps}>
              <div className="home-composer-field">
                <label className="home-composer-label" htmlFor="home-idea">{t("home.composer.label")}</label>
                <textarea id="home-idea" value={idea} onChange={e=>setIdea(e.target.value)} onPaste={attachments.onPaste} rows={2} disabled={busy}/>
                <HomeAttachmentList items={attachments.items} onRemove={attachments.remove} disabled={busy}/>
                {attachments.error&&<p className="home-composer-error" role="alert">{attachments.error}</p>}
              </div>
              <div className="home-composer-side">
                <input ref={attachments.inputRef} className="home-file-input" type="file" multiple tabIndex={-1} aria-hidden="true" onChange={attachments.onInputChange}/>
                <button type="button" className={"home-attach"+(attachments.items.length?" has-files":"")} disabled={busy} onClick={attachments.open} aria-label={t("home.composer.attach")} title={t("home.composer.attach")}>
                  <Paperclip size={17}/>
                </button>
                <button className="send-button home-submit" disabled={busy||(!idea.trim()&&!attachments.items.length)} aria-label={busy?t("home.composer.busyAria"):t("home.composer.createAria")} title={busy?t("home.composer.busy"):t("home.composer.createTitle")}>
                  <span>{busy?t("home.composer.busy"):t("home.composer.create")}</span><ArrowUpRight size={16}/>
                </button>
              </div>
              {attachments.dragActive&&<div className="home-drop-veil" aria-hidden="true"><Paperclip size={17}/><span>{t("home.composer.drop")}</span></div>}
            </form>
            <div className="home-composer-links">
              <HomeAppDownload/>
              <a className="home-blog-link" href="/blog">{t("home.blogLink")} <ArrowUpRight size={12} aria-hidden="true"/></a>
            </div>
          </div>
          </div>
          </div>

          {paymentReturn&&<div className={"home-payment "+paymentReturn} role="status">
            <div>
              <strong>{paymentReturn==="success"?t("home.payment.success"):t("home.payment.fail")}</strong>
              <span>{paymentReturn==="success"
                ?t("home.payment.successNote")
                :t("home.payment.failNote")}</span>
            </div>
            <div className="home-payment-actions">
              <button className="ghost-button" onClick={()=>setPaymentReturn(null)}>{t("home.payment.close")}</button>
              {paymentReturn==="success"&&<button className="send-button" onClick={()=>window.location.reload()}>{t("home.payment.refresh")}</button>}
            </div>
          </div>}

          {error&&<div className="home-error">{error}</div>}
          {notice&&<div className="home-payment success" role="status">
            <div><strong>{notice}</strong></div>
            <div className="home-payment-actions"><button className="ghost-button" onClick={()=>setNotice("")}>{t("home.payment.close")}</button></div>
          </div>}

          {projects.length>0&&<section className="home-section">
            <div className="home-section-head"><h2>{t("home.projects.title")}</h2></div>
            <div className="recent-grid">{recentProjects.map(project=>{
              return <div key={project.id} className="recent-card">
                {renaming===project.id&&(!project.shared||(project.organizationId&&project.accessRole==="owner"))
                  ? <ProjectRenameForm initial={project.name} initialIcon={project.icon} onSubmit={(name,icon)=>void rename(project,name,icon)} onCancel={()=>setRenaming("")}/>
                  : <button className="recent-open" onClick={()=>open(project)} title={t("home.projects.open",{name:project.name})}>
                      <span className="recent-thumb" aria-hidden="true"><ProjectIcon icon={project.icon} size={15}/></span>
                      <span className="recent-copy">
                        <strong>{project.name}</strong>
                        {project.organizationId&&<span className="collaboration-home-badge">{t("org.projects.companyBadge",{name:project.organizationName??""})}</span>}
                        {project.shared&&!project.organizationId&&<span className="collaboration-home-badge">{t("collaboration.home.shared",{role:t(project.accessRole==="viewer"?"collaboration.role.viewer":"collaboration.role.editor")})}</span>}
                        <span className="recent-date" title={t("home.rail.project.updated")+": "+formatDate(project.updatedAt,{day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit"})}>{formatDate(project.updatedAt,{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})}</span>
                      </span>
                      <ArrowUpRight size={13} className="recent-go" aria-hidden="true"/>
                    </button>}
                {(!project.shared||(project.organizationId&&project.accessRole==="owner"))&&!(renaming===project.id)&&<div className="recent-tools">
                  <button onClick={()=>setRenaming(project.id)} title={t("home.projects.rename")} aria-label={t("home.projects.renameNamed",{name:project.name})}><Pencil size={12}/></button>
                  {!project.organizationId&&<button onClick={()=>setTransferring(project)} title={t("home.projects.transfer")} aria-label={t("home.projects.transferNamed",{name:project.name})}><ArrowRightLeft size={12}/></button>}
                  <button className="danger" onClick={()=>void remove(project)} disabled={deleting===project.id} title={t("home.projects.delete")} aria-label={t("home.projects.deleteNamed",{name:project.name})}><Trash2 size={12}/></button>
                </div>}
              </div>;
            })}</div>
          </section>}

          {/* Подвал — единственное место на главной, где документы видны без открытия меню.
              Ссылки открываются в новой вкладке: черновик идеи и очередь запуска не теряются. */}
          <footer className="home-footer">
            <div className="home-footer-groups">
              <FooterGroup id="home-footer-platform" title={t("home.footer.platform")}>
                <a href="/pricing">{t("home.footer.pricing")}</a>
                <a href="/blog">{t("home.footer.blog")}</a>
                <a href={legalPath("payments")} target="_blank" rel="noopener noreferrer">{legalDoc("payments").short}</a>
                <a href="/status" target="_blank" rel="noopener noreferrer">{t("home.footer.status")}</a>
              </FooterGroup>
              <FooterGroup id="home-footer-documents" title={t("home.footer.documents")}>
                {(["offer", "terms", "ai", "publishing", "privacy", "subprocessors", "cookies"] as const).map(id => (
                  <a key={id} href={legalPath(id)} target="_blank" rel="noopener noreferrer">{legalDoc(id).short}</a>
                ))}
              </FooterGroup>
              <FooterGroup id="home-footer-support" title={t("home.footer.support")}>
                {(["abuse", "vulnerability", "security"] as const).map(id => (
                  <a key={id} href={legalPath(id)} target="_blank" rel="noopener noreferrer">{legalDoc(id).short}</a>
                ))}
              </FooterGroup>
              <FooterGroup id="home-footer-contacts" title={t("home.footer.contacts")}>
                <a className="home-footer-contact" href={"mailto:" + SELLER.email}>{SELLER.email}</a>
                <a href={legalPath("contacts")} target="_blank" rel="noopener noreferrer">{legalDoc("contacts").short}</a>
              </FooterGroup>
            </div>
            <div className="home-footer-meta">
              <span>© {new Date().getFullYear()} NestDev</span>
              <span className="home-footer-note">{t("home.footer.note")}</span>
            </div>
          </footer>
        </div>

        <HomeRail
          projects={projects}
          activeProjectId={activeProjectId}
          section={section}
          sectionInMain={section === "account"}
          onSection={toggleSection}
          onOpen={open}
          onRename={rename}
          onTransfer={project=>setTransferring(project)}
          onDelete={project=>void remove(project)}
          onOpenPlans={openPlans}
          onOpenSubscriptions={()=>{setPlanDetail(null);setPage("subscription")}}
        />
      </div>
    </main>
    <PlanPickerModal open={plansOpen} onClose={()=>setPlansOpen(false)} onChoosePlan={openPlanDetails}/>
    {transferring&&<TransferProjectDialog project={transferring} onClose={()=>setTransferring(null)} onTransferred={transferred}/>}
  </>;
}
