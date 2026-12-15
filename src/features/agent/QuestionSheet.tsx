// Окно вопроса агента: модальный диалог в том же техно-стиле, что и запрос ключа.
import { useEffect, useMemo, useState } from "react";
import { Check, Cloud, CornerDownLeft, HelpCircle, ShieldCheck, Sparkles, X } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Данные подтверждения мутации. Текст вопроса остаётся запасным вариантом для клиентов,
 * которые не знают об этом поле, а панель показывает провайдера, метод, ресурс и тело
 * отдельными строками — так запрос читается быстрее, чем одна длинная фраза.
 */
export type MutationApproval={
  kind:"mutation";
  provider:string;
  method:string;
  resource:string;
  body?:string;
  commits?:{branch:string;count:number;subjects:string[]};
};

/**
 * Вопрос агента, который ждёт решения пользователя. В обычном чате это модальное окно поверх
 * рабочей области; в окне планирования — встроенная карточка (`embedded`), чтобы первый разговор
 * о проекте не выглядел как диалог поверх диалога. Варианты готовые, но всегда можно написать
 * свой: у задачи редко бывает ровно два ответа.
 */
export type AgentQuestion={
  requestId:string;
  question:string;
  options:Array<{label:string;description?:string;imageUrl?:string}>;
  multiSelect:boolean;
  maxSelections?:number;
  allowCustom:boolean;
  approval?:MutationApproval;
};

