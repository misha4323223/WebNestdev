/** Скачивание текста с текущими правками редактора, а не только сохранённой версии с сервера. */
export function downloadTextFile(name: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Ссылка живёт до следующей вкладки: Safari отменяет скачивание при немедленном отзыве.
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
