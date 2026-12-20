import { hostingPublicDomain } from "../hosting/config.js";
import { getDomainByHostname } from "../hosting/domain-store.js";
import { getSite, getSiteBySlug } from "../hosting/site-store.js";
import { isHostingSlug } from "../hosting/slug.js";
import type { AbuseTargetKind } from "./types.js";

/**
 * Разбор адреса из жалобы: проверяет, что это http(s)-ссылка, и пытается найти сайт.
 *
 * Поддомен платформы (`<slug>.host.nestdev.ru`) ищется по slug в `sites`, свой домен — по
 * таблице `site_domains`. Если сайт не найден (жалоба на удалённую страницу или чужой
 * адрес), жалоба всё равно сохраняется с видом `unknown`: администратор увидит адрес и
 * решит, относится ли он к платформе.
 */

export type ResolvedComplaintTarget = {
  url: string;
  hostname: string;
  kind: AbuseTargetKind;
  siteId: string;
  siteSlug: string;
  siteOwnerId: string;
};

export function normalizeComplaintUrl(raw: string): string | null {
  let text = String(raw ?? "").trim();
  if (!text || text.length > 500) return null;
  if (/\s/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    // Человек часто вводит адрес без схемы: `example.host.nestdev.ru/page`.
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?(?:\/|$)/i.test(text)) return null;
    text = "https://" + text;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname || url.hostname.length > 253) return null;
  url.username = "";
  url.password = "";
  url.hash = "";
  const normalized = url.toString();
  return normalized.length <= 500 ? normalized : null;
}

export async function resolveComplaintTarget(
  rawUrl: string,
  publicDomain: string = hostingPublicDomain(),
): Promise<ResolvedComplaintTarget | null> {
  const normalized = normalizeComplaintUrl(rawUrl);
  if (!normalized) return null;
  const url = new URL(normalized);
  const hostname = url.hostname.toLowerCase();
  const domain = publicDomain.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  const base = { url: normalized, hostname, siteId: "", siteSlug: "", siteOwnerId: "" };

  if (domain && hostname.endsWith("." + domain)) {
    const label = hostname.slice(0, -(domain.length + 1));
    if (isHostingSlug(label)) {
      const site = await getSiteBySlug(label).catch(() => null);
      if (site && site.status !== "deleted") {
        return { ...base, kind: "platform", siteId: site.id, siteSlug: site.slug, siteOwnerId: site.userId };
      }
      return { ...base, kind: "platform", siteSlug: label };
    }
  }

  const custom = await getDomainByHostname(hostname).catch(() => null);
  if (custom) {
    const site = await getSite(custom.siteId).catch(() => null);
    return {
      ...base,
      kind: "custom",
      siteId: custom.siteId,
      siteSlug: site?.slug ?? "",
      siteOwnerId: site?.userId || custom.userId || "",
    };
  }
  return { ...base, kind: "unknown" };
}
