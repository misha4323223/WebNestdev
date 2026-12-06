import { useCallback, useState } from "react";
import { X } from "lucide-react";

/**
 * Уведомление о состоянии сервиса наверху главной: NestDev в активной разработке, обновляется
 * регулярно, временные ошибки возможны и устраняются.
 *
 * Это не окно, а полоса в потоке страницы: она ничего не перекрывает, не блокирует прокрутку и
 * закрывается одним крестиком. Закрытие запоминается на устройстве; при новой редакции текста
 * уведомление покажется снова.
 */
const STORAGE_KEY = "webnestdev.devNotice";
// Версию поднимать при изменении текста: читатели увидят новую редакцию один раз.
const NOTICE_VERSION = 3;

function isDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === String(NOTICE_VERSION);
  } catch {
    // Нет доступа к хранилищу — не показываем полосу повторно на каждой странице.
    return true;
  }
}

function rememberDismissed() {
  try {
    localStorage.setItem(STORAGE_KEY, String(NOTICE_VERSION));
  } catch {}
}

export function DevNotice() {
  const [open, setOpen] = useState(() => !isDismissed());
  const close = useCallback(() => {
    rememberDismissed();
    setOpen(false);
  }, []);

  if (!open) return null;

  return <aside className="home-dev-notice" aria-label="О работе сервиса">
    <div className="home-dev-notice-body">
      <p>NestDev находится в активной разработке и регулярно обновляется.</p>
      <p>Возможны временные ошибки и сбои в работе отдельных функций. Мы следим за стабильностью платформы и оперативно устраняем возникающие проблемы.</p>
      <p>Продолжая пользоваться платформой, вы соглашаетесь с <a href="/legal/terms" target="_blank" rel="noopener noreferrer">Пользовательским соглашением</a> и <a href="/legal/offer" target="_blank" rel="noopener noreferrer">Публичной офертой</a>. Обработка персональных данных осуществляется в соответствии с <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">Политикой обработки персональных данных</a>.</p>
    </div>
    <button type="button" className="icon-button home-dev-notice-close" onClick={close} aria-label="Закрыть уведомление" title="Закрыть"><X size={14}/></button>
  </aside>;
}
