import { ChevronDown } from "lucide-react";
import type { MouseEventHandler, ReactNode } from "react";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Ход работы: текст, после которого тот же запуск продолжился.
 *
 * Пока агент работает, его текст — это статус шага, а не готовый ответ. Он остаётся в переписке
 * (это правда о работе), но свёрнут в одну строку с короткой выжимкой: иначе «готово» на
 * середине запуска читается как результат, и человек видит два ответа на один вопрос.
 * Содержимое приходит готовым Markdown-ом от панели, компонент отвечает только за сворачивание.
 */
export function InterimAnswer({ open, onToggle, onClick, summary, children }: {
  open: boolean;
  onToggle: () => void;
  onClick?: MouseEventHandler<HTMLDivElement>;
  summary?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return <div className={"message-interim" + (open ? " is-open" : "")}>
    <button
      type="button"
      className="message-interim-head"
      onClick={onToggle}
      aria-expanded={open}
      title={t(open ? "agent.interim.hide" : "agent.interim.show")}
    >
      <span className="message-interim-label">{t("agent.interim.label")}</span>
      {!open && summary ? <span className="message-interim-summary">{summary}</span> : null}
      <span className="message-interim-toggle"><ChevronDown size={12}/></span>
    </button>
    <div className="message-interim-body">
      <div className="message-text markdown" onClick={onClick}>{children}</div>
    </div>
  </div>;
}
