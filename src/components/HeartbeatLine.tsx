import { useId, type CSSProperties } from "react";

type HeartbeatLineProps = {
  /** Ширина линии в пикселях: высота считается из пропорции 260×48. */
  width?: number;
  className?: string;
  /**
   * Растянуть волну по высоте, заданной в CSS. Нужно на телефоне: там ширина ограничена
   * экраном, и без растяжения линия остаётся мелкой.
   */
  stretch?: boolean;
};

const VIEW_W = 260;
const VIEW_H = 48;

/**
 * Кардиограмма под знаком загрузки: два удара на линию и светлая волна, которая бежит
 * по ней слева направо. Один проход — 2,8 с: движение заметное, но не суетливое.
 *
 * Штрих нормирован через `pathLength="1"`, поэтому волна ровно один раз обходит линию при
 * любой её длине и не зависит от масштаба. Движение чисто декоративное: линия не сообщает
 * о прогрессе и не обещает процентов.
 */
const TRACE = "M0 24 H72 l9 -2 l6 -16 l8 34 l8 -26 l6 10 h9 H150 l6 -12 l8 26 l8 -20 l5 6 H260";

export function HeartbeatLine({ width = 260, className = "", stretch = false }: HeartbeatLineProps) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      className={`heartbeat-line ${className}`.trim()}
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      width={width}
      height={Math.round((width * VIEW_H) / VIEW_W)}
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio={stretch ? "none" : undefined}
      style={{ "--hb-width": `${width}px` } as CSSProperties}
    >
      <defs>
        <linearGradient id={`${id}-pulse`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#b98f5c" />
          <stop offset=".5" stopColor="#f0dcb4" />
          <stop offset="1" stopColor="#e8d8b6" />
        </linearGradient>
      </defs>
      <path className="heartbeat-line__base" d={TRACE} />
      <path
        className="heartbeat-line__pulse"
        d={TRACE}
        pathLength="1"
        stroke={`url(#${id}-pulse)`}
      />
    </svg>
  );
}
