import { canRewritePreviewBody, previewProxyBase, rewritePreviewBody } from "./preview-rewrite.js";
import type { ExecFetchResult } from "./exec-proxy.js";
import type { PreviewStatus } from "./types.js";
import { applyNoStore } from "../routes/cache-headers.js";
import { PREVIEW_TICKET_COOKIE } from "./preview-ticket.js";
import { SESSION_COOKIE, SECURE_SESSION_COOKIE } from "../auth/auth.js";

/**
 * Одна дверь к живому приложению проекта. Их две, и обе живут здесь: путь в панели
 * (`/api/projects/<id>/preview/open/…`, где корневые ссылки приложения переписываются на префикс
 * прокси) и публичный адрес (`<проект>.preview.nestdev.ru`, где приложение стоит в корне и
 * переписывать нечего). Различие — один аргумент `rewriteBase`; всё остальное одинаково:
 * тот же бюджет ожидания, тот же порядок «прямой адрес, затем `docker exec`», тот же запрет
 * отдавать кадр из кэша.
 *
 * Отсюда же берётся поведение при отказе: причина называется словами и возвращается вызывающему
 * исключением, потому что и панель, и агент используют её как диагностику.
 */

/**
 * Сколько ждать ответа приложения на проксированный запрос.
 *
 * Без ограничения подвисший запрос приложения держит кадр панели белым до общего таймаута запроса
 * (две минуты), и пользователь видит «ничего» вместо причины: именно так выглядит белый экран
 * предпросмотра. Бюджет в 30 с — это медленный первый рендер dev-сервера, а не «никогда»;
 * `PREVIEW_PROXY_TIMEOUT_MS` меняет его в обе стороны.
 */
