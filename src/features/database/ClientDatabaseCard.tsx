import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Check, Database, Lock, RefreshCw } from "lucide-react";
import { bytesLabel } from "../../lib/billing-api";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  connectClientDatabase,
  disconnectClientDatabase,
  getClientDatabase,
  type ClientDatabaseStatus,
} from "../../lib/client-database-api";

/**
 * Карточка встроенной базы в настройках аккаунта.
 *
 * База принадлежит аккаунту, а строка подключения живёт в секретах конкретного проекта.
 * Поэтому настройка всегда показывает текущий проект и не притворяется, что база уже
 * существует: до первого подключения это только доступная возможность.
 */
export function ClientDatabaseCard({
  projectId,
  projectName,
  onUpgrade,
}: {
  projectId?: string;
  projectName?: string;
  onUpgrade: () => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<ClientDatabaseStatus | null>(null);
  const [loading, setLoading] = useState(Boolean(projectId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const reload = useCallback(async () => {
    if (!projectId) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      setStatus(await getClientDatabase(projectId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("cdb.errorStatus"));
    } finally {
      setLoading(false);
    }
  }, [projectId, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function connect() {
    if (!projectId || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await connectClientDatabase(projectId);
      setNotice(t("cdb.connectedNotice", { project: projectName || t("cdb.currentProject") }));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("cdb.errorConnect"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!projectId || busy) return;
    if (!window.confirm(t("cdb.confirmDisconnect", { project: projectName || t("cdb.currentProject") }))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await disconnectClientDatabase(projectId);
      setNotice(t("cdb.disconnectedNotice"));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("cdb.errorDisconnect"));
    } finally {
      setBusy(false);
    }
  }

  const active = status?.available === true ? status : null;
  const included = active !== null && active.limitBytes > 0;
  const provisioned = active?.provisioned === true;
  const usedPercent = active && active.limitBytes > 0
    ? Math.min(100, Math.round(active.usedBytes / active.limitBytes * 100))
    : 0;
  const state = !projectId
    ? t("cdb.state.choose")
    : loading
      ? t("cdb.state.checking")
      : !active
        ? t("cdb.state.unavailable")
        : !included
          ? t("cdb.state.needPlus")
          : provisioned
            ? t("cdb.state.connected")
            : t("cdb.state.disconnected");

  return <div className={"client-db-card" + (provisioned ? " is-connected" : "") + (!included && active ? " is-locked" : "")}>
    <div className="client-db-head">
      <span className="client-db-mark"><Database size={19}/></span>
      <div className="client-db-heading">
        <strong>{t("cdb.title")}</strong>
        <small>{t("cdb.subtitle")}</small>
      </div>
      <div className="client-db-head-tools">
        <span className={"client-db-state" + (provisioned ? " ok" : "")}>{state}</span>
        {projectId && <button type="button" className="client-db-refresh" disabled={busy || loading} onClick={() => void reload()} title={t("cdb.refreshTitle")} aria-label={t("cdb.refreshTitle")}><RefreshCw size={13}/></button>}
      </div>
    </div>

    {!projectId && <p className="account-muted client-db-empty">{t("cdb.chooseProject")}</p>}
    {projectId && loading && <p className="account-muted client-db-empty">{t("cdb.checking")}</p>}
    {error && <div className="settings-error">{error}</div>}
    {projectId && !loading && status?.available === false && <div className="client-db-notice">
      <Lock size={14}/>
      <span>{t("cdb.notEnabled", { reason: status.reason })}</span>
    </div>}

    {projectId && !loading && active && !included && <>
      <div className="client-db-notice">
        <Lock size={14}/>
        <span>{t("cdb.locked")}</span>
      </div>
      <div className="client-db-actions">
        {/* Кнопка на месте, но неактивна: на «Старте» встроенной базы нет, и нажатие не должно
            выглядеть как возможное действие. */}
        <button type="button" className="send-button client-db-connect" disabled title={t("cdb.lockedTitle")}>{t("cdb.connect")}</button>
        <button type="button" className="ghost-button" onClick={onUpgrade}>{t("cdb.viewPlans")} <ArrowRight size={13}/></button>
      </div>
    </>}

    {projectId && !loading && active && included && <>
      <div className="client-db-status">
        <div><span>{t("cdb.project")}</span><strong>{projectName || t("cdb.currentProjectName")}</strong></div>
        <div><span>{t("cdb.connection")}</span><strong>{t("cdb.connectionValue")}</strong></div>
        <div><span>{t("cdb.used")}</span><strong>{t("cdb.usedValue", { used: bytesLabel(active.usedBytes), limit: bytesLabel(active.limitBytes) })}</strong></div>
        <div className="client-db-meter" aria-hidden="true"><span style={{ width: `${Math.max(2, usedPercent)}%` }}/></div>
        <small className="client-db-role">{t("cdb.role", { role: active.role })}{active.readOnly ? t("cdb.readOnly") : ""}</small>
      </div>
      {!active.reachable && <div className="client-db-notice"><RefreshCw size={14}/><span>{t("cdb.unreachable", { error: active.error || t("cdb.unreachableFallback") })}</span></div>}
      {active.readOnly && <div className="client-db-notice"><Lock size={14}/><span>{t("cdb.readOnlyNotice")}</span></div>}
      <div className="client-db-actions">
        {!provisioned
          ? <button type="button" className="send-button client-db-connect" disabled={busy || !active.reachable} onClick={() => void connect()}>
              {busy ? t("cdb.connecting") : t("cdb.connect")}
            </button>
          : <span className="client-db-connected"><Check size={13}/> {t("cdb.inSecrets")}</span>}
        {provisioned && <button type="button" className="ghost-button client-db-disconnect" disabled={busy} onClick={() => void disconnect()}>{t("cdb.disconnectFromProject")}</button>}
      </div>
      {!provisioned && <p className="account-muted client-db-footnote">{t("cdb.footnoteCreate")}</p>}
      {provisioned && <p className="account-muted client-db-footnote">{t("cdb.footnoteOne")}</p>}
    </>}

    {notice && <div className="settings-status client-db-notice"><Check size={13}/><span>{notice}</span></div>}
  </div>;
}
