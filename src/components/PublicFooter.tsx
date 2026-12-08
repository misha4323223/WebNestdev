import type { MouseEvent } from "react";
import { Cookie } from "lucide-react";
import { SITE, SELLER, legalDoc, legalPath, type LegalDocId } from "../lib/legal";
import { useI18n } from "../lib/i18n/use-i18n";

/**
 * Подвал публичных страниц — тот же набор групп, что на главной: платформа, документы,
 * поддержка и контакты. Он общий для документов и блога, чтобы список ссылок не расходился
 * между разделами: новая ссылка добавляется здесь один раз.
 *
 * «О платформе» ведёт в блог обычной ссылкой: это другой раздел, и переход должен отдать
 * его готовый документ, а не менять адрес внутри текущего экрана.
 */
export function PublicFooter({ linkTo, onCookieSettings }: {
  linkTo?: (to: string) => { href: string; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void };
  onCookieSettings: () => void;
}) {
  const { t } = useI18n();
  const to = (path: string) => linkTo?.(path) ?? { href: path };
  const documents: LegalDocId[] = ["offer", "terms", "privacy", "cookies", "copyright"];
  const support: LegalDocId[] = ["abuse", "security"];

  return <div className="public-footer">
    <div className="home-footer-groups">
      <section className="home-footer-group" aria-labelledby="public-footer-platform">
        <h2 id="public-footer-platform">{t("footer.platform")}</h2>
        <a href="/blog">{t("footer.blog")}</a>
        <a {...to(legalPath("payments"))}>{legalDoc("payments").short}</a>
      </section>
      <section className="home-footer-group" aria-labelledby="public-footer-documents">
        <h2 id="public-footer-documents">{t("footer.documents")}</h2>
        {documents.map(id => <a key={id} {...to(legalPath(id))}>{legalDoc(id).short}</a>)}
      </section>
      <section className="home-footer-group" aria-labelledby="public-footer-support">
        <h2 id="public-footer-support">{t("footer.support")}</h2>
        {support.map(id => <a key={id} {...to(legalPath(id))}>{legalDoc(id).short}</a>)}
      </section>
      <section className="home-footer-group" aria-labelledby="public-footer-contacts">
        <h2 id="public-footer-contacts">{t("footer.contacts")}</h2>
        <a className="home-footer-contact" href={"mailto:" + SELLER.email}>{SELLER.email}</a>
        <a {...to(legalPath("contacts"))}>{legalDoc("contacts").short}</a>
      </section>
    </div>
    <div className="home-footer-meta">
      <span>© {new Date().getFullYear()} {SITE.name}</span>
      <span>{t("footer.revision", { version: SITE.version, updated: SITE.updated })}</span>
      <span>ИНН {SELLER.inn}</span>
      <button type="button" className="public-footer-cookie" onClick={onCookieSettings}>
        <Cookie size={10}/> {t("footer.cookie")}
      </button>
    </div>
  </div>;
}
