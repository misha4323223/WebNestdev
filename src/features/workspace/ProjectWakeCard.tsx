import { WorkspaceWakeTree } from "./WorkspaceWakeTree";
import type { WakeProgress } from "./useProjectWake";

/** Мегабайты без лишнего нуля: «340 МБ» читается лучше, чем «340.0 МБ». */
function megabytes(bytes: number) {
  const value = bytes / 1048576;
  return (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10).toString();
}

function stageText(phase: WakeProgress["phase"]) {
  if (phase === "downloading") return "Скачиваем архив проекта";
  if (phase === "unpacking") return "Распаковываем файлы";
  return "Проверяем проект";
}

/** Карточка вместо панелей, пока рабочая папка едет из бакета и распаковывается. */
export function ProjectWakeCard({
  progress,
  error,
  onRetry,
}: {
  progress: WakeProgress;
  error: string;
  onRetry: () => void;
}) {
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
  const value = progress.total > 0 ? progress.done / progress.total : 0;
  const settled = !error && (progress.phase === "unpacking" || percent >= 100);
  return (
    <div className="project-wake" role="status" aria-live="polite">
      <div className="project-wake-card">
        <WorkspaceWakeTree value={value} settled={settled} />
        <strong>{error ? "Не удалось подготовить рабочее пространство" : "Подготовка рабочего пространства"}</strong>
        {!error && <span className="project-wake-stage">{stageText(progress.phase)}</span>}
        {!error && progress.total > 0 && (
          <>
            <span className="project-wake-bytes">
              {megabytes(progress.done)} из {megabytes(progress.total)} МБ · {percent}%
            </span>
            <div
              className="project-wake-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label="Подготовка рабочего пространства"
            >
              <span style={{ width: percent + "%" }} />
            </div>
          </>
        )}
        {error && <div className="project-wake-error">{error}</div>}
        {error && (
          <button className="ghost-button" onClick={onRetry}>
            Повторить
          </button>
        )}
      </div>
    </div>
  );
}
