import { useEffect,useRef,useState } from "react";
import { CornerDownLeft,FolderGit2,LoaderCircle,Lock,Trash2 } from "lucide-react";
import { ApiError } from "../../lib/api";
import { useI18n } from "../../lib/i18n/use-i18n";
import { runProjectTerminal } from "../../lib/project-api";

type Entry={id:number;kind:"command"|"output"|"error"|"note";text:string};

/** Путь в приглашении: корень проекта — `~`, вложенная папка — `~/src`. */
function promptPath(cwd:string){return cwd==="."?"~":"~/"+(cwd.startsWith("./")?cwd.slice(2):cwd);}

/** `cd` считается здесь: каждая команда на сервере — новый процесс, поэтому папка живёт в панели. */
function resolveCwd(parent:string,input:string){
  const raw=input.trim().replace(/^~\/?/,"");
  const base=raw.startsWith("/")||!input.trim()||input.trim()==="~"?[]:(parent==="."?[]:parent.split("/"));
  const stack=[...base];
  for(const part of raw.split("/")){
    if(!part||part===".")continue;
    if(part===".."){stack.pop();continue}
    stack.push(part);
  }
  return stack.length?stack.join("/"):".";
}

/**
 * Терминал проекта. Папку выбирать не нужно: терминал открывается в корне проекта —
 * набрал команду и она выполнилась. Приглашение показывает, где ты находишься; `cd` меняет
 * рабочую папку для следующих команд (каждая команда на сервере — отдельный процесс, поэтому
 * папка запоминается здесь, а не в оболочке). История команд — стрелками вверх и вниз.
 */
export function TerminalPanel({projectId,readOnly,busyByOther,onOperationChange}:{projectId:string;readOnly?:boolean;busyByOther?:boolean;onOperationChange?:()=>void}){
  const { t } = useI18n();
  const [cwd,setCwd]=useState(".");
  const [entries,setEntries]=useState<Entry[]>([]);
  const [command,setCommand]=useState("");
  const [running,setRunning]=useState(false);
  const [history,setHistory]=useState<string[]>([]);
  const [historyIndex,setHistoryIndex]=useState<number|null>(null);
  const inputRef=useRef<HTMLInputElement|null>(null);
  const logRef=useRef<HTMLDivElement|null>(null);
  const nextId=useRef(0);

  const append=(kind:Entry["kind"],text:string)=>setEntries(list=>[...list,{id:nextId.current++,kind,text}]);

  // Вывод всегда показывает последние строки: терминал, который остаётся наверху после команды,
  // заставляет прокручивать вручную то, что только что пришло.
  // biome-ignore lint/correctness/useExhaustiveDependencies: entries and running are triggers: new output should keep the log scrolled to the end
  useEffect(()=>{
    const box=logRef.current;
    if(box)box.scrollTop=box.scrollHeight;
  },[entries,running]);

  async function run(){
    const text=command.trim();
    if(readOnly||busyByOther||!text||running)return;
    setCommand("");
    setHistoryIndex(null);
    setHistory(list=>[...list.filter(item=>item!==text),text].slice(-60));

    if(text==="clear"){setEntries([]);return}

    if(text==="cd"||text.startsWith("cd ")){
      const target=resolveCwd(cwd,text.slice(2));
      append("command",promptPath(cwd)+" $ "+text);
      setRunning(true);
      try{
        // Проверка настоящая: сервер запускает `pwd` уже в новой папке и честно ответит, если её нет.
        await runProjectTerminal(projectId,"pwd",target);
        setCwd(target);
        append("note",t("terminal.folder",{path:promptPath(target)}));
      }catch(error){
        if(error instanceof ApiError&&error.code==="PROJECT_OPERATION_BUSY")onOperationChange?.();
        append("error",error instanceof Error?error.message:String(error));
      }finally{setRunning(false)}
      return;
    }

    append("command",promptPath(cwd)+" $ "+text);
    setRunning(true);
    try{
      const data=await runProjectTerminal(projectId,text,cwd);
      if(data.stdout)append("output",data.stdout.replace(/\s+$/,""));
      if(data.stderr)append("error",data.stderr.replace(/\s+$/,""));
      if(!data.stdout&&!data.stderr)append("note",data.ok?t("terminal.noOutput"):t("terminal.noOutputError"));
    }catch(error){
      if(error instanceof ApiError&&error.code==="PROJECT_OPERATION_BUSY")onOperationChange?.();
      append("error",error instanceof Error?error.message:String(error));
    }finally{setRunning(false)}
  }

  /** Стрелки ходят по истории введённого, Ctrl+L очищает экран — как в обычной оболочке. */
  function onKeyDown(event:React.KeyboardEvent<HTMLInputElement>){
    if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();void run();return}
    if(event.ctrlKey&&event.key.toLowerCase()==="l"){event.preventDefault();setEntries([]);return}
    if(event.key==="ArrowUp"){
      event.preventDefault();
      if(!history.length)return;
      const index=historyIndex===null?history.length-1:Math.max(0,historyIndex-1);
      setHistoryIndex(index);setCommand(history[index]??"");
      return;
    }
    if(event.key==="ArrowDown"){
      event.preventDefault();
      if(historyIndex===null)return;
      const index=historyIndex+1;
      if(index>=history.length){setHistoryIndex(null);setCommand("");return}
      setHistoryIndex(index);setCommand(history[index]??"");
    }
  }

  return <section className="panel terminal-panel">
    <div className="panel-title">
      <div><strong>{t("terminal.title")}</strong></div>
      <div className="terminal-head-actions">
        <span className="terminal-path" title={t("terminal.workdirTitle")}><FolderGit2 size={12}/>{promptPath(cwd)}</span>
        <button className="ghost-button" onClick={()=>setEntries([])} title={t("terminal.clearTitle")}><Trash2 size={13}/> {t("terminal.clear")}</button>
      </div>
    </div>
    {readOnly&&<div className="file-notice collaboration-readonly" role="status"><Lock size={12}/>{t("collaboration.terminal.readOnly")}</div>}
    {!readOnly&&busyByOther&&<div className="file-error collaboration-busy" role="status">{t("collaboration.terminal.busy")}</div>}

    <div className="terminal-screen" onMouseDown={()=>inputRef.current?.focus()}>
      <div className="terminal-log" ref={logRef} role="log" aria-live="polite">
        {entries.map(entry=><pre key={entry.id} className={"terminal-entry "+entry.kind}>{entry.text}</pre>)}
        {running&&<div className="terminal-progress"><LoaderCircle size={13} className="agent-spin"/> {t("terminal.running")}</div>}
      </div>
      <form className="terminal-prompt-row" onSubmit={event=>{event.preventDefault();void run()}}>
        <span className="terminal-prompt"><b>nestdev</b>:{promptPath(cwd)}<i>$</i></span>
        <input
          ref={inputRef}
          className="terminal-command"
          value={command}
          disabled={readOnly||busyByOther}
          onChange={event=>setCommand(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={readOnly?t("collaboration.files.readOnly"):busyByOther?t("collaboration.terminal.busy"):"ls"}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-label={t("terminal.commandAria")}
          title={t("terminal.commandTitle")}
        />
        <button className="terminal-run" type="submit" disabled={running||readOnly||busyByOther||!command.trim()} title={t("terminal.runTitle")} aria-label={t("terminal.runTitle")}><CornerDownLeft size={14}/></button>
      </form>
    </div>
  </section>;
}
