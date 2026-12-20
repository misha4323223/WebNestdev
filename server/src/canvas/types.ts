/**
 * Типы живого канваса предпросмотра.
 *
 * Выделение — это короткое описание того, что человек выбрал на живой странице: элемент
 * (селектор, разметка, стили) или прямоугольная область. Задача хранит это выделение,
 * комментарий и готовый текст для агента.
 */

export type CanvasRect = { x: number; y: number; width: number; height: number };

export type CanvasPage = {
  /** Путь страницы приложения без адреса превью: `/`, `/about`. */
  path: string;
  /** Строка запроса вместе с `?` или пустая. */
  search: string;
  scrollX: number;
  scrollY: number;
  /** Размер окна приложения, в котором человек выделял (ширина устройства в панели). */
  width: number;
  height: number;
};

export type CanvasSelection = {
  kind: "element" | "area";
  label: string;
  selector: string;
  text: string;
  html: string;
  styles: string;
  /** Координаты относительно окна приложения в CSS-пикселях. */
  rect: CanvasRect;
  page: CanvasPage;
  /** Для области — селекторы элементов, попавших внутрь. */
  elements: string[];
};

export type CanvasScreenshot = { path: string; url: string };

export type CanvasTaskStatus = "pending" | "claimed";

export type CanvasTask = {
  id: string;
  projectId: string;
  createdAt: string;
  createdBy: { id: string; email: string };
  status: CanvasTaskStatus;
  claimedBy: string | null;
  claimedAt: string | null;
  comment: string;
  selection: CanvasSelection;
  screenshot: CanvasScreenshot | null;
  /** Готовый текст, который вставляется в поле ввода агента. */
  prompt: string;
};
