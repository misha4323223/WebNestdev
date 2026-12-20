import { memo, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, ExternalLink, ListPlus, Sparkles } from "lucide-react";
import { MessageThinking, type ChatImage } from "./agent-activity";
import { CheckpointCard } from "./CheckpointCard";
import { InterimAnswer } from "./InterimAnswer";
import { UiBlocks } from "./ui/UiBlocks";
import type { CheckpointNotice } from "./checkpoint-cards";
import type { ReasoningTrace } from "./reasoning-trace";
import type { ChatMessage } from "../../lib/types";
import type { UiBlock } from "../../lib/ui-blocks";
import { approvedPlanSteps, publicUserMessage } from "../../lib/agent-kickoff";
import { stepSummary } from "../../lib/interim-answers";
import { projectAssetUrl } from "../../lib/project-api";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Строка переписки — отдельный компонент, потому что текст в поле ввода и ответ агента — это
 * разные вещи. Раньше поле ввода держало состояние панели, и одна буква перерисовывала весь
 * список сообщений: каждый ответ заново разбирался как markdown, а в долгом чате это заметная
 * задержка. Теперь буква в поле не меняет ни одного свойства строки, и `memo` её пропускает:
 * разбор markdown идёт только когда меняется само сообщение.
 */

/**
 * Ответ агента — markdown: заголовки, списки, таблицы и блоки кода. Таблица оборачивается
 * в прокручиваемый контейнер, иначе широкая таблица растягивает всю переписку, а ссылка
 * из ответа открывается в новой вкладке, не уводя из рабочей области.
 */
const markdownComponents: Components = {
  table: ({ node, ...props }) => { void node; return <div className="md-table"><table {...props} /></div>; },
};

function openMarkdownLink(event: ReactMouseEvent<HTMLDivElement>) {
  const anchor = (event.target as HTMLElement).closest("a");
  const href = anchor?.getAttribute("href");
  // Только внешние ссылки уходят в новую вкладку: якоря и относительные пути должны работать
  // как обычно, а `javascript:`-адрес сюда не попадает вовсе.
  if (!href || !anchor || !/^https?:/i.test(href)) return;
  event.preventDefault();
  window.open(href, "_blank", "noopener,noreferrer");
}

/**
 * Действия строки. Они лежат в ref панели, а не в свойствах: панель создаёт обработчики заново
 * на каждый рендер, и новая функция в свойствах отключала бы `memo` у всех строк сразу.
 * Identity самого ref не меняется, а вызов всегда идёт в актуальной версии обработчика.
 */
export type MessageRowHandlers = {
  copyAnswer: (index: number, content: string) => void;
  answerToTasks: (index: number, content: string) => void;
  toggleInterim: (index: number) => void;
  sendUiAction: (text: string) => void;
  prepareRollback: (notice: CheckpointNotice) => void;
  rollbackChanges: () => void;
  cancelRollback: () => void;
  onOpenChanges?: () => void;
  /** Человек читает размышления выше: переписка не должна сама прыгать вниз. */
  stopAutoScroll?: () => void;
};

export type MessageRowProps = {
  message: ChatMessage;
  index: number;
  /** Ответ, который модель пишет прямо сейчас. */
  live: boolean;
  trace?: ReasoningTrace;
  /** Размышление уже вошло в общий блок шагов и не рисуется отдельно. */
  covered: boolean;
  interim: boolean;
  expanded: boolean;
  copied: boolean;
  /** Задача из этого ответа уже уходит в TASKS.md. */
  tasks: boolean;
  /** Любая отправка задач идёт прямо сейчас: кнопки не должны нажиматься повторно. */
  tasksBusy: boolean;
  jumped: boolean;
  checkpoint?: CheckpointNotice;
  rollbackTarget?: { sha: string; shortSha: string; cardSha: string };
  rollbackBusy: boolean;
  chatImages: Map<ChatMessage, ChatImage[]>;
  chatUi: Map<ChatMessage, UiBlock[]>;
  liveImages: Array<{ messageIndex: number; image: ChatImage }>;
  projectId: string;
  running: boolean;
  /** Показывать автора реплики: в совместном проекте важно, кто написал сообщение. */
  showAuthor?: boolean;
  handlers: RefObject<MessageRowHandlers>;
};

