import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { LifeBuoy, ListPlus, Paperclip, Send, Sparkles, Square } from "lucide-react";
import type { AgentAction, AgentMode, ChatMessage, PlanState, ReasoningMode } from "../../lib/types";
import type { UiBlock } from "../../lib/ui-blocks";
import { publicUserMessage, transcriptMessages } from "../../lib/agent-kickoff";
import { AgentActionGroup } from "./AgentFeed";
import { RunArchiveBody, RunWorkedToggle } from "./RunArchiveBody";
import { useRunArchive } from "./use-run-archive";
import { AgentModeControl } from "./AgentModeControl";
import { ModelPicker } from "./ModelPicker";
import { PlanPanel, type PanelState } from "./agent-activity";
import { MessageRow, type MessageRowHandlers } from "./MessageRow";
import { buildAgentFeed } from "./agent-feed";

/**
 * Локальная страница превью ленты действий агента (`/agent-preview.html`).
 * Не входит в рабочее приложение: открывается без входа и показывает те же компоненты
 * переписки, ленты действий, плана и поля ввода на демо-данных.
 */

type DemoCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  output: unknown;
  /** Сколько миллисекунд занял вызов. */
  ms: number;
};

function buildHistory(startMs: number, calls: DemoCall[]): { messages: ChatMessage[]; times: string[] } {
  const messages: ChatMessage[] = [];
  const times: string[] = [];
  let cursor = startMs;
  for (const call of calls) {
    messages.push({ role: "assistant", content: "", tool_calls: [{ id: call.id, name: call.name, arguments: call.input }] });
    times.push(new Date(cursor).toISOString());
    cursor += call.ms;
    messages.push({ role: "tool", content: JSON.stringify(call.output), tool_call_id: call.id });
    times.push(new Date(cursor).toISOString());
    cursor += 300;
  }
  return { messages, times };
}

const APP_TSX_OLD = `import { Hero } from "./sections/Hero";
import { Menu } from "./sections/Menu";

export function App() {
  return <main className="coffee-page">
    <Hero />
    <Menu />
  </main>;
}`;

const APP_TSX_NEW = `import { Hero } from "./sections/Hero";
import { Menu } from "./sections/Menu";
import { Booking } from "./sections/Booking";

export function App() {
  return <main className="coffee-page">
    <Hero />
    <Menu />
    <Booking />
  </main>;
}`;

const DEMO_START = Date.parse("2026-12-25T10:00:00.000Z");

