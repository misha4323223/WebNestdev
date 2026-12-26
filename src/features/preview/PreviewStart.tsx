import { useI18n } from "../../lib/i18n/use-i18n";
import type { PreviewStartProgress } from "../../lib/types";
import { PreviewLoaderArt, type PreviewLoaderVariant } from "./PreviewLoaderArt";

/** Доля полосы для каждого этапа: текст не нужен, движение само показывает прогресс. */
export const PREVIEW_START_PERCENT: Record<PreviewStartProgress["phase"], number> = {
  checking: 8,
  installing: 34,
  building: 66,
  starting: 88,
  waiting: 96,
};

/**
 * Экран запуска вместо пустого кадра: человек видит, на каком этапе сейчас preview, а не
 * решает, что кнопка не сработала, и не жмёт её второй раз. Заставка занимает всю панель,
 * а полоса прогресса и подпись простоя лежат поверх неё внизу.
 */
export function StartProgress({
  progress,
  variant = 1,
  idleLabelOverride,
  className = "",
}: {
  progress?: PreviewStartProgress;
  variant?: PreviewLoaderVariant;
  idleLabelOverride?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const percent = progress ? PREVIEW_START_PERCENT[progress.phase] : 6;
  // Видимого текста нет: этапы читаются движением полосы, а для экранного диктора
  // состояние остаётся в aria-label — человек не теряет обратную связь.
  const label = progress ? progress.message + (progress.detail ? ". " + progress.detail : "") : t("preview.startProgress");
  // Контейнер — режим «Премиума»: его останавливает короткий таймер. Статика и статика
  // с функциями (hybrid) живут дольше, поэтому подпись должна совпадать с фактическим таймером.
  const idleLabel = idleLabelOverride ?? (progress?.mode === "container" ? t("preview.idleContainer") : progress?.mode ? t("preview.idleOther") : "");
  return (
    <div className={"preview-starting" + (className ? " " + className : "")} role="status" aria-live="polite" aria-label={label}>
      <PreviewLoaderArt variant={variant} />
      <div className="preview-start-overlay">
        <div className="preview-start-track" aria-hidden="true">
          <span className="preview-start-fill" style={{ width: percent + "%" }} />
        </div>
        {idleLabel && <span className="preview-start-note">{idleLabel}</span>}
      </div>
    </div>
  );
}
