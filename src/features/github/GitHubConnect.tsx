import { useCallback,useEffect,useMemo,useRef,useState } from "react";
import { KeyRound, UploadCloud } from "lucide-react";
import { openImportedProject } from "../../lib/project-api";
import { queuePlannerStart } from "../../lib/agent-start";
import { importedRepositoryKickoff } from "../../lib/repo-kickoff";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ConnectorCard,type ConnectorStatus } from "../integrations/ConnectorCard";

type Repository = { id:number; name:string; full_name:string; private:boolean; default_branch:string; owner:{login:string} };
type GitHubStatus = { connected?:boolean; githubLogin?:string|null; configured?:boolean; callbackUrl?:string; error?:string };

/** The surface that started the flow, so a full-page return reopens the same place. */
export type ConnectorSurface = "home" | "workspace";

const notices: Record<string,MessageKey> = {
  connected: "connect.notice.connected",
  denied: "connect.notice.denied",
  not_configured: "connect.github.notice.notConfigured",
  state_expired: "connect.notice.stateExpired",
  token_error: "connect.notice.tokenError",
  profile_error: "connect.notice.profileError",
  error: "connect.notice.error",
};

const returnFlag = "webnestdev.githubReturn";
const noticeFlag = "webnestdev.githubNotice";
/**
 * Name of the authorization window. It survives the round trip to GitHub, which
 * is how AuthGate recognises its own window and only reports the result back.
 */
const connectorWindowName = "webnestdev-github";

