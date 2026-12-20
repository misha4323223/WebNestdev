/**
 * Адреса предпросмотра, общие для панели и отдельной вкладки канваса.
 *
 * Слэш в конце обязателен: без него относительные ссылки приложения ("style.css", "app.js")
 * разрешаются на уровень выше — в платформенный 404 с JSON.
 */
export function previewUrl(projectId: string) {
  return "/api/projects/" + encodeURIComponent(projectId) + "/preview/open/";
}

/** Публичный адрес с билетом, если он есть, иначе путь панели (в разработке). */
export function previewAddress(projectId: string, publicTicket: string) {
  return publicTicket || previewUrl(projectId);
}

/** Кадр чужого origin: документ приложения панели не читается, работает мост канваса. */
export function crossOriginAddress(address: string) {
  try {
    return new URL(address, window.location.origin).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function originOfAddress(address: string) {
  try {
    return new URL(address, window.location.origin).origin;
  } catch {
    return "";
  }
}
