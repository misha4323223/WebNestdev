import { File, Folder } from "lucide-react";
import type { CSSProperties } from "react";

/**
 * Дерево проекта, пока рабочая папка едет из бакета.
 *
 * Строки появляются по мере загрузки: сколько байт приехало — столько строк показано. Возле
 * последней строки мигает светлая каретка, как в редакторе, поэтому видно, что процесс жив,
 * даже если скорость сети упала. Строки скрыты, но место занимают: карточка не прыгает по высоте.
 */

const ROWS: { depth: number; name: string; folder?: boolean }[] = [
  { depth: 0, name: "src", folder: true },
  { depth: 1, name: "App.tsx" },
  { depth: 1, name: "main.tsx" },
  { depth: 0, name: "public", folder: true },
  { depth: 0, name: "package.json" },
  { depth: 0, name: "vite.config.ts" },
  { depth: 0, name: "README.md" },
];

export function WorkspaceWakeTree({ value, settled = false }: {
  /** Доля готового: 0…1. */
  value: number;
  /** Файлы уже скачаны: показаны все строки. */
  settled?: boolean;
}) {
  const safe = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const shown = settled ? ROWS.length : Math.round(safe * ROWS.length);
  return (
    <div className={`wake-tree${settled ? " wake-tree--settled" : ""}`} aria-hidden="true">
      {ROWS.map((row, index) => {
        const visible = index < shown;
        return (
          <span
            key={row.name}
            className={
              "wake-tree__row" +
              (visible ? " is-in" : "") +
              (visible && index === shown - 1 ? " is-current" : "")
            }
            style={{ "--depth": row.depth, "--delay": `${(index * 0.05).toFixed(2)}s` } as CSSProperties}
          >
            <span className="wake-tree__caret" />
            {row.folder
              ? <Folder size={11} className="wake-tree__icon" />
              : <File size={11} className="wake-tree__icon" />}
            <span className="wake-tree__name">{row.name}</span>
          </span>
        );
      })}
    </div>
  );
}
