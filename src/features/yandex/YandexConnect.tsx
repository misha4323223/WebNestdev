import { useCallback,useEffect,useState } from "react";
import { KeyRound } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ConnectorCard,type ConnectorStatus } from "../integrations/ConnectorCard";

type YandexStatus = {
  connected?:boolean;
  kind?:string|null;
  account?:string|null;
  folderId?:string|null;
  cloudId?:string|null;
  allowWrites?:boolean;
  error?:string;
};

/**
 * Куда ведёт кнопка подключения. Яндекс больше не принимает OAuth-токены Яндекс ID для Cloud
 * (с 1 июня 2026), поэтому «войти и разрешить», как в GitHub, для Cloud невозможно: доступ даёт
 * только ключ сервисного аккаунта. Значит кнопка делает полезное — открывает консоль, где этот
 * ключ создаётся, и сразу показывает форму для него.
 */
const CONSOLE_URL="https://console.yandex.cloud/";
const CONSOLE_HINT="https://yandex.cloud/ru/docs/iam/operations/iam-token/create-for-sa";

const notices: Record<string,MessageKey> = {
  connected: "connect.yandex.notice.connected",
};

/** Kind of credential the user pasted, shown next to the linked account. */
const kindLabels: Record<string,MessageKey> = {
  key: "connect.yandex.kindKey",
  iam: "connect.yandex.kindIam",
  oauth: "connect.yandex.kindOauth",
};

const noticeFlag = "webnestdev.yandexNotice";

/**
 * The Yandex Cloud card stays folded until it is needed: one button in the header, everything
 * else behind it. Pressing it only unfolds the card — the console opens from the explicit
 * «Открыть консоль» button inside, so a click never leaves the app by surprise. Пошаговых
 * подсказок в карточке нет: путь к ключу объясняет сама консоль по кнопке «Открыть консоль».
 */
export function YandexConnect({ locked = false }: { locked?: boolean }){
  const { t } = useI18n();
  const [status,setStatus]=useState<ConnectorStatus>("loading");
  const [info,setInfo]=useState<YandexStatus|null>(null);
  const [busy,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const [secret,setSecret]=useState("");
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);

  const loadStatus=useCallback(async(quiet=false):Promise<ConnectorStatus>=>{
    try{
      const data=await fetch("/api/yandex/status").then(response=>response.json()) as YandexStatus;
      if(data.error)throw new Error(data.error);
      const next:ConnectorStatus=data.connected?"connected":"disconnected";
      setStatus(next);
      setInfo(data);
      return next;
    }catch(e){
      if(!quiet)setError(e instanceof Error?e.message:t("connect.error.status",{provider:"Yandex Cloud"}));
      return "disconnected";
    }
  },[t]);

  useEffect(()=>{
    // A full-page return from the server stores its result in localStorage; it is read in an
    // effect because a state initializer runs twice under StrictMode.
    const pending=localStorage.getItem(noticeFlag);
    if(pending){localStorage.removeItem(noticeFlag);setNotice(notices[pending]?pending:"connected");}
    void loadStatus();
  },[loadStatus]);

  function openConsole(){
    window.open(CONSOLE_URL,"_blank","noopener,noreferrer");
  }

  function toggleOpen(){
    setError(null);setNotice(null);
    setOpen(value=>!value);
  }

  async function disconnect(){
    setBusy(true);setError(null);
    try{
      const response=await fetch("/api/yandex/disconnect",{method:"POST"});
      if(!response.ok){
        const data=await response.json().catch(()=>({})) as YandexStatus;
        throw new Error(data.error??t("connect.error.confirmDisconnect",{provider:"Yandex Cloud"}));
      }
      setSecret("");setNotice(null);setOpen(false);
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.disconnect",{provider:"Yandex Cloud"}))}
    finally{setBusy(false)}
  }

  async function saveSecret(){
    const value=secret.trim();
    if(!value)return;
    setSaving(true);setError(null);setNotice(null);
    try{
      const response=await fetch("/api/yandex/secret",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret:value,allowWrites:info?.allowWrites??false})});
      const data=await response.json() as YandexStatus;
      if(!response.ok)throw new Error(data.error??t("connect.error.keyRejected",{provider:"Yandex Cloud"}));
      setSecret("");setOpen(false);
      setNotice("connected");
      await loadStatus(true);
    }catch(e){setError(e instanceof Error?e.message:t("connect.error.saveKey"))}
    finally{setSaving(false)}
  }

  async function setWrites(allowWrites:boolean){
    setBusy(true);setError(null);
    try{
      const response=await fetch("/api/yandex/writes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({allowWrites})});
      const data=await response.json() as YandexStatus;
      if(!response.ok)throw new Error(data.error??t("integrations.errWrites"));
      setInfo(current=>current?{...current,allowWrites}:current);
    }catch(e){setError(e instanceof Error?e.message:t("integrations.errWrites"))}
    finally{setBusy(false)}
  }

  const connected=status==="connected";
  const account=info?.account??null;

  return <ConnectorCard
    name="Yandex Cloud"
    logo="yandex-cloud"
    status={status}
    account={account}
    busy={busy}
    busyLabel={t("connect.yandex.busy")}
    expanded={open}
    onToggle={toggleOpen}
    locked={locked}
    onDisconnect={()=>void disconnect()}
    onRefresh={()=>void loadStatus()}
    note={<>
      {notice&&<div className="connector-notice ok">{t(notices[notice]??notices.connected)}</div>}
      {error&&<div className="connector-notice">{error}</div>}
      {connected&&info?.kind&&<span className="connector-meta-line">{kindLabels[info.kind]?t(kindLabels[info.kind]):info.kind}{info.folderId?t("connect.yandex.folder",{id:info.folderId}):""}</span>}
    </>}
  >
    {open&&<div className="connector-body">
      {connected&&<label className="connector-write">
        <strong>{t("integrations.allowWrites")}</strong>
        <span className="switch"><input type="checkbox" checked={Boolean(info?.allowWrites)} disabled={busy} onChange={event=>void setWrites(event.target.checked)}/><span className="switch-track"><span className="switch-thumb"/></span></span>
      </label>}

      {connected&&<div className="connector-actions-row">
        <button className="ghost-button" onClick={()=>setOpen(value=>!value)}>{open?t("connect.yandex.hideKey"):t("connect.yandex.replaceKey")}</button>
        <button className="ghost-button" onClick={openConsole}>{t("connect.yandex.openConsole")}</button>
      </div>}

      {open&&<div className="connector-key">
        <label>
          <span><KeyRound size={12}/> {t("connect.yandex.keyLabel")}</span>
          <textarea rows={4} value={secret} onChange={event=>setSecret(event.target.value)} placeholder='{"id":"…","service_account_id":"…","private_key":"-----BEGIN PRIVATE KEY-----…"}'/>
        </label>

        <div className="connector-actions-row">
          <button className="connector-action connector-connect" onClick={()=>void saveSecret()} disabled={!secret.trim()||saving}>{saving?t("connect.yandex.checkingKey"):t("connect.yandex.saveKey")}</button>
          {!connected&&<button className="ghost-button" onClick={openConsole}>{t("connect.yandex.openConsole")}</button>}
        </div>

        <p className="connector-fineprint">{t("connect.yandex.fineprint")}<a href={CONSOLE_HINT} target="_blank" rel="noreferrer">{t("connect.yandex.docs")}</a></p>
      </div>}
    </div>}
  </ConnectorCard>;
}
