import { createHash } from "node:crypto";
import { getSite, getRelease, suspendSite } from "../site-store.js";
import { hostingConfig, hostingSiteUrl } from "../config.js";
import { hostingReleaseDir, removeCurrent } from "../paths.js";
import { domainsForSite } from "../domain-service.js";
import { removeSeoOverlay } from "../seo/overlay.js";
import { requestCustomDomainCaddyRefresh } from "../caddy-refresh.js";
import { getPlatformEnv } from "../../platform/platform-env.js";
import { recordAudit } from "../../security/audit-journal.js";
import type { HostingSite } from "../types.js";
import { readReleaseContent, scanReleaseContent } from "./content.js";
import { checkUrlReputation } from "./reputation.js";
import { checkContentWithAi } from "./ai.js";
import { saveHostingAbuseCheck } from "./store.js";
import { notifyAbuseCheck } from "./notify.js";
import { notifyHostingAbuseCheck } from "../../push/moderation-events.js";
import type {
  HostingAbuseCheck,
  HostingAbuseCheckAction,
  HostingAbuseCheckStatus,
  HostingAbuseFinding,
  HostingAbuseSourceState,
  HostingAbuseSources,
} from "./types.js";

/**
 * Оркестрация автопроверки после публикации.
 *
 * Публикация никогда не ждёт и не отменяется из-за проверки: издатель ставит задачу в
 * очередь, а `runAbuseCheckForSite` выполняется в фоне. Критическая находка (подтверждённая
 * угроза во внешнем списке, форма с паролем/картой на чужой адрес, скрипт майнинга или
 * вердикт `block` модели) снимает сайт, только если активный релиз всё ещё тот же самый;
 * предупреждения оставляют сайт на публикации и помечают его для администратора.
 */

export type AbuseCheckActor = {
  type: "admin" | "system";
  id: string;
  label: string;
  ip?: string;
};

export type RunAbuseCheckOptions = {
  /** Проверить конкретный релиз, а не текущий активный. */
  releaseId?: string;
  /** Выполнить проверку, даже если автопроверка выключена ключом HOSTING_ABUSE_CHECK. */
  ignoreDisabled?: boolean;
  /** Не звать ИИ-модель (например, в тестах или при ручном разборе). */
  skipAi?: boolean;
  fetchImpl?: typeof fetch;
  now?: string;
  actor?: AbuseCheckActor;
};

export function abuseCheckEnabled(): boolean {
  const raw = (getPlatformEnv("HOSTING_ABUSE_CHECK") ?? "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

function shortMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 200);
}

function contentDigest(fallbackSha: string, text: string): string {
  if (fallbackSha) return fallbackSha;
  return createHash("sha256").update(text).digest("hex");
}

function criticalSummary(findings: HostingAbuseFinding[]): string {
  const titles = findings.filter(finding => finding.severity === "critical").map(finding => finding.title);
  return ("Автопроверка: " + [...new Set(titles)].slice(0, 3).join("; ")).slice(0, 500);
}

function sourceList(sources: HostingAbuseSources): string {
  return [
    "эвристики=" + sources.heuristics.state,
    "Web Risk=" + sources.webRisk.state,
    "URLhaus=" + sources.urlhaus.state,
    "AI=" + sources.ai.state,
  ].join(", ");
}

async function auditCheck(
  action: "hosting.abuse_check.flagged" | "hosting.abuse_check.suspended",
  site: HostingSite,
  releaseId: string,
  findings: HostingAbuseFinding[],
  note: string,
  actor: AbuseCheckActor,
): Promise<void> {
  const result = await recordAudit({
    action,
    actorType: actor.type,
    actorId: actor.id,
    actorLabel: actor.label,
    target: site.id,
    targetLabel: (site.slug + ": " + note).slice(0, 200),
    ...(actor.ip ? { ip: actor.ip } : {}),
    details: {
      releaseId,
      findings: findings.slice(0, 6).map(finding => finding.source + ": " + finding.title).join("; ").slice(0, 300),
    },
  }).catch(error => ({ ok: false, error: shortMessage(error) }));
  if (!result.ok) console.warn("[hosting] аудит автопроверки не записан:", result.error);
}

async function removePublishedFiles(site: HostingSite): Promise<string> {
  try {
    await removeCurrent(site.slug);
  } catch (error) {
    console.warn("[hosting] автопроверка: current не снят", error instanceof Error ? error.message : error);
    return " (current не удалён — проверьте SITES_DIR)";
  }
  await removeSeoOverlay(site.slug).catch(() => undefined);
  requestCustomDomainCaddyRefresh("abuse check suspended site");
  return "";
}

