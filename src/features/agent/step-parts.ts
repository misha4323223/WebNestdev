export type StepPartsInput = {
  title: string;
  step?: number;
  label?: string;
  repeats?: number;
};

export type StepParts = {
  index: string;
  label: string;
  repeats: number;
};

/**
 * Строка таймлайна: номер, действие и счётчик повторов.
 *
 * Новые блоки несут `label`/`repeats` отдельными полями. Старые сохранённые чаты знают только
 * `title`, поэтому для них остаётся прежний разбор русского заголовка; незнакомый заголовок
 * возвращается целиком.
 */
export function stepParts(step: StepPartsInput): StepParts | null {
  if (step.label !== undefined) {
    return {
      index: String(step.step ?? 1),
      label: step.label,
      repeats: step.repeats ?? 0,
    };
  }

  const match = /^Шаг\s+(\d+)\s*·\s*(.+)$/.exec(step.title);
  if (!match) return null;
  const rest = match[2]!;
  const repeats = /\s+\+(\d+)$/.exec(rest);
  return {
    index: match[1]!,
    label: repeats ? rest.slice(0, repeats.index) : rest,
    repeats: repeats ? Number(repeats[1]) : 0,
  };
}
