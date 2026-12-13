import { useState } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import type { PlanItem } from "../../lib/types";
import { useI18n } from "../../lib/i18n/use-i18n";

type Draft = { title: string; note: string };

const EMPTY: Draft = { title: "", note: "" };

function draftOf(item: PlanItem): Draft {
  return { title: item.title, note: item.note ?? "" };
}

function itemFrom(draft: Draft, status: PlanItem["status"]): PlanItem {
  const note = draft.note.trim();
  return { title: draft.title.trim(), status, ...(note ? { note } : {}) };
}

/**
 * Резюме проекта в окне планирования: это черновик, а не готовый документ.
 *
 * Каждый шаг можно переписать, удалить, поднять или опустить, а новый — добавить. Изменение
 * сразу уходит в чат на сервере, поэтому то же резюме видно после перезагрузки и с другого
 * устройства. Кнопка «Переключиться на разработчика» отправляет агенту уже исправленный список,
 * так что человек не начинает разработку по плану, с которым не согласен.
 */
export function PlanningSummary({ items, onChange, busy = false }: {
  items: PlanItem[];
  onChange: (items: PlanItem[]) => void;
  /** Пока агент дорабатывает резюме, форма закрыта: его ответ всё равно заменит план. */
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);

  function open(index: number | "new") {
    if (busy) return;
    if (index === "new") {
      setEditing("new");
      setDraft(EMPTY);
      return;
    }
    const item = items[index];
    if (!item) return;
    setEditing(index);
    setDraft(draftOf(item));
  }

  function close() {
    setEditing(null);
    setDraft(EMPTY);
  }

  function save() {
    if (editing === null || busy) return;
    if (!draft.title.trim()) return;
    if (editing === "new") {
      onChange([...items, itemFrom(draft, "pending")]);
    } else {
      onChange(items.map((item, index) => index === editing ? itemFrom(draft, item.status) : item));
    }
    close();
  }

  /** Последний шаг не удаляется: пустое резюме нельзя утвердить. */
  function remove(index: number) {
    if (busy || items.length < 2) return;
    onChange(items.filter((_, current) => current !== index));
    if (editing === index) close();
    else if (typeof editing === "number" && editing > index) setEditing(editing - 1);
  }

  function move(index: number, delta: number) {
    if (busy) return;
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    onChange(next);
    if (editing === index) setEditing(target);
  }

  const editor = <div className="planning-summary-editor">
    <form
      onSubmit={event => { event.preventDefault(); save(); }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); } }}
    >
      <label>
        <span>{t("agent.planning.editTitle")}</span>
        <input
          type="text"
          value={draft.title}
          maxLength={200}
          autoFocus
          disabled={busy}
          placeholder={t("agent.planning.editTitlePlaceholder")}
          onChange={event => setDraft(current => ({ ...current, title: event.target.value }))}
        />
      </label>
      <label>
        <span>{t("agent.planning.editNote")}</span>
        <textarea
          value={draft.note}
          rows={3}
          maxLength={1000}
          disabled={busy}
          placeholder={t("agent.planning.editNotePlaceholder")}
          onChange={event => setDraft(current => ({ ...current, note: event.target.value }))}
        />
      </label>
      <div className="planning-summary-editor-actions">
        <button type="button" className="ghost-button" onClick={close} disabled={busy}>
          <X size={12}/> {t("agent.planning.editCancel")}
        </button>
        <button type="submit" className="send-button" disabled={busy || !draft.title.trim()}>
          <Check size={12}/> {t("agent.planning.editSave")}
        </button>
      </div>
    </form>
  </div>;

  return <>
    <ol className="planning-summary-list">
      {items.map((item, index) => <li key={index + "-" + item.title}>
        <span className="planning-summary-index" aria-hidden="true">{index + 1}</span>
        {editing === index
          ? editor
          : <>
              <div className="planning-summary-text">
                <strong>{item.title}</strong>
                {item.note && <small>{item.note}</small>}
              </div>
              <div className="planning-summary-actions">
                <button type="button" onClick={() => move(index, -1)} disabled={busy || index === 0}
                  title={t("agent.planning.moveUp")} aria-label={t("agent.planning.moveUp")}>
                  <ArrowUp size={12}/>
                </button>
                <button type="button" onClick={() => move(index, 1)} disabled={busy || index === items.length - 1}
                  title={t("agent.planning.moveDown")} aria-label={t("agent.planning.moveDown")}>
                  <ArrowDown size={12}/>
                </button>
                <button type="button" onClick={() => open(index)} disabled={busy}
                  title={t("agent.planning.editItem")} aria-label={t("agent.planning.editItem")}>
                  <Pencil size={12}/>
                </button>
                <button type="button" className="danger" onClick={() => remove(index)} disabled={busy || items.length < 2}
                  title={items.length < 2 ? t("agent.planning.removeLast") : t("agent.planning.removeItem")}
                  aria-label={t("agent.planning.removeItem")}>
                  <Trash2 size={12}/>
                </button>
              </div>
            </>}
      </li>)}
      {editing === "new" && <li>{editor}</li>}
    </ol>
    {editing !== "new" && <button type="button" className="planning-summary-add" onClick={() => open("new")} disabled={busy}>
      <Plus size={13}/> {t("agent.planning.addStep")}
    </button>}
  </>;
}