const FIRST_TURN = buildHistory(DEMO_START, [
  {
    id: "demo-01",
    name: "fs.list",
    input: { path: "." },
    output: {
      ok: true,
      path: ".",
      entries: [
        { name: "public", type: "dir" },
        { name: "src", type: "dir" },
        { name: "index.html", type: "file" },
        { name: "package.json", type: "file" },
        { name: "vite.config.ts", type: "file" },
      ],
    },
    ms: 900,
  },
  {
    id: "demo-02",
    name: "fs.read",
    input: { path: "src/App.tsx" },
    output: { content: APP_TSX_OLD, offset: 0, total: 10, truncated: false },
    ms: 700,
  },
  {
    id: "demo-03",
    name: "fs.grep",
    input: { pattern: "Hero|Menu|Section|Booking" },
    output: {
      ok: true,
      pattern: "Hero|Menu|Section|Booking",
      fileCount: 4,
      matches: [
        { file: "src/App.tsx", line: 1, text: 'import { Hero } from "./sections/Hero";' },
        { file: "src/App.tsx", line: 2, text: 'import { Menu } from "./sections/Menu";' },
        { file: "src/sections/Hero.tsx", line: 4, text: "export function Hero() {" },
        { file: "src/sections/Menu.tsx", line: 6, text: "export function Menu() {" },
        { file: "src/sections/Booking.tsx", line: 1, text: "//TODO: форма брони" },
      ],
    },
    ms: 1100,
  },
  {
    id: "demo-04",
    name: "web.search",
    input: { query: "dark coffee shop landing page examples" },
    output: {
      ok: true,
      results: [
        { title: "Coffee Shop Websites — Awwwards", url: "https://www.awwwards.com/websites/coffee-shop/", snippet: "Лучшие сайты кофеен: тёмные обложки, крупная типографика и фото напитков." },
        { title: "Coffee Website Inspiration — Dribbble", url: "https://dribbble.com/tags/coffee-website", snippet: "Подборка макетов лендингов кофеен с меню и формой бронирования." },
        { title: "Coffee brands — Really Good Emails", url: "https://reallygoodemails.com/industries/coffee", snippet: "Письма и лендинги кофейных брендов: тон, палитра, структура." },
      ],
    },
    ms: 3800,
  },
  {
    id: "demo-05",
    name: "web.read",
    input: { url: "https://www.awwwards.com/websites/coffee-shop/" },
    output: {
      ok: true,
      title: "Coffee Shop Websites — Awwwards",
      url: "https://www.awwwards.com/websites/coffee-shop/",
      text: "Лучшие сайты кофеен собраны в одну подборку. Общий приём — тёмный фон, тёплые акценты и одна крупная фотография на первом экране. Меню оформляют коротким списком с ценами, а бронирование выносят отдельной секцией с минимумом полей: имя, телефон, дата и время.",
    },
    ms: 2400,
  },
  {
    id: "demo-06",
    name: "terminal.exec",
    input: { command: "npm install" },
    output: { exitCode: 0, stdout: "added 128 packages, and audited 129 packages in 14s\n\n32 packages are looking for funding\nfound 0 vulnerabilities", stderr: "" },
    ms: 18000,
  },
  {
    id: "demo-07",
    name: "fs.edit",
    input: { path: "src/App.tsx", oldText: APP_TSX_OLD, newText: APP_TSX_NEW },
    output: { ok: true },
    ms: 1200,
  },
  {
    id: "demo-08",
    name: "fs.outline",
    input: { path: "src/App.tsx" },
    output: { ok: true, supported: true, symbols: [{ kind: "function", name: "App", line: 5 }] },
    ms: 600,
  },
  {
    id: "demo-09",
    name: "project.check",
    input: { command: "npx tsc -b --noEmit" },
    output: { ok: true, exitCode: 0, stdout: "" },
    ms: 58000,
  },
  {
    id: "demo-10",
    name: "project.test",
    input: { command: "npm test" },
    output: { ok: true, exitCode: 0, stdout: " Test Files  4 passed (4)\n      Tests  42 passed (42)\n   Duration  6.12s" },
    ms: 37000,
  },
]);

const SECOND_TURN = buildHistory(Date.parse("2026-12-25T10:02:20.000Z"), [
  {
    id: "demo-11",
    name: "image.generate",
    input: { prompt: "Робот-котёнок в уютной мастерской, тёплый свет лампы, тёмно-бирюзовый фон" },
    output: { ok: true, url: "/preview-demo/cat.png", name: "cat.png", shownInChat: true },
    ms: 17000,
  },
  {
    id: "demo-12",
    name: "video.generate",
    input: { prompt: "Короткий ролик для обложки: котёнок моргает и медленно поворачивает голову" },
    output: { ok: true, url: "/preview-demo/cat.mp4", name: "cat.mp4", shownInChat: true },
    ms: 22000,
  },
  {
    id: "demo-13",
    name: "preview.start",
    input: {},
    output: { ok: true, url: "https://nestdev.ru/preview/coffee" },
    ms: 1400,
  },
  {
    id: "demo-14",
    name: "browser.open",
    input: { path: "/" },
    output: {
      ok: true,
      url: "/",
      status: 200,
      body: "<!doctype html>\n<html lang=\"ru\">\n  <head><title>Кофейня «Утро» — кофе у дома</title></head>\n  <body><main class=\"coffee-page\"><section class=\"hero\">...</section></main></body>\n</html>",
    },
    ms: 800,
  },
  {
    id: "demo-15",
    name: "browser.inspect",
    input: { path: "/" },
    output: {
      ok: true,
      url: "/",
      status: 200,
      title: "Кофейня «Утро» — кофе у дома",
      headings: [{ level: 1, text: "Утро — кофейня у дома" }, { level: 2, text: "Меню" }, { level: 2, text: "Забронировать столик" }],
      images: [{ src: "/preview-demo/cat.png", alt: "Робот-котёнок" }],
      links: [{ text: "Забронировать", href: "#booking" }],
    },
    ms: 700,
  },
  {
    id: "demo-16",
    name: "browser.runtime",
    input: { path: "/" },
    output: { ok: true, url: "/", diagnostic: "Страница открылась в Chromium без ошибок консоли", failures: [], pageErrors: [] },
    ms: 2100,
  },
  {
    id: "demo-17",
    name: "browser.screenshot",
    input: { path: "/", viewport: "mobile", show: true },
    output: {
      ok: true,
      shownInChat: true,
      viewport: "mobile",
      pageUrl: "https://nestdev.ru/preview/coffee",
      screenshot: { path: ".webnestdev/screenshots/mobile/coffee.png", bucketUrl: "/templates/coffee.webp" },
    },
    ms: 1300,
  },
]);

