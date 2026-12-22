import { useEffect, useState } from "react";

const TYPE_MS = 38;
const DELETE_MS = 16;
const HOLD_MS = 2400;
const GAP_MS = 420;
const REDUCED_INTERVAL_MS = 5000;

/**
 * Текст подсказки в поле ввода печатается по символам, затем стирается, и так по кругу.
 * При `prefers-reduced-motion` подсказки сменяются целиком без анимации.
 */
export function useTypewriterHint(hints: string[], paused = false): string {
  const [text, setText] = useState("");

  useEffect(() => {
    if (paused || hints.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reduce = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      let index = 0;
      setText(hints[0]);
      timer = setInterval(() => {
        index = (index + 1) % hints.length;
        setText(hints[index]);
      }, REDUCED_INTERVAL_MS);
      return () => clearInterval(timer);
    }
    let cancelled = false;
    let index = 0;
    setText("");
    // Один шаг печатает символ, а после паузы стирает фразу и запускает следующую.
    const runPhrase = () => {
      if (cancelled) return;
      const phrase = hints[index] ?? "";
      let chars = 0;
      let erasing = false;
      const tick = () => {
        if (cancelled) return;
        if (!erasing) {
          chars += 1;
          setText(phrase.slice(0, chars));
          if (chars < phrase.length) {
            timer = setTimeout(tick, TYPE_MS);
            return;
          }
          erasing = true;
          timer = setTimeout(tick, HOLD_MS);
          return;
        }
        chars -= 1;
        setText(phrase.slice(0, Math.max(0, chars)));
        if (chars > 0) {
          timer = setTimeout(tick, DELETE_MS);
          return;
        }
        index = (index + 1) % hints.length;
        timer = setTimeout(runPhrase, GAP_MS);
      };
      timer = setTimeout(tick, TYPE_MS);
    };
    runPhrase();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [hints, paused]);

  return paused ? "" : text;
}
