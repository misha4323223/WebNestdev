/**
 * Заголовок и описание при переходе внутри сайта.
 *
 * В готовом HTML шапка уже стоит, поэтому на первом показе страницы эти значения совпадают с
 * серверными — перезаписи «мигающей» нет. Нужны они для клиентских переходов: адрес меняется
 * через `pushState`, а документ остаётся прежним, если не обновить его здесь.
 */
export function applyDocumentMeta(meta: { title: string; description: string }): void {
  document.title = meta.title;
  let element = document.head.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!element) {
    element = document.createElement("meta");
    element.name = "description";
    document.head.appendChild(element);
  }
  element.content = meta.description;
}
