import { useEffect, useRef, useState } from "react";
import { Brain, Check, ChevronDown, ClipboardList, Code2, Globe, MonitorCheck, SlidersHorizontal } from "lucide-react";
import type { AgentMode, ReasoningMode } from "../../lib/types";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

/**
 * Режим, глубина размышления, поиск в интернете и браузерная проверка — настройки одного запуска,
 * поэтому и один контрол: кнопка показывает, как агент отработает следующее сообщение, а меню
 * рядом переключает роль, глубину, выход в сеть и запуск Chromium. Отдельная подсказка под полем
 * ввода больше не нужна.
 */
const modes: AgentMode[] = ["developer", "planner"];
const depths: ReasoningMode[] = ["auto", "low", "medium", "high"];

const modeNameKeys: Record<AgentMode, MessageKey> = {
  developer: "agent.mode.name.developer",
  planner: "agent.mode.name.planner",
};
const modeHintKeys: Record<AgentMode, MessageKey> = {
  developer: "agent.mode.hint.developer",
  planner: "agent.mode.hint.planner",
};
const reasoningNameKeys: Record<ReasoningMode, MessageKey> = {
  auto: "agent.mode.reasoning.auto",
  low: "agent.mode.reasoning.low",
  medium: "agent.mode.reasoning.medium",
  high: "agent.mode.reasoning.high",
};
const reasoningHintKeys: Record<ReasoningMode, MessageKey> = {
  auto: "agent.mode.reasoningHint.auto",
  low: "agent.mode.reasoningHint.low",
  medium: "agent.mode.reasoningHint.medium",
  high: "agent.mode.reasoningHint.high",
};

export function AgentModeControl({ mode, reasoning, webSearch, browserCheck, reasoningAvailable = true, onMode, onReasoning, onWebSearch, onBrowserCheck }: {
  mode: AgentMode;
  reasoning: ReasoningMode;
  webSearch: boolean;
  browserCheck: boolean;
  /**
   * Шлюз этой модели отклонил `reasoning_effort` (или глубину выключил администратор). Выбор
   * глубины тогда скрыт: переключатель, который ничего не меняет, только обещает лишнее.
   */
  reasoningAvailable?: boolean;
  onMode: (mode: AgentMode) => void;
  onReasoning: (reasoning: ReasoningMode) => void;
  onWebSearch: (enabled: boolean) => void;
  onBrowserCheck: (enabled: boolean) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  // Меню закрывается щелчком мимо него и клавишей Escape: это поповер, а не отдельный экран.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const modeName = (id: AgentMode) => t(modeNameKeys[id]);
  const reasoningName = (id: ReasoningMode) => t(reasoningNameKeys[id]);
  const triggerTitle = t(reasoningAvailable ? "agent.mode.title" : "agent.mode.titleNoReasoning", {
    mode: modeName(mode),
    level: reasoningName(reasoning).toLowerCase(),
    search: webSearch ? t("agent.mode.title.search") : "",
    browser: browserCheck ? t("agent.mode.title.browser") : "",
  });

  return <div className="agent-mode" ref={boxRef}>
    <button
      type="button"
      className={"agent-mode-trigger" + (mode === "planner" ? " planner" : "") + (open ? " open" : "") + (webSearch ? " search-on" : "") + (browserCheck ? " browser-on" : "")}
      onClick={() => setOpen(value => !value)}
      aria-expanded={open}
      aria-haspopup="dialog"
      title={triggerTitle}
    >
      <SlidersHorizontal size={12}/>
      <span className="agent-mode-label">{t("agent.mode.trigger")}</span>
      {reasoningAvailable && <>
        <span className="agent-mode-dot" aria-hidden="true">·</span>
        <span className="agent-mode-depth">{reasoningName(reasoning)}</span>
      </>}
      {webSearch && <Globe size={11} className="agent-mode-globe" aria-hidden="true"/>}
      {browserCheck && <MonitorCheck size={11} className="agent-mode-browser" aria-hidden="true"/>}
      <ChevronDown size={12} className="agent-mode-caret"/>
    </button>

    {open && <div className="agent-mode-scrim" aria-hidden="true" onClick={() => setOpen(false)}/>}
    {open && <div className="agent-mode-menu" role="dialog" aria-label={t("agent.mode.menuAria")}>
      <div className="agent-mode-head"><span className="eyebrow">{t("agent.mode.eyebrow")}</span></div>
      <div className="agent-mode-options">
        {modes.map(id => {
          const Icon = id === "planner" ? ClipboardList : Code2;
          const active = mode === id;
          return <button
            key={id}
            type="button"
            className={"agent-mode-option" + (active ? " active" : "")}
            aria-pressed={active}
            onClick={() => onMode(id)}
          >
            <span className="agent-mode-option-icon"><Icon size={13}/></span>
            <span className="agent-mode-option-text">
              <strong>{modeName(id)}</strong>
              <small>{t(modeHintKeys[id])}</small>
            </span>
            {active && <Check size={13} className="agent-mode-check"/>}
          </button>;
        })}
      </div>

      {reasoningAvailable ? <>
        <div className="agent-mode-head with-icon"><Brain size={11}/> <span className="eyebrow">{t("agent.mode.reasoning")}</span></div>
        <div className="agent-mode-depths" role="group" aria-label={t("agent.mode.depthAria")}>
          {depths.map(id => <button
            key={id}
            type="button"
            className={reasoning === id ? "active" : ""}
            aria-pressed={reasoning === id}
            onClick={() => onReasoning(id)}
          >{reasoningName(id)}</button>)}
        </div>
        <p className="agent-mode-note">{t(reasoningHintKeys[reasoning])}</p>
      </> : <p className="agent-mode-note">{t("agent.mode.noReasoning")}</p>}

      <div className="agent-mode-head with-icon"><Globe size={11}/> <span className="eyebrow">{t("agent.mode.internet")}</span></div>
      <button
        type="button"
        role="switch"
        aria-checked={webSearch}
        className={"agent-mode-switch" + (webSearch ? " active" : "")}
        onClick={() => onWebSearch(!webSearch)}
        title={t(webSearch ? "agent.mode.searchOnTitle" : "agent.mode.searchOffTitle")}
      >
        <span className="agent-mode-switch-icon"><Globe size={13}/></span>
        <span className="agent-mode-switch-text">
          <strong>{t("agent.mode.search")}</strong>
          <small>{t(webSearch ? "agent.mode.searchOn" : "agent.mode.searchOff")}</small>
        </span>
        <span className="agent-mode-pill" aria-hidden="true"><span/></span>
      </button>

      <div className="agent-mode-head with-icon"><MonitorCheck size={11}/> <span className="eyebrow">{t("agent.mode.browserEyebrow")}</span></div>
      <button
        type="button"
        role="switch"
        aria-checked={browserCheck}
        className={"agent-mode-switch" + (browserCheck ? " active" : "")}
        onClick={() => onBrowserCheck(!browserCheck)}
        title={t(browserCheck ? "agent.mode.browserOnTitle" : "agent.mode.browserOffTitle")}
      >
        <span className="agent-mode-switch-icon"><MonitorCheck size={13}/></span>
        <span className="agent-mode-switch-text">
          <strong>{t("agent.mode.browser")}</strong>
          <small>{t(browserCheck ? "agent.mode.browserOn" : "agent.mode.browserOff")}</small>
        </span>
        <span className="agent-mode-pill" aria-hidden="true"><span/></span>
      </button>
    </div>}
  </div>;
}