const USER_ASK = "Сделай лендинг для кофейни «Утро»: тёмная тема, блок с меню, кнопка брони, и сгенерируй картинку для первого экрана. Потом проверь на телефоне.";

const INTERIM_TEXT = "Черновик первого экрана готов: тёмная тема, тёплые акценты и меню на месте. Добавил секцию брони в `App.tsx`, типы и тесты зелёные. Дальше сгенерирую картинку и короткий ролик для обложки, затем посмотрю страницу в браузере и на телефоне.";

const FINAL_TEXT = `## Готово — лендинг кофейни «Утро» собран

Первый экран, меню и форма брони на месте, проверка на телефоне пройдена.

- **Обложка:** сгенерировал изображение и короткий ролик — они выше, в карточках.
- **Первый экран:** тёмная тема, тёплые акценты, кнопка «Забронировать столик».
- **Меню и бронь:** три раздела и форма с именем, телефоном и временем.
- **Проверка:** \`tsc\` без ошибок, 42 теста прошли, в Chromium страница открылась чисто.

Откройте превью и посмотрите, как страница выглядит на телефоне.`;

const COMPLETED_MESSAGES: ChatMessage[] = [
  { role: "user", content: USER_ASK },
  ...FIRST_TURN.messages,
  { role: "assistant", content: INTERIM_TEXT, interim: true },
  ...SECOND_TURN.messages,
  { role: "assistant", content: FINAL_TEXT },
];

const COMPLETED_TIMES: string[] = [
  new Date(DEMO_START - 2000).toISOString(),
  ...FIRST_TURN.times,
  new Date(Date.parse("2026-12-25T10:02:15.000Z")).toISOString(),
  ...SECOND_TURN.times,
  new Date(Date.parse("2026-12-25T10:03:20.000Z")).toISOString(),
];

const LIVE_ASK = "Добавь форму бронирования с маской телефона и проверь её на телефоне.";

const LIVE_INTERIM = "Форму бронирования добавил: поля имени и телефона, маска номера и проверка перед отправкой. Сейчас прогоню тесты и посмотрю страницу в браузере на телефоне.";

const LIVE_MESSAGES: ChatMessage[] = [
  { role: "user", content: LIVE_ASK },
  { role: "assistant", content: LIVE_INTERIM, interim: true },
];

const LIVE_STARTED_AT = Date.now() - 47_000;

const LIVE_ACTIONS: AgentAction[] = [
  {
    id: "live-01",
    name: "fs.read",
    target: "src/sections/Booking.tsx",
    status: "done",
    startedAt: LIVE_STARTED_AT,
    durationMs: 900,
    live: true,
    anchorIndex: 1,
    input: { path: "src/sections/Booking.tsx" },
    output: { content: "export function Booking() {\n  return <form className=\"booking\">...</form>;\n}", offset: 0, total: 3, truncated: false },
  },
  {
    id: "live-02",
    name: "fs.edit",
    target: "src/sections/Booking.tsx",
    status: "done",
    startedAt: LIVE_STARTED_AT + 2000,
    durationMs: 1300,
    live: true,
    anchorIndex: 1,
    input: { path: "src/sections/Booking.tsx", oldText: "const [phone, setPhone] = useState(\"\");", newText: "const [phone, setPhone] = useState(\"\");\nconst formatted = formatPhone(phone);" },
    output: { ok: true },
  },
  {
    id: "live-03",
    name: "terminal.exec",
    target: "npm test",
    status: "done",
    startedAt: LIVE_STARTED_AT + 5000,
    durationMs: 18000,
    live: true,
    anchorIndex: 1,
    input: { command: "npm test" },
    output: { exitCode: 0, stdout: " Test Files  4 passed (4)\n      Tests  44 passed (44)", stderr: "" },
  },
  {
    id: "live-04",
    name: "browser.runtime",
    target: "/#booking",
    status: "running",
    startedAt: LIVE_STARTED_AT + 24000,
    live: true,
    anchorIndex: 1,
    input: { path: "/#booking" },
  },
];

const LIVE_TIMES: string[] = [
  new Date(LIVE_STARTED_AT - 6000).toISOString(),
  new Date(LIVE_STARTED_AT + 1000).toISOString(),
];

