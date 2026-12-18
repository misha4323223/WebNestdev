import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from "react";
import { FileText, X } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";

/** Сколько файлов можно приложить к идее и сколько весит один файл. */
export const HOME_MAX_FILES = 5;
export const HOME_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type HomeFileItem = { id: string; file: File; url?: string };

function formatSize(bytes: number, locale: string) {
  const kb = bytes / 1024;
  const value = kb >= 1024 ? (kb / 1024).toFixed(1) : String(Math.max(1, Math.round(kb)));
  const unit = kb >= 1024 ? (locale === "ru" ? "МБ" : "MB") : (locale === "ru" ? "КБ" : "KB");
  return value + " " + unit;
}

/**
 * Вложения поля идеи на домашней: выбор, drag&drop, вставка из буфера и превью.
 * Ссылки на изображения освобождаются при удалении файла и при закрытии экрана.
 */
export function useHomeAttachments(disabled = false) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<HomeFileItem[]>([]);
  const [error, setError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const urlsRef = useRef<Set<string>>(new Set());

  useEffect(() => () => {
    for (const url of urlsRef.current) URL.revokeObjectURL(url);
    urlsRef.current.clear();
  }, []);

  function addFiles(list: FileList | File[] | null | undefined) {
    if (disabled) return;
    const incoming = Array.from(list ?? []);
    if (!incoming.length) return;
    setError("");
    let limitHit = false;
    const accepted: HomeFileItem[] = [];
    for (const file of incoming) {
      if (items.length + accepted.length >= HOME_MAX_FILES) {
        limitHit = true;
        break;
      }
      if (file.size > HOME_MAX_FILE_BYTES) {
        setError(t("home.composer.fileTooLarge", { name: file.name, size: formatSize(HOME_MAX_FILE_BYTES, locale) }));
        continue;
      }
      const url = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      if (url) urlsRef.current.add(url);
      accepted.push({ id: Math.random().toString(36).slice(2) + Date.now().toString(36), file, url });
    }
    if (limitHit) setError(t("home.composer.fileLimit", { count: String(HOME_MAX_FILES) }));
    if (accepted.length) setItems(current => [...current, ...accepted]);
  }

  function remove(id: string) {
    setItems(current => {
      const target = current.find(item => item.id === id);
      if (target?.url) {
        URL.revokeObjectURL(target.url);
        urlsRef.current.delete(target.url);
      }
      return current.filter(item => item.id !== id);
    });
    setError("");
  }

  function clear() {
    setItems(current => {
      for (const item of current) {
        if (item.url) {
          URL.revokeObjectURL(item.url);
          urlsRef.current.delete(item.url);
        }
      }
      return [];
    });
    setError("");
  }

  function onInputChange(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.target.files);
    event.target.value = "";
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = event.clipboardData?.files;
    if (!files?.length) return;
    event.preventDefault();
    addFiles(files);
  }

  const hasFiles = (event: DragEvent<HTMLFormElement>) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const dropProps = {
    onDragOver(event: DragEvent<HTMLFormElement>) {
      if (disabled || !hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragActive(true);
    },
    onDragLeave(event: DragEvent<HTMLFormElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
    },
    onDrop(event: DragEvent<HTMLFormElement>) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragActive(false);
      addFiles(event.dataTransfer.files);
    },
  };

  return {
    items,
    files: items.map(item => item.file),
    error,
    dragActive,
    inputRef,
    dropProps,
    addFiles,
    remove,
    clear,
    onInputChange,
    onPaste,
    open: () => inputRef.current?.click(),
  };
}

export function HomeAttachmentList({ items, onRemove, disabled }: { items: HomeFileItem[]; onRemove: (id: string) => void; disabled?: boolean }) {
  const { t, locale } = useI18n();
  if (!items.length) return null;
  return <ul className="home-attachments" aria-label={t("home.composer.attachmentsAria")}>
    {items.map(item => <li key={item.id} className={"home-attachment" + (item.url ? " is-image" : "")}>
      <span className="home-attachment-ico" aria-hidden="true">
        {item.url ? <img src={item.url} alt=""/> : <FileText size={15}/>}
      </span>
      <span className="home-attachment-copy">
        <strong title={item.file.name}>{item.file.name}</strong>
        <small>{formatSize(item.file.size, locale)}</small>
      </span>
      <button
        type="button"
        className="home-attachment-x"
        onClick={() => onRemove(item.id)}
        disabled={disabled}
        aria-label={t("home.composer.fileRemove", { name: item.file.name })}
        title={t("home.composer.fileRemove", { name: item.file.name })}>
        <X size={11}/>
      </button>
    </li>)}
  </ul>;
}
