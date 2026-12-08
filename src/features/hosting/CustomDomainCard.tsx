import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Check, Copy, ExternalLink, Globe2, Info, Loader2, LockKeyhole,
  RefreshCw, Server, ShieldCheck, Trash2,
} from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  addCustomDomain, checkCustomDomain, getCustomDomains, removeCustomDomain,
  setCanonicalCustomDomain, type CustomDomain, type CustomDomainCheck, type CustomDomainState,
  type CustomDomainStatus,
} from "../../lib/custom-domains-api";

type DomainGroup = {
  id: string;
  domains: CustomDomain[];
  canonical: CustomDomain;
};

const STATUS_KEYS: Record<CustomDomainStatus, MessageKey> = {
  pending_dns: "domain.status.pendingDns",
  verified: "domain.status.verified",
  configuring: "domain.status.configuring",
  issuing_certificate: "domain.status.issuing",
  active: "domain.status.active",
  error: "domain.status.error",
};

/**
 * Свой домен — отдельный мастер внутри «Публикации». Он не прячет DNS-записи за кнопкой
 * «показать»: без них подключение невозможно, а копирование — основная операция.
 * Статусы Caddy/Let’s Encrypt приходят с сервера; панель только показывает их и повторяет
 * проверку, пока домен не станет активным.
 */
