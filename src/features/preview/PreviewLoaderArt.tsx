import type { CSSProperties } from "react";

/**
 * Пять вариантов заставки запуска предпросмотра. Каждый показывает идущую сборку:
 * блоки складываются в башню, чертёж дорисовывает каркас, модули слетаются в окно
 * приложения, шестерёнки входят в зацепление, слои печатаются снизу вверх.
 * Арт занимает всю панель, прогресс и подпись простоя лежат поверх внизу.
 */
export type PreviewLoaderVariant = 1 | 2 | 3 | 4 | 5;

export const PREVIEW_LOADER_VARIANTS: ReadonlyArray<{ id: PreviewLoaderVariant; name: string; hint: string }> = [
  { id: 1, name: "Сборка блоков", hint: "Кубы слетаются и складываются в башню" },
  { id: 2, name: "Каркас по чертежу", hint: "Линии сами дорисовывают дом и кран" },
  { id: 3, name: "Сборка интерфейса", hint: "Панели слетаются в окно приложения" },
  { id: 4, name: "Шестерёнки", hint: "Детали входят в зацепление и запускают механизм" },
  { id: 5, name: "Послойная печать", hint: "Слои ложатся один на другой под лучом" },
];

/* Детерминированные данные: разметка не меняется между рендерами. */
const BLOCK_CUBES = (() => {
  const levels = [4, 3, 2, 1];
  const cubes: Array<{ level: number; index: number; x: number; y: number; bx: number; by: number; br: number; delay: string }> = [];
  levels.forEach((count, level) => {
    for (let index = 0; index < count; index += 1) {
      const offset = index - (count - 1) / 2;
      cubes.push({
        level,
        index,
        x: 195 + offset * 56,
        y: 458 - level * 34,
        bx: offset * 90 + (level % 2 ? 34 : -34),
        by: level % 2 ? -150 : 150,
        br: index % 2 ? 14 : -14,
        delay: `${(0.18 + level * 0.42 + index * 0.1).toFixed(2)}s`,
      });
    }
  });
  return cubes;
})();

const MODULE_PIECES = [
  { cls: "top", fx: 0, fy: -170, fr: -5, delay: "0s" },
  { cls: "side", fx: -190, fy: 20, fr: 6, delay: "0.22s" },
  { cls: "hero", fx: 0, fy: -100, fr: 4, delay: "0.46s" },
  { cls: "card a", fx: -170, fy: 80, fr: -7, delay: "0.7s" },
  { cls: "card b", fx: 170, fy: 80, fr: 7, delay: "0.86s" },
  { cls: "foot", fx: 0, fy: 160, fr: 3, delay: "1.08s" },
];

const LAYERS = Array.from({ length: 16 }, (_, index) => {
  const t = index / 15;
  const taper = index > 11 ? (index - 11) * 2.6 : 0;
  const width = 44 + Math.sin(t * Math.PI) * 26 - taper;
  return {
    width: `${width.toFixed(1)}%`,
    bottom: `${132 + index * 8}px`,
    delay: `${(index * 0.16).toFixed(2)}s`,
  };
});

function gearPoints(cx: number, cy: number, outer: number, root: number, teeth: number) {
  const step = (Math.PI * 2) / teeth;
  const points: string[] = [];
  for (let tooth = 0; tooth < teeth; tooth += 1) {
    const start = tooth * step;
    const shape: Array<[number, number]> = [
      [start, root],
      [start + step * 0.16, outer],
      [start + step * 0.42, outer],
      [start + step * 0.58, root],
    ];
    for (const [angle, radius] of shape) {
      points.push(`${(cx + Math.cos(angle) * radius).toFixed(2)},${(cy + Math.sin(angle) * radius).toFixed(2)}`);
    }
  }
  return points.join(" ");
}

