import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { PulseTrace } from "../../../components/PulseTrace";
import { choicePrompt, type UiChoiceBlock } from "../../../lib/ui-blocks";
import { UiOutcome } from "./UiOutcome";
import type { UiActionHandler } from "./UiBlocks";
import { useUiBlockInteraction } from "./useUiBlockInteraction";

export function UiChoice({ block, busy, onAction }: {
  block: UiChoiceBlock;
  busy?: boolean;
  onAction: UiActionHandler;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const multiple = block.multiple === true;
  const { outcome, waiting, activeKey, locked, send } = useUiBlockInteraction(busy);
  if (outcome) return <UiOutcome outcome={outcome}/>;

  const choose = (label: string) => {
    if (locked) return;
    if (!multiple) {
      setSelected([label]);
      send(choicePrompt(block, [label]), label, { kind: "chosen", summary: label }, onAction);
      return;
    }
    setSelected(current => current.includes(label) ? current.filter(item => item !== label) : [...current, label]);
  };

  const submit = () => {
    if (!selected.length || locked) return;
    send(choicePrompt(block, selected), "submit", { kind: "chosen", summary: selected.join(", ") }, onAction);
  };

  return <section className={"ui-block ui-choice" + (waiting ? " is-waiting" : "")} aria-label={block.title} aria-busy={waiting || undefined}>
    <header className="ui-block-head">
      <strong>{block.title}</strong>
      {block.description && <p>{block.description}</p>}
    </header>
    <div className="ui-choice-options">
      {block.options.map(option => {
        const active = selected.includes(option.label);
        const sending = waiting && activeKey === option.label;
        const classes = "ui-choice-option" + (multiple ? " is-multiple" : " is-single")
          + (active ? " is-selected" : "") + (sending ? " is-sending" : "");
        return <button
          type="button"
          key={option.label}
          className={classes}
          onClick={() => choose(option.label)}
          disabled={locked}
          aria-pressed={multiple ? active : undefined}
        >
          <span className="ui-choice-mark">{active ? <Check size={12}/> : null}</span>
          <span className="ui-choice-copy">
            <strong>{option.label}</strong>
            {option.description && <span>{option.description}</span>}
          </span>
          {sending
            ? <span className="ui-choice-pulse" role="img" aria-label="Отправляем запрос"><PulseTrace/></span>
            : !multiple ? <ArrowRight size={13} className="ui-choice-arrow" aria-hidden="true"/> : null}
        </button>;
      })}
    </div>
    {multiple && <footer className="ui-block-foot">
      <button type="button" className={"ui-block-submit" + (waiting ? " is-sending" : "")} disabled={locked || !selected.length} onClick={submit}>
        <span>Продолжить</span>
        {waiting
          ? <span className="ui-submit-pulse" role="img" aria-label="Отправляем запрос"><PulseTrace/></span>
          : <ArrowRight size={13} className="ui-action-arrow" aria-hidden="true"/>}
      </button>
    </footer>}
  </section>;
}
