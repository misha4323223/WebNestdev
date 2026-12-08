import { useEffect, useState } from "react";
import { Brain, Eye, EyeOff } from "lucide-react";
import { apiJson } from "../../lib/api";
import { Select } from "../../components/Select";
import type { ReasoningSupport } from "../../lib/types";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

type ProviderConfig={provider:string;baseUrl:string;token:string;model:string};
type ModelItem={id:string;name?:string};
/**
 * Что браузер помнит о провайдере проекта. Ключ тоже: он остаётся зашифрованным на сервере, а
 * здесь лежит копия того, что ввёл пользователь, — иначе после перезагрузки поле выглядело бы
 * пустым, хотя ключ сохранён.
 */
type StoredProviderConfig={provider:string;baseUrl:string;model:string;token?:string};
type PlatformDefault={available:boolean;providerName:string;model:string;freeModel?:boolean};
type TestResult={ok:boolean;source?:string;provider?:string;model?:string;freeModel?:boolean;latencyMs?:number;tools?:boolean;text?:string;error?:string;usage?:{promptTokens:number;completionTokens:number}|null;reasoning?:ReasoningSupport|null};

const providerStorageKey=(projectId:string)=>`webnestdev.provider.config.${projectId}`;
const modelsStorageKey=(projectId:string)=>`webnestdev.provider.models.${projectId}`;

