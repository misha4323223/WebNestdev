import { Fragment, useEffect, useState } from "react";
import { Check, Minus } from "lucide-react";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import { applyLanguage } from "../../lib/preferences";
import { useI18n } from "../../lib/i18n/use-i18n";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { PRICING_COMPARISON, PRICING_FAQ, PRICING_PATH, PRICING_PLANS } from "./pricing-data";
import "../landing/landing.css";
import "./pricing.css";

/**
 * Открытая страница «Тарифы» (`/pricing`): заголовок, карточки тарифов,
 * частые вопросы и таблица сравнения. Стиль наш, структура — как на референсе.
 * Цены на карточках не показываем: их меняют в админке, а на странице остаются
 * состав тарифов, лимиты и условия оплаты. Страница пререндерится и открывается без входа.
 */
export function PricingScreen({ path: initialPath }: { path?: string } = {}) {
  const { t, locale } = useI18n();
  const pathname = typeof initialPath === "string" ? initialPath : PRICING_PATH;
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const meta = pageMeta(pathname);
    if (meta) applyDocumentMeta(meta);
  }, [pathname]);

  const plans = PRICING_PLANS;
  const closeMenu = () => setMenuOpen(false);

  return <div className="landing-page pricing-page" id="top">
    <header>
      <div className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <a className="brand" href="/">
          <img alt="NESTDEV" className="brand-logo" src="/landing/nestdev-logo.webp"/>
          <span className="tagline">{t("landing.header.tagline")}</span>
        </a>
        <nav>
          <a href="/">{t("landingPage.nav.home")}</a>
          <a href="/#features">{t("landing.nav.features")}</a>
          <a href="/showcase">{t("landingPage.nav.showcase")}</a>
          <a href={PRICING_PATH} aria-current="page">{t("landingPage.nav.pricing")}</a>
          <a href="/blog">{t("landingPage.nav.blog")}</a>
          <span className="nav-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></span>
          <span className="nav-auth">
            <a className="btn-login" href="/login">{t("landingPage.nav.login")}</a>
            <a className="cta" href="/register">{t("landingPage.nav.create")}</a>
          </span>
        </nav>
        <button type="button" aria-label={t("landing.menu.open")} aria-controls="pricingMobileMenu" aria-expanded={menuOpen} className="menu" onClick={() => setMenuOpen(true)}>☰</button>
      </div>
    </header>

    <main className="pricing-main">
      <section className="pricing-hero">
        <div className="wrap">
          <span className="eyebrow">Тарифы</span>
          <h1>Тарифы NestDev</h1>
          <p>Выберите тариф под задачу: от бесплатного старта до компаний без ограничения мест. Оплата — картой, через СБП или по счёту для компаний.</p>
        </div>
      </section>

      <section className="pricing-plans" aria-label="Тарифы">
        <div className="wrap">
          <div className="pricing-cards">
            {plans.map(plan => <article key={plan.id} className={"pricing-card" + (plan.recommended ? " is-recommended" : "") + (plan.id === "enterprise" ? " is-enterprise" : "")}>
              <div className="pricing-card-top">
                <h3>{plan.name}</h3>
                {plan.recommended
                  ? <span className="pricing-badge">Популярный</span>
                  : plan.id === "enterprise"
                    ? <span className="pricing-badge pricing-badge-blue">По счёту</span>
                    : null}
              </div>
              <p className="pricing-card-tagline">{plan.tagline}</p>
              <ul className="pricing-features">
                {plan.features.map(feature => <li key={feature}><Check size={13}/><span>{feature}</span></li>)}
              </ul>
              <a className="pricing-card-cta" href={plan.ctaHref}>{plan.ctaLabel}</a>
              {plan.id === "enterprise" && <a className="pricing-card-link" href="/enterprise#access">Уже есть доступ? Войти по ссылке из письма</a>}
              {plan.id !== "enterprise" && plan.id !== "free" && <span className="pricing-card-foot">Оплата картой или через СБП</span>}
              {plan.id === "enterprise" && <span className="pricing-card-foot">Договор, счёт и закрывающие документы</span>}
              {plan.id === "free" && <span className="pricing-card-foot">Регистрация за минуту</span>}
            </article>)}
          </div>
          <p className="pricing-note">
            «Бизнес» продаётся по счёту: после согласования мы пришлём на почту доступ со ссылкой. Доступ не привязывает тариф — вы сами выберете «Бизнес» в разделе «Компании и отделы» и выставите счёт на оплату. Подробнее — в <a href="/legal/payments" target="_blank" rel="noopener noreferrer">условиях оплаты</a>.
          </p>
        </div>
      </section>

      <section className="pricing-section" id="faq">
        <div className="wrap">
          <div className="pricing-head">
            <div>
              <span className="eyebrow">Вопросы</span>
              <h2>Частые вопросы</h2>
            </div>
            <p>Коротко о кредитах, смене тарифа и оплате «Бизнеса» по счёту.</p>
          </div>
          <div className="pricing-faq-list">
            {/* Сравнение тарифов — первый раскрывающийся пункт в блоке вопросов. */}
            <details className="pricing-faq-item pricing-compare-item" id="compare">
              <summary>Что входит в тарифы</summary>
              <div className="pricing-table-wrap">
                <table className="pricing-table">
                  <thead>
                    <tr>
                      <th scope="col">Возможность</th>
                      {plans.map(plan => <th key={plan.id} scope="col" className={plan.recommended ? "is-pro" : ""}>{plan.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {PRICING_COMPARISON.map(group => <Fragment key={group.title}>
                      <tr className="pricing-group-row"><th colSpan={plans.length + 1} scope="colgroup">{group.title}</th></tr>
                      {group.rows.map(row => <tr key={row.label}>
                        <th scope="row">{row.label}</th>
                        {row.values.map((value, index) => <td key={plans[index].id} className={plans[index].recommended ? "is-pro" : ""}>
                          {typeof value === "boolean"
                            ? value ? <Check size={13} aria-label="Да"/> : <Minus size={13} aria-label="Нет"/>
                            : value}
                        </td>)}
                      </tr>)}
                    </Fragment>)}
                  </tbody>
                </table>
              </div>
            </details>
            {PRICING_FAQ.map(item => <details key={item.question} className="pricing-faq-item">
              <summary>{item.question}</summary>
              <p>{item.answer}</p>
            </details>)}
          </div>
        </div>
      </section>

      <section className="pricing-final">
        <div className="wrap">
          <div className="pricing-final-inner">
            <div>
              <span className="eyebrow">Готовы начать?</span>
              <h2>Создайте первый проект бесплатно</h2>
              <p>«Старт» не требует карты. Перейти на платный тариф можно в любой момент в настройках аккаунта.</p>
            </div>
            <div className="pricing-final-actions">
              <a className="cta" href="/register">Начать бесплатно <span>→</span></a>
              <a className="btn-login" href="/enterprise">Войти в «Бизнес»</a>
            </div>
          </div>
        </div>
      </section>
    </main>

    <footer>
      <div className="wrap foot">
        <a className="brand" href="/">
          <img alt="NESTDEV" className="brand-logo footer-logo" src="/landing/nestdev-logo.webp"/>
        </a>
        <nav>
          <a href="/">{t("landingPage.nav.home")}</a>
          <a href="/showcase">{t("landingPage.nav.showcase")}</a>
          <a href={PRICING_PATH}>{t("landingPage.nav.pricing")}</a>
          <a href="/blog">{t("landingPage.nav.blog")}</a>
          <a href="/legal">{t("landingPage.nav.legal")}</a>
          <a href="/login">{t("landingPage.nav.login")}</a>
        </nav>
        <span>© 2026 NestDev</span>
      </div>
    </footer>

    <div className={"mobile-menu" + (menuOpen ? " open" : "")} id="pricingMobileMenu" aria-hidden={menuOpen ? "false" : "true"}>
      <div className="menu-head">
        <img alt="NESTDEV" className="brand-logo menu-logo" src="/landing/nestdev-logo.webp"/>
        <button type="button" aria-label={t("landing.menu.close")} className="close" onClick={closeMenu}>×</button>
      </div>
      <div className="menu-links">
        <a href="/" onClick={closeMenu}>{t("landingPage.nav.home")}</a>
        <a href="/showcase" onClick={closeMenu}>{t("landingPage.nav.showcase")}</a>
        <a href={PRICING_PATH} onClick={closeMenu}>{t("landingPage.nav.pricing")}</a>
        <a href="/blog" onClick={closeMenu}>{t("landingPage.nav.blog")}</a>
        <div className="menu-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></div>
        <div className="menu-auth">
          <a className="btn-login" href="/login">{t("landingPage.nav.login")}</a>
          <a className="cta" href="/register">{t("landingPage.nav.create")} <span>→</span></a>
        </div>
      </div>
    </div>
  </div>;
}
