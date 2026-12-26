import { memo, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, ChevronDown, Copy, ListPlus, Pencil, RotateCcw, Sparkles } from "lucide-react";
import { CheckpointCard } from "./CheckpointCard";
import { formatDuration } from "./AgentFeed";
import { UiBlocks } from "./ui/UiBlocks";
import type { CheckpointNotice } from "./checkpoint-cards";
import type { ChatMessage } from "../../lib/types";
import type { UiBlock } from "../../lib/ui-blocks";
import { approvedPlanSteps, publicUserMessage } from "../../lib/agent-kickoff";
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
  resendUserMessage: (index: number, content: string) => void;
  editUserMessage: (index: number, content: string) => void;
  sendUiAction: (text: string) => void;
  prepareRollback: (notice: CheckpointNotice) => void;
  rollbackChanges: () => void;
  cancelRollback: () => void;
  toggleWorked?: (index: number) => void;
  onOpenChanges?: () => void;
};

export type MessageRowProps = {
  message: ChatMessage;
  index: number;
  /** Ответ, который модель пишет прямо сейчас. */
  live: boolean;
  /** Сколько заняла работа по этому запросу: показывается раз после окончательного ответа. */
  workedMs?: number;
  /** Под окончательным ответом есть свёрнутые промежуточные ответы и действия. */
  workedToggle?: boolean;
  /** Свёрнутая работа раскрыта. */
  workedOpen?: boolean;
  copied: boolean;
  /** Задача из этого ответа уже уходит в TASKS.md. */
  tasks: boolean;
  /** Любая отправка задач идёт прямо сейчас: кнопки не должны нажиматься повторно. */
  tasksBusy: boolean;
  jumped: boolean;
  checkpoint?: CheckpointNotice;
  rollbackTarget?: { sha: string; shortSha: string; cardSha: string };
  rollbackBusy: boolean;
  chatUi: Map<ChatMessage, UiBlock[]>;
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
  workedMs,
  workedToggle,
  workedOpen,
  copied,
  tasks,
  tasksBusy,
  jumped,
  checkpoint,
  rollbackTarget,
  rollbackBusy,
  chatUi,
  projectId,
  running,
  showAuthor,
  handlers,
}: MessageRowProps) {
  const { t } = useI18n();
  const uiBlocks = [...(chatUi.get(message) ?? []), ...(message.uiBlocks ?? [])];
  // Пустой служебный ход ассистента (только вызов инструмента, результат или размышление)
  // в переписке не нужен; живой ход остаётся, пока модель работает.
  if (message.role === "assistant" && !message.content.trim() && !live && !uiBlocks.length && !checkpoint) return null;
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
      {message.role === "assistant"
        ? <div className="message-text markdown" onClick={openMarkdownLink}>{message.content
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
      {/* Под сообщением пользователя — те же привычные действия: скопировать,
          отправить ещё раз (круглая стрелка) и вернуть текст в поле ввода (карандаш). */}
      {message.role === "user" && userText && !live && <div className="message-actions message-actions-user">
        <button type="button" className="message-action message-action-icon" onClick={() => actions.copyAnswer(index, userText)} title={t("agent.user.copy")} aria-label={t("agent.user.copy")}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        <button type="button" className="message-action message-action-icon" onClick={() => actions.resendUserMessage(index, message.content)} title={t("agent.user.resend")} aria-label={t("agent.user.resend")}>
          <RotateCcw size={13} />
        </button>
        <button type="button" className="message-action message-action-icon" onClick={() => actions.editUserMessage(index, message.content)} title={t("agent.user.edit")} aria-label={t("agent.user.edit")}>
          <Pencil size={13} />
        </button>
      </div>}
      {/* Интерактивные блоки ui.render — часть ответа; сгенерированные картинки и ролики
          показывает лента действий над ответом, отдельными сворачиваемыми карточками. */}
      {uiBlocks.length > 0 && <UiBlocks blocks={uiBlocks} projectId={projectId} busy={running} onAction={actions.sendUiAction} />}
      {message.role === "assistant" && message.content && !live && <div className="message-actions">
        <button type="button" className="message-action" onClick={() => actions.copyAnswer(index, message.content)} title={t("agent.message.copyTitle")}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{t(copied ? "agent.message.copied" : "agent.message.copy")}</span>
        </button>
        {/* Любой ответ, включая промежуточный, можно целиком перенести в задачи. */}
        <button type="button" className="message-action" onClick={() => actions.answerToTasks(index, message.content)} disabled={tasksBusy} title={t("agent.message.addTasksTitle")}>
          <ListPlus size={12} />
          <span>{t(tasks ? "agent.message.adding" : "agent.message.addTasks")}</span>
        </button>
      </div>}
      {message.role === "assistant" && typeof workedMs === "number" && workedMs > 0 && (workedToggle
        ? <button
            type="button"
            className="message-worked message-worked-toggle"
            onClick={() => actions.toggleWorked?.(index)}
            aria-expanded={Boolean(workedOpen)}
            title={t(workedOpen ? "agent.feed.collapse" : "agent.feed.expand")}
          >
            {t("agent.feed.workedFor", { duration: formatDuration(workedMs) })}
            <ChevronDown size={13} className="message-worked-chevron"/>
          </button>
        : <div className="message-worked">
            {t("agent.feed.workedFor", { duration: formatDuration(workedMs) })}
          </div>)}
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
