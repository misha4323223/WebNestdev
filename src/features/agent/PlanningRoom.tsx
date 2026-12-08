import { ArrowRight, ClipboardList, Play, RotateCcw } from "lucide-react";
import type { PlanState } from "../../lib/types";
import { NestLoader } from "../../components/NestLoader";
import { QuestionSheet, type AgentQuestion } from "./QuestionSheet";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Окно планирования нового проекта.
 *
 * Это не чат: человек видит только текущий вопрос и готовое резюме, без размышлений модели,
 * списка инструментов и служебных реплик. Планировщик уже остановлен на вопросе, поэтому окно
 * не спорит с остальной рабочей областью. Кнопка внизу переводит агента в разработчика и
 * отправляет утверждённый список шагов — до неё файлы не меняются.
 */
export function PlanningRoom({ title, loaded, question, questionBusy, questionError, onAnswer, onSkipQuestion, plan, running, resume, onContinue, onStart, onSkip }: {
  title: string;
  /** Чат уже прочитан: до этого «Собираю вопросы» — это ещё не зависание. */
  loaded: boolean;
  question: AgentQuestion | null;
  questionBusy: boolean;
  questionError: string;
  onAnswer: (answer: { selected: string[]; custom?: string }) => void;
  onSkipQuestion: () => void;
  plan: PlanState | null;
  running: boolean;
  resume: { label: string } | null;
  onContinue: () => void;
  onStart: () => void;
  onSkip: () => void;
}) {
  const { t } = useI18n();
  const ready = Boolean(plan?.items.length);
  return <section className="planning-room" aria-label={t("agent.planning.title")}>
    <div className="planning-room-inner">
      <header className="planning-room-head">
        <span className="planning-room-mark" aria-hidden="true"><ClipboardList size={18}/></span>
        <div className="planning-room-title">
          <span className="eyebrow">{t("agent.planning.eyebrow")}</span>
          <h2>{title || t("agent.planning.newProject")}</h2>
          <p>{t("agent.planning.lead")}</p>
        </div>
        <button type="button" className="ghost-button planning-room-skip" onClick={onSkip} disabled={questionBusy}>{t("agent.question.skip")}</button>
      </header>

      <div className="planning-room-stage">
        {question
          ? <QuestionSheet
              key={question.requestId}
              embedded
              prompt={question}
              busy={questionBusy}
              error={questionError}
              onAnswer={onAnswer}
              onSkip={onSkipQuestion}
            />
          : ready && plan
            ? <>
                <section className="planning-summary" aria-labelledby="planning-summary-title">
                  <header className="planning-summary-head">
                    <span className="eyebrow">{t("agent.planning.summaryEyebrow")}</span>
                    <h3 id="planning-summary-title">{t("agent.planning.summaryTitle")}</h3>
                    <p>{t("agent.planning.summaryLead")}</p>
                  </header>
                  <ol className="planning-summary-list">
                    {plan.items.map((item, index) => <li key={index}>
                      <span className="planning-summary-index" aria-hidden="true">{index + 1}</span>
                      <div>
                        <strong>{item.title}</strong>
                        {item.note && <small>{item.note}</small>}
                      </div>
                    </li>)}
                  </ol>
                </section>
                {running
                  ? <p className="planning-room-status" role="status"><NestLoader size={15} label={t("agent.planning.refining")}/><span>{t("agent.planning.refiningNow")}</span></p>
                  : <button type="button" className="send-button planning-room-start" onClick={onStart}>
                      {t("agent.planning.toDeveloper")} <ArrowRight size={15}/>
                    </button>}
              </>
            : resume && !running
              ? <div className="planning-room-resume" role="status">
                  <span className="planning-room-resume-icon" aria-hidden="true"><RotateCcw size={16}/></span>
                  <div><strong>{t("agent.planning.stopped")}</strong><span>{resume.label}</span></div>
                  <button type="button" className="send-button" onClick={onContinue}><Play size={13}/> {t("agent.resume.button")}</button>
                </div>
              : loaded && !running
                ? <div className="planning-room-empty" role="status">
                    <div><strong>{t("agent.planning.noSummary")}</strong><span>{t("agent.planning.noSummaryHint")}</span></div>
                    <button type="button" className="send-button" onClick={onStart}>
                      {t("agent.planning.toDeveloper")} <ArrowRight size={15}/>
                    </button>
                  </div>
                : <div className="planning-room-wait" role="status" aria-live="polite">
                    <NestLoader size={30} label={t("agent.planning.analysing")}/>
                    <strong>{t("agent.planning.collecting")}</strong>
                    <span>{t("agent.planning.collectingHint")}</span>
                  </div>}
      </div>

      <footer className="planning-room-foot">
        <span>{t("agent.planning.filesNote")}</span>
      </footer>
    </div>
  </section>;
}
