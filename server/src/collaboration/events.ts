/**
 * События проекта для живого обновления совместной работы.
 *
 * Подписчики — WebSocket-соединения участников, которые подключены к сокету
 * `/ws?projectId=...` с сообщением `collab.subscribe`. Все проектные запросы и сокет
 * одного проекта обслуживает нода-владелец (owner-routing), поэтому шина живёт в памяти
 * процесса: пересылать события между нодами не нужно.
 *
 * События не хранятся: если участник был офлайн, он получит актуальное состояние чата
 * обычным GET при следующем событии или открытии проекта.
 */

export type ProjectEvent = {
  type: string;
  [key: string]: unknown;
};

type ProjectEventListener = (event: ProjectEvent) => void;

const listenersByProject = new Map<string, Set<ProjectEventListener>>();

export function subscribeProjectEvents(projectId: string, listener: ProjectEventListener): () => void {
  if (!projectId) return () => {};
  let listeners = listenersByProject.get(projectId);
  if (!listeners) {
    listeners = new Set();
    listenersByProject.set(projectId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = listenersByProject.get(projectId);
    if (!current) return;
    current.delete(listener);
    if (!current.size) listenersByProject.delete(projectId);
  };
}

export function publishProjectEvent(projectId: string, event: ProjectEvent): void {
  if (!projectId) return;
  const listeners = listenersByProject.get(projectId);
  if (!listeners?.size) return;
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // Сломанный подписчик не должен мешать остальным участникам и запуску агента.
    }
  }
}

/** Сколько соединений слушают проект. Нужно для тестов и диагностики. */
export function projectEventSubscriberCount(projectId: string): number {
  return listenersByProject.get(projectId)?.size ?? 0;
}

/** Только для тестов: забыть все подписки процесса. */
export function resetProjectEventsForTests(): void {
  listenersByProject.clear();
}
