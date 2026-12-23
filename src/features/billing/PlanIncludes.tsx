import { Check } from "lucide-react";

/** Короткий состав тарифа внутри блока «Текущий тариф»: например, что входит в «Старт». */
export function PlanIncludes({ features, compact = false }: { features: string[]; compact?: boolean }) {
  if (!features.length) return null;
  return <ul className={"plan-includes" + (compact ? " compact" : "")}>
    {features.map(feature => <li key={feature}>{!compact && <Check size={11}/>}{feature}</li>)}
  </ul>;
}
