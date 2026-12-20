/**
 * Типы живого канваса на клиенте. Зеркало `server/src/canvas/types.ts`: сервер проверяет и
 * хранит выделение, клиент показывает его в карточке и отправляет комментарий.
 */
export type CanvasRect = { x: number; y: number; width: number; height: number };

export type CanvasPage = {
  path: string;
  search: string;
  scrollX: number;
  scrollY: number;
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
  rect: CanvasRect;
  page: CanvasPage;
  elements: string[];
};

export type CanvasScreenshot = { path: string; url: string };

export type CanvasTask = {
  id: string;
  projectId: string;
  createdAt: string;
  createdBy: { id: string; email: string };
  status: "pending" | "claimed";
  claimedBy: string | null;
  claimedAt: string | null;
  comment: string;
  selection: CanvasSelection;
  screenshot: CanvasScreenshot | null;
  prompt: string;
};

/** Адрес отдельной вкладки канваса: страница панели, а не публичный адрес приложения. */
export function canvasEditorPath(projectId: string) {
  return "/canvas/" + encodeURIComponent(projectId);
}
