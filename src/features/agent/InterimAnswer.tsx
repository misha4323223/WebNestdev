import { ChevronDown } from "lucide-react";
import type { MouseEventHandler, ReactNode } from "react";

/**
 * Промежуточный итог: текст, после которого тот же запуск сказал ещё один ответ.
 *
 * Он остаётся в переписке — это правда о работе, — но свёрнут и подписан, иначе два «готово»
 * подряд выглядят как два разных результата одной задачи. Содержимое приходит готовым
 * Markdown-ом от панели, компонент отвечает только за сворачивание.
 */
export function InterimAnswer({ open, onToggle, onClick, children }: {
  open: boolean;
  onToggle: () => void;
  onClick?: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  return <div className={"message-interim" + (open ? " is-open" : "")}>
    <button
      type="button"
      className="message-interim-head"
      onClick={onToggle}
      aria-expanded={open}
      title={open ? "Свернуть промежуточный итог" : "Показать промежуточный итог"}
    >
      <span className="message-interim-label">Промежуточный итог</span>
      <span className="message-interim-toggle"><ChevronDown size={12}/></span>
    </button>
    <div className="message-interim-body">
      <div className="message-text markdown" onClick={onClick}>{children}</div>
    </div>
  </div>;
}
