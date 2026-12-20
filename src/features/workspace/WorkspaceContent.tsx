import { AgentPanel } from "../agent/AgentPanel";
import { ChangesPanel } from "../changes/ChangesPanel";
import { FilePanel } from "../files/FilePanel";
import { MediaPanel } from "../media/MediaPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { TasksPanel } from "../tasks/TasksPanel";
import { HostingPanel } from "../hosting/HostingPanel";
import { CollaborationPanel } from "../collaboration/CollaborationPanel";
import type { CollaborationController } from "../collaboration/useCollaboration";
import type { WorkspaceView } from "./WorkspaceNav";

/**
 * Панель агента остаётся смонтированной, пока открыты «Файлы», «Изменения» или «Терминал»:
 * запуск живёт, пока открыт её сокет, поэтому переключение вкладки не прерывает работу,
 * а возвращение на «Агент» показывает уже дописанный ход. Остальные панели монтируются
 * только когда видны — у них нет фоновой работы, зато есть запросы к проекту.
 */
export function WorkspaceContent({view,canUseTerminal,projectId,projectName,conversationId,onRunFinished,onFileSaved,onOpenModelSettings,onOpenAccountSettings,onRunningChange,onOpenChanges,onPreviewStarted,scrollSignal,onChatEndChange,onScrollBottom,showScroll,writing,taskReload,agentRunning,readOnly,collaboration,onLeft,remoteRevision,canvasTaskRevision}:{view:WorkspaceView;canUseTerminal?:boolean;projectId:string;projectName:string;conversationId:string;onRunFinished:()=>void;onFileSaved?:()=>void;onOpenModelSettings:()=>void;onOpenAccountSettings:()=>void;onRunningChange?:(running:boolean)=>void;onOpenChanges?:()=>void;onPreviewStarted?:()=>void;scrollSignal?:number;onChatEndChange?:(atEnd:boolean)=>void;onScrollBottom?:()=>void;showScroll?:boolean;writing?:boolean;taskReload?:number;agentRunning?:boolean;readOnly?:boolean;collaboration?:CollaborationController;onLeft?:()=>void;remoteRevision?:number;canvasTaskRevision?:number}){
  return <>
    <div className="workspace-view" hidden={view!=="agent"}>
      <AgentPanel projectId={projectId} conversationId={conversationId} onChanged={onRunFinished} onOpenModelSettings={onOpenModelSettings} onOpenAccountSettings={onOpenAccountSettings} onRunningChange={onRunningChange} onOpenChanges={onOpenChanges} onPreviewStarted={onPreviewStarted} scrollSignal={scrollSignal} onChatEndChange={onChatEndChange} onScrollBottom={onScrollBottom} showScroll={showScroll} writing={writing}
        readOnly={readOnly}
        operation={collaboration?.operation??null}
        meUserId={collaboration?.state?.me.userId}
        showAuthors={(collaboration?.membersCount??1)>1}
        onCollaborationRefresh={()=>void collaboration?.refresh()}
        operationBlocked={Boolean(collaboration?.operationBusyForMe)}
        remoteRevision={remoteRevision}
        canvasTaskRevision={canvasTaskRevision}
      />
    </div>
    {view==="tasks"&&<TasksPanel projectId={projectId} reloadToken={taskReload}/>}
    {view==="files"&&<FilePanel projectId={projectId} projectName={projectName} running={agentRunning} onSaved={onFileSaved} readOnly={readOnly}/>}
    {view==="media"&&<MediaPanel projectId={projectId} onChanged={onFileSaved}/>}
    {view==="changes"&&<ChangesPanel projectId={projectId} projectName={projectName} onRolledBack={onRunFinished}/>}
    {view==="terminal"&&canUseTerminal&&<TerminalPanel projectId={projectId} readOnly={readOnly} busyByOther={Boolean(collaboration?.operationBusyForMe)} onOperationChange={()=>void collaboration?.refresh()}/>}
    {view==="hosting"&&<HostingPanel projectId={projectId}/>}
    {view==="members"&&collaboration&&<CollaborationPanel projectId={projectId} projectName={projectName} collaboration={collaboration} onLeft={()=>onLeft?.()}/>}
  </>;
}
