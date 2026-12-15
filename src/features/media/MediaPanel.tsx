import { useEffect,useMemo,useRef,useState } from "react";
import { AlertTriangle,Check,Copy,ExternalLink,FileText,Image as ImageIcon,Loader2,Pencil,RefreshCw,Search,Trash2,Upload } from "lucide-react";
import { Hint } from "../../components/Hint";
import { copyText } from "../../lib/clipboard";
import {
  deleteUploadedMedia,
  listProjectMedia,
  renameProjectMedia,
  uploadProjectMedia,
  type ProjectMediaObject,
} from "../../lib/media-api";
import { useI18n } from "../../lib/i18n/use-i18n";
import { t as tr } from "../../lib/i18n/translate";
import { formatDate as formatDateLocalized } from "../../lib/i18n/format";
import { getLocale } from "../../lib/i18n/locale";

const IMAGE_FILE=/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

function isImageObject(object:ProjectMediaObject){
  return IMAGE_FILE.test(object.name)||IMAGE_FILE.test(object.key);
}

function formatBytes(bytes:number){
  if(bytes<1024)return tr("media.bytes.b",{value:bytes});
  if(bytes<1024*1024)return tr("media.bytes.kb",{value:Math.round(bytes/1024)});
  if(bytes<1024*1024*1024)return tr("media.bytes.mb",{value:(bytes/1024/1024).toFixed(1)});
  return tr("media.bytes.gb",{value:(bytes/1024/1024/1024).toFixed(2)});
}

function formatDate(value:string){
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return "";
  return formatDateLocalized(date,{day:"numeric",month:"short",year:"numeric"},getLocale());
}

function usageLabel(object:ProjectMediaObject){
  if(!object.usage)return tr("media.usageUnavailableShort");
  if(!object.usage.count)return tr("media.usageUnused");
  return tr("media.usageUsed",{count:object.usage.count});
}

/**
 * Медиа проекта — это не файлы в `public`, а объекты публичного бакета. Поэтому вкладка
 * показывает сам бакет, а не только то, что осталось в истории чата: забытый файл можно
 * найти, удалить, переименовать или заменить.
 *
 * Замена пишется в тот же ключ, поэтому URL в коде не меняется — это безопасный путь для
 * картинки, которая уже используется. Переименование меняет URL, поэтому сервер разрешает
 * его только для неиспользуемых файлов; удаление используемого требует явного подтверждения.
 */