export function GitHubConnect({surface="home",onImported=openImportedProject}:{surface?:ConnectorSurface;onImported?:(projectId:string,conversationId:string)=>void}){
  const { t } = useI18n();
  const [status,setStatus]=useState<ConnectorStatus>("loading");
  const [login,setLogin]=useState<string|null>(null);
  const [repositories,setRepositories]=useState<Repository[]>([]);
  const [repoQuery,setRepoQuery]=useState("");
  const [selected,setSelected]=useState<Repository|null>(null);
  const [reposOpen,setReposOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [loadingRepos,setLoadingRepos]=useState(false);
  const [importing,setImporting]=useState(false);
  const [notice,setNotice]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [callbackUrl,setCallbackUrl]=useState<string|null>(null);
  const [copied,setCopied]=useState(false);
  // Личный токен — второй способ подключения рядом с OAuth: он не требует заводить приложение
  // GitHub на сервере, поэтому поле стоит в карточке сразу, без кнопки «Ввести токен».
  const [token,setToken]=useState("");
  const [savingToken,setSavingToken]=useState(false);
  const [oauthHintOpen,setOauthHintOpen]=useState(false);
  const watchRef=useRef<number|null>(null);

  const stopWatching=useCallback(()=>{
    if(watchRef.current!==null){window.clearInterval(watchRef.current);watchRef.current=null;}
    setBusy(false);
  },[]);

  const loadStatus=useCallback(async(quiet=false):Promise<ConnectorStatus>=>{
    try{
      const data=await fetch("/api/github/status?origin="+encodeURIComponent(window.location.origin)).then(response=>response.json()) as GitHubStatus;
      if(data.error)throw new Error(data.error);
      // A linked account wins over missing OAuth credentials, so the card never
      // hides a working connection behind a server warning.
      const next:ConnectorStatus=data.connected?"connected":data.configured===false?"unavailable":"disconnected";
      setStatus(next);
      setLogin(data.githubLogin??null);
      setCallbackUrl(data.callbackUrl??null);
      return next;
    }catch(e){
      if(!quiet)setError(e instanceof Error?e.message:t("connect.error.status",{provider:"GitHub"}));
      return "disconnected";
    }
  },[t]);

  const loadRepositories=useCallback(async()=>{
    setLoadingRepos(true);setError(null);
    try{
      const data=await fetch("/api/github/repositories").then(response=>response.json()) as { repositories?:Repository[]; error?:string };
      if(data.error)throw new Error(data.error);
      setRepositories(data.repositories??[]);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.repositories"))}
    finally{setLoadingRepos(false)}
  },[t]);

  /**
   * The server derives the callback from the origin the app is open at, so the
   * card shows the exact value for the GitHub form instead of making the user
   * assemble it from the hostname.
   */
  async function copyCallback(){
    const value=callbackUrl??window.location.origin+"/api/github/callback";
    try{await navigator.clipboard.writeText(value);setCopied(true);window.setTimeout(()=>setCopied(false),1600)}
    catch{setError(t("connect.error.copy",{value}))}
  }

  useEffect(()=>{
    // A full-page OAuth return stores its result in localStorage. It is read in an
    // effect because a state initializer runs twice under StrictMode and would drop it.
    const pending=localStorage.getItem(noticeFlag);
    if(pending){localStorage.removeItem(noticeFlag);setNotice(pending);}
    void loadStatus();
    return stopWatching;
  },[loadStatus,stopWatching]);

  useEffect(()=>{
    if(!reposOpen||status!=="connected")return;
    void loadRepositories();
  },[reposOpen,status,loadRepositories]);

  // The authorization window reports the result before it closes, so denied or
  // expired attempts are explained instead of leaving the card unchanged.
  useEffect(()=>{
    function onMessage(event:MessageEvent){
      if(event.origin!==window.location.origin)return;
      const data=event.data as {type?:string;status?:string}|null;
      if(!data||data.type!=="webnestdev.github")return;
      stopWatching();
      setNotice(data.status??"connected");
      void loadStatus(true);
    }
    window.addEventListener("message",onMessage);
    return ()=>window.removeEventListener("message",onMessage);
  },[loadStatus,stopWatching]);

  /**
   * GitHub authorization opens in its own window. The connector watches its own
   * status endpoint until the account appears and then closes that window, so the
   * app itself never navigates away. A blocked popup falls back to a redirect.
   */
  function connect(){
    setError(null);setNotice(null);
    if(status==="unavailable"){setNotice("not_configured");return;}
    const url="/api/github/connect?origin="+encodeURIComponent(window.location.origin);
    const popup=window.open(url,connectorWindowName,"width=620,height=760,left=140,top=90");
    if(!popup||popup.closed){
      localStorage.setItem(returnFlag,surface);
      window.location.href=url;
      return;
    }
    stopWatching();
    setBusy(true);
    watchRef.current=window.setInterval(()=>{
      if(popup.closed){stopWatching();void loadStatus(true);return;}
      void loadStatus(true).then(next=>{
        if(next!=="connected")return;
        stopWatching();
        setNotice("connected");
        try{popup.close()}catch{}
      });
    },1500);
  }

  async function disconnect(){
    stopWatching();
    setBusy(true);setError(null);
    try{
      const response=await fetch("/api/github/disconnect",{method:"POST"});
      if(!response.ok){
        const data=await response.json().catch(()=>({})) as {error?:string};
        throw new Error(data.error??t("connect.error.confirmDisconnect",{provider:"GitHub"}));
      }
      setLogin(null);setRepositories([]);setSelected(null);setReposOpen(false);setNotice(null);
      // Re-read the status so a server without OAuth credentials reports that
      // instead of offering a connect button that cannot work.
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.disconnect",{provider:"GitHub"}))}
    finally{setBusy(false)}
  }

  /**
   * Сохранение личного токена. Сервер сам проверяет его у GitHub, поэтому ошибка здесь — это уже
   * понятная причина (не принят, истёк, лишние символы), а не «пустой список репозиториев».
   */
  async function saveToken(){
    const value=token.trim();
    if(!value)return;
    setSavingToken(true);setError(null);setNotice(null);
    try{
      const response=await fetch("/api/github/token",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:value})});
      const data=await response.json() as GitHubStatus;
      if(!response.ok)throw new Error(data.error??t("connect.error.tokenRejected",{provider:"GitHub"}));
      setToken("");setNotice("connected");
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.saveToken"))}
    finally{setSavingToken(false)}
  }

  /** Шаг 1: клонировать репозиторий. Вопросы задаются только после успешного клона. */
  async function importRepository(){
    if(!selected||importing)return;
    setImporting(true);setError(null);setNotice(null);
    try{
      const response=await fetch("/api/github/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({owner:selected.owner.login,repo:selected.name})});
      const data=await response.json() as { error?:string; project?:{id:string}; conversation?:{id:string} };
      if(!response.ok||!data.project||!data.conversation)throw new Error(data.error??t("connect.error.import"));
      // Планировщик и первый запрос ставятся до открытия рабочей области: иначе GitHub-импорт
      // открывал пустой чат, в отличие от GitVerse/SourceCraft, и агент ничего не спрашивал.
      queuePlannerStart(data.conversation.id, {
        prompt: importedRepositoryKickoff({
          provider: "GitHub",
          fullName: selected.full_name,
          defaultBranch: selected.default_branch,
        }),
        title: t("connect.import.title",{name:selected.full_name}),
      });
      // Сразу в рабочую область с уже склонированным репозиторием: человек не должен искать
      // проект в списке после того, как импорт завершился.
      onImported(data.project.id,data.conversation.id);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.importGeneric"))}
    finally{setImporting(false)}
  }

  const filteredRepositories=useMemo(()=>{
    const query=repoQuery.trim().toLocaleLowerCase();
    if(!query)return repositories;
    return repositories.filter(repository=>repository.full_name.toLocaleLowerCase().includes(query));
  },[repositories,repoQuery]);

  const appOrigin=window.location.origin;

  return <>
    <ConnectorCard
    name="GitHub"
    logo="github"
    status={status}
    account={login}
    busy={busy}
    busyLabel={t("connect.busy",{provider:"GitHub"})}
    onConnect={connect}
    onDisconnect={()=>void disconnect()}
    onRefresh={()=>void loadStatus()}
    note={<>
      {notice&&<div className={"connector-notice"+(notice==="connected"?" ok":"")}>{t(notices[notice]??notices.error,{provider:"GitHub"})}</div>}
      {error&&<div className="connector-notice">{error}</div>}
      {/* The setup steps are only useful while the server has no OAuth credentials, so
          they stay behind a button: личный токен работает без них и подключён быстрее. */}
      {status==="unavailable"&&oauthHintOpen&&<div className="connector-hint">
        <strong>{t("connect.github.oauth.title")}</strong>
        <p>{t("connect.github.oauth.p1")}<code>github.com/settings/applications/new</code>{t("connect.github.oauth.p1End")}</p>
        <p>{t("connect.github.oauth.p2a")}<em>Application name</em>{t("connect.github.oauth.p2b")}<code>WebNestDev</code>{t("connect.github.oauth.p2c")}<em>Homepage URL</em>{t("connect.github.oauth.p2d")}<code>{appOrigin}</code>{t("connect.github.oauth.p2e")}</p>
        <p>{t("connect.github.oauth.p3a")}<em>Redirect URIs</em>{t("connect.github.oauth.p3b")}<code>/api/github/callback</code>{t("connect.github.oauth.p3c")}</p>
        <div className="connector-copy"><code>{callbackUrl??appOrigin+"/api/github/callback"}</code><button className="ghost-button connector-toggle" onClick={()=>void copyCallback()}>{copied?t("connect.copied"):t("connect.copy")}</button></div>
        <p>{t("connect.github.oauth.p3e1")}<code>http://localhost:5173/api/github/callback</code>{t("connect.github.oauth.p3e2")}<code>GITHUB_CALLBACK_URL</code>{t("connect.github.oauth.p3e3")}<em>Allow wildcard matching</em>{t("connect.github.oauth.p3e4")}<em>Enable Device Flow</em>{t("connect.github.oauth.p3e5")}<em>Expire user access tokens</em>{t("connect.github.oauth.p3e6")}</p>
        <p>{t("connect.github.oauth.p4a")}<em>Client ID</em>{t("connect.github.oauth.p4b")}<em>Client secret</em>{t("connect.github.oauth.p4c")}</p>
        <p>{t("connect.github.oauth.p5a")}<code>GITHUB_CLIENT_ID</code>{t("connect.github.oauth.p5b")}<code>GITHUB_CLIENT_SECRET</code>{t("connect.github.oauth.p5c")}</p>
        <p className="connector-warning">{t("connect.github.oauth.warning")}</p>
      </div>}
    </>}
  >
    {status!=="connected"&&<div className="connector-body">
      <div className="connector-key">
        <label>
          <span><KeyRound size={12}/> {t("connect.token.label",{provider:"GitHub"})}</span>
          <input type="password" autoComplete="new-password" value={token} onChange={event=>setToken(event.target.value)} placeholder={t("connect.github.tokenPlaceholder")}/>
        </label>
        <div className="connector-actions-row">
          <button className="connector-action connector-connect" onClick={()=>void saveToken()} disabled={!token.trim()||savingToken}>{savingToken?t("connect.token.checking"):t("connect.token.save")}</button>
          <a className="connector-link" href="https://github.com/settings/tokens/new?scopes=repo,read:user&description=WebNestDev" target="_blank" rel="noreferrer">{t("connect.github.tokenLink")}</a>
          {status==="unavailable"&&<button className="ghost-button" onClick={()=>setOauthHintOpen(open=>!open)}>{oauthHintOpen?t("connect.oauth.hideHint"):t("connect.oauth.setup")}</button>}
        </div>
        <p className="connector-fineprint">{t("connect.token.rights")}<code>repo</code>{t("connect.github.rightsRepo")}{t("connect.token.and")}<code>read:user</code>{t("connect.github.rightsProfile")}. {t("connect.token.encrypted")}</p>
      </div>
    </div>}

    {status==="connected"&&<div className="connector-body">
      <button className="ghost-button connector-toggle" onClick={()=>setReposOpen(open=>!open)}>{reposOpen?t("connect.repos.hide"):t("connect.repos.import")}</button>
      {reposOpen&&<>
        <div className="github-repository-search">
          <input value={repoQuery} onChange={event=>setRepoQuery(event.target.value)} placeholder={t("connect.repos.search")} aria-label={t("connect.repos.searchAria",{provider:"GitHub"})} autoFocus/>
          {repoQuery&&<button className="ghost-button" onClick={()=>setRepoQuery("")}>{t("connect.repos.reset")}</button>}
        </div>
        <div className="github-repositories">
          {filteredRepositories.length
            ? filteredRepositories.map(repository=><button key={repository.id} className={"github-repository"+(selected?.id===repository.id?" selected":"")} onClick={()=>setSelected(repository)}>
                <span><strong>{repository.full_name}</strong><small>{repository.private?t("connect.repos.private"):t("connect.repos.public")} · {repository.default_branch}</small></span>
              </button>)
            : <span className="github-login">{loadingRepos?t("connect.repos.loading"):repositories.length?t("connect.repos.noMatch"):t("connect.repos.none")}</span>}
        </div>
        <div className="connector-repo-actions">
          <button className="ghost-button" onClick={()=>void loadRepositories()} disabled={loadingRepos}>{t("connect.repos.refresh")}</button>
          <button className="connector-action connector-connect" onClick={()=>void importRepository()} disabled={!selected||importing}><UploadCloud size={13}/> {importing?t("connect.repos.cloning"):t("connect.repos.importAction")}</button>
        </div>
        {importing&&<p className="connector-fineprint">{t("connect.repos.cloningNote",{name:selected?.full_name??""})}</p>}
      </>}
    </div>}
  </ConnectorCard>
  </>;
}
