import { deleteProjectArchive } from "../storage/project-archive.js";
import type { JobHandlerResult } from "../jobs/worker.js";
import type { JobRecord } from "../jobs/store.js";

/**
 * Фоновая уборка после удаления аккаунта (`account.delete`).
 *
 * Каталог проекта, его `snapshot` и файлы сайта убирает синхронное удаление — там это часть
 * одной транзакции представления. Холодный архив и медиа лежат в бакете отдельными объектами:
 * их удаление — сетевые вызовы, и держать из-за них ответ админки нельзя. Поэтому в очереди
 * лежит только список id: сами записи проектов к этому моменту уже удалены.
 *
 * Повторное выполнение безопасно: у удалённого объекта нет записи архива, и функция просто
 * ничего не делает.
 */
export async function runAccountDeletionJob(job: JobRecord): Promise<JobHandlerResult> {
  const projectIds = readProjectIds(job.payloadJson);
  let done = 0;
  for (const projectId of projectIds) {
    try {
      await deleteProjectArchive(projectId, job.userId);
    } catch (error) {
      // Один осиротевший архив не должен останавливать удаление остальных: он оплачивается,
      // но не блокирует учётную запись. Причину видно в логе задания.
      console.warn("[jobs] архив удалённого проекта " + projectId + " не удалён", error);
    }
    done += 1;
  }
  return { done, total: projectIds.length, resultJson: JSON.stringify({ archives: done }) };
}

function readProjectIds(payloadJson: string): string[] {
  if (!payloadJson) return [];
  try {
    const parsed = JSON.parse(payloadJson) as { projectIds?: unknown };
    if (!Array.isArray(parsed.projectIds)) return [];
    return [...new Set(parsed.projectIds.filter((value): value is string => typeof value === "string" && value.length > 0))];
  } catch {
    return [];
  }
}
