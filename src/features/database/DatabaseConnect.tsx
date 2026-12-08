import { useCallback,useEffect,useState } from "react";
import { Database, KeyRound, Minus, Plus, ShieldCheck, TriangleAlert } from "lucide-react";
import { BrandLogo, BrandMark,type BrandId } from "../../components/BrandLogo";
import type { MessageKey } from "../../lib/i18n/messages";
import type { MessageParams } from "../../lib/i18n/types";
import { useI18n } from "../../lib/i18n/use-i18n";
import { Select } from "../../components/Select";
import type { ConnectorStatus } from "../integrations/ConnectorCard";
import type { ConnectorSurface } from "../github/GitHubConnect";

type DatabaseStatus = {
  connected?:boolean;
  provider?:string;
  scheme?:string;
  engine?:string;
  host?:string;
  port?:number;
  database?:string;
  username?:string;
  ssl?:boolean;
  maskedUrl?:string;
  updatedAt?:string;
  error?:string;
};

type ProviderId="yandex-postgresql"|"yandex-ydb"|"vk-cloud"|"selectel"|"timeweb"|"cloud-ru"|"custom";

type Provider = {
  id:ProviderId;
  name:string;
  /** Short label for the provider chips, where the full name would repeat. */
  short:string;
  engine:"PostgreSQL"|"MySQL"|"MongoDB"|"YDB";
  scheme:"postgres"|"mysql"|"mongodb"|"grpcs";
  summary:string;
  steps:string[];
  consoleUrl:string;
  consoleLabel:string;
  /** Логотип провайдера в чипе выбора; у своего сервера его нет. */
  logo?:BrandId;
};

/**
 * Russian providers first: the product recommends them, and every one of them shows a
 * normal connection string in its console, which is all this card needs.
 */
function providerList(t:(key:MessageKey,params?:MessageParams)=>string):Provider[]{
  return[
  {
    id:"yandex-postgresql",logo:"yandex-cloud",name:t("db.provider.yandexPg.name"),short:t("db.provider.yandexPg.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.yandexPg.summary"),
    steps:[
      t("db.provider.yandexPg.step1"),
      t("db.provider.yandexPg.step2"),
      t("db.provider.yandexPg.step3"),
      t("db.provider.yandexPg.step4"),
    ],
    consoleUrl:"https://console.yandex.cloud",consoleLabel:t("db.provider.yandexPg.console"),
  },
  {
    id:"yandex-ydb",logo:"yandex-cloud",name:t("db.provider.yandexYdb.name"),short:t("db.provider.yandexYdb.short"),engine:"YDB",scheme:"grpcs",
    summary:t("db.provider.yandexYdb.summary"),
    steps:[
      t("db.provider.yandexYdb.step1"),
      t("db.provider.yandexYdb.step2"),
      t("db.provider.yandexYdb.step3"),
    ],
    consoleUrl:"https://console.yandex.cloud",consoleLabel:t("db.provider.yandexYdb.console"),
  },
  {
    id:"vk-cloud",logo:"vk",name:t("db.provider.vk.name"),short:t("db.provider.vk.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.vk.summary"),
    steps:[
      t("db.provider.vk.step1"),
      t("db.provider.vk.step2"),
      t("db.provider.vk.step3"),
    ],
    consoleUrl:"https://mcs.mail.ru",consoleLabel:t("db.provider.vk.console"),
  },
  {
    id:"selectel",logo:"selectel",name:t("db.provider.selectel.name"),short:t("db.provider.selectel.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.selectel.summary"),
    steps:[
      t("db.provider.selectel.step1"),
      t("db.provider.selectel.step2"),
      t("db.provider.selectel.step3"),
    ],
    consoleUrl:"https://my.selectel.ru",consoleLabel:t("db.provider.selectel.console"),
  },
  {
    id:"timeweb",logo:"timeweb",name:t("db.provider.timeweb.name"),short:t("db.provider.timeweb.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.timeweb.summary"),
    steps:[
      t("db.provider.timeweb.step1"),
      t("db.provider.timeweb.step2"),
      t("db.provider.timeweb.step3"),
    ],
    consoleUrl:"https://timeweb.cloud/my",consoleLabel:t("db.provider.timeweb.console"),
  },
  {
    id:"cloud-ru",logo:"cloudru",name:t("db.provider.cloudru.name"),short:t("db.provider.cloudru.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.cloudru.summary"),
    steps:[
      t("db.provider.cloudru.step1"),
      t("db.provider.cloudru.step2"),
      t("db.provider.cloudru.step3"),
    ],
    consoleUrl:"https://console.cloud.ru",consoleLabel:t("db.provider.cloudru.console"),
  },
  {
    id:"custom",name:t("db.provider.custom.name"),short:t("db.provider.custom.short"),engine:"PostgreSQL",scheme:"postgres",
    summary:t("db.provider.custom.summary"),
    steps:[
      t("db.provider.custom.step1"),
      t("db.provider.custom.step2"),
      t("db.provider.custom.step3"),
    ],
    consoleUrl:"",consoleLabel:"",
  },
  ];
}

