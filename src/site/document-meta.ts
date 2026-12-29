import { localeTags, type Locale } from "../lib/i18n/locale";

/**
 * Обновляет метаданные при клиентском переходе и смене языка.
 * Серверный HTML остаётся источником исходных метаданных; здесь синхронизируются
 * title, description, Open Graph, Twitter и язык документа после выбора локали.
 */
export function applyDocumentMeta(meta: { title: string; description: string; locale?: Locale }): void {
  const locale = meta.locale ?? "ru";
  document.title = meta.title;
  document.documentElement.lang = localeTags[locale];

  function setMeta(selector: string, attribute: "name" | "property", key: string, content: string) {
    let element = document.head.querySelector<HTMLMetaElement>(selector);
    if (!element) {
      element = document.createElement("meta");
      element.setAttribute(attribute, key);
      document.head.appendChild(element);
    }
    element.content = content;
  }

  setMeta('meta[name="description"]', "name", "description", meta.description);
  setMeta('meta[property="og:title"]', "property", "og:title", meta.title);
  setMeta('meta[property="og:description"]', "property", "og:description", meta.description);
  setMeta('meta[property="og:locale"]', "property", "og:locale", locale === "en" ? "en_US" : "ru_RU");
  setMeta('meta[name="twitter:title"]', "name", "twitter:title", meta.title);
  setMeta('meta[name="twitter:description"]', "name", "twitter:description", meta.description);
}
