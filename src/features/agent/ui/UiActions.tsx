import { ArrowRight } from "lucide-react";
import { PulseTrace } from "../../../components/PulseTrace";
import type { UiActionsBlock } from "../../../lib/ui-blocks";
import { UiOutcome } from "./UiOutcome";
import type { UiActionHandler } from "./UiBlocks";
import { useUiBlockInteraction } from "./useUiBlockInteraction";

/** Быстрые команды: не больше четырёх кнопок, без служебного заголовка над ними. */
const MAX_QUICK_ACTIONS = 4;

export function UiActions({ block, busy, onAction }: {
  block: UiActionsBlock;
  busy?: boolean;
  onAction: UiActionHandler;
}) {
  const { outcome, waiting, activeKey, locked, send } = useUiBlockInteraction(busy);
  if (outcome) return <UiOutcome outcome={outcome}/>;

  const actions = block.actions.slice(0, MAX_QUICK_ACTIONS);
  return <section className={"ui-block ui-actions" + (waiting ? " is-waiting" : "")} aria-label={block.title} aria-busy={waiting || undefined}>
    <div className="ui-actions-row">
      {actions.map((action, index) => {
        const key = String(index);
        const sending = waiting && activeKey === key;
        return <button
          type="button"
          key={action.label}
          className={"ui-block-submit ui-action-" + (action.variant ?? "primary") + (sending ? " is-sending" : "")}
          disabled={locked}
          onClick={() => send(action.prompt, key, { kind: "sent", summary: action.label }, onAction)}
        >
          <span className="ui-action-label">{action.label}</span>
          {sending
            ? <span className="ui-action-pulse" role="img" aria-label="Отправляем запрос"><PulseTrace/></span>
            : <ArrowRight size={13} className="ui-action-arrow" aria-hidden="true"/>}
        </button>;
      })}
    </div>
  </section>;
}
