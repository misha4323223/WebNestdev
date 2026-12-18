import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Закладки чата: полоска у правого края переписки, по одной метке на каждый запрос
 * пользователя. Метка стоит там же, где её сообщение в переписке (позиция считается по
 * настоящим координатам строк, а не «поровну»), при наведении показывает сам запрос, а клик
 * переносит переписку к нему. В долгом чате метки собираются в группы по десять: иначе они
 * сливаются в сплошной пунктир (см. buildGroups).
 *
 * Группа — матрёшка, а не ярлык «перейти к первому». Пока группа закрыта, на рельсе одна
 * большая мятная точка; клик по ней раскрывает группу — точка исчезает, а на её месте встают
 * десять обычных меток, каждая на позиции своего запроса. Раскрывается и без клика: группа,
 * в которой сейчас читают, открывается сама, чтобы на рельсе было видно место внутри десятка.
 * Уход (прокрутка дальше, курсор с рельсы, переход по метке) собирает её обратно: на рельсе
 * снова одна большая точка. На телефоне подсказки при наведении нет: первый тап по метке
 * показывает мини-заголовок запроса, а второй тап по ней или по заголовку ведёт к запросу.
 *
 * Сама полоска — и есть прокрутка: системный бегунок в переписке спрятан, а перетаскивание вдоль
 * меток двигает переписку, как ползунок. Клик по метке остаётся переходом к запросу, поэтому
 * короткое нажатие и перетаскивание различаются по смещению пальца или курсора.
 *
 * Почему это отдельный компонент, а не часть панели: ему нужен доступ к скролл-контейнеру
 * переписки и к списку запросов, но ничего больше. Панель владеет только прокруткой — она
 * делает её так же, как и остальные свои прокрутки, и подсвечивает найденное сообщение.
 */

export type ChatBookmark = { index: number; text: string };

/** Пять запросов на одну большую точку на телефоне: раскрытая группа остаётся читаемой. */
const GROUP_SIZE = 5;
/** На десктопе рельса показывает только последние 25 запросов: старые отсекаются. */
const DESKTOP_MARK_LIMIT = 25;
/** На телефоне — последние 50 запросов: максимум десять больших точек, старые скрыты. */
const MOBILE_MARK_LIMIT = 50;
/** Шаг между раскрытыми точками группы: они стоят ровно и не сливаются в полоску. */
const MEMBER_STEP = 16;
/** Расстояние от раскрытой точки до большой, при котором большая временно прячется. */
const MEMBER_CLEARANCE = 15;

/**
 * В подсказке должен быть текст пользователя, а не markdown: разметку убираем, строки склеиваем.
 * `limit` нужен окошкам с прокруткой: в них текста больше, чем в короткой подсказке.
 * `limit = 0` — не обрезать вовсе (подсказка на десктопе прокручивается целиком).
 */
