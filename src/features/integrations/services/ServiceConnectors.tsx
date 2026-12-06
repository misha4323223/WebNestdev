import { useEffect, useState } from "react";
import { KeyCard, type KeyConnectionState } from "../KeyCard";
import { SERVICE_CATEGORIES, SERVICES } from "./catalog";

type ServiceStatus = {
  id: string;
  name: string;
  category: string;
  connected: boolean;
  account: string | null;
  verification: "check" | "store";
  env: string[];
};

type StatusResponse = { services?: ServiceStatus[] };

/**
 * Сервисы, которые подключаются ключом: файлы, почта, оплата, аналитика, AI, карты, CRM,
 * поддержка, доставка, учёт, SMS и защита. Карточка та же,
 * что у облаков и регистраторов; различие — в подписи: у сервисов без проверки честно написано,
 * что ключ сохраняется без неё, и почему.
 */
export function ServiceConnectors({ freePlan = false }: { freePlan?: boolean }) {
  const [statuses, setStatuses] = useState<Record<string, ServiceStatus>>({});
  const [states, setStates] = useState<Record<string, KeyConnectionState>>({});
  const [refreshBusy, setRefreshBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/services")
      .then(response => response.json() as Promise<StatusResponse>)
      .then(data => {
        if (!active) return;
        const nextStatuses: Record<string, ServiceStatus> = {};
        const nextStates: Record<string, KeyConnectionState> = {};
        for (const item of data.services ?? []) {
          nextStatuses[item.id] = item;
          nextStates[item.id] = { connected: item.connected, account: item.account };
        }
        setStatuses(nextStatuses);
        setStates(nextStates);
      })
      .catch(() => { if (active) setError("Не удалось получить состояние сервисов"); });
    return () => { active = false; };
  }, []);

  async function refresh(id: string) {
    setRefreshBusy(id);
    setError("");
    try {
      const response = await fetch("/api/services/" + id + "/refresh", { method: "POST" });
      const data = await response.json() as { error?: string; account?: string | null };
      if (!response.ok) throw new Error(data.error ?? "Не удалось обновить данные");
      setStates(current => ({
        ...current,
        [id]: { ...(current[id] ?? { connected: true }), connected: true, account: data.account ?? null },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось обновить данные");
    } finally {
      setRefreshBusy(null);
    }
  }

  return <div className="cloud-list">
    {error && <div className="connector-notice">{error}</div>}
    {SERVICE_CATEGORIES.map(category => {
      // На бесплатном тарифе открыто только S3-хранилище. Остальные категории остаются видны,
      // но карточки в них неактивны: человек понимает, что сервис есть, и что даст тариф.
      const locked = freePlan && category.id !== "storage";
      const services = SERVICES.filter(service => service.category === category.id);
      if (!services.length) return null;
      return <div className="service-group" key={category.id}>
        <div className="connectors-label">{category.name.toUpperCase()}</div>
        <p className="connector-fineprint">{category.note}</p>
        {services.map(service => {
          const status = statuses[service.id];
          const checking = status ? status.verification === "check" : true;
          return <KeyCard
            key={service.id}
            provider={service}
            state={states[service.id]}
            onChanged={next => setStates(current => ({ ...current, [service.id]: next }))}
            endpoint="/api/services"
            locked={locked}
            fineprint={checking
              ? "Ключ проверяется до сохранения, шифруется на сервере и не возвращается в браузер. "
              : "Проверка недоступна: ключи шифруются на сервере и не возвращаются в браузер. "}
            {...(checking && status?.connected ? { onRefresh: () => void refresh(service.id), refreshing: refreshBusy === service.id } : {})}
          />;
        })}
      </div>;
    })}
    <p className="connector-fineprint">
      {freePlan
        ? "Ключи сервиса переносятся в переменные окружения проекта по команде агента — значения не попадают ни в чат, ни в браузер. Остальные сервисы открываются на платных тарифах."
        : "Ключи сервиса переносятся в переменные окружения проекта по команде агента — значения не попадают ни в чат, ни в браузер."}
    </p>
  </div>;
}