/** Движки, которые агент умеет готовить: подпись в списке — то же имя, что в подсказке провайдера. */
const DATABASE_SCHEMES=[
  { value: "postgres", label: "PostgreSQL" },
  { value: "mysql", label: "MySQL / MariaDB" },
  { value: "mongodb", label: "MongoDB" },
  { value: "redis", label: "Redis" },
  { value: "grpcs", label: "Yandex YDB" },
];

/** Знак провайдера для плитки карточки; у своего сервера логотипа нет. */
const providerBrand:Record<ProviderId,BrandId|null>={
  "yandex-postgresql":"yandex-cloud",
  "yandex-ydb":"yandex-cloud",
  "vk-cloud":"vk",
  selectel:"selectel",
  timeweb:"timeweb",
  "cloud-ru":"cloudru",
  custom:null,
};

function isProviderId(value:unknown):value is ProviderId{
  return typeof value==="string"&&value in providerBrand;
}

/**
 * Своя база проекта — необязательное подключение, как и остальные сервисы: карточка
 * принимает строку подключения любого провайдера, хранит её в шифрованном виде, а агент
 * по просьбе переносит её в секреты проекта. Проекту без своей базы эта карточка ничего
 * не навязывает.
 */
export function DatabaseConnect({surface="home"}:{surface?:ConnectorSurface}){
  const {t}=useI18n();
  const providers=providerList(t);
  const [status,setStatus]=useState<ConnectorStatus>("loading");
  const [info,setInfo]=useState<DatabaseStatus|null>(null);
  const [busy,setBusy]=useState(false);
  // В настройках рабочей области форма со строкой подключения открыта сразу: подключить базу —
  // единственная причина открыть эту карточку, и поле не должно быть спрятано за кнопкой. На
  // домашней панели карточка остаётся короткой, поле открывается кнопкой «Подключить».
  const [formOpen,setFormOpen]=useState(surface==="workspace");
  const [hintOpen,setHintOpen]=useState(false);
  const [fieldsOpen,setFieldsOpen]=useState(false);
  const [provider,setProvider]=useState<ProviderId>("yandex-postgresql");
  const [url,setUrl]=useState("");
  const [fields,setFields]=useState({scheme:"postgres",host:"",port:"",database:"",username:"",password:""});
  const [ssl,setSsl]=useState(true);
  const [notice,setNotice]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [check,setCheck]=useState<string|null>(null);

  const loadStatus=useCallback(async(quiet=false):Promise<ConnectorStatus>=>{
    try{
      const response=await fetch("/api/database/status",{credentials:"include"});
      const data=await response.json() as DatabaseStatus;
      if(!response.ok)throw new Error(data.error??t("db.errorStatus"));
      setInfo(data);
      const next:ConnectorStatus=data.connected?"connected":"disconnected";
      setStatus(next);
      return next;
    }catch(e){
      if(!quiet)setError(e instanceof Error?e.message:t("db.errorStatus"));
      setStatus("disconnected");
      return "disconnected";
    }
  },[t]);

  useEffect(()=>{void loadStatus()},[loadStatus]);

  function openForm(nextProvider?:ProviderId){
    const active=nextProvider??provider;
    setProvider(active);
    setNotice(null);setError(null);
    setFormOpen(true);
  }

  async function save(){
    const body=fieldsOpen
      ? {provider,scheme:fields.scheme,host:fields.host.trim(),port:fields.port.trim()||undefined,database:fields.database.trim(),username:fields.username.trim(),password:fields.password,ssl}
      : {provider,url:url.trim()};
    setBusy(true);setError(null);setNotice(null);setCheck(null);
    try{
      const response=await fetch("/api/database/connection",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(body)});
      const data=await response.json() as DatabaseStatus;
      if(!response.ok)throw new Error(data.error??t("db.errorSave"));
      setUrl("");setFields({scheme:"postgres",host:"",port:"",database:"",username:"",password:""});
      setFormOpen(false);
      setNotice(t("db.noticeSaved"));
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("db.errorSave"))}
    finally{setBusy(false)}
  }

  async function disconnect(){
    setBusy(true);setError(null);setNotice(null);setCheck(null);
    try{
      const response=await fetch("/api/database/disconnect",{method:"POST",credentials:"include"});
      if(!response.ok){
        const data=await response.json().catch(()=>({})) as DatabaseStatus;
        throw new Error(data.error??t("db.errorDisconnectConfirm"));
      }
      setFormOpen(false);setHintOpen(false);
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("db.errorDisconnect"))}
    finally{setBusy(false)}
  }

  /** A TCP probe: it answers "can the workspace reach this address", nothing more. */
  async function checkConnection(){
    setBusy(true);setError(null);setCheck(null);
    try{
      const response=await fetch("/api/database/check",{method:"POST",credentials:"include"});
      const data=await response.json() as {ok?:boolean;latencyMs?:number;host?:string;port?:number;error?:string};
      if(!response.ok){setError(data.error??t("db.errorCheck"));return}
      setCheck(data.ok
        ? t("db.checkOk",{host:String(data.host),port:String(data.port),latency:String(data.latencyMs)})
        : t("db.checkFail",{error:data.error??t("db.checkNoConnection")}));
    }catch(e){setError(e instanceof Error?e.message:t("db.errorCheck"))}
    finally{setBusy(false)}
  }

  const connected=status==="connected";
  const active=providers.find(item=>item.id===provider)??providers[0];
  const activeProvider=providers.find(item=>item.id===info?.provider)??null;
  // The engine name is enough when the provider's label already carries it (YDB).
  const engineLabel=info?.engine??info?.scheme??"";
  const metaLine=[engineLabel,activeProvider&&!activeProvider.short.includes(engineLabel)?activeProvider.short:null,info?.ssl?"TLS":null,info?.maskedUrl||null].filter(Boolean).join(" · ");

  // Логотип выбирается по провайдеру: подключённая база показывает его знак, а пока базы нет —
  // иконку в такой же плитке. Так карточка выглядит как остальные сервисы, без отдельной формы
  // и абзаца инструкции на виду.
  const brand=providerBrand[formOpen?provider:(isProviderId(info?.provider)?info.provider:"custom")]??null;

  return <article className={"connector key-card"+(connected?" is-connected":"")}>
    <div className="connector-head">
      <button
        type="button"
        className="connector-identity"
        onClick={()=>{setFormOpen(open=>!open);setError(null)}}
        disabled={busy}
        aria-expanded={formOpen}
        aria-label={connected?t("db.configureAria"):t("db.connectAria")}
      >
        {brand?<BrandLogo brand={brand}/>:<span className="brand-logo is-glyph"><Database size={22}/></span>}
        <span className="connector-meta">
          <strong>{t("db.title")}</strong>
          <span className={"connector-state"+(connected?" ok":"")}>
            {connected?<><span className="connector-dot"/>{metaLine}</>:t("db.disconnectedHint")}
          </span>
        </span>
        <span className={"connector-socket"+(connected?" is-on":"")+(formOpen?" is-open":"")} aria-hidden="true">
          {formOpen?<Minus size={14}/>:<Plus size={14}/>}
        </span>
      </button>
      {connected&&<button className="ghost-button connector-action" onClick={()=>void disconnect()} disabled={busy}>{t("db.disconnect")}</button>}
    </div>

    {connected&&!formOpen&&<div className="connector-actions-row">
      <button className="ghost-button" onClick={()=>void checkConnection()} disabled={busy}>{t("db.checkConnection")}</button>
      <button className="ghost-button" onClick={()=>openForm()}>{t("db.replace")}</button>
      <button className="ghost-button" onClick={()=>setHintOpen(open=>!open)}>{hintOpen?t("db.hideHint"):t("db.whereHint")}</button>
    </div>}

    {notice&&<div className="connector-notice ok">{notice}</div>}
    {error&&<div className="connector-notice">{error}</div>}
    {check&&<div className="connector-notice ok">{check}</div>}

      {hintOpen&&<div className="connector-hint">
        <strong><ShieldCheck size={13}/> {t("db.hintTitle")}</strong>
        <div className="connector-actions-row">
          {providers.map(item=><button key={item.id} className={"ghost-button connector-toggle"+(item.id===provider?" active":"")} onClick={()=>{setProvider(item.id);setFields(current=>({...current,scheme:item.scheme}));setNotice(null);setError(null)}}>{item.logo&&<BrandMark brand={item.logo} size={14}/>}{item.short}</button>)}
        </div>
        <p><em>{active.name}</em> — {active.summary}</p>
        {active.steps.map(step=><p key={step}>{step}</p>)}
        {active.consoleUrl&&<p><a className="connector-link" href={active.consoleUrl} target="_blank" rel="noreferrer">{active.consoleLabel}</a></p>}
        <p className="connector-warning"><TriangleAlert size={12}/> {t("db.hintWarning")}</p>
      </div>}

      {formOpen&&<div className="connector-key">
        <label>
          <span><Database size={12}/> {t("db.provider")}</span>
          <Select
            value={provider}
            ariaLabel={t("db.providerAria")}
            options={providers.map(item=>({
              value:item.id,
              label:item.name,
              note:item.short,
              icon:item.logo?<BrandMark brand={item.logo} size={16}/>:<Database size={15}/>,
            }))}
            onChange={next=>{
              const id=next as ProviderId;
              setProvider(id);
              const item=providers.find(entry=>entry.id===id);
              if(item)setFields(current=>({...current,scheme:item.scheme}));
              setNotice(null);setError(null);
            }}
          />
        </label>

        {!fieldsOpen&&<label>
          <span><KeyRound size={12}/> {t("db.connectionString")}</span>
          <textarea rows={3} value={url} onChange={event=>setUrl(event.target.value)} placeholder={t("db.urlPlaceholder")}/>
        </label>}

        {fieldsOpen&&<div className="connector-grid">
          <label><span>{t("db.scheme")}</span>
            <Select value={fields.scheme} ariaLabel={t("db.schemeAria")} options={DATABASE_SCHEMES} onChange={scheme=>setFields({...fields,scheme})}/>
          </label>
          <label><span>{t("db.host")}</span><input value={fields.host} onChange={event=>setFields({...fields,host:event.target.value})} placeholder="rc1a-abc.mdb.yandexcloud.net"/></label>
          <label><span>{t("db.port")}</span><input value={fields.port} onChange={event=>setFields({...fields,port:event.target.value})} placeholder="6432" inputMode="numeric"/></label>
          <label><span>{t("db.database")}</span><input value={fields.database} onChange={event=>setFields({...fields,database:event.target.value})} placeholder="store"/></label>
          <label><span>{t("db.user")}</span><input value={fields.username} onChange={event=>setFields({...fields,username:event.target.value})} placeholder="user1"/></label>
          <label><span>{t("db.password")}</span><input type="password" autoComplete="new-password" value={fields.password} onChange={event=>setFields({...fields,password:event.target.value})}/></label>
        </div>}

        <div className="connector-actions-row">
          <button className="connector-action connector-connect" onClick={()=>void save()} disabled={busy||(!fieldsOpen&&!url.trim())}>{busy?t("db.saving"):t("db.save")}</button>
          <button className="ghost-button" onClick={()=>setFieldsOpen(open=>!open)}>{fieldsOpen?t("db.pasteLine"):t("db.pasteFields")}</button>
          <label className="connector-ssl"><input type="checkbox" checked={ssl} onChange={event=>setSsl(event.target.checked)}/> TLS/SSL</label>
          <button className="ghost-button" onClick={()=>setHintOpen(open=>!open)}>{hintOpen?t("db.hideHint"):t("db.whereHint")}</button>
          <button className="ghost-button" onClick={()=>{setFormOpen(false);setError(null)}}>{connected?t("deploy.cancel"):t("db.collapse")}</button>
        </div>
        <span className="connector-meta-line">{t("db.metaLine")}</span>
      </div>}
  </article>;
}