function preview(text: string, limit = 240) {
  const plain = text
    .replace(/```[\s\S]*?```/g, " … ")
    .replace(/[`*_>#[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!limit || plain.length <= limit) return plain;
  return plain.slice(0, limit).trimEnd() + "…";
}

type Mark = { index: number; ratio: number; top: number };
type RailGroup = { key: string; start: number; members: Mark[]; ratio: number };

/**
 * Метки рельсы. Пока запросов немного — один запрос, одна метка, как раньше. Но в долгом чате
 * сорок запросов превращали полоску в сплошной пунктир, где уже не видно ни позиции, ни смысла:
 * поэтому каждые десять соседних запросов собираются в одну точку светлого каму. Такая точка
 * отличается от одиночной и раскрывается в свои запросы (см. компонент).
 */
function buildGroups(marks: Mark[], compact: boolean): RailGroup[] {
  if (marks.length <= GROUP_SIZE) {
    return marks.map((mark, position) => ({
      key: String(mark.index),
      start: position,
      members: [mark],
      ratio: compact ? (position + 0.5) / marks.length : mark.ratio,
    }));
  }
  const groups: RailGroup[] = [];
  for (let start = 0; start < marks.length; start += GROUP_SIZE) {
    const members = marks.slice(start, start + GROUP_SIZE);
    // Середина группы: точка стоит там, где её запросы, а не на одном из них.
    const ratio = compact
      ? (start + members.length / 2) / marks.length
      : (members[0].ratio + members[members.length - 1].ratio) / 2;
    groups.push({ key: "g" + start, start, members, ratio });
  }
  return groups;
}

export function ChatBookmarks({ containerRef, items, onJump }: {
  /** Скролл-контейнер переписки: тот же узел, в котором живут строки сообщений. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  items: ChatBookmark[];
  onJump: (index: number) => void;
}) {
  const { t, tp } = useI18n();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Раскрытая кликом группа. Живёт до первого ухода: прокрутки, курсора с рельсы или перехода
  // по метке — дальше раскрытием снова владеет позиция чтения.
  const [expanded, setExpanded] = useState<string | null>(null);
  // Раскрытие по позиции включается только после настоящей прокрутки: при открытии чата
  // рельса показывает те самые большие точки, а не одну уже раскрытую.
  const [scrolled, setScrolled] = useState(false);
  // Подсказка привязана к точке рельсы, а не к сообщению: у группы запросов одна точка.
  const [hovered, setHovered] = useState<string | null>(null);
  // На телефоне первый тап показывает заголовок, второй — переходит. `picked` хранит именно
  // выбранную метку, чтобы заголовок не зависел от hover, которого на тач-экране нет.
  const [picked, setPicked] = useState<number | null>(null);
  // На телефоне рельса узкая, и полоски в настоящих координатах слипаются в одну. Там это точки,
  // расставленные поровну (по одной на запрос или на группу), — так «точка = мой запрос» читается
  // сразу, а не превращается в пунктир из десятка соседних полосок.
  // Перетаскивание полоски: moved — смещение больше порога, тогда отпускание не считается кликом
  // по метке. Слушатели висят на window, а не на самой полоске: палец во время перетаскивания
  // уходит за её пределы, а захват указателя отнял бы click у меток — по ним нужен переход.
  const railRef = useRef<HTMLDivElement>(null);
  // Высота рельсы в пикселях: по ней раскрытая группа считает, сколько места у неё на одну
  // метку. Без этого в узком окне десять кнопок ложились друг на друга и тап попадал в соседнюю.
  const [railHeight, setRailHeight] = useState(0);
  const dragRef = useRef<{ moved: boolean; startY: number; top: number; height: number } | null>(null);
  const suppressClickRef = useRef(false);
  const detachRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { detachRef.current?.(); }, []);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 650px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 650px)");
    const onChange = () => setCompact(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { if (!compact) setPicked(null); }, [compact]);
  // Тап вне рельсы закрывает мини-заголовок, чтобы он не оставался поверх переписки.
  useEffect(() => {
    if (picked === null) return;
    const close = (event: PointerEvent) => {
      const rail = railRef.current;
      if (rail && event.target instanceof Node && rail.contains(event.target)) return;
      setPicked(null);
    };
    document.addEventListener("pointerdown", close, { passive: true });
    return () => document.removeEventListener("pointerdown", close);
  }, [picked]);
  // Список и высота контента меняются на каждом кадре стрима, поэтому измерения читаются из
  // ref-ов: эффекты не должны переподписываться из-за нового массива на каждый рендер.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const compactRef = useRef(compact);
  compactRef.current = compact;
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const heightRef = useRef(0);
  const pendingRef = useRef<number | null>(null);
  const indices = items.map(item => item.index).join(",");

  /** Бегунок у края: высота — доля видимой части переписки, место — доля прокрутки. */
  const syncThumb = useCallback((box: HTMLDivElement) => {
    const rail = railRef.current;
    if (!rail) return;
    const max = box.scrollHeight - box.clientHeight;
    const size = box.scrollHeight > 0 ? Math.max(0.08, Math.min(1, box.clientHeight / box.scrollHeight)) : 1;
    const top = max > 0 ? (box.scrollTop / max) * (1 - size) : 0;
    rail.style.setProperty("--rail-thumb-top", (top * 100).toFixed(2) + "%");
    rail.style.setProperty("--rail-thumb-size", (size * 100).toFixed(2) + "%");
  }, []);

  const measure = useCallback(() => {
    const box = containerRef.current;
    if (!box) return;
    const height = box.scrollHeight;
    heightRef.current = height;
    const rail = railRef.current;
    if (rail) {
      const measured = rail.getBoundingClientRect().height;
      setRailHeight(current => Math.abs(current - measured) < 0.5 ? current : measured);
    }
    // Верх контента в координатах страницы: так позиция строки не зависит от того, кто
    // оказался offsetParent у сообщения.
    syncThumb(box);
    const contentTop = box.getBoundingClientRect().top - box.scrollTop;
    const next = itemsRef.current.flatMap(item => {
      const row = box.querySelector<HTMLElement>('[data-message-index="' + item.index + '"]');
      if (!row) return [];
      const top = Math.max(0, row.getBoundingClientRect().top - contentTop);
      const ratio = height > 0 ? Math.min(1, top / height) : 0;
      return [{ index: item.index, ratio, top }];
    });
    setMarks(next);
  }, [containerRef, syncThumb]);

  // Стрим переписывает сообщение на каждый токен, а замер — это чтение раскладки. Поэтому
  // пересчёт склеивается: не чаще одного раза за ~140 мс, сколько бы изменений ни пришло.
  const scheduleMeasure = useCallback(() => {
    if (pendingRef.current !== null) return;
    pendingRef.current = window.setTimeout(() => { pendingRef.current = null; measure(); }, 140);
  }, [measure]);

  // Позиции меняет не прокрутка, а длина переписки: пересчитываем на появление сообщений и на
  // изменение окна, а на прокрутке — только если высота контента разошлась с замеренной.
  // biome-ignore lint/correctness/useExhaustiveDependencies: indices is a trigger: the stream replaces the array while measure reads items from a ref
  useEffect(() => { measure(); }, [indices, measure]);

  useEffect(() => {
    const onResize = () => scheduleMeasure();
    window.addEventListener("resize", onResize);
    // Шрифты и картинки догружаются уже после первого замера и меняют высоту строк.
    const observer = new MutationObserver(() => scheduleMeasure());
    const box = containerRef.current;
    if (box) observer.observe(box, { childList: true, subtree: true, characterData: true });
    return () => {
      window.removeEventListener("resize", onResize);
      observer.disconnect();
      if (pendingRef.current !== null) { window.clearTimeout(pendingRef.current); pendingRef.current = null; }
    };
  }, [containerRef, scheduleMeasure]);

  useEffect(() => {
    const box = containerRef.current;
    if (!box) return;
    const onScroll = () => {
      if (box.scrollHeight !== heightRef.current) scheduleMeasure();
      syncThumb(box);
      // Прокрутка — это уход от группы, раскрытой кликом: дальше раскрытием владеет позиция чтения.
      setExpanded(null);
      setPicked(null);
      // На десктопе полоски — последние 25 запросов. Активна полоска запроса, который сейчас
      // ближе всего к середине видимой части.
      const anchor = box.scrollTop + box.clientHeight * 0.4;
      let current: number | null = null;
      if (!compactRef.current) {
        const shown = marksRef.current.slice(-DESKTOP_MARK_LIMIT);
        let best = Infinity;
        for (const mark of shown) {
          const distance = Math.abs(mark.top - anchor);
          if (distance < best) { best = distance; current = mark.index; }
        }
      } else {
        for (const mark of marksRef.current) if (mark.top <= anchor) current = mark.index;
      }
      setActiveIndex(current);
    };
    const onUserScroll = () => { onScroll(); setScrolled(true); };
    box.addEventListener("scroll", onUserScroll, { passive: true });
    // Первый замер — не прокрутка: он только расставляет активную метку.
    onScroll();
    return () => box.removeEventListener("scroll", onUserScroll);
  }, [containerRef, scheduleMeasure, syncThumb]);

  // Прокрутка полоской: доля от высоты рельсы — та же доля от прокручиваемой длины переписки.
  const scrollToRatio = useCallback((ratio: number) => {
    const box = containerRef.current;
    if (!box) return;
    const max = box.scrollHeight - box.clientHeight;
    if (max <= 0) return;
    box.scrollTop = Math.max(0, Math.min(1, ratio)) * max;
  }, [containerRef]);
  /** Переход к запросу всегда закрывает и заголовок, и раскрытую группу. */
  function jumpTo(index: number) {
    setPicked(null);
    setExpanded(null);
    onJump(index);
  }

  function railPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    // Тап по пустой части рельсы снимает выбранный заголовок, но не мешает перетаскиванию.
    if (event.target === event.currentTarget) setPicked(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const drag = { moved: false, startY: event.clientY, top: rect.top, height: rect.height };
    dragRef.current = drag;

    const move = (e: PointerEvent) => {
      // Порог в несколько пикселей: палец на телефоне всегда чуть смещается, и без него каждый
      // клик по метке превращался бы в прокрутку.
      if (!drag.moved && Math.abs(e.clientY - drag.startY) < 4) return;
      drag.moved = true;
      if (drag.height > 0) scrollToRatio((e.clientY - drag.top) / drag.height);
    };
    const end = () => {
      detachRef.current?.();
      dragRef.current = null;
      if (!drag.moved) return;
      suppressClickRef.current = true;
      // Снять запрет после того, как браузер разошлёт click по метке под пальцем.
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    };
    detachRef.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      detachRef.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  if (items.length < 2) return null;

  const textOf = (index: number) => itemsRef.current.find(item => item.index === index)?.text ?? "";
  // «28/53»: какой по счёту это запрос пользователя и сколько их всего в переписке. Для группы
  // показывается диапазон её запросов: видно и место в чате, и сколько их в одной точке.
  const ordinalOf = (index: number) => itemsRef.current.findIndex(item => item.index === index) + 1;
  const countOf = (group: RailGroup) => {
    const first = ordinalOf(group.members[0].index);
    if (group.members.length === 1) return first + "/" + items.length;
    const last = ordinalOf(group.members[group.members.length - 1].index);
    return first + "–" + last + "/" + items.length;
  };
  // Десктоп: ровный ряд последних 25 запросов, как полоски в Freebuff. Старые отсекаются.
  const desktopMarks = marks.slice(-DESKTOP_MARK_LIMIT);
  // Телефон: последние 50 запросов, собранные в группы по пять.
  const mobileMarks = compact ? marks.slice(-MOBILE_MARK_LIMIT) : [];
  const groups = compact ? buildGroups(mobileMarks, true) : [];
  const activeGroup = compact && scrolled && activeIndex !== null
    ? groups.find(group => group.members.length > 1 && group.members.some(member => member.index === activeIndex)) ?? null
    : null;
  const clickedGroup = compact && expanded ? groups.find(group => group.key === expanded && group.members.length > 1) ?? null : null;
  const openKey = (clickedGroup ?? activeGroup)?.key ?? null;

  /** Центры раскрытых точек группы в пикселях: ровный шаг вокруг места большой точки. */
  const memberTops = (group: RailGroup) => {
    if (railHeight <= 0) return [];
    const center = group.ratio * railHeight;
    const span = Math.max(0, group.members.length - 1) * MEMBER_STEP;
    const start = Math.max(10, Math.min(railHeight - 10 - span, center - span / 2));
    return group.members.map((_, position) => start + position * MEMBER_STEP);
  };
  const openGroup = compact && openKey ? groups.find(group => group.key === openKey && group.members.length > 1) ?? null : null;
  const openTops = openGroup ? memberTops(openGroup) : [];

  /** Метки раскрытой группы: пять запросов с ровным шагом вокруг своей большой точки. */
  const renderMembers = (group: RailGroup) => {
    const total = Math.max(1, mobileMarks.length);
    const tops = memberTops(group);
    return group.members.map((member, position) => {
      // До первого замера высоты рельсы остаётся процентная позиция, после — ровный шаг в пикселях.
      const key = "m" + member.index;
      const active = member.index === activeIndex;
      return <button
        key={key}
        type="button"
        className={"chat-bookmark is-member" + (active ? " is-active" : "") + (picked === member.index ? " is-picked" : "")}
        style={railHeight > 0
          ? { top: tops[position] + "px", height: "16px", animationDelay: position * 24 + "ms" }
          : { top: ((group.start + position + 0.5) / total * 100) + "%", height: "16px", animationDelay: position * 24 + "ms" }}
        onClick={() => {
          if (suppressClickRef.current) return;
          // На телефоне первый тап показывает, куда ведёт метка; повторный уже переходит.
          if (compact && picked !== member.index) { setPicked(member.index); return; }
          // Переход — это уход из группы: после него рельса снова собирается в большие точки.
          jumpTo(member.index);
        }}
        onMouseEnter={() => { setHovered(key); measure(); }}
        onMouseLeave={() => setHovered(current => (current === key ? null : current))}
        onFocus={() => { setHovered(key); measure(); }}
        onBlur={() => setHovered(null)}
        aria-label={t(compact && picked !== member.index ? "agent.bookmarks.show" : "agent.bookmarks.jump", {text: preview(textOf(member.index))})}
      >
        <i aria-hidden="true"/>
        {compact && picked === member.index && <span className="chat-bookmark-label" aria-hidden="true" onPointerDown={event => event.stopPropagation()}>
          {preview(textOf(member.index), 900)}
        </span>}
        {hovered === key && !compact && <span className="chat-bookmark-tip" role="tooltip">
          <strong>{t("agent.bookmarks.tooltip", {position: ordinalOf(member.index), total: items.length})}</strong>
          {preview(textOf(member.index), 0)}
        </span>}
      </button>;
    });
  };

  // Пока открыт мини-заголовок, рельса отдаёт жест браузеру: иначе её touch-action:none
  // запрещал бы прокрутку текста внутри окошка.
  return <div className={"chat-bookmarks" + (picked !== null ? " is-picking" : "") + (compact && marks.length > MOBILE_MARK_LIMIT ? " has-history" : "")} ref={railRef} aria-label={t("agent.bookmarks.railAria")} role="navigation"
    onPointerDown={railPointerDown}
    // Курсор ушёл с рельсы — раскрытая кликом группа собирается обратно. На телефоне «уход»
    // наступает прокруткой, поэтому исчезновение пальца здесь ничего не закрывает.
    onPointerLeave={event => { if (event.pointerType !== "touch") setExpanded(null); }}
  >
    {!compact && desktopMarks.map((mark, position) => {
      const ratio = (position + 0.5) / desktopMarks.length;
      const key = "m" + mark.index;
      const active = mark.index === activeIndex;
      return <button
        key={key}
        type="button"
        className={"chat-bookmark is-tick" + (active ? " is-active" : "")}
        style={{ top: (ratio * 100) + "%" }}
        onClick={() => {
          if (suppressClickRef.current) return;
          jumpTo(mark.index);
        }}
        onMouseEnter={() => { setHovered(key); measure(); }}
        onMouseLeave={() => setHovered(current => (current === key ? null : current))}
        onFocus={() => { setHovered(key); measure(); }}
        onBlur={() => setHovered(null)}
        aria-label={t("agent.bookmarks.jump", {text: preview(textOf(mark.index))})}
      >
        <i aria-hidden="true"/>
        {hovered === key && <span className="chat-bookmark-tip" role="tooltip">
          <strong>{t("agent.bookmarks.tooltip", {position: ordinalOf(mark.index), total: items.length})}</strong>
          {preview(textOf(mark.index), 0)}
        </span>}
      </button>;
    })}
    {compact && groups.map(group => {
      if (openKey === group.key) return renderMembers(group);
      // Соседняя большая точка, на которую зашла бы раскрытая группа, временно прячется:
      // так маленькие точки не наезжают на большие и по каждой легко попасть пальцем.
      if (railHeight > 0 && openTops.length) {
        const center = group.ratio * railHeight;
        if (openTops.some(top => Math.abs(top - center) < MEMBER_CLEARANCE)) return null;
      }
      // Точка — это один запрос или группа из пяти: группа раскрывается, одиночная ведёт к себе.
      const lead = group.members[0];
      const grouped = group.members.length > 1;
      const active = group.members.some(member => member.index === activeIndex);
      return <button
        key={group.key}
        type="button"
        className={"chat-bookmark" + (active ? " is-active" : "") + (grouped ? " is-group" : "") + (picked === lead.index ? " is-picked" : "")}
        style={{ top: (group.ratio * 100) + "%" }}
        onClick={() => {
          if (suppressClickRef.current) return;
          if (grouped) { setPicked(null); setExpanded(group.key); return; }
          if (compact && picked !== lead.index) { setPicked(lead.index); return; }
          jumpTo(lead.index);
        }}
        onMouseEnter={() => { setHovered(group.key); measure(); }}
        onMouseLeave={() => setHovered(current => (current === group.key ? null : current))}
        onFocus={() => { setHovered(group.key); measure(); }}
        onBlur={() => setHovered(null)}
        aria-label={grouped
          ? t("agent.bookmarks.expandGroup", {count: group.members.length, text: preview(textOf(lead.index))})
          : t(compact && picked !== lead.index ? "agent.bookmarks.show" : "agent.bookmarks.jump", {text: preview(textOf(lead.index))})}
      >
        <i aria-hidden="true"/>
        {compact && picked === lead.index && <span className="chat-bookmark-label" aria-hidden="true" onPointerDown={event => event.stopPropagation()}>
          {preview(textOf(lead.index), 900)}
        </span>}
        {hovered === group.key && !compact && <span className="chat-bookmark-tip" role="tooltip">
          <strong>{countOf(group)}{grouped ? " · " + tp("agent.bookmarks.requests", group.members.length) : t("agent.bookmarks.yourRequest")}</strong>
          {preview(textOf(lead.index), 0)}
          {grouped && <em>{t("agent.bookmarks.expandHint")}</em>}
        </span>}
      </button>;
    })}
  </div>;
}
