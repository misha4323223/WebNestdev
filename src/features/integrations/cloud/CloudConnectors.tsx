import { useEffect, useState } from "react";
import { useI18n } from "../../../lib/i18n/use-i18n";
import { CLOUD_PROVIDERS } from "./catalog";
import { CloudCard, type CloudConnectionState } from "./CloudCard";

type StatusResponse = {
  providers?: Array<{ id: string; connected: boolean; account: string | null; allowWrites?: boolean }>;
};

type WritesResponse = { error?: string; allowWrites?: boolean };

/**
 * Все облака одной колонкой. Статусы читаются одним запросом: карточкам нужен только факт
 * «подключено / кто / разрешены ли изменения», а отдельные запросы при открытии вкладки —
 * лишняя работа.
 *
 * Разрешение на изменения меняется отдельным запросом, потому что это решение пользователя,
 * а не часть ключа: карточка показывает его состояние и сразу откатывает переключатель, если
 * сервер отказал.
 */
export function CloudConnectors({ locked = false }: { locked?: boolean }) {
  const { t } = useI18n();
  const [states, setStates] = useState<Record<string, CloudConnectionState>>({});
  const [writesBusy, setWritesBusy] = useState<string | null>(null);
  const [refreshBusy, setRefreshBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/cloud")
      .then(response => response.json() as Promise<StatusResponse>)
      .then(data => {
        if (!active) return;
        const next: Record<string, CloudConnectionState> = {};
        for (const item of data.providers ?? []) {
          next[item.id] = { connected: item.connected, account: item.account, allowWrites: item.allowWrites ?? false };
        }
        setStates(next);
      })
      .catch(() => { if (active) setError(t("integrations.cloud.errorStatus")); });
    return () => { active = false; };
  }, [t]);

  async function refresh(id: string) {
    setRefreshBusy(id);
    setError("");
    try {
      const response = await fetch("/api/cloud/" + id + "/refresh", { method: "POST" });
      const data = await response.json() as { error?: string; account?: string | null };
      if (!response.ok) throw new Error(data.error ?? t("integrations.errRefreshData"));
      setStates(current => ({
        ...current,
        [id]: { ...(current[id] ?? { connected: true, allowWrites: false }), connected: true, account: data.account ?? null },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("integrations.errRefreshData"));
    } finally {
      setRefreshBusy(null);
    }
  }

  async function toggleWrites(id: string, allowWrites: boolean) {
    setWritesBusy(id);
    setError("");
    try {
      const response = await fetch("/api/cloud/" + id + "/writes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowWrites }),
      });
      const data = await response.json() as WritesResponse;
      if (!response.ok) throw new Error(data.error ?? t("integrations.errWrites"));
      const allowed = data.allowWrites ?? allowWrites;
      setStates(current => ({
        ...current,
        [id]: { ...(current[id] ?? { connected: true, account: null, allowWrites: false }), allowWrites: allowed },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("integrations.errWrites"));
    } finally {
      setWritesBusy(null);
    }
  }

  return <div className="cloud-list">
    {error && <div className="connector-notice">{error}</div>}
    {CLOUD_PROVIDERS.map(provider => <CloudCard
      key={provider.id}
      provider={provider}
      state={states[provider.id]}
      onChanged={next => setStates(current => ({
        ...current,
        [provider.id]: { ...(current[provider.id] ?? { allowWrites: false }), ...next },
      }))}
      onToggleWrites={allowed => void toggleWrites(provider.id, allowed)}
      writesBusy={writesBusy === provider.id}
      onRefresh={() => void refresh(provider.id)}
      refreshing={refreshBusy === provider.id}
      locked={locked}
    />)}
  </div>;
}
