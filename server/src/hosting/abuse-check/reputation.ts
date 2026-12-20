import type { HostingAbuseFinding, HostingAbuseSourceState } from "./types.js";

/**
 * Проверка публичных адресов сайта по внешним спискам угроз.
 *
 * Google Web Risk — коммерческий API для фишинга и вредоносных программ (Safe Browsing
 * Lookup API v4 бесплатен только для некоммерческого использования и объявлен устаревшим).
 * URLhaus (abuse.ch) — бесплатная база вредоносных ссылок по Auth-Key. Оба ключа
 * необязательны: без них проверка идёт по локальным правилам и ИИ-модели платформы.
 */

export type ReputationFetch = typeof fetch;

export type ReputationOptions = {
  webRiskKey?: string;
  urlhausKey?: string;
  fetchImpl?: ReputationFetch;
  timeoutMs?: number;
};

export type ReputationResult = {
  findings: HostingAbuseFinding[];
  sources: { webRisk: HostingAbuseSourceState; urlhaus: HostingAbuseSourceState };
};

const MAX_URLS = 3;
const WEB_RISK_ENDPOINT = "https://webrisk.googleapis.com/v1/uris:search";
const URLHAUS_ENDPOINT = "https://urlhaus-api.abuse.ch/v1/url/";
const THREAT_TYPES = ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"] as const;

function shortDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 200);
}

function limitUrls(urls: string[]): string[] {
  const unique: string[] = [];
  for (const url of urls) {
    if (!url || unique.includes(url)) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      parsed.hash = "";
      unique.push(parsed.toString());
    } catch {
      // Некорректный адрес пропускаем.
    }
    if (unique.length >= MAX_URLS) break;
  }
  return unique;
}

async function checkWebRiskUrl(url: string, key: string, fetchImpl: ReputationFetch, timeoutMs: number): Promise<HostingAbuseFinding | null> {
  const params = new URLSearchParams();
  params.set("uri", url);
  params.set("key", key);
  for (const threatType of THREAT_TYPES) params.append("threatTypes", threatType);
  const response = await fetchImpl(WEB_RISK_ENDPOINT + "?" + params.toString(), {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error("Web Risk HTTP " + response.status + (text ? ": " + text.replace(/\s+/g, " ").slice(0, 120) : ""));
  }
  const payload = await response.json().catch(() => null) as { threat?: { threatTypes?: unknown } } | null;
  const types = Array.isArray(payload?.threat?.threatTypes)
    ? payload!.threat!.threatTypes!.map(String).filter(Boolean)
    : [];
  if (!types.length) return null;
  const phishing = types.includes("SOCIAL_ENGINEERING") || types.includes("SOCIAL_ENGINEERING_EXTENDED_COVERAGE");
  return {
    source: "web-risk",
    severity: "critical",
    category: phishing ? "phishing" : "malware",
    title: phishing ? "Адрес есть в списке фишинга Google Web Risk" : "Адрес есть в списке угроз Google Web Risk",
    evidence: url + " (" + types.join(", ") + ")",
  };
}

type UrlhausResponse = {
  query_status?: unknown;
  url_status?: unknown;
  threat?: unknown;
};

async function checkUrlhausUrl(url: string, key: string, fetchImpl: ReputationFetch, timeoutMs: number): Promise<HostingAbuseFinding | null> {
  const response = await fetchImpl(URLHAUS_ENDPOINT, {
    method: "POST",
    headers: {
      "auth-key": key,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams({ url }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error("URLhaus HTTP " + response.status + (text ? ": " + text.replace(/\s+/g, " ").slice(0, 120) : ""));
  }
  const payload = await response.json().catch(() => null) as UrlhausResponse | null;
  const status = typeof payload?.query_status === "string" ? payload.query_status : "";
  if (status === "no_results") return null;
  // URLhaus отвечает `ok` для найденной ссылки; некоторые версии — `url_recently_online`.
  if (status === "ok" || status === "url_recently_online" || typeof payload?.url_status === "string") {
    const details = [status, typeof payload?.url_status === "string" ? payload.url_status : "", typeof payload?.threat === "string" ? payload.threat : ""]
      .filter(Boolean)
      .join(", ");
    return {
      source: "urlhaus",
      severity: "critical",
      category: "malware",
      title: "Адрес есть в базе вредоносных ссылок URLhaus",
      evidence: url + (details ? " (" + details + ")" : ""),
    };
  }
  throw new Error("URLhaus неожиданный ответ: " + (status || "без query_status"));
}

export async function checkUrlReputation(urls: string[], options: ReputationOptions = {}): Promise<ReputationResult> {
  const checked = limitUrls(urls);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1_000, Math.min(15_000, options.timeoutMs ?? 5_000));
  const findings: HostingAbuseFinding[] = [];
  const sources: ReputationResult["sources"] = {
    webRisk: { state: "skipped", detail: "ключ WEB_RISK_API_KEY не задан" },
    urlhaus: { state: "skipped", detail: "ключ URLHAUS_AUTH_KEY не задан" },
  };
  const webRiskKey = options.webRiskKey?.trim() ?? "";
  const urlhausKey = options.urlhausKey?.trim() ?? "";
  if (!checked.length) {
    return { findings, sources };
  }

  if (webRiskKey) {
    const errors: string[] = [];
    let succeeded = 0;
    for (const url of checked) {
      try {
        const finding = await checkWebRiskUrl(url, webRiskKey, fetchImpl, timeoutMs);
        succeeded += 1;
        if (finding) findings.push(finding);
      } catch (error) {
        errors.push(shortDetail(error));
      }
    }
    sources.webRisk = errors.length
      ? { state: succeeded ? "ok" : "error", detail: errors[0] + (errors.length > 1 ? " (+" + (errors.length - 1) + ")" : "") }
      : { state: "ok" };
  }

  if (urlhausKey) {
    const errors: string[] = [];
    let succeeded = 0;
    for (const url of checked) {
      try {
        const finding = await checkUrlhausUrl(url, urlhausKey, fetchImpl, timeoutMs);
        succeeded += 1;
        if (finding) findings.push(finding);
      } catch (error) {
        errors.push(shortDetail(error));
      }
    }
    sources.urlhaus = errors.length
      ? { state: succeeded ? "ok" : "error", detail: errors[0] + (errors.length > 1 ? " (+" + (errors.length - 1) + ")" : "") }
      : { state: "ok" };
  }

  return { findings, sources };
}
