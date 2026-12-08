import { useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import { BrandWordmark } from "../../components/BrandWordmark";
import { realAccountEmail } from "../../lib/account-contact";
import {
  saveOnboardingAnswers, saveOnboardingProfile, saveOnboardingSource,
  type OnboardingAnswers as ProjectKickoff, type OnboardingAnswersInput,
} from "../../lib/onboarding";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ideaHintKeys, labelKeyForValue, questions, type AnswerKey } from "./questions";

/**
 * Знакомство после входа: контакты для связи, пять коротких вопросов и название проекта.
 *
 * Первый экран собирает имя и, по желанию, почту — на неё отвечают человеку. Согласия на письма
 * стоят флажками и не обязательны; рекламное включается только явно и только при наличии почты.
 * Дальше ответы сразу уходят агенту вместе с идеей, а источник знакомства сохраняется в профиле
 * для аналитики — агенту он не нужен.
 *
 * Форма знакомства: один вопрос на экран, крупные варианты, шаг назад. Пропустить можно только
 * после того, как контакты сохранены: иначе аккаунт остался бы без данных для обратной связи.
 */

/** Проверка та же, что на сервере: без домена адрес не годится для ответа. */
function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

export function OnboardingFlow({ accountEmail, onStart, onSkip }: {
  accountEmail: string;
  /** Создаёт проект с ответами знакомства и открывает рабочую область. */
  onStart: (answers: ProjectKickoff) => Promise<void>;
  /** Закрывает знакомство: контакты к этому моменту уже сохранены. */
  onSkip: () => void;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  // У входа по телефону адрес служебный — поле остаётся пустым, человек вписывает свою почту.
  const [email, setEmail] = useState(() => realAccountEmail(accountEmail));
  const [newsletter, setNewsletter] = useState(true);
  const [productUpdates, setProductUpdates] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [answers, setAnswers] = useState<Partial<Record<AnswerKey, string>>>({});
  const [projectName, setProjectName] = useState(() => t("onboarding.field.projectPlaceholder"));
  const [idea, setIdea] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const finalStep = questions.length + 1;
  const question = step >= 1 && step <= questions.length ? questions[step - 1] : null;
  const onFinal = step === finalStep;
  // Почта необязательна: аккаунт может быть привязан к телефону. Но если её начали вводить,
  // адрес должен быть настоящим — иначе обещание «ответим на почту» станет ложным.
  const canSaveContact = name.trim().length >= 2 && (!email.trim() || validEmail(email));
  const canSubscribe = Boolean(email.trim());

  /**
   * Выбор варианта сразу уходит на сервер: ответы нужны админке, а не только агенту, и не должны
   * теряться, если человек закроет форму на следующем вопросе. Ошибка сохранения не мешает идти
   * дальше — она лишь говорит, что ответ не записан.
   */
  function choose(key: AnswerKey, value: string) {
    setAnswers(current => ({ ...current, [key]: value }));
    void saveOnboardingAnswers({ [key]: value } as OnboardingAnswersInput)
      .catch(() => setError(t("onboarding.answerFailed")));
  }

  /** Контакты уходят на сервер сразу: почта остаётся у нас, даже если человек уйдёт с вопросов. */
  async function submitContacts(event?: FormEvent) {
    event?.preventDefault();
    if (busy || !canSaveContact) return;
    setBusy(true);
    setError("");
    try {
      await saveOnboardingProfile({
        name: name.trim(),
        email: email.trim(),
        newsletter,
        // Без почты рекламное согласие не имеет смысла: некуда отправлять.
        productUpdates: productUpdates && canSubscribe,
      });
      setProfileSaved(true);
      setStep(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("onboarding.contactsFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function createProject(event?: FormEvent) {
    event?.preventDefault();
    if (busy || !idea.trim()) return;
    setBusy(true);
    setError("");
    try {
      // Источник сохраняется отдельно: он не нужен агенту, но нужен рассылке и аналитике.
      await saveOnboardingSource(answers.source ?? "Другое");
      // Последний шаг дописывает идею и название проекта к уже сохранённым ответам. Неудача не
      // отменяет создание проекта: контакты и выборы вариантов к этому моменту уже в базе.
      await saveOnboardingAnswers({
        role: answers.role,
        level: answers.level,
        build: answers.build,
        goal: answers.goal,
        source: answers.source ?? "Другое",
        idea: idea.trim(),
        projectName: projectName.trim() || t("onboarding.field.projectPlaceholder"),
      }).catch(() => undefined);
      await onStart({
        role: answers.role ?? "Другое",
        level: answers.level ?? "Немного практики",
        build: answers.build ?? "Пока не решил",
        goal: answers.goal ?? "Личный проект",
        idea: idea.trim(),
        projectName: projectName.trim() || t("onboarding.field.projectPlaceholder"),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("onboarding.createFailed"));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (step === 0) void submitContacts();
    else if (onFinal) void createProject();
  }

  return <div className="onboarding" role="dialog" aria-modal="true" aria-label={t("onboarding.aria")}>
    <form className="onboarding-card" onSubmit={submit}>
      <header className="onboarding-head">
        <div className="onboarding-brand">
          <BrandWordmark size="sm"/>
        </div>
        {/* Пропуск появляется только после сохранения контактов: имя и почта не должны теряться. */}
        {profileSaved
          ? <button type="button" className="ghost-button onboarding-skip" onClick={onSkip} disabled={busy}>{t("onboarding.skip")}</button>
          : <span className="onboarding-head-note">{t("onboarding.timeNote")}</span>}
      </header>

      <div className="onboarding-progress" aria-hidden="true">
        {Array.from({ length: finalStep + 1 }, (_, index) => <span key={index}
          className={"onboarding-step" + (index < step ? " is-done" : index === step ? " is-current" : "")}/>)}
      </div>

      {step === 0 && <div className="onboarding-body">
        <span className="eyebrow">{t("onboarding.intro.eyebrow")}</span>
        <h1>{t("onboarding.intro.title")}</h1>
        <p>{t("onboarding.intro.body")}</p>
        <div className="onboarding-fields">
          <label className="onboarding-field">
            <span>{t("onboarding.field.name")}</span>
            <input value={name} maxLength={80} autoFocus autoComplete="name"
              onChange={event => { setName(event.target.value); setError(""); }}
              placeholder={t("onboarding.field.namePlaceholder")} />
          </label>
          <label className="onboarding-field">
            <span>{t("onboarding.field.email")}</span>
            <input type="email" value={email} maxLength={200} autoComplete="email" inputMode="email"
              onChange={event => {
                const next = event.target.value;
                setEmail(next);
                if (!next.trim()) setProductUpdates(false);
                setError("");
              }}
              placeholder={t("onboarding.field.emailPlaceholder")} />
          </label>
        </div>
        <div className="onboarding-checks">
          <label className={"onboarding-check" + (newsletter ? " is-on" : "")}>
            <input type="checkbox" checked={newsletter} onChange={event => setNewsletter(event.target.checked)} />
            <span><strong>{t("onboarding.check.service.title")}</strong><small>{t("onboarding.check.service.note")}</small></span>
          </label>
          <label className={"onboarding-check" + (productUpdates ? " is-on" : "") + (canSubscribe ? "" : " is-disabled")}>
            <input type="checkbox" checked={productUpdates} disabled={!canSubscribe}
              onChange={event => setProductUpdates(event.target.checked)} />
            <span>
              <strong>{t("onboarding.check.marketing.title")}</strong>
              <small>
                {canSubscribe
                  ? <>{t("onboarding.check.marketing.note")}<a href="/legal/marketing" target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()}>{t("onboarding.check.marketing.link")}</a>.</>
                  : t("onboarding.check.marketing.noEmail")}
              </small>
            </span>
          </label>
        </div>
        {error && <div className="home-error onboarding-error">{error}</div>}
      </div>}

      {question && <div className="onboarding-body">
        <span className="eyebrow">{t(question.eyebrowKey)}</span>
        <h1>{t(question.titleKey)}</h1>
        <p>{t(question.hintKey)}</p>
        <div className="onboarding-options">
          {question.options.map(option => {
            const Icon = option.icon;
            const selected = answers[question.key] === option.value;
            return <button key={option.value} type="button"
              className={"onboarding-option" + (selected ? " is-selected" : "")}
              aria-pressed={selected}
              onClick={() => choose(question.key, option.value)}>
              <span className="onboarding-option-icon"><Icon size={15}/></span>
              <span className="onboarding-option-text"><strong>{t(option.labelKey)}</strong><small>{t(option.noteKey)}</small></span>
            </button>;
          })}
        </div>
      </div>}

      {onFinal && <div className="onboarding-body">
        <span className="eyebrow">{t("onboarding.final.eyebrow")}</span>
        <h1>{t("onboarding.final.title")}</h1>
        <p>{t("onboarding.final.body")}</p>
        <label className="onboarding-field">
          <span>{t("onboarding.field.project")}</span>
          <input value={projectName} maxLength={80} onChange={event => setProjectName(event.target.value)} placeholder={t("onboarding.field.projectPlaceholder")} />
        </label>
        <label className="onboarding-field">
          <span>{t("onboarding.field.idea")}</span>
          <textarea rows={3} value={idea} onChange={event => { setIdea(event.target.value); setError(""); }}
            placeholder={ideaHintKeys[answers.build ?? ""] ? t(ideaHintKeys[answers.build ?? ""]) : t("onboarding.field.ideaPlaceholder")} />
        </label>
        <div className="onboarding-summary">
          {[answers.role, answers.level, answers.build, answers.goal].filter(Boolean).map(value => {
            const labelKey = labelKeyForValue(value as string);
            return <span key={value}>{labelKey ? t(labelKey) : value}</span>;
          })}
        </div>
        {error && <div className="home-error onboarding-error">{error}</div>}
      </div>}

      <footer className="onboarding-foot">
        {step > 0
          ? <button type="button" className="ghost-button" onClick={() => { setStep(step - 1); setError(""); }} disabled={busy}>{t("onboarding.back")}</button>
          : <span className="onboarding-foot-note">{t("onboarding.footNote")}</span>}
        {step === 0
          ? <button type="submit" className="send-button onboarding-next" disabled={busy || !canSaveContact}>
              {busy ? t("onboarding.saving") : t("onboarding.continue")} <ArrowRight size={14}/>
            </button>
          : onFinal
            ? <button type="submit" className="send-button onboarding-next" disabled={busy || !idea.trim()}>
                {busy ? t("onboarding.creating") : t("onboarding.create")} <ArrowRight size={14}/>
              </button>
            : <button type="button" className="send-button onboarding-next"
                onClick={() => { setStep(step + 1); setError(""); }}
                disabled={!question || !answers[question.key]}>
                {t("onboarding.next")} <ArrowRight size={14}/>
              </button>}
      </footer>
    </form>
  </div>;
}