export function previewProxyTimeoutMs() {
  const raw = Number(process.env.PREVIEW_PROXY_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 100 ? Math.floor(raw) : 30_000;
}

/**
 * Причина отказа словами. «Не ответил за N секунд» и «соединение отвергнуто» — разные диагнозы: в первом
 * случае приложение живо внутри контейнера, но недоступно снаружи (сеть/петля), во втором — на этом
 * порту никто не слушает (предпросмотр был поднят на другом порту или уже упал).
 */
export function describeProxyFailure(error: unknown, host: string, port: number, timeoutMs: number) {
  const name = error instanceof Error ? error.name : "";
  const detail = error instanceof Error ? error.message : String(error);
  if (name === "TimeoutError" || name === "AbortError") {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    return "адрес " + host + ":" + port + " не ответил за " + seconds + " с: приложение запущено внутри контейнера, но снаружи недоступно. Обновите статус предпросмотра (платформа подключит контейнер к сети сервера или пробросит порт) и посмотрите логи предпросмотра";
  }
  return detail;
}

/** Соучастники прокси: подставляются вызывающим, поэтому путь проверяется тестом без Docker. */
export type PreviewDoor = {
  previewStatus: (projectId: string) => Promise<PreviewStatus>;
  /** Вторая дверь к приложению — запрос изнутри его контейнера (`docker exec`). */
  execPreview: (input: { containerId: string; node?: string; port: number; path: string; method: string; headers: Record<string, string>; body?: Buffer; timeoutMs: number }) => Promise<ExecFetchResult | null>;
  /** Снять подтверждение адреса: прямой путь только что не ответил. */
  unsettle: (projectId: string) => void;
  /** Переключить предпросмотр на путь через `docker exec` и обратно. */
  setExecOnly: (projectId: string, execOnly: boolean) => void;
};

export type PreviewProxyRequest = {
  projectId: string;
  /** Уже прочитанный статус: дверь проверяет owner и передаёт его сюда, чтобы не читать дважды. */
  state?: PreviewStatus;
  /** Путь вместе со строкой запроса, например `/src/main.tsx?v=1`. */
  path: string;
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: Buffer;
  /**
   * Префикс, на который переписываются корневые ссылки приложения. Для публичного адреса не
   * задаётся: приложение там в корне, и переписывание испортило бы его собственные ссылки.
   */
  rewriteBase?: string;
  /**
   * Снимать ли cookie платформы из заголовков запроса. Путь в панели работает на домене панели и
   * обязан их снимать; публичный адрес уже убрал билет двери, а cookie входа через `/api/upstream`
   * там принадлежит приложению и обязана дойти до него.
   */
  keepPlatformCookies?: boolean;
};

/**
 * Запрос приложения: прямым адресом, а если он не отвечает — изнутри контейнера. Отдаёт готовый
 * `Response` с запретом кэширования; причины отказа — исключениями.
 */
export async function proxyPreviewRequest(door: PreviewDoor, request: PreviewProxyRequest): Promise<Response> {
  const state = request.state ?? await door.previewStatus(request.projectId);
  if (!state.running) throw new Error("Предпросмотр не запущен");
  const host = state.host || process.env.PREVIEW_PROXY_HOST || "127.0.0.1";
  const timeoutMs = previewProxyTimeoutMs();
  const rewrite = (body: string, contentType: string) =>
    request.rewriteBase ? rewritePreviewBody(body, request.rewriteBase, contentType) : body;
  // Прямой путь первым: он отдаёт ответ потоком и работает с websocket живого HMR. Если адрес
  // контейнера уже помечен недоступным (execOnly), попытка не повторяется — иначе каждый файл
  // приложения платил бы за заведомо неудачное соединение.
  let directError: unknown = null;
  if (!state.viaExec) {
    try {
      const method = (request.method ?? "GET").toUpperCase();
      // Запрос приложению пересылается вместе с методом, телом и заголовками — иначе POST из
      // приложения доходил до него как GET без тела (панель показывала сломанный сценарий входа,
      // а приложение с собственной сессией не видело своей cookie). Тело у GET и HEAD запрещено
      // самим fetch, поэтому передаётся только для остальных методов.
      const upstream = await fetch("http://" + host + ":" + state.port + request.path, {
        method,
        headers: forwardedPreviewHeaders(request.headers, { keepPlatformCookies: request.keepPlatformCookies }),
        // `Uint8Array` вместо Buffer: тело запроса fetch принимает байтами, а Buffer — это тип Node.
        ...(request.body && method !== "GET" && method !== "HEAD" ? { body: Uint8Array.from(request.body) } : {}),
        redirect: "manual",
        // Ограниченный запрос: иначе неотвечающее приложение висит до таймаута самого сервера, а панель
        // всё это время показывает пустой белый кадр без причины (см. previewProxyTimeoutMs).
        signal: AbortSignal.timeout(timeoutMs),
      });
      // The hybrid listener itself answers 502 when its backend is unreachable. The listener is
      // alive, so a direct fetch succeeds and would otherwise leave the row marked settled; clear
      // the confirmation so the next status re-checks the backend and shows a real failure.
      if (state.mode === "hybrid" && upstream.status === 502) door.unsettle(request.projectId);
      const contentType = upstream.headers.get("content-type");
      const headers = sanitizedPreviewHeaders(upstream.headers);
      return !contentType || !canRewritePreviewBody(contentType)
        ? new Response(Buffer.from(await upstream.arrayBuffer()), { status: upstream.status, headers })
        : new Response(rewrite(await upstream.text(), contentType), { status: upstream.status, headers });
    } catch (error) {
      directError = error;
    }
  }
  // Вторая дверь: адрес контейнера серверу недоступен (Docker изолирует bridge-сети друг от друга),
  // но приложение живо и отвечает внутри своего контейнера — тем же путём, каким платформа
  // проверяет его готовность. Без этого живой предпросмотр оставался в панели белым кадром.
  // Hybrid is served by a listener owned by the API process; `docker exec` is not a second door
  // for it. Falling back here would hide a dead listener and still leave WebSocket broken, so a
  // direct failure is reported as a direct failure.
  if (state.mode === "hybrid") {
    door.unsettle(request.projectId);
    const reason = directError
      ? describeProxyFailure(directError, host, state.port, timeoutMs)
      : "адрес " + host + ":" + state.port + " недоступен";
    throw new Error("Прокси hybrid-предпросмотра не сработал: " + reason + " — проверьте listener и логи предпросмотра");
  }
  const viaExec = await door.execPreview({
    containerId: state.containerId,
    node: state.node,
    // `port` may be the runner's private relay; exec must target the container-facing port.
    port: state.containerPort ?? state.port,
    path: request.path,
    method: request.method ?? "GET",
    headers: forwardedPreviewHeaders(request.headers, { keepPlatformCookies: request.keepPlatformCookies }),
    body: request.body,
    timeoutMs,
  }).catch(() => null);
  if (viaExec) {
    // Прямой адрес только что не ответил: подтверждение снимается, чтобы статус не показывал
    // «settled» у адреса, до которого панель больше не доходит (подтвердит заново проверка).
    door.unsettle(request.projectId);
    door.setExecOnly(request.projectId, true);
    const headers = sanitizedPreviewHeaders(new Headers(viaExec.headers));
    const contentType = viaExec.headers["content-type"] ?? null;
    return !contentType || !canRewritePreviewBody(contentType)
      // `Uint8Array.from` не только копирует: он даёт буфер, пригодный для тела ответа (Buffer из
      // другого модуля шире, чем ожидает Response).
      ? new Response(Uint8Array.from(viaExec.body), { status: viaExec.status, headers })
      : new Response(rewrite(viaExec.body.toString("utf8"), contentType), { status: viaExec.status, headers });
  }
  // Обе двери закрыты: подтверждение адреса снимается (прокси — первый, кто видит, что
  // подтверждённый адрес перестал работать), и следующая проверка статуса сводит адрес заново.
  door.unsettle(request.projectId);
  // Оба пути названы в одной строке: «fetch failed» без второй попытки не говорит, что делать,
  // а она уже сделана — приложение не ответило ни по адресу контейнера, ни внутри него.
  const reason = directError
    ? describeProxyFailure(directError, host, state.port, timeoutMs)
    : "адрес " + host + ":" + state.port + " недоступен";
  throw new Error("Прокси предпросмотра не сработал: " + reason + " — и внутри контейнера приложение тоже не ответило. Посмотрите логи предпросмотра (logs)");
}

/**
 * Служебные заголовки не пересылаются в обе стороны: соединение до приложения закрывается на
 * сервере, тело перекодируется, а кадровые запреты приложения убираются — их ставит сама платформа.
 */
export const HOP_BY_HOP_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "accept-encoding", "proxy-authorization", "proxy-connection"]);

