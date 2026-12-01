import { registerTool } from "../tool-registry.js";

/**
 * `verification.waive` — законный выход из гейта проверки.
 *
 * Гейт требует, чтобы правка была проверена запуском. Это верно для веб-задачи, но не для всякой:
 * мобильная сборка требует EAS и токена, команда — сети, а иная проверка — устройства, которого в
 * песочнице нет. Без явного выхода модель либо повторяла проверку, которая не может пройти, либо
 * запуск заканчивался ошибкой после уже написанного ответа.
 *
 * Инструмент ничего не проверяет сам: он закрывает гейт и требует причину. Рантайм переносит
 * причину в пометку рядом с финальным ответом, поэтому отказ виден пользователю, а не остаётся в
 * логах. Причина проверяется здесь, а не в рантайме: пустое «ок» не должно закрывать гейт.
 */

const MIN_REASON_CHARS = 12;
const MAX_REASON_CHARS = 400;

/** Причина отказа или `null`, если она не названа по существу. */
export function waiveReason(value: unknown) {
  const reason = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (reason.length < MIN_REASON_CHARS) return null;
  return reason.length > MAX_REASON_CHARS ? reason.slice(0, MAX_REASON_CHARS - 1) + "…" : reason;
}

registerTool({
  name: "verification.waive",
  description:
    "Mark this run's change as deliberately unverified and stop the verification gate. Input: {reason:string}. " +
    "Use it only when the change genuinely cannot be verified here — the changed files belong to a separate app the Preview does not build, the check needs network, a device, an account or a user action the sandbox does not have, or the user asked you not to run it. " +
    "Never use it to skip a failing check you can fix, and never for the same change twice. " +
    "The reason is shown to the user automatically as «Проверка запуском не выполнена: …»; after this call finish with a plain answer that names what was not run.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["reason"],
    properties: {
      reason: { type: "string", description: "Что именно не проверено и почему проверку нельзя выполнить здесь (не короче 12 символов)" },
    },
  },
  execute: async input => {
    const value = (input && typeof input === "object" ? input : {}) as { reason?: unknown };
    const reason = waiveReason(value.reason);
    if (!reason) {
      throw new Error(
        "Укажите причину: что именно осталось непроверенным и почему проверку нельзя выполнить здесь (не короче " +
        MIN_REASON_CHARS + " символов). Отказ без причины не закрывает проверку.",
      );
    }
    return {
      ok: true,
      waived: true,
      reason,
      note:
        "Проверка закрыта для этого запуска. Закончите ответом: назовите, что сделано, что именно не проверено и почему. " +
        "Ответ автоматически получит пометку «Проверка запуском не выполнена: " + reason + "».",
    };
  },
});
