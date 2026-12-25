import { Check } from "lucide-react";
import type { UiOutcome as UiOutcomeValue } from "./useUiBlockInteraction";

/** Свёрнутая строка отработанного блока: «Выбрано: …» или «Отправлено: …». */
export function UiOutcome({ outcome }: { outcome: UiOutcomeValue }) {
  return <div className="ui-outcome" role="status">
    <span className="ui-outcome-check" aria-hidden="true"><Check size={12}/></span>
    <span className="ui-outcome-kind">{outcome.kind === "chosen" ? "Выбрано: " : "Отправлено: "}</span>
    <span className="ui-outcome-text" title={outcome.summary}>{outcome.summary}</span>
  </div>;
}
