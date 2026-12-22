import type { MouseEvent } from "react";
import { Cookie } from "lucide-react";
import { SITE, SELLER, legalDoc, legalPath, type LegalDocId } from "../lib/legal";
import { useI18n } from "../lib/i18n/use-i18n";
import { FooterGroup } from "./FooterGroup";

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
  const documents: LegalDocId[] = ["offer", "terms", "ai", "publishing", "privacy", "subprocessors", "cookies"];
  const support: LegalDocId[] = ["abuse", "vulnerability", "security"];

  return <div className="public-footer">
    <div className="home-footer-groups">
      <FooterGroup id="public-footer-platform" title={t("footer.platform")}>
        <a href="/blog">{t("footer.blog")}</a>
        <a {...to(legalPath("payments"))}>{legalDoc("payments").short}</a>
      </FooterGroup>
      <FooterGroup id="public-footer-documents" title={t("footer.documents")}>
        {documents.map(id => <a key={id} {...to(legalPath(id))}>{legalDoc(id).short}</a>)}
      </FooterGroup>
      <FooterGroup id="public-footer-support" title={t("footer.support")}>
        {support.map(id => <a key={id} {...to(legalPath(id))}>{legalDoc(id).short}</a>)}
        <a {...to("/status")}>{t("footer.status")}</a>
      </FooterGroup>
      <FooterGroup id="public-footer-contacts" title={t("footer.contacts")}>
        <a className="home-footer-contact" href={"mailto:" + SELLER.email}>{SELLER.email}</a>
        <a {...to(legalPath("contacts"))}>{legalDoc("contacts").short}</a>
      </FooterGroup>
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