const BLOCKS_MESSAGES: ChatMessage[] = [
  { role: "user", content: "Подготовь лендинг к запуску: уточни, что улучшить первым, и покажи, что уже готово." },
  { role: "assistant", content: "Перед запуском выберите, что улучшить первым, и отметьте готовые пункты. После выбора блоки свернутся в короткие строки, а команды останутся под рукой." },
];

const BLOCKS_TIMES: string[] = [
  new Date(DEMO_START + 120000).toISOString(),
  new Date(DEMO_START + 126000).toISOString(),
];

const BLOCKS_UI: UiBlock[] = [
  {
    type: "choice",
    title: "Что улучшить в первую очередь?",
    description: "Один вариант — агент начнёт с него.",
    options: [
      { label: "Скорость загрузки", description: "Сжать изображения и шрифты", prompt: "Ускорь загрузку лендинга: сожми изображения и шрифты" },
      { label: "Форма брони", description: "Проверить маску телефона и отправку", prompt: "Улучши форму брони: маска телефона и проверка отправки" },
      { label: "Тексты и отзывы", description: "Добавить отзывы гостей и живой тон", prompt: "Улучши тексты лендинга и добавь отзывы гостей" },
    ],
  },
  {
    type: "checklist",
    title: "Что уже готово к запуску?",
    description: "Отметьте проверенное — остальное агент возьмёт в работу.",
    items: [
      { label: "Первый экран и меню", description: "Обложка, заголовок и кнопка брони", checked: true },
      { label: "Форма брони", description: "Поля имени и телефона" },
      { label: "Мобильный вид", description: "Проверка на ширине 390 px" },
    ],
    submitLabel: "Отправить список",
  },
  {
    type: "actions",
    title: "Быстрые команды",
    actions: [
      { label: "Показать на телефоне", prompt: "Покажи, как лендинг выглядит на телефоне, и исправь, если что-то неудобно", variant: "primary" },
      { label: "Добавить отзывы гостей", prompt: "Добавь на лендинг раздел с отзывами гостей кофейни", variant: "secondary" },
      { label: "Сделать палитру теплее", prompt: "Сделай палитру лендинга теплее: кофейные и кремовые оттенки", variant: "secondary" },
      { label: "Опубликовать сайт", prompt: "Опубликуй сайт и пришли ссылку", variant: "secondary" },
    ],
  },
];

const DEMO_PLAN: PlanState = {
  updatedAt: "2026-12-25T10:00:00.000Z",
  items: [
    { title: "Первый экран с обложкой и кнопкой брони", status: "done" },
    { title: "Меню и форма бронирования", status: "in_progress", note: "проверяю отправку и вид на телефоне" },
    { title: "Проверка типов, тестов и мобильного вида", status: "pending" },
  ],
};