export function SettingsPanel({projectId,projectName,onClose}:{projectId:string;projectName:string;onClose:()=>void}){
  const { t } = useI18n();
  const [config,setConfig]=useState<ProviderConfig>({provider:"",baseUrl:"",token:"",model:""});
  const [models,setModels]=useState<ModelItem[]>([]);
  const [loading,setLoading]=useState(true);
  const [loadingModels,setLoadingModels]=useState(false);
  const [saving,setSaving]=useState(false);
  const [testing,setTesting]=useState(false);
  const [status,setStatus]=useState("");
  const [error,setError]=useState("");
  const [hasToken,setHasToken]=useState(false);
  const [configured,setConfigured]=useState(false);
  const [removing,setRemoving]=useState(false);
  const [platformDefault,setPlatformDefault]=useState<PlatformDefault|null>(null);
  // Поддержка глубины размышления: сервер знает её по фактическим ответам шлюза, поэтому панель
  // не угадывает по названию модели, а показывает наблюдение.
  const [reasoning,setReasoning]=useState<ReasoningSupport|null>(null);
  // Ключ показывается по «глазику»: по умолчанию он скрыт звёздочками.
  const [showToken,setShowToken]=useState(false);

  useEffect(()=>{void (async()=>{
    let cachedConfig:StoredProviderConfig|undefined;
    try{
      const cached=localStorage.getItem(providerStorageKey(projectId));
      if(cached)cachedConfig=JSON.parse(cached) as StoredProviderConfig;
      const cachedModels=localStorage.getItem(modelsStorageKey(projectId));
      if(cachedModels)setModels(JSON.parse(cachedModels) as ModelItem[]);
    }catch{}

    if(cachedConfig){
      setConfig(current=>({
        ...current,
        provider:cachedConfig?.provider??current.provider,
        baseUrl:cachedConfig?.baseUrl??current.baseUrl,
        model:cachedConfig?.model??current.model,
        token:cachedConfig?.token??current.token,
      }));
    }

    try{
      const data=await apiJson<{configured:boolean;provider:string;baseUrl:string;model:string;hasToken:boolean;platformDefault?:PlatformDefault;reasoning?:ReasoningSupport|null}>(`/api/projects/${encodeURIComponent(projectId)}/provider`);
      const next={provider:data.provider,baseUrl:data.baseUrl,model:data.model};
      // Ключ полем не перетирается: на сервере он есть (`hasToken`), а в поле остаётся копия
      // из этого браузера, чтобы после перезагрузки ключ был виден, а не только упомянут.
      setConfig(current=>({...current,...next}));
      setHasToken(data.hasToken);
      setConfigured(data.configured);
      setPlatformDefault(data.platformDefault??null);
      setReasoning(data.reasoning??null);
      localStorage.setItem(providerStorageKey(projectId),JSON.stringify(next));
    }catch(e){
      if(!cachedConfig)setError(e instanceof Error?e.message:String(e));
    }finally{setLoading(false)}
  })()},[projectId]);

  function persistConfig(next:StoredProviderConfig){
    try{localStorage.setItem(providerStorageKey(projectId),JSON.stringify(next))}catch{}
  }

  function updateConfig(next:ProviderConfig){
    setConfig(next);
    persistConfig({provider:next.provider,baseUrl:next.baseUrl,model:next.model,token:next.token});
  }

  async function loadModels(){
    const baseUrl=config.baseUrl.trim();
    if(!baseUrl){setError(t("provider.errBaseUrl"));return;}
    setLoadingModels(true);setError("");setStatus("");
    try{
      const data=await apiJson<{models:ModelItem[]}>(`/api/providers/models`,{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({baseUrl,token:config.token.trim()||undefined})
      });
      const items=Array.isArray(data.models)?data.models:[];
      setModels(items);
      localStorage.setItem(modelsStorageKey(projectId),JSON.stringify(items));
      const model=config.model&&items.some(item=>item.id===config.model)?config.model:items[0]?.id??"";
      const next={...config,baseUrl,model};
      setConfig(next);
      persistConfig({provider:next.provider,baseUrl:next.baseUrl,model:next.model,token:next.token});
      setStatus(t("provider.loadedModels", { count: items.length }));
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setLoadingModels(false)}
  }

  async function save(){
    const baseUrl=config.baseUrl.trim();
    const model=config.model.trim();
    if(!baseUrl){setError(t("provider.errBaseUrl"));return;}
    if(!model){setError(t("provider.errModel"));return;}
    setSaving(true);setError("");setStatus("");
    try{
      const data=await apiJson<{hasToken:boolean}>(`/api/projects/${encodeURIComponent(projectId)}/provider`,{
        method:"PUT",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({
          provider:config.provider.trim()||t("provider.defaultName"),
          baseUrl,
          model,
          ...(config.token.trim()?{token:config.token.trim()}: {})
        })
      });
      const savedToken=config.token.trim();
      const next={provider:config.provider.trim()||t("provider.defaultName"),baseUrl,model};
      persistConfig({...next,token:savedToken});
      // Поле сохраняет ключ после «Сохранить»: это оно и обещает — ключ есть и после перезагрузки.
      setConfig(current=>({...current,...next,token:savedToken}));
      setHasToken(data.hasToken);
      setStatus(data.hasToken?t("provider.savedWithKey"):t("provider.saved"));
      onClose();
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setSaving(false)}
  }

  async function testConnection(){
    setTesting(true);setError("");setStatus("");
    try{
      const data=await apiJson<TestResult>("/api/providers/test",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(projectId?{projectId}:{})});
      // Проверка связи — это и есть проба глубины: ответ шлюза обновляет индикатор под моделью.
      if(data.reasoning)setReasoning(data.reasoning);
      if(data.ok&&data.tools){
        const usage=data.usage?t("provider.testUsage", { prompt: data.usage.promptTokens, completion: data.usage.completionTokens }):"";
        const target=data.freeModel?t("provider.targetFree"):t("provider.targetModel", { provider: data.provider ?? "", model: data.model ?? "" });
        setStatus(t("provider.testOk", { target, latency: data.latencyMs ?? 0, usage }));
      }else if(data.ok){
        setError(data.freeModel
          ? t("provider.testNoToolsFree")
          : t("provider.testNoTools", { provider: data.provider ?? "", model: data.model ?? "" }));
      }else{
        setError(data.error??t("provider.testFailed"));
      }
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setTesting(false)}
  }

  async function resetToPlatform(){
    if(!configured)return;
    if(!window.confirm(t("provider.confirmReset")))return;
    setRemoving(true);setError("");setStatus("");
    try{
      await apiJson(`/api/projects/${encodeURIComponent(projectId)}/provider`,{method:"DELETE"});
      localStorage.removeItem(providerStorageKey(projectId));
      setConfig({provider:"",baseUrl:"",token:"",model:""});
      setShowToken(false);
      setModels([]);
      setHasToken(false);
      setConfigured(false);
      setStatus(t("provider.resetDone")+(platformDefault?.freeModel
        ?t("provider.resetFree")
        :platformDefault?.providerName?t("provider.resetModel", { provider: platformDefault.providerName, model: platformDefault.model }):""));
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setRemoving(false)}
  }

  if(loading)return <section className="settings-panel"><div className="settings-body">{t("provider.loading")}</div></section>;

  return <section className="settings-panel">
    <div className="panel-title"><div><span className="eyebrow">{t("provider.eyebrow")}</span><strong>{t("provider.title")}</strong></div><button className="ghost-button" onClick={onClose}>{t("provider.close")}</button></div>
    <div className="settings-body">
      <label>{t("provider.project")}<span>{projectName}</span></label>
      {!configured&&platformDefault?.available&&<div className="settings-status">{platformDefault.freeModel
        ? t("provider.defaultFree")
        : t("provider.defaultPlatform", { provider: platformDefault.providerName, model: platformDefault.model })}</div>}
      <div className="settings-status">{configured
        ? t("provider.statusConfigured")
        : t("provider.statusFree")}</div>
      <div className="settings-status">{t("provider.requirements")}</div>
      <label>{t("provider.name")}<input value={config.provider} onChange={e=>updateConfig({...config,provider:e.target.value})} placeholder={t("provider.namePlaceholder")}/></label>
      <label>{t("provider.baseUrl")}<input value={config.baseUrl} onChange={e=>updateConfig({...config,baseUrl:e.target.value})} placeholder="https://api.example.com/v1" type="url" autoComplete="url"/></label>
      <label>{t("provider.apiKey")}<div className="secret-field">
        <input value={config.token} onChange={e=>updateConfig({...config,token:e.target.value})} placeholder={hasToken?t("provider.tokenSaved"):t("provider.tokenPlaceholder")} type={showToken?"text":"password"} autoComplete="new-password" spellCheck={false}/>
        <button type="button" className="secret-toggle" onClick={()=>setShowToken(value=>!value)} title={showToken?t("provider.hideKey"):t("provider.showKey")} aria-label={showToken?t("provider.hideKeyAria"):t("provider.showKeyAria")} aria-pressed={showToken}>{showToken?<EyeOff size={14}/>:<Eye size={14}/>}</button>
      </div></label>
      <div className="model-row">
        <label>{t("provider.model")}<Select
          value={config.model}
          ariaLabel={t("provider.model")}
          placeholder={t("provider.modelPlaceholder")}
          disabled={loadingModels||models.length===0}
          options={models.map(item=>({value:item.id,label:item.name??item.id}))}
          onChange={model=>updateConfig({...config,model})}
        /></label>
        <button className="ghost-button" onClick={()=>void loadModels()} disabled={loadingModels||!config.baseUrl.trim()}>{loadingModels?t("provider.loadingShort"):t("provider.loadModels")}</button>
      </div>
      <ReasoningIndicator support={reasoning}/>
      {status&&<div className="settings-status">{status}</div>}
      {error&&<div className="settings-error">{error}</div>}
      <div className="model-row">
        <button className="ghost-button" onClick={()=>void testConnection()} disabled={testing}>{testing?t("provider.testing"):t("provider.test")}</button>
        <button className="send-button settings-save" onClick={()=>void save()} disabled={saving||loadingModels}>{saving?t("provider.saving"):t("provider.save")}</button>
        {configured&&<button className="ghost-button" onClick={()=>void resetToPlatform()} disabled={removing}>{removing?t("provider.removing"):t("provider.reset")}</button>}
      </div>
    </div>
  </section>;
}

