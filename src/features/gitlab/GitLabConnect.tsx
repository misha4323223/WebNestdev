import { useCallback,useEffect,useMemo,useRef,useState } from "react";
import { KeyRound, UploadCloud } from "lucide-react";
import { openImportedProject } from "../../lib/project-api";
import { queuePlannerStart } from "../../lib/agent-start";
import { importedRepositoryKickoff } from "../../lib/repo-kickoff";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ConnectorCard,type ConnectorStatus } from "../integrations/ConnectorCard";
import type { ConnectorSurface } from "../github/GitHubConnect";

type Repository = {
  id:number;
  name:string;
  path:string;
  path_with_namespace:string;
  web_url:string;
  default_branch:string;
  visibility?:string;
  namespace?:{full_path?:string};
};
type GitLabStatus = {
  connected?:boolean;
  gitlabLogin?:string|null;
  configured?:boolean;
  callbackUrl?:string;
  baseUrl?:string;
  error?:string;
  code?:string;
};

const notices:Record<string,MessageKey>={
  connected:"connect.notice.connected",
  denied:"connect.notice.denied",
  not_configured:"connect.gitlab.notice.notConfigured",
  state_expired:"connect.notice.stateExpired",
  token_error:"connect.notice.tokenError",
  profile_error:"connect.notice.profileError",
  error:"connect.notice.error",
};

const returnFlag="webnestdev.gitlabReturn";
const noticeFlag="webnestdev.gitlabNotice";
const connectorWindowName="webnestdev-gitlab";

