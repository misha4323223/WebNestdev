import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Группа ссылок подвала: заголовок («Платформа», «Документы», «Поддержка», «Контакты») виден
 * всегда, а список внутри раскрывается нажатием. Это нативный `<details>`: работает без
 * JavaScript, с клавиатуры и на телефоне, и состояние не надо хранить в React.
 */
export function FooterGroup({ id, title, children }: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return <details className="home-footer-group">
    <summary>
      <h2 id={id}>{title}</h2>
      <ChevronDown size={10} strokeWidth={2.2} className="home-footer-chevron" aria-hidden="true"/>
    </summary>
    <div className="home-footer-links">{children}</div>
  </details>;
}
