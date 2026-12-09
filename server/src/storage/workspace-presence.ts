import { stat } from "node:fs/promises";

/**
 * Состояние рабочей папки проекта перед снятием snapshot.
 *
 * Отсутствие каталога значит две разные вещи, и путать их нельзя: у проекта холодного яруса его
 * нет по определению, а у активного — это потеря работы. Планировщик snapshot раньше видел только
 * исключение «Рабочая папка проекта не найдена» и считал ошибкой оба случая: 19 ложных строк в
 * каждом проходе и настоящая потеря, утонувшая в том же счётчике.
 */
export type WorkspacePresence = "present" | "archived" | "lost";

/**
 * `archived` — функция чтения отметки холодного яруса: проверка не должна знать, лежит ли она в
 * базе или в файле. Её ошибка считается «отметки нет»: потеря работы важнее, чем форма чтения.
 */
export async function workspacePresence(
  root: string,
  archived: () => Promise<unknown>,
): Promise<WorkspacePresence> {
  if ((await stat(root).catch(() => null))?.isDirectory()) return "present";
  return (await archived().catch(() => null)) ? "archived" : "lost";
}
