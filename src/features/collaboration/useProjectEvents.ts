import { useEffect, useRef } from "react";
import { createAgentSocket, fetchWsTicket } from "../../lib/agent-socket";

export type ProjectEvent = {
  type: string;
  conversationId?: string;
  reason?: string;
  projectId?: string;
  running?: boolean;
  actor?: { id: string; email: string };
  error?: string;
  code?: string;
};

const PING_MS = 20_000;
const RECONNECT_MAX_MS = 10_000;

/**
 * Живые события проекта для совместной работы. Один WebSocket на открытую рабочую область:
 * тот же `/ws?projectId=...`, что и у запуска агента, но без запуска — только подписка
 * `collab.subscribe`. Сервер присылает события об изменениях чата и занятости операций,
 * а участник сам перечитывает сессию. Так второй человек видит новые сообщения без
 * обновления страницы.
 */
export function useProjectEvents(projectId: string, active: boolean, onEvent: (event: ProjectEvent) => void) {
  const callbackRef = useRef(onEvent);
  callbackRef.current = onEvent;

  useEffect(() => {
    if (!projectId || !active) return;
    let stopped = false;
    let fatal = false;
    let attempt = 0;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const clearTimers = () => {
      if (reconnectTimer !== null) { window.clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (pingTimer !== null) { window.clearInterval(pingTimer); pingTimer = null; }
    };

    const connect = () => {
      if (stopped || fatal || socket) return;
      const ws = createAgentSocket(projectId, raw => {
        if (raw.type === "collab.subscribed" || raw.type === "collab.pong") return;
        if (raw.type === "collab.error") {
          // Нет доступа или проекта: переподключаться бессмысленно до смены проекта/входа.
          fatal = raw.code === "NOT_FOUND" || raw.code === "UNAUTHENTICATED" || raw.code === "PROJECT_MISMATCH";
          return;
        }
        callbackRef.current(raw as ProjectEvent);
      }, () => {});
      socket = ws;
      ws.addEventListener("open", () => {
        if (stopped) { try { ws.close(1000, "detach"); } catch {} return; }
        // Первое сообщение обязано нести короткоживущий тикет, иначе сервер закроет сокет.
        void fetchWsTicket().then(ticket => {
          if (stopped || socket !== ws || ws.readyState !== WebSocket.OPEN) return;
          attempt = 0;
          ws.send(JSON.stringify({ type: "collab.subscribe", projectId, ticket }));
          pingTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "collab.ping" }));
          }, PING_MS);
        }).catch(() => {
          // Тикет не выдан (сеть или сессия): закрываем сокет, reconnect решит, пробовать ли снова.
          try { ws.close(); } catch {}
        });
      });
      ws.addEventListener("close", event => {
        if (pingTimer !== null) { window.clearInterval(pingTimer); pingTimer = null; }
        if (socket === ws) socket = null;
        if (stopped || fatal) return;
        if (event.code === 1008) return;
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, Math.min(RECONNECT_MAX_MS, 1000 * attempt));
      });
    };

    connect();
    const retry = () => { if (document.visibilityState === "visible" && !socket) connect(); };
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("online", retry);
    return () => {
      stopped = true;
      clearTimers();
      document.removeEventListener("visibilitychange", retry);
      window.removeEventListener("online", retry);
      const ws = socket;
      socket = null;
      if (ws) try { ws.close(1000, "detach"); } catch {}
    };
  }, [projectId, active]);
}