export function MediaPanel({projectId,onChanged}:{projectId:string;onChanged?:()=>void}){
  const { t } = useI18n();
  const [objects,setObjects]=useState<ProjectMediaObject[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [selectedKey,setSelectedKey]=useState("");
  const [selectedKeys,setSelectedKeys]=useState<Set<string>>(()=>new Set());
  const [filter,setFilter]=useState("");
  const [unusedOnly,setUnusedOnly]=useState(false);
  const [busy,setBusy]=useState("");
  const [progress,setProgress]=useState(0);
  const [copiedKey,setCopiedKey]=useState("");
  const [replaceTarget,setReplaceTarget]=useState<ProjectMediaObject|null>(null);
  const replaceInput=useRef<HTMLInputElement|null>(null);
  const usageTruncated=useRef(false);
  const usageAvailable=useRef(true);

  const selected=useMemo(
    ()=>objects.find(object=>object.key===selectedKey)??objects[0]??null,
    [objects,selectedKey],
  );
  const visible=useMemo(()=>{
    const query=filter.trim().toLowerCase();
    return objects.filter(object=>
      (!query||object.name.toLowerCase().includes(query)||object.key.toLowerCase().includes(query))&&
      (!unusedOnly||object.usage?.count===0)
    );
  },[objects,filter,unusedOnly]);
  const totalBytes=useMemo(()=>objects.reduce((sum,object)=>sum+object.bytes,0),[objects]);
  const unusedCount=useMemo(()=>objects.filter(object=>object.usage?.count===0).length,[objects]);
  const selectedObjects=useMemo(()=>objects.filter(object=>selectedKeys.has(object.key)),[objects,selectedKeys]);
  const selectedBytes=useMemo(()=>selectedObjects.reduce((sum,object)=>sum+object.bytes,0),[selectedObjects]);

  async function load(){
    setLoading(true);
    setError("");
    try{
      const data=await listProjectMedia(projectId);
      setObjects(data.objects);
      setSelectedKeys(current=>{
        const next=new Set([...current].filter(key=>data.objects.some(object=>object.key===key)));
        return next.size===current.size?current:next;
      });
      usageTruncated.current=data.usageTruncated;
      usageAvailable.current=data.usageAvailable;
      setSelectedKey(current=>data.objects.some(object=>object.key===current)?current:(data.objects[0]?.key??""));
    }catch(failure){
      setError(failure instanceof Error?failure.message:t("media.readFailed"));
    }finally{setLoading(false)}
  }

  // load uses the current project id; the dependency is the project switch itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload media only when the project changes; load reads the current project id
  useEffect(()=>{
    setObjects([]);
    setSelectedKey("");
    setSelectedKeys(new Set());
    setError("");
    setNotice("");
    usageTruncated.current=false;
    usageAvailable.current=true;
    void load();
  },[projectId]);

  async function copy(url:string,key:string){
    if(await copyText(url)){
      setCopiedKey(key);
      window.setTimeout(()=>setCopiedKey(current=>current===key?"":current),1800);
    }else{
      setNotice(t("media.copyBlocked"));
    }
  }

  function beginReplace(object:ProjectMediaObject){
    setReplaceTarget(object);
    replaceInput.current?.click();
  }

  async function replaceFile(file:File|null){
    const target=replaceTarget;
    if(!file||!target)return;
    setBusy("replace:"+target.key);
    setProgress(0);
    setError("");
    setNotice("");
    try{
      const result=await uploadProjectMedia(
        projectId,
        file,
        (done,total)=>setProgress(Math.round(done/total*100)),
        {replaceKey:target.key},
      );
      setNotice(t("media.replaceDone"));
      setSelectedKey(result.key);
      await load();
      onChanged?.();
    }catch(failure){
      setError(failure instanceof Error?failure.message:t("media.replaceFailed"));
    }finally{
      setBusy("");
      setProgress(0);
      setReplaceTarget(null);
    }
  }

  async function remove(object:ProjectMediaObject){
    const used=object.usage?.count??0;
    const unknown=object.usage===null;
    const files=object.usage?.files.slice(0,5).map(file=>"• "+file.path+":"+file.line).join("\n")??"";
    const question=unknown
      ? t("media.confirmUnknown",{name:object.name})
      : used
        ? t("media.confirmUsed",{name:object.name,files:files||t("media.confirmUsedNoFiles")})
        : t("media.confirmDelete",{name:object.name});
    if(!window.confirm(question))return;
    setBusy("delete:"+object.key);
    setError("");
    setNotice("");
    try{
      await deleteUploadedMedia(projectId,object.key,used>0||unknown);
      setNotice(t("media.deleted"));
      if(selectedKey===object.key)setSelectedKey("");
      await load();
      onChanged?.();
    }catch(failure){
      setError(failure instanceof Error?failure.message:t("media.deleteFailed"));
    }finally{setBusy("")}
  }

  function toggleSelected(object:ProjectMediaObject){
    setSelectedKeys(current=>{
      const next=new Set(current);
      if(next.has(object.key))next.delete(object.key);
      else next.add(object.key);
      return next;
    });
    setNotice("");
    setError("");
  }

  async function removeSelected(){
    // Выбор работает для любых файлов, а не только для картинок: текстовую вставку из чата
    // человек тоже должен уметь убрать пачкой.
    const targets=objects.filter(object=>selectedKeys.has(object.key));
    if(!targets.length)return;
    const used=targets.filter(object=>(object.usage?.count??0)>0);
    const unknown=targets.filter(object=>object.usage===null);
    const names=targets.slice(0,8).map(object=>"• "+object.name).join("\n");
    const question=[
      t("media.bulkQuestion",{count:targets.length}),
      "",
      names+(targets.length>8?t("media.bulkMore"):""),
      used.length?t("media.bulkUsed",{names:used.map(object=>object.name).join(", ")}):"",
      unknown.length?t("media.bulkUnknown",{names:unknown.map(object=>object.name).join(", ")}):"",
    ].filter(Boolean).join("\n");
    if(!window.confirm(question))return;

    setBusy("delete:selected");
    setError("");
    setNotice("");
    let deleted=0;
    const failed:string[]=[];
    const failedKeys=new Set<string>();
    try{
      // Сервер удаляет по одному ключу и проверяет владельца проекта. Последовательные
      // запросы дают точный итог, а не «часть удалилась» без объяснения, какая именно.
      for(const object of targets){
        try{
          await deleteUploadedMedia(projectId,object.key,(object.usage?.count??0)>0||object.usage===null);
          deleted++;
        }catch(failure){
          failedKeys.add(object.key);
          failed.push(object.name+": "+(failure instanceof Error?failure.message:t("media.deleteFailedOne")));
        }
      }
      // Ошибочные файлы остаются выбранными: повторное нажатие не требует искать их заново.
      setSelectedKeys(failedKeys);
      setSelectedKey(current=>failedKeys.has(current)?current:targets.some(object=>object.key===current)?"":current);
      await load();
      onChanged?.();
      if(deleted)setNotice(t("media.deletedCount",{count:deleted}));
      if(failed.length)setError(t("media.deleteFailedMany",{list:failed.join("; ")}));
    }finally{setBusy("")}
  }

  async function rename(object:ProjectMediaObject){
    if(object.usage?.count){
      setNotice(t("media.renameUsed"));
      return;
    }
    const next=window.prompt(t("media.renamePrompt"),object.name);
    if(!next||next.trim()===object.name)return;
    setBusy("rename:"+object.key);
    setError("");
    setNotice("");
    try{
      const result=await renameProjectMedia(projectId,object.key,next.trim());
      setNotice(t("media.renamed",{name:result.name}));
      setSelectedKey(result.key);
      await load();
      onChanged?.();
    }catch(failure){
      setError(failure instanceof Error?failure.message:t("media.renameFailed"));
    }finally{setBusy("")}
  }

  function selectObject(object:ProjectMediaObject){
    setSelectedKey(object.key);
    setNotice("");
    setError("");
  }

  return <section className="files-panel media-panel">
    <div className="panel-title">
      <div>
        <span className="eyebrow">{t("media.eyebrow")}</span>
        <span className="panel-title-strong"><strong>{t("media.title")}</strong><Hint label={t("media.hintLabel")}>{t("media.hint")}</Hint></span>
      </div>
      <button className="ghost-button" onClick={()=>void load()} disabled={loading||Boolean(busy)} title={t("media.refreshTitle")}>
        {loading?<Loader2 size={14} className="spin"/>:<RefreshCw size={14}/>} {t("media.refresh")}
      </button>
    </div>

    {error&&<div className="file-error" role="alert">{error}</div>}
    {notice&&<div className="media-notice" role="status">{notice}</div>}
    {!usageAvailable.current&&<div className="media-warning"><AlertTriangle size={13}/> {t("media.usageUnavailable")}</div>}
    {usageAvailable.current&&usageTruncated.current&&<div className="media-warning" title={t("media.usageTruncatedTitle")}><AlertTriangle size={13}/> {t("media.usageTruncated")}</div>}

    <div className="media-toolbar">
      <label className="file-filter media-filter">
        <Search size={12}/>
        <input value={filter} onChange={event=>setFilter(event.target.value)} placeholder={t("media.find")} aria-label={t("media.find")} spellCheck={false}/>
      </label>
      <label className="media-unused-filter">
        <input type="checkbox" checked={unusedOnly} onChange={event=>setUnusedOnly(event.target.checked)}/>
        {t("media.unusedOnly")}
      </label>
      <span className="media-summary">{t("media.summary",{files:objects.length,size:formatBytes(totalBytes)})}{usageAvailable.current?t("media.summaryUnused",{count:unusedCount}):""}</span>
    </div>

    {selectedObjects.length>0&&<div className="media-bulk-bar" role="status">
      <span><Check size={13}/> {t("media.selected")} <strong>{selectedObjects.length}</strong> · {formatBytes(selectedBytes)}</span>
      <div className="media-bulk-actions">
        <button className="ghost-button" onClick={()=>setSelectedKeys(new Set())} disabled={Boolean(busy)}>{t("media.clearSelection")}</button>
        <button className="ghost-button danger" onClick={()=>void removeSelected()} disabled={Boolean(busy)}>
          {busy==="delete:selected"?<Loader2 size={13} className="spin"/>:<Trash2 size={13}/>} {t("media.deleteSelected")}
        </button>
      </div>
    </div>}

    <div className="media-browser">
      <div className="media-list">
        {visible.map(object=>{
          const image=isImageObject(object);
          return <div className="media-card-row" key={object.key}>
            <label className="media-check" title={image?t("media.selectImageTitle"):t("media.selectFileTitle")}>
              <input
                type="checkbox"
                checked={selectedKeys.has(object.key)}
                onChange={()=>toggleSelected(object)}
                aria-label={t("media.selectNamed",{name:object.name})}
              />
            </label>
            <button className={"media-card"+(selected?.key===object.key?" selected":"")} onClick={()=>selectObject(object)} title={object.name}>
              <span className="media-thumb">
                {image?<img src={object.url} alt="" loading="lazy"/>:<FileText size={18}/>}
              </span>
              <span className="media-card-text">
                <strong>{object.name}</strong>
                <small>{formatBytes(object.bytes)}{object.lastModified?" · "+formatDate(object.lastModified):""}</small>
                <em className={object.usage?.count?"used":"unused"}>{usageLabel(object)}</em>
              </span>
            </button>
          </div>;
        })}
        {!visible.length&&!loading&&<div className="file-empty">{objects.length?t("media.emptyFiltered"):t("media.emptyStore")}</div>}
        {loading&&!objects.length&&<div className="media-loading"><Loader2 size={18} className="spin"/> {t("media.loading")}</div>}
      </div>

      <div className="media-detail">
        {selected?<>
          <div className="media-detail-head">
            <div>
              <span className="eyebrow">{IMAGE_FILE.test(selected.name)?t("media.kindImage"):t("media.kindFile")}</span>
              <strong title={selected.name}>{selected.name}</strong>
            </div>
            <span className={"media-usage-badge"+(selected.usage?.count?" used":" unused")}>{usageLabel(selected)}</span>
          </div>

          <div className="media-preview">
            {IMAGE_FILE.test(selected.name)||IMAGE_FILE.test(selected.key)
              ? <img src={selected.url} alt={selected.name}/>
              : <div className="media-file-placeholder"><FileText size={30}/><span>{selected.name}</span></div>}
          </div>

          <div className="media-meta">
            <span>{formatBytes(selected.bytes)}</span>
            {selected.lastModified&&<span>{t("media.uploadedAt",{date:formatDate(selected.lastModified)})}</span>}
            <span>{t("media.key")} <code>{selected.key}</code></span>
          </div>

          <div className="media-url-row">
            <code title={selected.url}>{selected.url}</code>
            <button className="ghost-button" onClick={()=>void copy(selected.url,selected.key)} title={t("media.copyTitle")}>
              {copiedKey===selected.key?<Check size={13}/>:<Copy size={13}/>} {copiedKey===selected.key?t("media.copied"):t("media.copy")}
            </button>
          </div>

          {selected.usage?.count?<div className="media-usage-list">
            <span><AlertTriangle size={13}/> {t("media.usageWarning")}</span>
            {selected.usage.files.slice(0,8).map(file=><code key={file.path+":"+file.line}>{file.path}:{file.line}</code>)}
            {selected.usage.files.length<selected.usage.count&&<small>{t("media.usageFirst",{shown:selected.usage.files.length,count:selected.usage.count})}</small>}
          </div>:<div className="media-usage-list unused"><Check size={13}/> {t("media.noUsage")}</div>}

          <div className="media-actions">
            <button className="ghost-button" onClick={()=>beginReplace(selected)} disabled={Boolean(busy)} title={t("media.replaceTitle")}>
              {busy==="replace:"+selected.key?<Loader2 size={13} className="spin"/>:<Upload size={13}/>} {t("media.replace")}
            </button>
            <button className="ghost-button" onClick={()=>void rename(selected)} disabled={Boolean(busy)||Boolean(selected.usage?.count)||!selected.usage} title={selected.usage?.count?t("media.renameUsedTitle"):t("media.renameTitle")}>
              <Pencil size={13}/> {t("media.rename")}
            </button>
            <button className="ghost-button danger" onClick={()=>void remove(selected)} disabled={Boolean(busy)} title={t("media.deleteTitle")}>
              {busy==="delete:"+selected.key?<Loader2 size={13} className="spin"/>:<Trash2 size={13}/>} {t("media.delete")}
            </button>
            <a className="ghost-button" href={selected.url} target="_blank" rel="noreferrer" title={t("media.openTitle")}>
              <ExternalLink size={13}/> {t("media.open")}
            </a>
          </div>

          {busy==="replace:"+selected.key&&<div className="media-progress"><span style={{width:progress+"%"}}/><small>{progress}%</small></div>}
        </>:<div className="media-empty"><ImageIcon size={28}/><strong>{t("media.emptyTitle")}</strong><span>{t("media.emptyText")}</span></div>}
      </div>
    </div>

    <input
      ref={replaceInput}
      type="file"
      hidden
      onChange={event=>{const file=event.target.files?.[0]??null;event.target.value="";void replaceFile(file)}}
    />
  </section>;
}