export function QuestionSheet({prompt,busy,error,onAnswer,onSkip,embedded=false}:{
  prompt:AgentQuestion;
  busy:boolean;
  error:string;
  onAnswer:(answer:{selected:string[];custom?:string})=>void;
  onSkip:()=>void;
  /** Встроенный вариант для окна планирования: без подложки и заголовка модального окна. */
  embedded?:boolean;
}){
  const { t } = useI18n();
  const [selected,setSelected]=useState<string[]>([]);
  const [custom,setCustom]=useState("");
  const limit=prompt.multiSelect?Math.max(1,Math.min(prompt.maxSelections??prompt.options.length,prompt.options.length)):1;
  const atLimit=prompt.multiSelect&&selected.length>=limit;
  const approval=prompt.approval;
  // Порядок вариантов задаёт сервер: первый — разрешение, второй — отказ.
  const allowLabel=prompt.options[0]?.label??t("agent.question.allow");
  const denyLabel=prompt.options[1]?.label??t("agent.question.deny");
  const methodClass=approval?approval.method.toLowerCase().replace(/[^a-z]/g,""):"";

  function toggle(label:string){
    if(prompt.multiSelect){
      setSelected(current=>{
        if(current.includes(label))return current.filter(item=>item!==label);
        // Лимит проверяется и здесь, и на сервере: кнопка блокируется, но клавиатурный выбор
        // или устаревшее окно не должны отправить больше вариантов, чем разрешено.
        if(current.length>=limit)return current;
        return [...current,label];
      });
      return;
    }
    // Один вариант — и свой ответ тоже: выбранным остаётся ровно один.
    setCustom("");
    setSelected(current=>current.includes(label)?[]:[label]);
  }

  const ready=useMemo(()=>Boolean(selected.length||custom.trim()),[selected,custom]);

  function submit(){
    if(!ready||busy)return;
    const value=custom.trim();
    onAnswer({selected,...(value?{custom:value}:{})});
  }

  /** Подтверждение — сразу ответ, без промежуточного выбора радиокнопки и второй кнопки «Ответить». */
  function decide(allow:boolean){
    if(busy)return;
    onAnswer({selected:[allow?allowLabel:denyLabel]});
  }

  // Escape — это «пропустить»: агент выберет вариант сам и продолжит, а не будет ждать.
  useEffect(()=>{
    function onKeyDown(event:KeyboardEvent){
      if(event.key!=="Escape"||busy)return;
      event.preventDefault();
      onSkip();
    }
    window.addEventListener("keydown",onKeyDown);
    return()=>window.removeEventListener("keydown",onKeyDown);
  },[busy,onSkip]);

  const controls=<>
    <div className={"question-options"+(prompt.multiSelect?" multi":"")} role="group" aria-label={prompt.question}>
      {prompt.options.map(option=>{
        const active=selected.includes(option.label);
        return <button
          type="button"
          key={option.label}
          className={"question-option"+(active?" selected":"")}
          role={prompt.multiSelect?"checkbox":"radio"}
          aria-checked={active}
          onClick={()=>toggle(option.label)}
          disabled={busy||(!active&&atLimit)}
        >
          <span className="question-mark" aria-hidden="true">{active?<Check size={12}/>:null}</span>
          <span className="question-option-body">
            {option.imageUrl&&<img className="question-option-image" src={option.imageUrl} alt="" loading="lazy"/>}
            <strong>{option.label}</strong>
            {option.description&&<small>{option.description}</small>}
          </span>
        </button>;
      })}
    </div>

    {prompt.multiSelect&&limit<prompt.options.length&&<p className="question-limit">{t("agent.question.limit",{limit})}</p>}

    {prompt.allowCustom&&<label className="question-custom">
      <span>{t("agent.question.custom")}</span>
      <input
        type="text"
        value={custom}
        maxLength={2000}
        disabled={busy}
        onChange={event=>{
          const value=event.target.value;
          setCustom(value);
          // Свой текст для вопроса с одним ответом заменяет выбранный вариант, а не дополняет его.
          if(value.trim()&&!prompt.multiSelect)setSelected([]);
        }}
        onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();submit()}}}
        placeholder={t("agent.question.customPlaceholder")}
        aria-label={t("agent.question.customPlaceholder")}
      />
    </label>}

    {error&&<div className="connector-notice">{error}</div>}
  </>;

  if(embedded){
    return <section className="planning-question" aria-labelledby="planning-question-text">
      <header className="planning-question-head">
        <span className="planning-question-icon" aria-hidden="true"><HelpCircle size={15}/></span>
        <div>
          <span className="eyebrow">{t("agent.question.planningEyebrow")}</span>
          <h3 id="planning-question-text" className="question-text">{prompt.question}</h3>
        </div>
      </header>
      {controls}
      <footer className="planning-question-actions">
        <button type="button" className="ghost-button" onClick={onSkip} disabled={busy}>{t("agent.question.skip")}</button>
        <button type="button" className="send-button" onClick={submit} disabled={busy||!ready}>
          {busy?t("common.sending"):t("agent.question.answer")}
          {!busy&&ready?<CornerDownLeft size={13}/>:null}
        </button>
      </footer>
    </section>;
  }

  return <div className="modal-backdrop tech-backdrop" role="presentation">
    <section
      className={"modal tech-modal question-modal"+(approval?" approval-modal":"")}
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-question-title"
      aria-describedby="agent-question-text"
    >
      <header className="modal-head">
        <div className="tech-modal-title">
          <span className="tech-modal-icon" aria-hidden="true">
            {approval?<ShieldCheck size={16}/>:<HelpCircle size={15}/>}
          </span>
          <div className="tech-modal-heading">
            <span className="eyebrow">{t(approval?"agent.question.approvalEyebrow":"agent.question.eyebrow")}</span>
            <h2 id="agent-question-title">{t(approval?"agent.question.approvalTitle":"agent.question.title")}</h2>
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onSkip}
          disabled={busy}
          title={t(approval?"agent.question.closeDeny":"agent.question.skipHint")}
          aria-label={t(approval?"agent.question.closeDeny":"agent.question.skipAria")}
        ><X size={16}/></button>
      </header>

      <div className="modal-body">
        {approval?<>
          <p className="approval-lead" id="agent-question-text">
            {t("agent.question.approvalLead")}
          </p>
          <div className="approval-card">
            <div className="approval-card-head">
              <span className="approval-provider">
                <Cloud size={14} aria-hidden="true"/>
                <span>{approval.provider}</span>
              </span>
              <span className={"approval-method"+(methodClass?" method-"+methodClass:"")}>{approval.method}</span>
            </div>
            <div className="approval-field">
              <span className="approval-label">{t("agent.question.resource")}</span>
              <div className="approval-value"><code>{approval.resource}</code></div>
            </div>
            {approval.commits&&<div className="approval-field">
              <span className="approval-label">{t("agent.question.commits")}</span>
              <div className="approval-value">
                {approval.commits.count>0
                  ?<>
                    <span className="approval-count">{t("agent.question.commitsCount",{count:approval.commits.count,branch:approval.commits.branch})}</span>
                    {approval.commits.subjects.length>0&&<ul className="approval-commits">
                      {approval.commits.subjects.map((subject,index)=><li key={index}>{subject}</li>)}
                    </ul>}
                  </>
                  :<span className="approval-empty">{t("agent.question.commitsNone")}</span>}
              </div>
            </div>}
            {!(approval.commits&&!approval.body)&&<div className="approval-field">
              <span className="approval-label">{t("agent.question.body")}</span>
              <div className="approval-value">
                {approval.body
                  ?<pre className="approval-pre">{approval.body}</pre>
                  :<span className="approval-empty">{t("agent.question.emptyBody")}</span>}
              </div>
            </div>}
            <p className="approval-note">
              <ShieldCheck size={13} aria-hidden="true"/>
              <span>{t("agent.question.approvalNote")}</span>
            </p>
          </div>
          {error&&<div className="connector-notice">{error}</div>}
        </>:<>
          <p className="question-text" id="agent-question-text">{prompt.question}</p>
          {controls}
          <p className="question-meta"><Sparkles size={12}/><span>{t("agent.question.continueNote")}</span></p>
        </>}
      </div>

      {approval?<footer className="modal-foot approval-foot">
        <div className="approval-foot-actions">
          <button type="button" className="ghost-button approval-deny" onClick={()=>decide(false)} disabled={busy}>
            {denyLabel}
          </button>
          <button type="button" className="send-button approval-allow" onClick={()=>decide(true)} disabled={busy} title={allowLabel}>
            {busy?t("common.sending"):allowLabel}
            {!busy?<ShieldCheck size={14} aria-hidden="true"/>:null}
          </button>
        </div>
      </footer>:<footer className="modal-foot">
        <button type="button" className="ghost-button" onClick={onSkip} disabled={busy}>{t("agent.question.skip")}</button>
        <button type="button" className="send-button" onClick={submit} disabled={busy||!ready}>
          {busy?t("common.sending"):t("agent.question.answer")}
          {!busy&&ready?<CornerDownLeft size={13}/>:null}
        </button>
      </footer>}
    </section>
  </div>;
}
