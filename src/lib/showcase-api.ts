import { apiJson } from "./api";

/** Ответ API витрины и публикации: только то, что нужно интерфейсу. */
export type ShowcaseCategory = "site" | "shop" | "app" | "game";
/** `pending` — карточка ждёт проверки модератором (режим премодерации). */
export type ShowcaseEntryStatus = "pending" | "approved" | "hidden";

export type ShowcaseEntry = {
  siteId: string;
  projectId: string;
  userId: string;
  title: string;
  summary: string;
  category: ShowcaseCategory;
  authorName: string;
  coverUrl: string;
  status: ShowcaseEntryStatus;
  /** Причина скрытия от модератора; пустая строка — без пояснения. */
  moderationNote: string;
  createdAt: string;
  updatedAt: string;
};

export type HostingShowcaseState = {
  live: boolean;
  url: string | null;
  entry: ShowcaseEntry | null;
  defaults: {
    title: string;
    summary: string;
    category: ShowcaseCategory;
    authorName: string;
  };
};

export type ShowcaseEntryPayload = {
  title: string;
  summary: string;
  category: ShowcaseCategory;
  authorName: string;
};

export type CommunityShowcaseEntry = {
  siteId: string;
  title: string;
  summary: string;
  category: ShowcaseCategory;
  authorName: string;
  coverUrl: string;
  url: string;
  updatedAt: string;
};

const base = (projectId: string) => "/api/projects/" + encodeURIComponent(projectId) + "/showcase";

export const getProjectShowcase = (projectId: string) => apiJson<HostingShowcaseState>(base(projectId));

export const saveProjectShowcase = (projectId: string, payload: ShowcaseEntryPayload) =>
  apiJson<HostingShowcaseState>(base(projectId), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

export const removeProjectShowcase = (projectId: string) =>
  apiJson<HostingShowcaseState>(base(projectId), { method: "DELETE" });

/** Публичный список витрины. Ошибка сети не должна ломать страницу примеров. */
export async function getCommunityShowcase(): Promise<CommunityShowcaseEntry[]> {
  try {
    const data = await apiJson<{ entries?: CommunityShowcaseEntry[] }>("/api/showcase/sites");
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}
