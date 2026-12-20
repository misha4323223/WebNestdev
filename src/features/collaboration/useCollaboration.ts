import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api";
import { getCollaboration, sendPresence, type CollaborationState, type ProjectRole } from "../../lib/collaboration-api";

const HEARTBEAT_MS = 12_000;

export type CollaborationController = {
  state: CollaborationState | null;
  error: string;
  loading: boolean;
  role: ProjectRole | null;
  readOnly: boolean;
  canEdit: boolean;
  isOwner: boolean;
  operation: CollaborationState["operation"];
  operationBusyForMe: boolean;
  onlineCount: number;
  membersCount: number;
  refresh: () => Promise<void>;
  setActiveFile: (path: string | null) => void;
};

/**
 * Присутствие и состояние совместной работы. Один heartbeat на рабочую область:
 * POST presence возвращает свежее состояние (участники, кто онлайн, занятая операция),
 * поэтому отдельный опрос GET не нужен. Пока вкладка скрыта, heartbeat молчит — через
 * TTL сервер сам убирает участника из онлайна.
 */
export function useCollaboration(projectId: string, active = true): CollaborationController {
  const [state, setState] = useState<CollaborationState | null>(null);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const stateRef = useRef<CollaborationState | null>(null);
  const activeFileRef = useRef<string | null>(null);
  const aliveRef = useRef(true);

  const apply = useCallback((next: CollaborationState | null) => {
    if (!aliveRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const pulse = useCallback(async () => {
    if (!projectId) return;
    const current = stateRef.current;
    const activity = current?.role === "viewer" ? "viewing" : "editing";
    try {
      const next = await sendPresence(projectId, { activity, file: activeFileRef.current });
      apply(next);
      setError("");
      setUnavailable(false);
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 404 || failure.status === 403)) {
        // Маршрут недоступен или пользователь потерял доступ: не показываем чужие данные,
        // интерфейс вернётся к обычному режиму, а сервер всё равно проверит права.
        if (failure.status === 403) setError(failure.message);
        else setUnavailable(true);
        apply(null);
        return;
      }
      if (!current) {
        // Первый heartbeat не прошёл — пробуем хотя бы чтение состояния.
        try {
          const next = await getCollaboration(projectId);
          apply(next);
          setUnavailable(false);
        } catch {
          setUnavailable(true);
        }
      }
    }
  }, [projectId, apply]);

  const refresh = useCallback(async () => {
    await pulse();
  }, [pulse]);

  useEffect(() => {
    aliveRef.current = true;
    stateRef.current = null;
    setState(null);
    setError("");
    setUnavailable(false);
    activeFileRef.current = null;
    if (!projectId) return;
    void pulse();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void pulse();
    }, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pulse();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
    // active is intentionally not a dependency: heartbeat stays mounted, visibility governs traffic.
  }, [projectId, pulse, active]);

  const setActiveFile = useCallback((path: string | null) => {
    activeFileRef.current = path;
  }, []);

  const role = state?.role ?? null;
  const readOnly = role === "viewer";
  const canEdit = !unavailable && role !== "viewer";
  const isOwner = role === "owner";
  const operation = state?.operation ?? null;
  const operationBusyForMe = Boolean(operation && state && operation.userId !== state.me.userId);
  const onlineCount = state?.online.length ?? 0;
  const membersCount = state?.members.length ?? 1;

  return {
    state,
    error,
    loading: state === null && !error && !unavailable,
    role,
    readOnly,
    canEdit,
    isOwner,
    operation,
    operationBusyForMe,
    onlineCount,
    membersCount,
    refresh,
    setActiveFile,
  };
}