/**
 * Индикатор поддержки глубины размышления. Статус берётся из фактических ответов шлюза, а не из
 * названия модели: поле `reasoning_effort` поддерживают не все, и молчащий переключатель хуже
 * честного «не проверено». Наблюдение живёт на сервере и запоминается по адресу и модели.
 */
const REASONING_STATUS:Record<ReasoningSupport["status"],{title:MessageKey;note:MessageKey;tone:"on"|"warn"|"off"|"idle"}>={
  confirmed:{title:"provider.reasoning.confirmed.title",note:"provider.reasoning.confirmed.note",tone:"on"},
  silent:{title:"provider.reasoning.silent.title",note:"provider.reasoning.silent.note",tone:"warn"},
  rejected:{title:"provider.reasoning.rejected.title",note:"provider.reasoning.rejected.note",tone:"off"},
  unknown:{title:"provider.reasoning.unknown.title",note:"provider.reasoning.unknown.note",tone:"idle"},
};

function ReasoningIndicator({support}:{support:ReasoningSupport|null}){
  const { t } = useI18n();
  if(!support)return null;
  const view:{title:MessageKey;note:MessageKey;tone:"on"|"warn"|"off"|"idle"}=!support.enabled
    ? {title:"provider.reasoning.disabled.title",note:"provider.reasoning.disabled.note",tone:"off"}
    : REASONING_STATUS[support.status];
  return <div className={"reasoning-status "+view.tone} role="status">
    <span className="reasoning-status-icon"><Brain size={13}/></span>
    <div>
      <strong>{t(view.title)}</strong>
      <span>{t(view.note)}</span>
    </div>
  </div>;
}
