/**
 * Маленький значок пульса для дока действий агента: тихая линия и яркий удар, который
 * появляется слева, проходит линию и гаснет справа, затем начинается снова.
 *
 * Штрих нормирован через `pathLength="1"`, поэтому удар ровно один раз обходит линию при
 * любом размере значка. Движение декоративное: оно говорит «работа идёт», а не о прогрессе.
 */
const TRACE = "M1 12 H5.4 l1.3 -0.4 l1.2 -4.4 l1.6 8.8 l1.5 -6.2 l1.1 2.2 H14 l1.3 -3 l1.5 6 l1.1 -3 H23";

export function PulseTrace({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`pulse-trace ${className}`.trim()}
      viewBox="0 0 24 24"
      width={14}
      height={14}
      aria-hidden="true"
      focusable="false"
    >
      <path className="pulse-trace__base" d={TRACE} />
      <path className="pulse-trace__beat" d={TRACE} pathLength="1" />
    </svg>
  );
}
