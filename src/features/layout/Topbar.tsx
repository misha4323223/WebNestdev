import { useCallback, useEffect, useState } from "react";
import { History, Monitor, PanelLeftClose, PanelLeftOpen, Rocket } from "lucide-react";
import { GitHubMark } from "../../components/GitHubMark";
import { getProjectChanges, type ProjectChanges } from "../../lib/project-api";
import { getGitHubStatus } from "../../lib/github-api";
import { NotificationsBell } from "../notifications/NotificationsBell";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Шапка рабочей области — полоса пути, как в IDE: знак ведёт на главную, дальше статус GitHub
 * и число сохранённых точек.
 *
 * Название проекта живёт в колонке слева: там же его можно переименовать. В шапке оно делило
 * место с действиями и на телефоне обрезалось, а в колонке видно, в каком проекте открыт чат.
 *
 * Выбора ветки здесь нет: он дублировал вкладку «Изменения» и занимал место в шапке. Ветка,
 * переключение и создание живут там, рядом с отправкой.
 *
 * Кнопка колонки слева — PanelLeft, а не «бургер»: панель выезжает сбоку, а не раскрывается
 * списком, и иконка должна говорить об этом же.
 */
export function Topbar({projectId,sidebarOpen,onMenu,onHome,onOpenChanges,onDeploy,previewOpen,previewRunning,onPreviewToggle,readOnly}:{projectId:string;sidebarOpen:boolean;onMenu:()=>void;onHome:()=>void;onOpenChanges:()=>void;onDeploy:()=>void;previewOpen:boolean;previewRunning:boolean;onPreviewToggle:()=>void;readOnly?:boolean}){
  const { t, tp } = useI18n();
  const [changes,setChanges]=useState<ProjectChanges|null>(null);
  const [githubConnected,setGithubConnected]=useState(false);

  // История и состояние GitHub обновляются при возврате на вкладку: запуск агента
  // и подключение репозитория заканчиваются, пока человек работает в другом окне, и шапка
  // должна показать это без перезагрузки.
  const loadRepository=useCallback(async()=>{
    if(!projectId)return;
    try{setChanges(await getProjectChanges(projectId))}catch{}
    try{setGithubConnected(Boolean((await getGitHubStatus()).connected))}catch{}
  },[projectId]);

  useEffect(()=>{void loadRepository()},[loadRepository]);
  useEffect(()=>{
    const onFocus=()=>void loadRepository();
    window.addEventListener("focus",onFocus);
    return ()=>window.removeEventListener("focus",onFocus);
  },[loadRepository]);

  const repository=changes?.repository;
  const points=changes?.checkpoints.length??0;
  // Репозиторий проекта и аккаунт GitHub — разные вещи: аккаунт может быть подключён, а
  // репозиторий у проекта ещё не создан. Неотправленные точки относятся именно к репозиторию
  // проекта, иначе шапка обещала бы отправку, которой некуда идти.
  const repoConnected=Boolean(repository?.connected);
  const pushAllowed=repository?.pushAllowed!==false;
  // На бесплатном тарифе точки не «ждут отправки»: отправка закрыта, и мигающая точка
  // в шапке обещала бы действие, которого нет.
  const unpushed=repoConnected&&pushAllowed?(changes?.checkpoints??[]).filter(item=>!item.pushed).length:0;
  const repoTitle="GitHub"+(!repoConnected
    ?(githubConnected?t("layout.topbar.githubNoRepo"):t("layout.topbar.githubNotConnected"))
    :!pushAllowed?t("layout.topbar.githubPushClosed")
    :(unpushed>0?t("layout.topbar.githubUnpushed",{count:tp("layout.topbar.points",unpushed)}):t("layout.topbar.githubRepo")));
  return <header className="topbar">
    <button className="icon-button mobile-only menu-toggle" onClick={onMenu} aria-label={sidebarOpen?t("layout.topbar.closeSidebar"):t("layout.topbar.openSidebar")} aria-expanded={sidebarOpen} aria-controls="workspace-sidebar">
      {sidebarOpen?<PanelLeftClose size={18}/>:<PanelLeftOpen size={18}/>}
    </button>
    <button className="brand brand-home" onClick={onHome} title={t("layout.topbar.home")} aria-label={t("layout.topbar.homeAria")}>
      <img className="brand-wordmark" src="/brand/nestdev-wordmark.webp" width="562" height="96" alt="" decoding="async"/>
    </button>

    <div className="topbar-trail">
      <button className="topbar-chip topbar-github-chip" onClick={onOpenChanges} title={t("layout.topbar.githubOpen",{title:repoTitle})} aria-label={t("layout.topbar.githubAria")}>
        <GitHubMark size={12}/>
        <span className="topbar-chip-text">GitHub</span>
        {unpushed>0&&<i className="topbar-chip-dot" aria-hidden="true"/>}
      </button>
      {/* Ноль не показывается: пустая история — это отсутствие новости, а не новость. */}
      {points>0&&<button className="topbar-chip" onClick={onOpenChanges} title={t("layout.topbar.historyTitle",{points:tp("layout.topbar.points",points)})} aria-label={t("layout.topbar.historyAria")}>
        <History size={12}/>
        <span className="topbar-chip-count">{points}</span>
      </button>}
    </div>

    <div className="topbar-actions">
      {/* Кнопка предпросмотра есть на любой ширине: на телефоне она открывает и закрывает шторку,
          на десктопе — скрывает и раскрывает правую колонку. */}
      <button className={"icon-button preview-toggle"+(previewOpen?" active":"")} onClick={onPreviewToggle} aria-expanded={previewOpen} aria-controls="preview-panel" aria-label={previewOpen?t("layout.topbar.hidePreview"):t("layout.topbar.showPreview")} title={previewOpen?t("layout.topbar.hidePreview"):t("layout.topbar.showPreview")}>
        <Monitor size={16}/>
        {previewRunning&&<span className="preview-toggle-dot" aria-hidden="true"/>}
      </button>
      <span className="topbar-divider" aria-hidden="true"/>
      {/* Подарок администратора или выданный тариф видны здесь: счётчик не должен теряться
          среди меню аккаунта, иначе баланс меняется молча. */}
      <NotificationsBell variant="topbar"/>
      {/* Развёртывание — главное действие в шапке: квиз открывается поверх рабочей области.
          Ключи переехали в строку вкладок, где у них есть подпись. */}
      {!readOnly&&<button className="icon-button topbar-deploy" onClick={onDeploy} title={t("layout.topbar.deployTitle")} aria-label={t("layout.topbar.deploy")}><Rocket size={15}/></button>}
    </div>
  </header>;
}
