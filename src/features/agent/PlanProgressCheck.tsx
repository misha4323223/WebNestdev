/**
 * Кружок с галочкой для пункта плана, который выполняется прямо сейчас.
 * Галочка периодически рисуется, замирает на мгновение и растворяется, пока пункт не готов.
 * Готовый пункт остаётся с неподвижной зелёной галочкой (`CircleCheck`).
 */
export function PlanProgressCheck() {
  return (
    <svg
      className="plan-progress-check"
      viewBox="0 0 24 24"
      width={14}
      height={14}
      aria-hidden="true"
      focusable="false"
    >
      <circle className="plan-progress-check__ring" cx="12" cy="12" r="9"/>
      <path className="plan-progress-check__beat" d="M8 12.3l2.7 2.7 5.7-5.8" pathLength="1"/>
    </svg>
  );
}
