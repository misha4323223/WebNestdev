import { Bot,FolderGit2,GitBranch,Globe2,Images,KeyRound,ListTodo,Terminal,Users } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";

export type WorkspaceView="agent"|"tasks"|"files"|"media"|"changes"|"terminal"|"hosting"|"members";

/**
 * Строка вкладок рабочей области. Кнопка «вниз» теперь живёт у нижнего края правой рельсы
 * переписки (см. AgentPanel): там она рядом с точками, которые и так показывают положение в чате,
 * и не занимает место в строке вкладок на телефоне. Список чатов переехал в колонку слева,
 * поэтому отдельной кнопки «Чаты» здесь больше нет.
 */
export function WorkspaceNav({view,onChange,onSecrets,canUseTerminal,onlineCount}:{view:WorkspaceView;onChange:(view:WorkspaceView)=>void;onSecrets?:()=>void;canUseTerminal?:boolean;onlineCount?:number}){
  const { t } = useI18n();
  return <nav className="workspace-tabs">
    <button className={view==="agent"?"active":""} onClick={()=>onChange("agent")} title={t("workspace.nav.agentTitle")}><span className="workspace-tab-icon"><Bot size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.agent")}</span></button>
    <button className={view==="tasks"?"active":""} onClick={()=>onChange("tasks")} title={t("workspace.nav.tasksTitle")}><span className="workspace-tab-icon"><ListTodo size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.tasks")}</span></button>
    <button className={view==="files"?"active":""} onClick={()=>onChange("files")} title={t("workspace.nav.filesTitle")}><span className="workspace-tab-icon"><FolderGit2 size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.files")}</span></button>
    <button className={view==="media"?"active":""} onClick={()=>onChange("media")} title={t("workspace.nav.mediaTitle")}><span className="workspace-tab-icon"><Images size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.media")}</span></button>
    <button className={view==="changes"?"active":""} onClick={()=>onChange("changes")} title={t("workspace.nav.changesTitle")}><span className="workspace-tab-icon"><GitBranch size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.changes")}</span></button>
    {/* Терминал — возможность Премиума; сервер проверяет то же правило на маршруте. */}
    {canUseTerminal&&<button className={view==="terminal"?"active":""} onClick={()=>onChange("terminal")} title={t("workspace.nav.terminalTitle")}><span className="workspace-tab-icon"><Terminal size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.terminal")}</span></button>}
    {/* Публикация — статический сайт по HTTPS, без процесса и контейнера после публикации. */}
    <button className={view==="hosting"?"active":""} onClick={()=>onChange("hosting")} title={t("workspace.nav.hostingTitle")}><span className="workspace-tab-icon"><Globe2 size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.hosting")}</span></button>
    {/* Участники совместной работы: роли, приглашения и кто онлайн. */}
    <button className={view==="members"?"active":""} onClick={()=>onChange("members")} title={t("collaboration.nav.membersTitle")}><span className="workspace-tab-icon"><Users size={15}/></span><span className="workspace-tab-label">{t("collaboration.nav.members")}{onlineCount?<i className="workspace-tab-badge">{onlineCount}</i>:null}</span></button>
    {/* Ключи — действие, а не раздел, но иконка та же, что у остальных вкладок: без неё
        подпись выбивалась из строки и читалась как случайная ссылка. */}
    {onSecrets&&<button className="workspace-tabs-keys" onClick={onSecrets} title={t("workspace.nav.secretsTitle")} aria-label={t("workspace.nav.secretsAria")}><span className="workspace-tab-icon"><KeyRound size={15}/></span><span className="workspace-tab-label">{t("workspace.nav.secrets")}</span></button>}
  </nav>;
}
