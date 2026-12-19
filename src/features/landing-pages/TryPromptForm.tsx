import { useEffect, useRef, useState, type FormEvent } from "react";
import { clearLandingFile, saveLandingKickoff } from "../../lib/landing-kickoff";

/**
 * Виджет «Попробовать прямо сейчас»: поле промпта и готовые примеры.
 *
 * Общий для главной и посадочных страниц. При отправке запрос сохраняется в `landing-kickoff`,
 * а человек переходит на `/register`. После входа (в том числе через Яндекс ID или VK ID)
 * AuthGate сам читает запрос и запускает создание проекта — текст не теряется.
 */
export function TryPromptForm({ prompts }: { prompts: string[] }) {
  const [prompt, setPrompt] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);

  // Поле растёт по строкам: фиксированная высота прокручивала текст и обрезала начало.
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = element.scrollHeight + "px";
  }, [prompt]);

  function choose(example: string) {
    setPrompt(example);
    input.current?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    saveLandingKickoff(text);
    void clearLandingFile();
    window.location.assign("/register");
  }

  return <div className="lp-try">
    <form className="agent-prompt" onSubmit={submit}>
      <textarea
        ref={input}
        className="agent-input"
        name="prompt"
        rows={2}
        aria-label="Опишите, что нужно создать"
        placeholder="Опишите, что нужно создать: сайт, приложение, игру…"
        autoComplete="off"
        value={prompt}
        onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}/>
      <div className="agent-prompt-foot">
        <span className="lp-try-hint">Вход через Яндекс ID или VK ID</span>
        <button className={"agent-send" + (prompt.trim() ? " is-start" : "")} type="submit" disabled={!prompt.trim()}>
          {prompt.trim() ? "Сгенерировать" : "→"}
        </button>
      </div>
    </form>
    <div className="lp-try-examples" aria-label="Примеры запросов">
      {prompts.map(example => <button key={example} type="button" className="lp-try-chip" onClick={() => choose(example)}>
        {example}
      </button>)}
    </div>
  </div>;
}