export const MessageRow = memo(function MessageRow({
  message,
  index,
  live,
  trace,
  covered,
  interim,
  expanded,
  copied,
  tasks,
  tasksBusy,
  jumped,
  checkpoint,
  rollbackTarget,
  rollbackBusy,
  chatImages,
  chatUi,
  liveImages,
  projectId,
  running,
  showAuthor,
  handlers,
}: MessageRowProps) {
  const { t } = useI18n();
  // Если сервер сохранил только структурный узел, без плоской копии, он всё равно виден.
  const reasoningText = message.role === "assistant"
    ? (message.reasoning?.trim() ? message.reasoning : message.reasoningBlocks?.[0]?.text)
    : undefined;
  const hasReasoning = message.role === "assistant" && Boolean(reasoningText?.trim());
  const uiBlocks = [...(chatUi.get(message) ?? []), ...(message.uiBlocks ?? [])];
  // Пустой ход ассистента состоял только из вызова инструмента (или из размышления,
  // которое в планировании не показывается): после вопросов такие облака в чате не нужны.
  // Исключение — якорь сгруппированных размышлений: он должен быть виден, даже если текст
  // ответа пустой. Живой ход оставляем — в нём размышление видно, пока модель работает.
  if (message.role === "assistant" && !message.content.trim() && !live && !trace && !uiBlocks.length && !checkpoint && (!hasReasoning || covered)) return null;
  // Картинки, которые агент показал в этом запуске, и картинки из сохранённой истории —
  // один список без повторов: пока запуск идёт, результата инструмента в сообщениях ещё нет.
  const images = [...(chatImages.get(message) ?? []), ...liveImages.filter(item => item.messageIndex === index).map(item => item.image)]
    .filter((image, position, list) => list.findIndex(other => other.url === image.url) === position);
  // Превью вложений пользователя: путь берётся из служебного хвоста сообщения, поэтому
  // картинка остаётся в переписке и после перезагрузки, а не только в поле ввода.
  const approvedPlan = message.role === "user" ? approvedPlanSteps(message.content) : null;
  if (approvedPlan) return <div className="message-row plan-approved-row" data-message-index={index}>
    <section className="plan-approved-card" aria-label={t("agent.plan.approvedEyebrow")}>
      <header className="plan-approved-head">
        <span className="plan-approved-mark" aria-hidden="true"><Sparkles size={16}/></span>
        <div className="plan-approved-title">
          <span className="eyebrow">{t("agent.plan.approvedEyebrow")}</span>
          <strong>{t("agent.plan.approvedTitle")}</strong>
          <span className="plan-approved-sub">{t("agent.plan.approvedLead", { count: approvedPlan.length })}</span>
        </div>
      </header>
      {approvedPlan.length > 0 && <ol className="plan-approved-steps">
        {approvedPlan.map((step, position) => <li key={position}>
          <span className="plan-approved-index" aria-hidden="true">{position + 1}</span>
          <span className="plan-approved-text">
            <span>{step.title}</span>
            {step.note && <small>{step.note}</small>}
          </span>
        </li>)}
      </ol>}
    </section>
  </div>;
  const shown = message.role === "user" ? publicUserMessage(message.content) : null;
  const uploadedImages = (shown?.attachments ?? [])
    .filter(item => item.image)
    .map(item => ({ url: item.remote ? item.path : projectAssetUrl(projectId, item.path), path: item.path }))
    .filter((image, position, list) => list.findIndex(other => other.url === image.url) === position);
  // Подпись «Изображение» нужна только закладкам и списку сессий; в самом сообщении
  // достаточно картинки, без текстовой заглушки вместо имени файла.
  const userText = shown?.text === "Изображение" && uploadedImages.length ? "" : shown?.text ?? "";
  const actions = handlers.current;

  return <div className={"message-row " + message.role + (jumped ? " is-jumped" : "")} data-message-index={index}>
    <div className="message-content">
      {/* Размышление — над ответом, в своём контейнере, который можно свернуть и развернуть.
          Несколько шагов одного запуска показываются одним родительским блоком с подшагами. */}
      {trace
        ? <MessageThinking text="" running={trace.running} steps={trace.steps} onReading={() => actions.stopAutoScroll?.()} />
        : message.role === "assistant" && (reasoningText || live) && !covered && <MessageThinking text={reasoningText ?? ""} running={live} onReading={() => actions.stopAutoScroll?.()} />}
      {message.role === "assistant"
        ? interim
          ? <InterimAnswer
              open={expanded}
              summary={stepSummary(message.content)}
              onToggle={() => actions.toggleInterim(index)}
              onClick={openMarkdownLink}
            ><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{message.content}</Markdown></InterimAnswer>
          : <div className="message-text markdown" onClick={openMarkdownLink}>{message.content
              ? <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{message.content}</Markdown>
              : ""}</div>
        : userText ? <>
            {message.role === "user" && showAuthor && message.author && <div className="message-author" title={message.author.email}>
              <span>{t("collaboration.agent.author")}</span> {message.author.email.split("@")[0] || message.author.email}
            </div>}
            <div className="message-text">{userText}</div>
          </> : null}
      {/* Вложение пользователя — картинкой, а не именем файла. */}
      {uploadedImages.length > 0 && <div className="message-images message-uploads">
        {uploadedImages.map((image, position) => <figure className="message-image message-upload-image" key={image.url + "-" + position}>
          <a href={image.url} target="_blank" rel="noreferrer" title={t("agent.image.open")}>
            <img src={image.url} alt={t("agent.image.attachedAlt")} loading="lazy" />
          </a>
        </figure>)}
      </div>}
      {/* Нарисованная картинка — в самой переписке, а не только в списке действий:
          человек просил её увидеть, а не найти файл в дереве проекта. */}
      {uiBlocks.length > 0 && <UiBlocks blocks={uiBlocks} projectId={projectId} busy={running} onAction={actions.sendUiAction} />}
      {images.length > 0 && <div className="message-images">
        {images.map(image => <figure className="message-image" key={image.url}>
          <a href={image.url} target="_blank" rel="noreferrer" title={t(image.kind === "video" ? "agent.image.openVideoTab" : "agent.image.openTab")}>
            {image.kind === "video"
              ? <video src={image.url} controls preload="metadata" aria-label={image.prompt || t("agent.image.videoAlt")} />
              : <img src={image.url} alt={image.prompt || t("agent.image.generatedAlt")} loading="lazy" />}
          </a>
          <figcaption>
            <code title={image.path}>{image.path}</code>
            {image.pageUrl
              ? <a href={image.pageUrl} target="_blank" rel="noreferrer">{t("agent.image.openPage")} <ExternalLink size={10} /></a>
              : <span>{t("agent.image.openLower")}</span>}
          </figcaption>
        </figure>)}
      </div>}
      {message.role === "assistant" && message.content && !live && <div className="message-actions">
        <button className="message-action" onClick={() => actions.copyAnswer(index, message.content)} title={t("agent.message.copyTitle")}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{t(copied ? "agent.message.copied" : "agent.message.copy")}</span>
        </button>
        {/* Промежуточный итог — не результат: переносить из него список дел в TASKS.md нельзя. */}
        {!interim && <button className="message-action" onClick={() => actions.answerToTasks(index, message.content)} disabled={tasksBusy} title={t("agent.message.addTasksTitle")}>
          <ListPlus size={12} />
          <span>{t(tasks ? "agent.message.adding" : "agent.message.addTasks")}</span>
        </button>}
      </div>}
      {checkpoint && <div className="message-checkpoint">
        <CheckpointCard
          checkpoint={checkpoint}
          target={rollbackTarget}
          busy={rollbackBusy}
          onPrepare={() => actions.prepareRollback(checkpoint)}
          onRollback={() => actions.rollbackChanges()}
          onCancel={() => actions.cancelRollback()}
          onOpenChanges={actions.onOpenChanges}
        />
      </div>}
    </div>
  </div>;
});