export function CustomDomainCard({
  projectId,
  enabled,
  limit,
}: {
  projectId: string;
  enabled: boolean;
  limit: number;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<CustomDomainState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [hostname, setHostname] = useState("");
  const [includeWww, setIncludeWww] = useState(true);
  const [copied, setCopied] = useState("");
  const [checks, setChecks] = useState<CustomDomainCheck[] | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await getCustomDomains(projectId);
      setState(next);
      setError("");
    } catch (caught) {
      if (!quiet) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!enabled) return;
    setHostname("");
    setIncludeWww(true);
    setChecks(null);
    setState(null);
    setError("");
    void load();
  }, [enabled, load]);

  const groups = useMemo<DomainGroup[]>(() => {
    const byGroup = new Map<string, CustomDomain[]>();
    for (const domain of state?.domains ?? []) {
      byGroup.set(domain.groupId, [...(byGroup.get(domain.groupId) ?? []), domain]);
    }
    return [...byGroup.entries()].map(([id, domains]) => ({
      id,
      domains,
      canonical: domains.find(domain => domain.isCanonical) ?? domains[0],
    }));
  }, [state]);

  const mergeDomains = useCallback((next: CustomDomain[]) => {
    setState(current => current
      ? { ...current, domains: current.domains.map(domain => next.find(item => item.id === domain.id) ?? domain) }
      : current);
  }, []);

  const run = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    setError("");
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const check = useCallback(async (group: DomainGroup, quiet = false) => {
    if (!quiet) setBusy("check-" + group.id);
    if (!quiet) setError("");
    try {
      const result = await checkCustomDomain(projectId, group.domains[0].id);
      mergeDomains(result.domains);
      setChecks(result.checks);
      if (!quiet) {
        const failed = result.checks.find(item => !item.txt.allowed || !item.traffic.allowed || !item.caa.allowed);
        if (failed) {
          setError(failed.txt.reason || failed.traffic.reason || failed.caa.reason || t("domain.dnsNotConfirmed"));
        }
      }
    } catch (caught) {
      if (!quiet) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!quiet) setBusy("");
    }
  }, [mergeDomains, projectId, t]);

  // DNS может обновиться не сразу. Пока есть незавершённая группа, повторяем проверку
  // не чаще раза в 8 секунд; после active опрос прекращается. Когда сертификат уже
  // выпускается, DNS-проверка не нужна (и она сбрасывала бы issuing в configuring):
  // читаем только статус домена, пока активация не закончится.
  const waiting = groups.some(group => group.domains.some(domain =>
    domain.status === "pending_dns" || domain.status === "verified"
    || domain.status === "configuring" || domain.status === "issuing_certificate"));
  const issuing = groups.some(group => group.domains.some(domain => domain.status === "issuing_certificate"));
  useEffect(() => {
    if (!waiting || busy || loading || !enabled || document.visibilityState !== "visible") return;
    if (issuing) {
      const timer = window.setTimeout(() => void load(true), 3000);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      const group = groups.find(item => item.domains.some(domain => domain.status !== "active"));
      if (group) void check(group, true);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [busy, check, enabled, groups, issuing, load, loading, waiting]);

  const add = () => {
    const value = hostname.trim();
    if (!value) {
      setError(t("domain.errorEmpty"));
      return;
    }
    void run("add", async () => {
      await addCustomDomain(projectId, value, includeWww);
      setHostname("");
      setChecks(null);
      await load(true);
    });
  };

  const makeCanonical = (domain: CustomDomain) => {
    void run("canonical-" + domain.id, async () => {
      await setCanonicalCustomDomain(projectId, domain.id);
      await load(true);
    });
  };

  const remove = (group: DomainGroup) => {
    if (!window.confirm(t("domain.confirmRemove", { host: group.canonical.displayHostname }))) return;
    void run("remove-" + group.id, async () => {
      await removeCustomDomain(projectId, group.canonical.id);
      setChecks(null);
      await load(true);
    });
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      window.setTimeout(() => setCopied(""), 1500);
    } catch {
      setError(t("domain.copyFailed"));
    }
  };

  if (!enabled) return null;

  const allActive = groups.length > 0 && groups.every(group => group.domains.every(domain => domain.status === "active"));
  const httpsPending = groups.some(group => group.domains.some(domain =>
    domain.status === "configuring" || domain.status === "issuing_certificate"
    || domain.certificateStatus === "issuing" || domain.certificateStatus === "error"));
  // 4 — все шаги завершены: иначе активный HTTPS оставался бы жёлтым даже у работающего домена.
  const currentStep = groups.length === 0 ? 1 : allActive ? 4 : httpsPending ? 3 : 2;
  const steps = [
    { number: 1, label: t("domain.step.domain") },
    { number: 2, label: t("domain.step.dns") },
    { number: 3, label: t("domain.step.https") },
  ];
  const statusText = (status: CustomDomainStatus) => t(STATUS_KEYS[status]);

  return <section className="custom-domain-card">
    <div className="custom-domain-head">
      <div>
        <span className="hosting-kicker">{t("domain.kicker")}</span>
        <h3><Globe2 size={16}/> {t("domain.title")}</h3>
        <p>{t("domain.textBefore")} <code>www</code>{t("domain.textAfter")}</p>
      </div>
      <span className="domain-plan-badge"><LockKeyhole size={11}/> {t("domain.planBadge")}</span>
    </div>

    <div className="domain-steps" aria-label={t("domain.stepsLabel")}>
      {steps.map(step => <div
        className={"domain-step " + (allActive || step.number < currentStep ? "done " : "") + (!allActive && step.number === currentStep ? "active" : "")}
        key={step.number}
      >
        <span>{step.number < currentStep ? <Check size={10}/> : step.number}</span>
        {step.label}
      </div>)}
    </div>

    {error ? <div className="hosting-alert error"><AlertTriangle size={14}/><span>{error}</span></div> : null}

    {loading && !state ? <div className="domain-loading"><Loader2 size={16} className="spin"/> {t("domain.loading")}</div> : null}

    {state && limit === 0 && groups.length === 0 ? <div className="domain-locked">
      <LockKeyhole size={20}/>
      <div>
        <strong>{t("domain.lockedTitle")}</strong>
        <p>{t("domain.lockedText")}</p>
      </div>
    </div> : null}

    {state && groups.length === 0 && limit > 0 ? <div className="domain-add">
      <div className="domain-add-title"><Server size={14}/><strong>{t("domain.addTitle")}</strong></div>
      <p>{t("domain.addTextBefore")} <code>www</code> {t("domain.addTextAfter")}</p>
      <div className="domain-form-row">
        <input
          value={hostname}
          onChange={event => setHostname(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
          placeholder="example.ru"
          maxLength={253}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          aria-label={t("domain.fieldLabel")}
          disabled={Boolean(busy)}
        />
        <button className="primary-button" onClick={add} disabled={Boolean(busy) || !hostname.trim()}>
          {busy === "add" ? <Loader2 size={13} className="spin"/> : <Globe2 size={13}/>} {t("domain.connect")}
        </button>
      </div>
      <label className="domain-check">
        <input type="checkbox" checked={includeWww} onChange={event => setIncludeWww(event.target.checked)} disabled={Boolean(busy)}/>
        <span>{t("domain.addWww")} <code>www.{hostname.trim() || "example.ru"}</code></span>
      </label>
      <small>{t("domain.addHint")}</small>
    </div> : null}

    {state && groups.length > 0 ? <div className="domain-groups">
      {groups.map(group => {
        const groupChecks = checks?.filter(item => group.domains.some(domain => domain.hostname === item.hostname)) ?? [];
        const groupDnsWaiting = group.domains.some(domain =>
          domain.status === "pending_dns" || domain.status === "verified");
        const groupIssuing = group.domains.some(domain => domain.status === "issuing_certificate");
        const certificateError = visibleCertificateError(group.canonical);
        return <div className="domain-group" key={group.id}>
          <div className="domain-group-head">
            <div className="domain-group-title">
              <span className="domain-hostname">{group.canonical.displayHostname}</span>
              <span className={"domain-status " + statusTone(group.canonical.status)}>{statusText(group.canonical.status)}</span>
              {group.domains.length > 1 ? <span className="domain-www">+ www</span> : null}
            </div>
            <div className="domain-group-actions">
              <button className="ghost-button" onClick={() => void check(group)} disabled={Boolean(busy)}>
                {busy === "check-" + group.id ? <Loader2 size={12} className="spin"/> : <RefreshCw size={12}/>} {t("domain.checkDns")}
              </button>
              <button className="ghost-button danger" onClick={() => remove(group)} disabled={Boolean(busy)} title={t("domain.removeTitle")}>
                <Trash2 size={12}/>
              </button>
            </div>
          </div>

          {group.canonical.status === "active" ? <div className="domain-active">
            <ShieldCheck size={14}/>
            <span>{t("domain.active")}</span>
            <a href={"https://" + group.canonical.hostname} target="_blank" rel="noreferrer">
              {group.canonical.displayHostname}<ExternalLink size={11}/>
            </a>
          </div> : null}

          {group.canonical.lastError || certificateError ? <div className="domain-note">
            <AlertTriangle size={12}/>
            <span>{group.canonical.lastError || certificateError}</span>
          </div> : null}

          {groupIssuing && !certificateError ? <div className="domain-wait-note">
            <Loader2 size={12} className="spin"/>
            <span>{t("domain.issuing")}</span>
          </div> : null}

          {groupDnsWaiting ? <div className="domain-wait-note">
            <Info size={12}/>
            <span>{t("domain.dnsHint")}</span>
          </div> : null}

          <div className="domain-dns">
            <div className="domain-dns-head">
              <strong>{t("domain.records")}</strong>
              <span>{t("domain.recordsAdd")}</span>
            </div>
            {group.domains.map(domain => <div className="domain-dns-host" key={domain.id}>
              <div className="domain-dns-host-name">
                <span>{domain.displayHostname}</span>
                {domain.isCanonical ? <span className="domain-canonical">{t("domain.canonical")}</span> : null}
              </div>
              {domain.dns.map(record => <div className="domain-record" key={record.type + record.purpose}>
                <span className={"domain-record-type " + record.type.toLowerCase()}>{record.type}</span>
                <div className="domain-record-name">
                  <strong title={record.name}>{record.relativeName || record.name}</strong>
                  <span>{record.purpose === "verification" ? t("domain.purposeVerification") : t("domain.purposeTraffic")}</span>
                </div>
                <code title={record.name}>{record.value}</code>
                <button className="icon-button" onClick={() => void copy(record.value)} title={t("domain.copyValue")} aria-label={t("domain.copyValue")}>
                  {copied === record.value ? <Check size={12}/> : <Copy size={12}/>}
                </button>
              </div>)}
              {group.domains.length > 1 && !domain.isCanonical ? <button
                className="domain-canonical-button"
                onClick={() => makeCanonical(domain)}
                disabled={Boolean(busy)}
              >{t("domain.makeCanonical", { kind: domain.kind === "www" ? "www" : "apex" })}</button> : null}
            </div>)}
            <p className="domain-dns-hint">
              {t("domain.dnsNoteBefore")} <code>_nestdev-verify.{group.canonical.hostname}</code>.
              {" "}{t("domain.dnsNoteAfter")}
            </p>
          </div>

          {groupChecks.length > 0 ? <div className="domain-checks">
            {groupChecks.map(item => <div className={"domain-check-row " + (item.txt.allowed && item.traffic.allowed && item.caa.allowed ? "ok" : "wait")} key={item.hostname}>
              {item.txt.allowed && item.traffic.allowed && item.caa.allowed ? <Check size={11}/> : <AlertTriangle size={11}/>}
              <span>{item.hostname}</span>
              <span>{item.txt.reason || item.traffic.reason || item.caa.reason || t("domain.checksOk")}</span>
            </div>)}
          </div> : null}
        </div>;
      })}
    </div> : null}

    {state && groups.length > 0 && groups.length < limit ? <div className="domain-add domain-add-after">
      <div className="domain-add-title"><Globe2 size={14}/><strong>{t("domain.another")}</strong></div>
      <div className="domain-form-row">
        <input
          value={hostname}
          onChange={event => setHostname(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
          placeholder="example.ru"
          maxLength={253}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          aria-label={t("domain.fieldAnotherLabel")}
          disabled={Boolean(busy)}
        />
        <button className="ghost-button" onClick={add} disabled={Boolean(busy) || !hostname.trim()}>
          {busy === "add" ? <Loader2 size={12} className="spin"/> : <Globe2 size={12}/>} {t("domain.addButton")}
        </button>
      </div>
    </div> : null}

    {state ? <p className="domain-footnote">
      {t("domain.footnote", { ip: state.ip, target: state.target })}
    </p> : null}
  </section>;
}

/** Первые две минуты TLS-проба может не пройти штатно: ошибку показываем только после окна выпуска. */
function visibleCertificateError(domain: CustomDomain) {
  if (!domain.certificateError) return "";
  if (domain.status !== "issuing_certificate") return domain.certificateError;
  if (!domain.certificateStartedAt) return "";
  const startedAt = Date.parse(domain.certificateStartedAt);
  if (!Number.isFinite(startedAt)) return "";
  return Date.now() - startedAt >= 120_000 ? domain.certificateError : "";
}

function statusTone(status: CustomDomainStatus) {
  if (status === "active") return "active";
  if (status === "error") return "error";
  if (status === "configuring" || status === "issuing_certificate") return "issuing";
  return "waiting";
}
