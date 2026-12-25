import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { PulseTrace } from "../../../components/PulseTrace";
import { checklistPrompt, type UiChecklistBlock } from "../../../lib/ui-blocks";
import { UiOutcome } from "./UiOutcome";
import type { UiActionHandler } from "./UiBlocks";
import { useUiBlockInteraction } from "./useUiBlockInteraction";

/**
 * Чек-лист приёмки: человек отмечает то, что уже проверено, и отправляет выбранное
 * агенту одним сообщением. Это не форма ввода и не набор кнопок — состояние живёт
 * только до отправки, а сервер по-прежнему не исполняет действий из разметки.
 */
export function UiChecklist({ block, busy, onAction }: {
  block: UiChecklistBlock;
  busy?: boolean;
  onAction: UiActionHandler;
}) {
  const [selected, setSelected] = useState<string[]>(() => block.items.filter(item => item.checked).map(item => item.label));
  const { outcome, waiting, locked, send } = useUiBlockInteraction(busy);
  if (outcome) return <UiOutcome outcome={outcome}/>;

  const toggle = (label: string) => {
    if (locked) return;
    setSelected(current => current.includes(label) ? current.filter(item => item !== label) : [...current, label]);
  };
  const submit = () => {
    if (locked || !selected.length) return;
    const summary = selected.length === 1 ? selected[0] : selected.join(", ");
    send(checklistPrompt(block, selected), "submit", { kind: "sent", summary }, onAction);
  };

  return <section className={"ui-block ui-checklist" + (waiting ? " is-waiting" : "")} aria-label={block.title} aria-busy={waiting || undefined}>
    <header className="ui-block-head">
      <strong>{block.title}</strong>
      {block.description && <p>{block.description}</p>}
    </header>
    <div className="ui-checklist-items">
      {block.items.map(item => {
        const active = selected.includes(item.label);
        return <button
          type="button"
          key={item.label}
          className={"ui-checklist-item" + (active ? " is-selected" : "")}
          onClick={() => toggle(item.label)}
          disabled={locked}
          aria-pressed={active}
        >
          <span className="ui-checklist-mark">{active ? <Check size={12}/> : null}</span>
          <span className="ui-checklist-copy">
            <strong>{item.label}</strong>
            {item.description && <span>{item.description}</span>}
          </span>
        </button>;
      })}
    </div>
    <footer className="ui-block-foot">
      <span className="ui-checklist-count">
        {waiting ? "Отправляю…" : selected.length ? "Выбрано: " + selected.length : "Отметьте пункты"}
      </span>
      <button
        type="button"
        className={"ui-block-submit" + (waiting ? " is-sending" : "")}
        disabled={locked || !selected.length}
        onClick={submit}
      >
        <span>{block.submitLabel ?? "Отправить"}</span>
        {waiting
          ? <span className="ui-submit-pulse" role="img" aria-label="Отправляем запрос"><PulseTrace/></span>
          : <ArrowRight size={13} className="ui-action-arrow" aria-hidden="true"/>}
      </button>
    </footer>
  </section>;
}