const GEARS = [
  { cx: 195, cy: 272, outer: 78, root: 62, teeth: 14, hole: 24, spokes: 6, dur: "11s", dir: "normal", fx: 0, fy: 190, fr: -40, delay: "0.12s" },
  { cx: 298, cy: 172, outer: 52, root: 40, teeth: 10, hole: 16, spokes: 5, dur: "7.4s", dir: "reverse", fx: 120, fy: -150, fr: 60, delay: "0.42s" },
  { cx: 98, cy: 374, outer: 46, root: 35, teeth: 9, hole: 14, spokes: 4, dur: "6.6s", dir: "reverse", fx: -130, fy: 130, fr: -70, delay: "0.68s" },
  { cx: 302, cy: 378, outer: 30, root: 22, teeth: 7, hole: 9, spokes: 3, dur: "4.6s", dir: "normal", fx: 140, fy: 110, fr: 80, delay: "0.92s" },
];

export function PreviewLoaderArt({ variant }: { variant: PreviewLoaderVariant }) {
  if (variant === 1) {
    return (
      <div className="pla pla-blocks" aria-hidden="true">
        <span className="pla-grid" />
        <span className="plb-floor" />
        <svg viewBox="0 0 390 640" preserveAspectRatio="xMidYMid slice" focusable="false">
          <defs>
            <linearGradient id="plb-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#f0e2c6" />
              <stop offset="1" stopColor="#b38f5e" />
            </linearGradient>
          </defs>
          <g className="plb-cubes">
            {BLOCK_CUBES.map((cube) => {
              const { x, y } = cube;
              return (
                <g
                  key={`${cube.level}-${cube.index}`}
                  className="plb-cube"
                  style={
                    {
                      "--bx": `${cube.bx}px`,
                      "--by": `${cube.by}px`,
                      "--br": `${cube.br}deg`,
                      "--d": cube.delay,
                    } as CSSProperties
                  }
                >
                  <polygon className="plb-face left" points={`${x - 30},${y + 15} ${x},${y + 30} ${x},${y + 64} ${x - 30},${y + 49}`} />
                  <polygon className="plb-face right" points={`${x + 30},${y + 15} ${x},${y + 30} ${x},${y + 64} ${x + 30},${y + 49}`} />
                  <polygon className="plb-face top" points={`${x},${y} ${x + 30},${y + 15} ${x},${y + 30} ${x - 30},${y + 15}`} fill="url(#plb-top)" />
                </g>
              );
            })}
          </g>
        </svg>
        <span className="plb-glow" />
      </div>
    );
  }
  if (variant === 2) {
    const strokes: Array<{ d: string; cls?: string; delay: string }> = [
      { d: "M28 532 H362", delay: "0s" },
      { d: "M60 556 H330", cls: "dim", delay: "2.1s" },
      { d: "M60 548 V564 M330 548 V564", cls: "dim", delay: "2.3s" },
      { d: "M112 532 V330 H278 V532", delay: "0.32s" },
      { d: "M92 330 L195 216 L298 330", cls: "accent", delay: "1.05s" },
      { d: "M112 402 H278", delay: "0.62s" },
      { d: "M112 466 H278", delay: "0.8s" },
      { d: "M172 532 V466 H218 V532", delay: "1.32s" },
      { d: "M132 348 H160 V380 H132 Z", cls: "thin", delay: "1.5s" },
      { d: "M230 348 H258 V380 H230 Z", cls: "thin", delay: "1.66s" },
      { d: "M132 418 H160 V450 H132 Z", cls: "thin", delay: "1.82s" },
      { d: "M230 418 H258 V450 H230 Z", cls: "thin", delay: "1.98s" },
      { d: "M318 532 V150", cls: "crane", delay: "0.1s" },
      { d: "M120 190 H352", cls: "crane", delay: "0.46s" },
      { d: "M318 150 L126 190", cls: "crane", delay: "0.7s" },
      { d: "M150 190 V258", cls: "crane", delay: "1.14s" },
      { d: "M138 258 H162", cls: "crane", delay: "1.3s" },
      { d: "M145 266 H155 V282 H145 Z", cls: "crane", delay: "1.44s" },
    ];
    return (
      <div className="pla pla-blueprint" aria-hidden="true">
        <span className="plbp-sheet" />
        <svg viewBox="0 0 390 640" preserveAspectRatio="xMidYMid slice" focusable="false">
          {strokes.map((stroke, index) => (
            <path
              key={index}
              className={"plbp-line" + (stroke.cls ? " " + stroke.cls : "")}
              d={stroke.d}
              pathLength={1}
              style={{ "--d": stroke.delay } as CSSProperties}
            />
          ))}
          <g className="plbp-joints">
            {[[112, 330], [278, 330], [195, 216], [112, 532], [278, 532], [318, 150], [150, 258]].map(([cx, cy], index) => (
              <circle key={index} cx={cx} cy={cy} r="2.4" style={{ "--d": `${1.1 + index * 0.16}s` } as CSSProperties} />
            ))}
          </g>
        </svg>
        <span className="plbp-glow" />
      </div>
    );
  }
  if (variant === 3) {
    return (
      <div className="pla pla-modules" aria-hidden="true">
        <span className="pla-grid" />
        <div className="plm-win">
          {MODULE_PIECES.map((piece) => (
            <span
              key={piece.cls}
              className={`plm-piece ${piece.cls}`}
              style={{ "--fx": `${piece.fx}px`, "--fy": `${piece.fy}px`, "--fr": `${piece.fr}deg`, "--d": piece.delay } as CSSProperties}
            >
              <i />
            </span>
          ))}
          <span className="plm-scan" />
        </div>
        <span className="plm-glow" />
      </div>
    );
  }
  if (variant === 4) {
    return (
      <div className="pla pla-gears" aria-hidden="true">
        <span className="pla-grid" />
        <svg viewBox="0 0 390 640" preserveAspectRatio="xMidYMid slice" focusable="false">
          <circle className="plg-guide" cx="195" cy="272" r="104" />
          <circle className="plg-guide inner" cx="195" cy="272" r="52" />
          {GEARS.map((gear, index) => (
            <g
              key={index}
              className="plg-part"
              style={{ "--fx": `${gear.fx}px`, "--fy": `${gear.fy}px`, "--fr": `${gear.fr}deg`, "--d": gear.delay } as CSSProperties}
            >
              <g
                className="plg-spin"
                style={{
                  transformOrigin: `${gear.cx}px ${gear.cy}px`,
                  animationDuration: gear.dur,
                  animationDirection: gear.dir,
                }}
              >
                <polygon className="plg-gear" points={gearPoints(gear.cx, gear.cy, gear.outer, gear.root, gear.teeth)} />
                <circle className="plg-hole" cx={gear.cx} cy={gear.cy} r={gear.hole} />
                {Array.from({ length: gear.spokes }, (_, spoke) => {
                  const angle = (Math.PI * 2 * spoke) / gear.spokes;
                  return (
                    <line
                      key={spoke}
                      className="plg-spoke"
                      x1={gear.cx + Math.cos(angle) * (gear.hole + 3)}
                      y1={gear.cy + Math.sin(angle) * (gear.hole + 3)}
                      x2={gear.cx + Math.cos(angle) * (gear.root - 4)}
                      y2={gear.cy + Math.sin(angle) * (gear.root - 4)}
                    />
                  );
                })}
              </g>
            </g>
          ))}
          <g className="plg-sparks">
            {[[246, 232], [146, 326], [280, 318], [226, 366]].map(([cx, cy], index) => (
              <circle key={index} cx={cx} cy={cy} r="2" style={{ "--d": `${1.2 + index * 0.35}s` } as CSSProperties} />
            ))}
          </g>
        </svg>
        <span className="plg-glow" />
      </div>
    );
  }
  return (
    <div className="pla pla-layers" aria-hidden="true">
      <span className="pla-grid" />
      <span className="pll-rail left" />
      <span className="pll-rail right" />
      <span className="pll-base" />
      {LAYERS.map((layer, index) => (
        <span
          key={index}
          className="pll-layer"
          style={{ width: layer.width, bottom: layer.bottom, "--d": layer.delay } as CSSProperties}
        />
      ))}
      <span className="pll-beam" />
      <span className="pll-glow" />
    </div>
  );
}
