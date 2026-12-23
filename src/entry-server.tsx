import { renderToStaticMarkup } from "react-dom/server";
import { BrandWordmark } from "./components/BrandWordmark";
import { BlogScreen } from "./features/blog/BlogScreen";
import { LegalScreen } from "./features/legal/LegalScreen";
import { LandingScreen } from "./features/landing/LandingScreen";
import { PricingScreen } from "./features/pricing/PricingScreen";
import { PRICING_PATH } from "./features/pricing/pricing-data";
import { LandingPageScreen } from "./features/landing-pages/LandingPageScreen";
import { isLandingPagePath } from "./features/landing-pages/landing-pages";
import { ShowcaseScreen } from "./features/showcase/ShowcaseScreen";
import { isShowcasePath } from "./features/showcase/showcase";
import { StatusPage } from "./features/status/StatusPage";
import { isStatusPath } from "./features/status/status";
import { AuthScreen } from "./features/auth/AuthScreen";
import { renderHead, renderNotFoundHead } from "./site/head";
import { buildPublicPages, type PublicPage } from "./site/routes";
import { renderSitemap } from "./site/sitemap";
import { renderLlmsFullTxt, renderLlmsTxt } from "./site/llms";

/**
 * Точка входа сборки: превращает `dist/index.html` в готовые документы для каждого адреса из
 * карты страниц. Скрипт — `scripts/prerender.mjs`, он же пишет sitemap и манифест для сервера.
 *
 * Почему не «мета-теги в index.html»: у семи статей и одиннадцати документов разные заголовки,
 * описания и тексты. Один общий документ дал бы те же одинаковые title, что и раньше, только
 * внутри HTML. Здесь каждый адрес получает свою шапку и свой текст без выполнения JavaScript.
 */
export { buildPublicPages, renderSitemap, renderLlmsTxt, renderLlmsFullTxt };

/** Блок главной в шаблоне: его заменяет шапка конкретной страницы. */
const HOME_HEAD = /<!-- home-head -->[\s\S]*?<!-- \/home-head -->/;
const ROOT_SLOT = '<div id="root"></div>';

function applyHead(template: string, head: string): string {
  if (!HOME_HEAD.test(template)) throw new Error("В dist/index.html нет блока <!-- home-head -->: шаблон изменился, пререндер остановлен");
  return template.replace(HOME_HEAD, () => head);
}

function applyBody(template: string, markup: string): string {
  if (!template.includes(ROOT_SLOT)) throw new Error('В dist/index.html нет пустого <div id="root">: шаблон изменился, пререндер остановлен');
  return template.replace(ROOT_SLOT, '<div id="root">' + markup + "</div>");
}

function renderPageBody(page: PublicPage): string {
  // Обёртка `.app` — та же, что в клиентском App: без неё страница теряет общие отступы и фон.
  let markup: string;
  if (page.path === "/") {
    // Главная и экраны входа тоже получают готовый HTML: поисковик видит текст лендинга,
    // а не пустой <div id="root">, и после загрузки React заменяет его интерактивной версией.
    markup = renderToStaticMarkup(<LandingScreen onAuthenticated={() => {}}/>);
  } else if (page.path === PRICING_PATH) {
    // Страница тарифов: готовая разметка с ценами, вопросами и таблицей сравнения.
    markup = renderToStaticMarkup(<PricingScreen path={page.path}/>);
  } else if (isLandingPagePath(page.path)) {
    // Посадочные страницы под сегменты: готовый текст, вопросы и ссылки без JavaScript.
    markup = renderToStaticMarkup(<LandingPageScreen path={page.path}/>);
  } else if (isShowcasePath(page.path)) {
    // Витрина примеров: карточки, превью-сцены и запросы в готовом HTML.
    markup = renderToStaticMarkup(<ShowcaseScreen path={page.path}/>);
  } else if (page.path === "/register" || page.path === "/login") {
    markup = renderToStaticMarkup(<AuthScreen onAuthenticated={() => {}} initialMode={page.path === "/register" ? "register" : "login"}/>);
  } else if (isStatusPath(page.path)) {
    markup = renderToStaticMarkup(<StatusPage/>);
  } else if (page.path.startsWith("/blog")) {
    markup = renderToStaticMarkup(<BlogScreen path={page.path}/>);
  } else {
    markup = renderToStaticMarkup(<LegalScreen path={page.path}/>);
  }
  return '<div class="app">' + markup + "</div>";
}

export function renderPage(page: PublicPage, template: string): string {
  return applyBody(applyHead(template, renderHead(page)), renderPageBody(page));
}

/**
 * Страница 404 для неизвестных адресов. Отдаётся со статусом 404 из `routes/panel-static.ts`:
 * адреса, которых нет, не должны попадать в индекс как «ещё одна страница сайта».
 */
export function renderNotFound(template: string): string {
  return applyBody(applyHead(template, renderNotFoundHead()), '<div class="app">' + renderToStaticMarkup(<NotFoundBody/>) + "</div>");
}

/** Манифест для сервера: какие адреса обслуживаются готовыми файлами. */
export function siteManifest(): string {
  return JSON.stringify({ pages: buildPublicPages().map(page => page.path) }, null, 2) + "\n";
}

function NotFoundBody() {
  return <div className="legal-shell">
    <header className="legal-top">
      <a className="legal-brand" href="/" aria-label="NestDev">
        <BrandWordmark/>
      </a>
    </header>
    <main className="legal-main">
      <section className="legal-hero">
        <span className="eyebrow">404</span>
        <h1>Страница не найдена</h1>
        <p>Такого адреса нет: он изменился или его никогда не было. Начните с блога или документов — там всё, что открыто без входа.</p>
      </section>
      <div className="legal-cards">
        <a className="legal-card" href="/blog">
          <span className="legal-card-text"><strong>Блог</strong><small>Материалы о платформе и её возможностях.</small></span>
        </a>
        <a className="legal-card" href="/legal">
          <span className="legal-card-text"><strong>Документы</strong><small>Оферта, правила, данные и оплата.</small></span>
        </a>
      </div>
      <p><a className="legal-summary-link" href="/">В приложение</a></p>
    </main>
  </div>;
}
