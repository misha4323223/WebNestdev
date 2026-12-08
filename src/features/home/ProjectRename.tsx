import { useState } from "react";
import { Check, X } from "lucide-react";
import { PROJECT_ICONS } from "../../components/ProjectIcon";
import { useI18n } from "../../lib/i18n/use-i18n";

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
  const { t } = useI18n();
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
      placeholder={t("projectRename.namePlaceholder")}
      aria-label={t("projectRename.nameAria")}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape") onCancel(); }}
    />
    <div className="project-rename-icons" role="group" aria-label={t("projectRename.iconsAria")}>
      {PROJECT_ICONS.map(({ id, label, Icon }) => <button
        key={id}
        type="button"
        className={"project-icon-choice" + (icon === id ? " is-active" : "")}
        onClick={() => setIcon(id)}
        title={t(label)}
        aria-label={t(label)}
        aria-pressed={icon === id}
      ><Icon size={13}/></button>)}
    </div>
    <div className="project-rename-actions">
      <button type="submit" className="icon-button" disabled={!value} title={t("projectRename.saveTitle")} aria-label={t("projectRename.saveTitle")}><Check size={14}/></button>
      <button type="button" className="icon-button" onClick={onCancel} title={t("projectRename.cancelTitle")} aria-label={t("projectRename.cancelAria")}><X size={14}/></button>
    </div>
  </form>;
}
