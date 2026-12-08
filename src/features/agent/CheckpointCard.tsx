import { History } from "lucide-react";
import type { CheckpointNotice } from "./checkpoint-cards";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Карточка чекпоинта живёт внутри ответа агента, который завершил запуск. Она не исчезает
 * при следующем сообщении и восстанавливается вместе с историей чата.
 *
 * Одна строка: что сохранено, номер точки и сколько файлов, а справа — два действия. Объяснение
 * «это точка истории, можно откатиться» убрано: карточка стоит под только что законченным
 * ответом, и человеку достаточно номера точки и самих кнопок.
 */
export function CheckpointCard({
  checkpoint,
  target,
  busy,
  onPrepare,
  onRollback,
  onCancel,
  onOpenChanges,
}: {
  checkpoint: CheckpointNotice;
  target?: { sha: string; shortSha: string };
  busy?: boolean;
  onPrepare: () => void;
  onRollback: () => void;
  onCancel: () => void;
  onOpenChanges?: () => void;
}) {
  const { t } = useI18n();
  return <div className="changes-card">
    <span className="changes-card-icon"><History size={13}/></span>
    <span className="changes-card-title">
      <strong>{target ? t("agent.checkpoint.rollbackTo", { sha: target.shortSha }) : t("agent.checkpoint.saved", { sha: checkpoint.shortSha })}</strong>
      {!target && checkpoint.filesChanged > 0 && <span className="changes-card-files">{t("agent.checkpoint.files", { count: checkpoint.filesChanged })}</span>}
    </span>
    <span className="changes-card-actions">
      {target
        ? <>
            <button type="button" className="ghost-button changes-card-rollback" onClick={onRollback} disabled={busy}>
              {t(busy ? "agent.checkpoint.rollingBack" : "agent.checkpoint.rollback")}
            </button>
            <button type="button" className="ghost-button changes-card-cancel" onClick={onCancel} disabled={busy}>{t("common.cancel")}</button>
          </>
        : <>
            <button type="button" className="ghost-button changes-card-rollback" onClick={onPrepare} disabled={busy}>{t("agent.checkpoint.rollbackNow")}</button>
            {onOpenChanges && <button type="button" className="ghost-button changes-card-open" onClick={onOpenChanges}>{t("agent.checkpoint.openHistory")}</button>}
          </>}
    </span>
  </div>;
}
