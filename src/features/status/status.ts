/** Адрес публичной страницы статуса и проверка пути для клиентского роутинга. */
export const STATUS_PATH = "/status";

export function isStatusPath(pathname: string): boolean {
  return pathname === STATUS_PATH || pathname === STATUS_PATH + "/";
}
