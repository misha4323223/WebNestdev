/**
 * Имена инструментов на проводе.
 *
 * Внутри платформы инструменты названы с точкой: `fs.read`, `fs.grep`, `terminal.exec`. Это
 * читаемо и привычно модели. Но далеко не все upstream-провайдеры за OpenAI-совместимым шлюзом
 * принимают точку в `function.name`: проверка каталога показала, что из ~40 провайдеров 15
 * отвечают `400 BAD_REQUEST` с текстом `invalid name: "fs.grep". Only a-z, A-Z, 0-9, underscores,
 * and dashes are allowed` (deepinfra, baseten, modal, coreweave, makora, modelrun, sail-research,
 * featherless, doubleword, primeintellect, krea, crusoe, ionstream). Шлюз отдаёт это как
 * «Некорректный запрос» без подробностей, и запуск агента умирает, хотя соседний провайдер принял
 * бы тот же запрос молча.
 *
 * Поэтому имена переводятся на безопасный алфавит (`fs.grep` → `fs_grep`) при отправке и
 * возвращаются к исходным при разборе ответа. Внутри приложения, в промптах, гвардах, заметках и
 * аналитике имена не меняются: адаптер стоит на границе сети и больше нигде.
 *
 * Отображение детерминированное и строится из набора инструментов запроса, поэтому модель,
 * вернувшая `fs_grep`, снова получает `fs.grep`, а сохранённая история — те же имена, что были.
 * Коллизия (`fs.read` и `fs_read` в одном наборе) разрешается суффиксом, а не молчаливым
 * совпадением: иначе два разных инструмента стали бы одним.
 */

/** Алфавит, который принимают все проверенные провайдеры: `^[a-zA-Z0-9_-]+$`. */
const SAFE_NAME = /^[a-zA-Z0-9_-]+$/;
/** Предел длины имени: 64 — у OpenAI-совместимых, 48 — с запасом на строгие шлюзы. */
const MAX_WIRE_NAME = 48;

export type ToolNameCodec = {
  /** Имя для отправки в шлюз. */
  encode: (name: string) => string;
  /** Имя, которое ждёт приложение: обратное к `encode`, если это имя из набора. */
  decode: (name: string) => string;
  /** Пары «как в приложении → как на проводе» — для логов и тестов. */
  pairs: () => Array<[string, string]>;
};

/** Имя, допустимое на проводе: недопустимые символы становятся подчёркиваниями. */
export function wireSafeName(name: string): string {
  const cleaned = name.trim().replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
  // Имя, начинающееся с цифры, часть строгих валидаторов тоже отвергает.
  const prefixed = /^[0-9]/.test(cleaned) ? "t_" + cleaned : cleaned;
  return (prefixed || "tool").slice(0, MAX_WIRE_NAME);
}

/**
 * Отображение для одного запроса. Порядок обхода отсортирован, поэтому один и тот же набор
 * инструментов всегда даёт одни и те же провода — иначе история и ответ модели разошлись бы
 * между шагами.
 */
export function createToolNameCodec(originalNames: Iterable<string>): ToolNameCodec {
  const toWire = new Map<string, string>();
  const toAgent = new Map<string, string>();
  const names = [...new Set([...originalNames].filter(name => typeof name === "string" && name.trim()))].sort();
  for (const original of names) {
    if (toWire.has(original)) continue;
    const base = wireSafeName(original);
    let wire = base;
    let suffix = 2;
    while (toAgent.has(wire) && toAgent.get(wire) !== original) {
      const tail = "_" + suffix;
      wire = base.slice(0, MAX_WIRE_NAME - tail.length) + tail;
      suffix++;
    }
    toWire.set(original, wire);
    toAgent.set(wire, original);
  }
  return {
    encode: name => toWire.get(name) ?? wireSafeName(name),
    // Модель может вернуть и имя с точкой (если провайдер принял), и безопасное — оба пути
    // приводят к имени приложения.
    decode: name => toAgent.get(name) ?? name,
    pairs: () => [...toWire.entries()],
  };
}

/** Отображение, которое ничего не меняет: для тестов и мест без инструментов. */
export const identityToolNames: ToolNameCodec = {
  encode: name => name,
  decode: name => name,
  pairs: () => [],
};

/** Имена инструментов из массива определений (`{type:"function",function:{name}}`). */
export function toolNamesFromDefinitions(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  const names: string[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const record = tool as Record<string, unknown>;
    const fn = record.function as { name?: unknown } | undefined;
    const name = typeof fn?.name === "string" ? fn.name : typeof record.name === "string" ? record.name : "";
    if (name) names.push(name);
  }
  return names;
}

/**
 * Те же определения с безопасными именами. Описания и схемы аргументов не трогаются: они не
 * участвуют в проверке имени и нужны модели дословно.
 */
export function encodeToolDefinitions(tools: unknown, codec: ToolNameCodec): unknown {
  if (!Array.isArray(tools)) return tools;
  return tools.map(tool => {
    if (!tool || typeof tool !== "object") return tool;
    const record = tool as Record<string, unknown>;
    const fn = record.function as Record<string, unknown> | undefined;
    if (fn && typeof fn.name === "string") return { ...record, function: { ...fn, name: codec.encode(fn.name) } };
    if (typeof record.name === "string") return { ...record, name: codec.encode(record.name) };
    return tool;
  });
}