export function AgentPreview() {
  const [tab, setTab] = useState<"done" | "live" | "blocks">("done");
  const [copied, setCopied] = useState<number | null>(null);
  const [tasks, setTasks] = useState<number | null>(null);
  const [prompt, setPrompt] = useState("");
  const [demoNotice, setDemoNotice] = useState("");
  const [demoBusy, setDemoBusy] = useState(false);
  const [panels, setPanels] = useState<PanelState>({ plan: false, actions: false });
  const [mode, setMode] = useState<AgentMode>("developer");
  const [reasoning, setReasoning] = useState<ReasoningMode>("auto");
  const [webSearch, setWebSearch] = useState(true);
  const [browserCheck, setBrowserCheck] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const demoBusyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    if (demoBusyTimerRef.current !== null) window.clearTimeout(demoBusyTimerRef.current);
  }, []);

  const flashNotice = (text: string) => {
    setDemoNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setDemoNotice(""), 3200);
  };

  const handlersRef = useRef<MessageRowHandlers>({
    copyAnswer: (index, content) => {
      setCopied(index);
      void navigator.clipboard?.writeText(content).catch(() => undefined);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopied(current => (current === index ? null : current)), 1800);
    },
    answerToTasks: index => {
      setTasks(index);
      window.setTimeout(() => setTasks(current => (current === index ? null : current)), 1500);
    },
    resendUserMessage: (_index, content) => {
      const shown = publicUserMessage(content);
      flashNotice("Демо-превью: сообщение отправлено бы заново — «" + shown.text.slice(0, 80) + (shown.text.length > 80 ? "…" : "") + "»");
    },
    editUserMessage: (_index, content) => {
      const shown = publicUserMessage(content);
      setPrompt(shown.text);
      window.requestAnimationFrame(() => {
        const box = promptRef.current;
        if (!box) return;
        box.focus({ preventScroll: true });
        box.selectionStart = box.selectionEnd = box.value.length;
      });
      flashNotice("Текст сообщения возвращён в поле ввода — его можно поправить и отправить.");
    },
    sendUiAction: text => {
      flashNotice("Демо-превью: запрос ушёл бы агенту — «" + text.slice(0, 80) + (text.length > 80 ? "…" : "") + "»");
      setDemoBusy(true);
      if (demoBusyTimerRef.current !== null) window.clearTimeout(demoBusyTimerRef.current);
      demoBusyTimerRef.current = window.setTimeout(() => {
        setDemoBusy(false);
        demoBusyTimerRef.current = null;
      }, 1800);
    },
    prepareRollback: () => undefined,
    rollbackChanges: () => undefined,
    cancelRollback: () => undefined,
    toggleWorked: () => undefined,
    onOpenChanges: () => undefined,
  });

  const live = tab === "live";
  const blocksTab = tab === "blocks";
  const messages = live ? LIVE_MESSAGES : blocksTab ? BLOCKS_MESSAGES : COMPLETED_MESSAGES;
  const times = live ? LIVE_TIMES : blocksTab ? BLOCKS_TIMES : COMPLETED_TIMES;
  const feed = useMemo(() => buildAgentFeed({
    messages,
    messageTimes: times,
    liveActions: live ? LIVE_ACTIONS : [],
    running: live,
  }), [live, messages, times]);
  const archiveView = useRunArchive(feed, tab);
  handlersRef.current.toggleWorked = archiveView.toggleRun;
  const visibleMessages = useMemo(() => transcriptMessages(messages), [messages]);
  // Готовый ответ показывает те же быстрые команды, что агент присылает через ui.render.
  const chatUi = useMemo(() => {
    const map = new Map<ChatMessage, UiBlock[]>();
    const final = COMPLETED_MESSAGES[COMPLETED_MESSAGES.length - 1];
    if (final) map.set(final, [{
      type: "actions",
      title: "Что сделать дальше?",
      actions: [
        { label: "Показать на телефоне", prompt: "Покажи, как лендинг выглядит на телефоне, и исправь, если что-то неудобно", variant: "primary" },
        { label: "Добавить отзывы гостей", prompt: "Добавь на лендинг раздел с отзывами гостей кофейни", variant: "secondary" },
        { label: "Сделать палитру теплее", prompt: "Сделай палитру лендинга теплее: кофейные и кремовые оттенки", variant: "secondary" },
        { label: "Опубликовать сайт", prompt: "Опубликуй сайт и пришли ссылку", variant: "secondary" },
      ],
    }]);
    const blocksFinal = BLOCKS_MESSAGES[BLOCKS_MESSAGES.length - 1];
    if (blocksFinal) map.set(blocksFinal, BLOCKS_UI);
    return map;
  }, []);

  const togglePanel = (id: keyof PanelState) => setPanels(current => ({ ...current, [id]: !current[id] }));

  const sendDraft = () => {
    if (!prompt.trim()) return;
    flashNotice("Демо-превью: отправка на сервер отключена. Текст можно поправить и вернуть карандашом под сообщением.");
  };

  return <div className="app-shell agent-preview-app">
    <header className="agent-preview-bar">
      <div className="agent-preview-bar-title">
        <span className="agent-preview-badge"><Sparkles size={13}/></span>
        <div>
          <strong>Превью чата агента</strong>
          <small>Демо-данные, без сервера. Сценарий «Интерактивные блоки» показывает выбор, чек-лист и быстрые команды в работе.</small>
        </div>
      </div>
      <div className="agent-preview-tabs" role="tablist" aria-label="Сценарий превью">
        <button type="button" role="tab" aria-selected={tab === "done"} className={tab === "done" ? "active" : ""} onClick={() => setTab("done")}>Готовый диалог</button>
        <button type="button" role="tab" aria-selected={live} className={live ? "active" : ""} onClick={() => setTab("live")}>Выполняется сейчас</button>
        <button type="button" role="tab" aria-selected={blocksTab} className={blocksTab ? "active" : ""} onClick={() => setTab("blocks")}>Интерактивные блоки</button>
      </div>
    </header>
    <div className="agent-preview-workspace">
      <div className="agent-preview-projectbar">
        <span className="agent-preview-project-name">Кофейня «Утро»</span>
        <span className="agent-preview-project-meta">Чат с агентом · {live ? "идёт запуск" : blocksTab ? "интерактивные блоки" : "диалог завершён"}</span>
      </div>
      <section className="chat">
        <div className="messages-wrap">
          <div className="messages" aria-label="Переписка с агентом">
            {(feed.byAnchor.get(-1) ?? []).filter(group => !archiveView.hiddenGroups.has(group.id)).map(group => <AgentActionGroup key={group.id} group={group} headless={feed.archivedGroups.has(group.id)}/>)}
            {visibleMessages.map((_, index) => {
              if (archiveView.hiddenMessages.has(index)) return null;
              const archive = feed.archives.get(index);
              const renderRow = (rowIndex: number, archived = false) => <MessageRow
                message={visibleMessages[rowIndex]!}
                index={rowIndex}
                live={false}
                workedMs={archived ? undefined : feed.workSummary.get(rowIndex)}
                workedToggle={archived ? false : feed.archives.has(rowIndex)}
                workedOpen={archived ? false : archiveView.openRuns.has(rowIndex)}
                copied={copied === rowIndex}
                tasks={tasks === rowIndex}
                tasksBusy={tasks !== null}
                jumped={false}
                rollbackBusy={false}
                chatUi={chatUi}
                projectId="preview"
                running={live || demoBusy}
                handlers={handlersRef}
              />;
              return <Fragment key={(live ? "live-" : blocksTab ? "blocks-" : "done-") + index}>
                {archive && <RunWorkedToggle durationMs={archive.durationMs} open={archiveView.openRuns.has(index)} onToggle={() => archiveView.toggleRun(index)}/>}
                {archive && archiveView.openRuns.has(index) && <RunArchiveBody archive={archive} feed={feed} renderMessage={rowIndex => renderRow(rowIndex, true)}/>}
                {renderRow(index)}
                {(feed.byAnchor.get(index) ?? []).filter(group => !archiveView.hiddenGroups.has(group.id)).map(group => <AgentActionGroup key={group.id} group={group} headless={feed.archivedGroups.has(group.id)}/>) }
              </Fragment>;
            })}
          </div>
        </div>
        <div className="chat-status chat-status-bottom">
          <PlanPanel plan={DEMO_PLAN} collapsed={panels} onToggle={togglePanel}/>
        </div>
        <div className="composer-wrap">
          <div className="composer agent-preview-composer">
            <textarea
              ref={promptRef}
              rows={2}
              value={prompt}
              onChange={event => setPrompt(event.target.value)}
              placeholder={live ? "Агент работает… следующее сообщение встанет в очередь" : "Напишите, что изменить в проекте…"}
              aria-label="Поле ввода сообщения"
            />
            <div className="composer-footer">
              <div className="composer-tools">
                <button type="button" className="icon-button" onClick={() => flashNotice("Демо-превью: загрузка файлов отключена.")} title="Прикрепить файл" aria-label="Прикрепить файл"><Paperclip size={14}/></button>
                <AgentModeControl
                  mode={mode}
                  reasoning={reasoning}
                  webSearch={webSearch}
                  browserCheck={browserCheck}
                  reasoningAvailable
                  onMode={setMode}
                  onReasoning={setReasoning}
                  onWebSearch={setWebSearch}
                  onBrowserCheck={setBrowserCheck}
                />
                <ModelPicker
                  name="NestDev · Авто"
                  options={[]}
                  canChoose={false}
                  freeModel
                  title="Модель NestDev · Авто"
                  onSelect={() => undefined}
                  onLocked={() => undefined}
                  onOpenSettings={() => flashNotice("Демо-превью: выбор модели не подключён.")}
                />
              </div>
              <div className="composer-buttons">
                <button type="button" className="icon-button" onClick={() => flashNotice("Демо-превью: поддержка не подключена.")} title="Поддержка" aria-label="Поддержка"><LifeBuoy size={14}/></button>
                {live && <button type="button" className="send-button stop-button" onClick={() => flashNotice("Демо-превью: остановка запуска отключена.")} title="Остановить (демо)" aria-label="Остановить"><Square size={14}/></button>}
                <button type="button" className="send-button" disabled={!prompt.trim()} onClick={sendDraft} title={live ? "В очередь (демо)" : "Отправить (демо)"} aria-label={live ? "В очередь" : "Отправить"}>
                  {live ? <ListPlus size={15}/> : <Send size={15}/>}
                </button>
              </div>
            </div>
          </div>
          {demoNotice && <div className="composer-notice agent-preview-demo-notice" role="status">{demoNotice}</div>}
        </div>
      </section>
    </div>
  </div>;
}