export function GitLabConnect({surface="home",onImported=openImportedProject}:{surface?:ConnectorSurface;onImported?:(projectId:string,conversationId:string)=>void}){
  const { t } = useI18n();
  const [status,setStatus]=useState<ConnectorStatus>("loading");
  const [login,setLogin]=useState<string|null>(null);
  const [baseUrl,setBaseUrl]=useState("https://gitlab.com");
  const [repositories,setRepositories]=useState<Repository[]>([]);
  const [repoQuery,setRepoQuery]=useState("");
  const [selected,setSelected]=useState<Repository|null>(null);
  const [open,setOpen]=useState(false);
  const [reposOpen,setReposOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [loadingRepos,setLoadingRepos]=useState(false);
  const [importing,setImporting]=useState(false);
  const [notice,setNotice]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [callbackUrl,setCallbackUrl]=useState<string|null>(null);
  const [copied,setCopied]=useState(false);
  const [token,setToken]=useState("");
  const [tokenBaseUrl,setTokenBaseUrl]=useState("");
  const [savingToken,setSavingToken]=useState(false);
  const [oauthHintOpen,setOauthHintOpen]=useState(false);
  const watchRef=useRef<number|null>(null);

  const stopWatching=useCallback(()=>{
    if(watchRef.current!==null){window.clearInterval(watchRef.current);watchRef.current=null;}
    setBusy(false);
  },[]);

  const loadStatus=useCallback(async(quiet=false):Promise<ConnectorStatus>=>{
    try{
      const data=await fetch("/api/gitlab/status?origin="+encodeURIComponent(window.location.origin)).then(response=>response.json()) as GitLabStatus;
      if(data.error)throw new Error(data.error);
      const next:ConnectorStatus=data.connected?"connected":data.configured===false?"unavailable":"disconnected";
      setStatus(next);
      setLogin(data.gitlabLogin??null);
      setCallbackUrl(data.callbackUrl??null);
      if(data.baseUrl)setBaseUrl(data.baseUrl.replace(/\/+$/,""));
      return next;
    }catch(e){
      if(!quiet)setError(e instanceof Error?e.message:t("connect.error.status",{provider:"GitLab"}));
      return "disconnected";
    }
  },[t]);

  const loadRepositories=useCallback(async()=>{
    setLoadingRepos(true);setError(null);
    try{
      const data=await fetch("/api/gitlab/repositories").then(response=>response.json()) as { repositories?:Repository[]; error?:string };
      if(data.error)throw new Error(data.error);
      setRepositories(data.repositories??[]);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.repositories"))}
    finally{setLoadingRepos(false)}
  },[t]);

  async function copyCallback(){
    const value=callbackUrl??window.location.origin+"/api/gitlab/callback";
    try{await navigator.clipboard.writeText(value);setCopied(true);window.setTimeout(()=>setCopied(false),1600)}
    catch{setError(t("connect.error.copy",{value}))}
  }

  useEffect(()=>{
    const pending=localStorage.getItem(noticeFlag);
    if(pending){localStorage.removeItem(noticeFlag);setNotice(pending);}
    void loadStatus();
    return stopWatching;
  },[loadStatus,stopWatching]);

  useEffect(()=>{
    if(!reposOpen||status!=="connected")return;
    void loadRepositories();
  },[reposOpen,status,loadRepositories]);

  useEffect(()=>{
    function onMessage(event:MessageEvent){
      if(event.origin!==window.location.origin)return;
      const data=event.data as {type?:string;status?:string}|null;
      if(!data||data.type!=="webnestdev.gitlab")return;
      stopWatching();
      setNotice(data.status??"connected");
      if((data.status??"connected")==="connected")setOpen(true);
      void loadStatus(true);
    }
    window.addEventListener("message",onMessage);
    return ()=>window.removeEventListener("message",onMessage);
  },[loadStatus,stopWatching]);

  function connect(){
    setError(null);setNotice(null);
    if(status==="unavailable"){setNotice("not_configured");return;}
    const url="/api/gitlab/connect?origin="+encodeURIComponent(window.location.origin);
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
        setOpen(true);
        try{popup.close()}catch{}
      });
    },1500);
  }

  async function disconnect(){
    stopWatching();
    setBusy(true);setError(null);
    try{
      const response=await fetch("/api/gitlab/disconnect",{method:"POST"});
      if(!response.ok){
        const data=await response.json().catch(()=>({})) as {error?:string};
        throw new Error(data.error??t("connect.error.confirmDisconnect",{provider:"GitLab"}));
      }
      setLogin(null);setRepositories([]);setSelected(null);setReposOpen(false);setOpen(false);setNotice(null);
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.disconnect",{provider:"GitLab"}))}
    finally{setBusy(false)}
  }

  async function saveToken(){
    const value=token.trim();
    if(!value)return;
    setSavingToken(true);setError(null);setNotice(null);
    try{
      const response=await fetch("/api/gitlab/token",{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({token:value,...(tokenBaseUrl.trim()?{baseUrl:tokenBaseUrl.trim()}:{})}),
      });
      const data=await response.json() as GitLabStatus;
      if(!response.ok)throw new Error(data.error??t("connect.error.tokenRejected",{provider:"GitLab"}));
      setToken("");setNotice("connected");setOpen(true);
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.saveToken"))}
    finally{setSavingToken(false)}
  }

  /** Шаг 1: клон репозитория. Вопросы — после него, а не до загрузки. */
  async function importRepository(){
    if(!selected||importing)return;
    setImporting(true);setError(null);setNotice(null);
    try{
      const response=await fetch("/api/gitlab/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:selected.id})});
      const data=await response.json() as { error?:string; project?:{id:string}; conversation?:{id:string} };
      if(!response.ok||!data.project||!data.conversation)throw new Error(data.error??t("connect.error.import"));
      // Как и у остальных коннекторов: сначала окно планировщика с анализом проекта и вопросом,
      // затем рабочая область. Иначе GitLab-импорт открывал пустой чат.
      queuePlannerStart(data.conversation.id, {
        prompt: importedRepositoryKickoff({
          provider: "GitLab",
          fullName: selected.path_with_namespace,
          defaultBranch: selected.default_branch,
        }),
        title: t("connect.import.title",{name:selected.path_with_namespace}),
      });
      // Сразу открываем рабочую область с репозиторием — без лишнего окна и поиска проекта.
      onImported(data.project.id,data.conversation.id);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.importGeneric"))}
    finally{setImporting(false)}
  }

  const filteredRepositories=useMemo(()=>{
    const query=repoQuery.trim().toLocaleLowerCase();
    if(!query)return repositories;
    return repositories.filter(repository=>repository.path_with_namespace.toLocaleLowerCase().includes(query));
  },[repositories,repoQuery]);

  const appOrigin=window.location.origin;
  // Прямые ссылки важны на телефоне: в мобильном GitLab боковое меню профиля свёрнуто,
  // и найти «Applications» или «Personal access tokens» через навигацию почти невозможно.
  const applicationsLink=baseUrl+"/-/user_settings/applications";

  return <>
    <ConnectorCard
    name="GitLab"
    logo="gitlab"
    status={status}
    account={login}
    busy={busy}
    busyLabel={t("connect.busy",{provider:"GitLab"})}
    expanded={open}
    onToggle={()=>setOpen(value=>!value)}
    onConnect={connect}
    onDisconnect={()=>void disconnect()}
    onRefresh={()=>void loadStatus()}
    note={<>
      {notice&&<div className={"connector-notice"+(notice==="connected"?" ok":"")}>{t(notices[notice]??notices.error,{provider:"GitLab"})}</div>}
      {error&&<div className="connector-notice">{error}</div>}
      {status==="unavailable"&&oauthHintOpen&&<div className="connector-hint">
        <strong>{t("connect.gitlab.oauth.title")}</strong>
        <p>{t("connect.gitlab.oauth.p1a")}<em>Edit profile</em>{t("connect.gitlab.oauth.p1mid")}<em>Access → Applications</em>{t("connect.gitlab.oauth.p1end")}<a className="connector-link" href={applicationsLink} target="_blank" rel="noreferrer" style={{overflowWrap:"anywhere"}}>{applicationsLink}</a></p>
        <p>{t("connect.gitlab.oauth.p2a")}<em>Name</em>{t("connect.gitlab.oauth.p2b")}<code>WebNestDev</code>{t("connect.gitlab.oauth.p2c")}<em>Redirect URI</em>{t("connect.gitlab.oauth.p2d")}<code>/api/gitlab/callback</code>{t("connect.gitlab.oauth.p2e")}</p>
        <div className="connector-copy"><code>{callbackUrl??appOrigin+"/api/gitlab/callback"}</code><button className="ghost-button connector-toggle" onClick={()=>void copyCallback()}>{copied?t("connect.copied"):t("connect.copy")}</button></div>
        <p>{t("connect.gitlab.oauth.p3a")}<em>Confidential</em>{t("connect.gitlab.oauth.p3b")}<code>read_api</code>{t("connect.gitlab.oauth.p3c")}<code>read_repository</code>{t("connect.gitlab.oauth.p3d")}<code>write_repository</code>{t("connect.gitlab.oauth.p3e")}</p>
        <p>{t("connect.gitlab.oauth.p4a")}<em>Application ID</em>{t("connect.gitlab.oauth.p4b")}<em>Secret</em>{t("connect.gitlab.oauth.p4c")}</p>
        <p>{t("connect.gitlab.oauth.p5a")}<code>GITLAB_CLIENT_ID</code>{t("connect.gitlab.oauth.p5b")}<code>GITLAB_CLIENT_SECRET</code>{t("connect.gitlab.oauth.p5c")}<code>GITLAB_BASE_URL</code>{t("connect.gitlab.oauth.p5d")}<code>.env</code>{t("connect.gitlab.oauth.p5e")}</p>
        <p className="connector-warning">{t("connect.gitlab.oauth.warning")}</p>
      </div>}
    </>}
  >
    {open&&status!=="connected"&&<div className="connector-body">
      <div className="connector-actions-row">
        <button className="connector-action connector-connect" onClick={connect} disabled={busy}>{busy?t("connect.busy",{provider:"GitLab"}):t("connect.connectVia",{provider:"GitLab"})}</button>
      </div>
      <div className="connector-key">
        <label>
          <span><KeyRound size={12}/> {t("connect.token.label",{provider:"GitLab"})}</span>
          <input type="password" autoComplete="new-password" value={token} onChange={event=>setToken(event.target.value)} placeholder="glpat-…"/>
        </label>
        <label>
          <span>{t("connect.gitlab.baseUrl")}</span>
          <input value={tokenBaseUrl} onChange={event=>setTokenBaseUrl(event.target.value)} placeholder={baseUrl}/>
        </label>
        <div className="connector-actions-row">
          <button className="connector-action connector-connect" onClick={()=>void saveToken()} disabled={!token.trim()||savingToken}>{savingToken?t("connect.token.checking"):t("connect.token.save")}</button>
          {status==="unavailable"&&<button className="ghost-button" onClick={()=>setOauthHintOpen(open=>!open)}>{oauthHintOpen?t("connect.oauth.hideHint"):t("connect.oauth.setup")}</button>}
        </div>
        <p className="connector-fineprint">{t("connect.token.rights")}<code>read_api</code>{t("connect.token.comma")}<code>read_repository</code>{t("connect.token.and")}<code>write_repository</code>{t("connect.gitlab.rightsSuffix")}{t("connect.token.encrypted")}</p>
      </div>
    </div>}

    {open&&status==="connected"&&<div className="connector-body">
      <button className="ghost-button connector-toggle" onClick={()=>setReposOpen(value=>!value)}>{reposOpen?t("connect.repos.hide"):t("connect.repos.import")}</button>
      {reposOpen&&<>
        <div className="github-repository-search">
          <input value={repoQuery} onChange={event=>setRepoQuery(event.target.value)} placeholder={t("connect.repos.search")} aria-label={t("connect.repos.searchAria",{provider:"GitLab"})} autoFocus/>
          {repoQuery&&<button className="ghost-button" onClick={()=>setRepoQuery("")}>{t("connect.repos.reset")}</button>}
        </div>
        <div className="github-repositories">
          {filteredRepositories.length
            ? filteredRepositories.map(repository=><button key={repository.id} className={"github-repository"+(selected?.id===repository.id?" selected":"")} onClick={()=>setSelected(repository)}>
                <span><strong>{repository.path_with_namespace}</strong><small>{repository.visibility==="private"?t("connect.repos.private"):t("connect.repos.public")} · {repository.default_branch}</small></span>
              </button>)
            : <span className="github-login">{loadingRepos?t("connect.repos.loading"):repositories.length?t("connect.repos.noMatch"):t("connect.repos.none")}</span>}
        </div>
        <div className="connector-repo-actions">
          <button className="ghost-button" onClick={()=>void loadRepositories()} disabled={loadingRepos}>{t("connect.repos.refresh")}</button>
          <button className="connector-action connector-connect" onClick={()=>void importRepository()} disabled={!selected||importing}><UploadCloud size={13}/> {importing?t("connect.repos.cloning"):t("connect.repos.importAction")}</button>
        </div>
        {importing&&<p className="connector-fineprint">{t("connect.repos.cloningNote",{name:selected?.path_with_namespace??""})}</p>}
      </>}
    </div>}
  </ConnectorCard>
  </>;
}
