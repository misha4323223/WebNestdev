import { useState } from "react";
import { Check, X } from "lucide-react";
import { PROJECT_ICONS } from "../../components/ProjectIcon";

/**
 * Inline rename form. Enter saves, Escape cancels, and an empty name keeps the
 * current one (the button stays disabled). Иконка выбирается здесь же: тип продукта —
 * часть названия проекта, а не отдельный экран настроек.
 */
export function ProjectRenameForm({ initial, initialIcon, onSubmit, onCancel }: {
  initial: string;
  initialIcon?: string;
  onSubmit: (name: string, icon: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [icon, setIcon] = useState(initialIcon ?? "");
  const value = draft.trim();
  return <form
    className="project-rename"
    onSubmit={event => { event.preventDefault(); if (value) onSubmit(value, icon); }}
  >
    <input
      autoFocus
      value={draft}
      maxLength={120}
      placeholder="Название проекта"
      aria-label="Новое название проекта"
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape") onCancel(); }}
    />
    <div className="project-rename-icons" role="group" aria-label="Иконка проекта">
      {PROJECT_ICONS.map(({ id, label, Icon }) => <button
        key={id}
        type="button"
        className={"project-icon-choice" + (icon === id ? " is-active" : "")}
        onClick={() => setIcon(id)}
        title={label}
        aria-label={label}
        aria-pressed={icon === id}
      ><Icon size={13}/></button>)}
    </div>
    <div className="project-rename-actions">
      <button type="submit" className="icon-button" disabled={!value} title="Сохранить название" aria-label="Сохранить название"><Check size={14}/></button>
      <button type="button" className="icon-button" onClick={onCancel} title="Отмена" aria-label="Отменить переименование"><X size={14}/></button>
    </div>
  </form>;
}