export async function runAbuseCheckForSite(
  siteId: string,
  options: RunAbuseCheckOptions = {},
): Promise<HostingAbuseCheck | null> {
  if (!options.ignoreDisabled && !abuseCheckEnabled()) return null;
  const site = await getSite(siteId);
  if (!site || site.status === "deleted") return null;
  const releaseId = options.releaseId ?? site.activeReleaseId;
  if (!releaseId) return null;
  const release = await getRelease(releaseId);
  if (!release || release.siteId !== site.id || release.status !== "ready") return null;

  const now = options.now ?? new Date().toISOString();
  const actor: AbuseCheckActor = options.actor ?? { type: "system", id: "abuse-check", label: "Автопроверка" };
  const config = hostingConfig();
  const siteUrl = hostingSiteUrl(site.slug);
  const host = new URL(siteUrl).hostname.toLowerCase();
  const customHosts = (await domainsForSite(site.id).catch(() => []))
    .map(domain => domain.hostname.trim().toLowerCase())
    .filter(Boolean);
  const releaseDir = hostingReleaseDir(site.slug, release.id, config.sitesDir);
  const content = await readReleaseContent(releaseDir);

  const findings: HostingAbuseFinding[] = [];
  let sourceStates: HostingAbuseSources;

  try {
    // Форма на свой домен (включая подключённый пользовательский домен) — не «чужая».
    const heuristicFindings = scanReleaseContent(content, { siteHosts: [host, ...customHosts] });
    findings.push(...heuristicFindings);
    const urls = [siteUrl + "/", ...content.pages.slice(0, 2).map(page => siteUrl + page.urlPath)];
    const reputation = await checkUrlReputation(urls, {
      webRiskKey: getPlatformEnv("WEB_RISK_API_KEY") ?? "",
      urlhausKey: getPlatformEnv("URLHAUS_AUTH_KEY") ?? "",
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    findings.push(...reputation.findings);
    const ai = options.skipAi
      ? { source: { state: "skipped", detail: "ИИ-проверка отключена для этого запуска" } as HostingAbuseSourceState, finding: null }
      : await checkContentWithAi({
        text: content.combinedText,
        urls,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    if (ai.finding) findings.push(ai.finding);
    sourceStates = {
      heuristics: { state: "ok", detail: "проверено HTML-файлов: " + content.pages.length },
      webRisk: reputation.sources.webRisk,
      urlhaus: reputation.sources.urlhaus,
      ai: ai.source,
    };
  } catch (error) {
    // Внутренняя ошибка проверки не должна ломать публикацию: сохраняем статус error.
    console.warn("[hosting] автопроверка завершилась ошибкой", site.slug, shortMessage(error));
    findings.length = 0;
    sourceStates = {
      heuristics: { state: "error", detail: shortMessage(error) },
      webRisk: { state: "skipped" },
      urlhaus: { state: "skipped" },
      ai: { state: "skipped" },
    };
  }

  const hasCritical = findings.some(finding => finding.severity === "critical");
  const optionalError = [sourceStates.webRisk, sourceStates.urlhaus, sourceStates.ai].some(source => source.state === "error");
  const status: HostingAbuseCheckStatus = hasCritical
    ? "blocked"
    : findings.length > 0
      ? "suspicious"
      : sourceStates.heuristics.state === "error" || optionalError
        ? "error"
        : "clean";

  let action: HostingAbuseCheckAction = status === "suspicious" ? "flagged" : "none";
  let actionNote = "";

  if (status === "blocked") {
    const reason = criticalSummary(findings);
    const current = await getSite(site.id);
    if (current && current.status === "live" && current.activeReleaseId === release.id) {
      const suspended = await suspendSite(site.id, reason, now);
      if (suspended) {
        const cleanupNote = await removePublishedFiles(site);
        action = "suspended";
        actionNote = reason + cleanupNote;
      } else {
        actionNote = "Сайт уже изменён другим действием — снятие не выполнено.";
      }
    } else {
      actionNote = "Релиз уже не активен на сайте — сайт не снимался.";
    }
  }

  const check: HostingAbuseCheck = {
    siteId: site.id,
    releaseId: release.id,
    slug: site.slug,
    userId: site.userId,
    host,
    status,
    findings,
    sources: sourceStates,
    contentSha256: contentDigest(release.sha256, content.combinedText),
    action,
    actionNote,
    checkedAt: now,
    updatedAt: now,
  };
  await saveHostingAbuseCheck(check);

  if (action === "suspended") {
    await auditCheck("hosting.abuse_check.suspended", site, release.id, findings, actionNote, actor);
  } else if (action === "flagged") {
    await auditCheck("hosting.abuse_check.flagged", site, release.id, findings, "есть предупреждения", actor);
  }
  if (action !== "none") {
    await notifyAbuseCheck(check, site).catch(error => {
      console.warn("[hosting] уведомление автопроверки не отправлено", shortMessage(error));
    });
    void notifyHostingAbuseCheck(check);
  }
  console.log(
    "[hosting] abuse check site=" + site.slug + " release=" + release.id + " status=" + status +
      " action=" + action + " findings=" + findings.length + " sources=[" + sourceList(sourceStates) + "]",
  );
  return check;
}

type QueueTask = { siteId: string; releaseId: string };

const queue: QueueTask[] = [];
const queued = new Set<string>();
let pumping = false;

async function pumpQueue(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const task = queue.shift()!;
      const key = task.siteId + ":" + task.releaseId;
      try {
        await runAbuseCheckForSite(task.siteId, { releaseId: task.releaseId });
      } catch (error) {
        console.warn("[hosting] фоновая автопроверка не выполнена", task.siteId, shortMessage(error));
      } finally {
        queued.delete(key);
      }
    }
  } finally {
    pumping = false;
  }
}

/**
 * Поставить проверку релиза в фоновую очередь. Повторная задача на тот же релиз не
 * дублируется; внутри `runAbuseCheckForSite` повторно проверяется, что релиз всё ещё активен.
 */
export function scheduleAbuseCheck(siteId: string, releaseId: string): void {
  if (!abuseCheckEnabled()) return;
  const key = siteId + ":" + releaseId;
  if (queued.has(key)) return;
  queued.add(key);
  queue.push({ siteId, releaseId });
  void pumpQueue();
}