export function sanitizedPreviewHeaders(source: Headers) {
  const headers = new Headers(source);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  // `fetch` (undici) уже распаковал тело по `content-encoding`, но оставляет заголовок как был.
  // Если передать его браузеру вместе с распакованным телом, браузер пробует распаковать ещё раз
  // и отвечает `ERR_CONTENT_DECODING_FAILED` — так ломался бандл Metro в кадре предпросмотра.
  headers.delete("content-encoding");
  headers.delete("x-frame-options");
  headers.delete("content-security-policy");
  // Живой предпросмотр — это всегда последняя версия проекта: страница, перезагруженная в панели,
  // обязана показать правки, а не копию из кэша браузера или посредника (`no-store` без валидаторов,
  // см. cache-headers.ts). Плата — повторная загрузка файлов на каждый показ кадра: она осознанная,
  // потому что цена ошибки — «в панели старая версия», а именно так это и выглядело.
  return applyNoStore(headers);
}

/**
 * Заголовки запроса клиента, пригодные для передачи приложению — и по прямому адресу, и внутрь
 * контейнера: служебные заголовки соединения снимаются, а cookie платформы не пересылается никогда.
 * Cookie сессии панели даёт доступ ко всему аккаунту, а код приложения пользователя — не то место,
 * где ему место; билет предпросмотра — доказательство права на доступ и приложению тоже не нужен.
 */
export function forwardedPreviewHeaders(
  source: Record<string, string | string[] | undefined> | undefined,
  options: { keepPlatformCookies?: boolean } = {},
) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(source ?? {})) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  const cookie = options.keepPlatformCookies ? headers.cookie : withoutPlatformCookies(headers.cookie);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  return headers;
}

/**
 * Заголовок `cookie` без билета двери предпросмотра; остальные cookie остаются на месте.
 *
 * Нужен на публичном адресе и в `/api/upstream`: там cookie сессии панели нет (она выставляется
 * только для домена панели), зато вход через `/api/upstream` кладёт на домен предпросмотра
 * собственную cookie сессии — её обязательно передать апстриму, иначе вход не сохраняется.
 */
export function withoutPreviewTicketCookie(cookie: string | undefined): string {
  if (!cookie) return "";
  return cookie
    .split(";")
    .map(value => value.trim())
    .filter(value => {
      const name = value.split("=")[0]?.trim();
      return Boolean(name) && name !== PREVIEW_TICKET_COOKIE;
    })
    .join("; ");
}

/** Заголовок `cookie` без cookie платформы; остальные cookie приложения остаются на месте. */
export function withoutPlatformCookies(cookie: string | undefined): string {
  if (!cookie) return "";
  return cookie
    .split(";")
    .map(value => value.trim())
    .filter(value => {
      const name = value.split("=")[0]?.trim();
      return Boolean(name) && name !== SESSION_COOKIE && name !== SECURE_SESSION_COOKIE && name !== PREVIEW_TICKET_COOKIE;
    })
    .join("; ");
}

/**
 * Тело запроса для второй двери. Fastify уже разобрал то, что знает (JSON и текст), поэтому
 * разобранное значение возвращается обратно в байты: страница приложения получает тот же запрос,
 * что и по прямому пути.
 */
export function previewRequestBody(request: { method?: string; body?: unknown }) {
  const method = (request.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  const body = request.body;
  if (body === undefined || body === null) return undefined;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body);
  return Buffer.from(JSON.stringify(body));
}

/** Префикс прокси для пути в панели — он же адрес, на который переписываются ссылки приложения. */
export { previewProxyBase };
