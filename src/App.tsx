import { lazy, Suspense, useEffect } from "react";
import { AuthGate } from "./features/auth/AuthGate";
import { CookieConsent } from "./features/legal/CookieConsent";
import { HeartbeatLine } from "./components/HeartbeatLine";
import { isLegalPath } from "./lib/legal";
import { isBlogPath } from "./features/blog/blog-posts";
import { isLandingPagePath } from "./features/landing-pages/landing-pages";
import { isShowcasePath } from "./features/showcase/showcase";
import { PRICING_PATH } from "./features/pricing/pricing-data";
import { isStatusPath } from "./features/status/status";
import { watchForNewBuild } from "./lib/app-build";
import { loadCachedPreferences } from "./lib/preferences";
import { startAnalyticsWithConsent } from "./lib/analytics";
import { TooltipLayer } from "./components/Hint";

// Юридические документы нужны только на своих адресах: не тянем их в стартовый чанк
// приложения, но сохраняем обычную прямую ссылку и перезагрузку страницы.
const LegalScreen = lazy(() => import("./features/legal/LegalScreen").then(module => ({ default: module.LegalScreen })));
// Блог — тоже публичный раздел со своими адресами: он грузится отдельным чанком и не тянет
// в стартовый бандл ни список, ни тексты статей.
const BlogScreen = lazy(() => import("./features/blog/BlogScreen").then(module => ({ default: module.BlogScreen })));
// Посадочные страницы под сегменты открываются без входа и грузятся отдельным чанком.
const LandingPageScreen = lazy(() => import("./features/landing-pages/LandingPageScreen").then(module => ({ default: module.LandingPageScreen })));
// Витрина примеров тоже открывается без входа и грузится отдельным чанком.
const ShowcaseScreen = lazy(() => import("./features/showcase/ShowcaseScreen").then(module => ({ default: module.ShowcaseScreen })));
// Страница тарифов открывается без входа и грузится отдельным чанком.
const PricingScreen = lazy(() => import("./features/pricing/PricingScreen").then(module => ({ default: module.PricingScreen })));
// Страница статуса публичная и лёгкая: отдельный чанк, без входа в аккаунт.
const StatusPage = lazy(() => import("./features/status/StatusPage").then(module => ({ default: module.StatusPage })));
// Страница о публикации тоже открывается без входа и тянется отдельным чанком: в стартовом
// бандле она не нужна ни гостю, ни вошедшему пользователю.

export function App(){
  useEffect(()=>{
    loadCachedPreferences();
    // Вкладка, открытая до выкатки, перезагрузится сама, когда сервер начнёт отдавать другую сборку:
    // иначе она остаётся на документе и ассетах прошлой версии (см. lib/app-build.ts).
    return watchForNewBuild();
  },[]);
  // Метрика и пиксель VK Рекламы включаются только после согласия на аналитические cookie и
  // выключаются, если согласие отозвали; до согласия к mc.yandex.ru и top-fwz1.mail.ru запросов нет.
  useEffect(() => startAnalyticsWithConsent(), []);
  // Юридические страницы открываются без входа: их читают до регистрации и до оплаты, а
  // платёжному сервису нужна прямая ссылка, не зависящая от сессии.
  const legal = isLegalPath(window.location.pathname);
  const blog = isBlogPath(window.location.pathname);
  const landingPage = isLandingPagePath(window.location.pathname);
  const showcase = isShowcasePath(window.location.pathname);
  const status = isStatusPath(window.location.pathname);
  // Точное совпадение с `/pricing`: псевдонимы `/tarify` и `/tariffs` сервер отправляет 301 на него.
  const pricing = (window.location.pathname.replace(/\/+$/, "") || "/") === PRICING_PATH;
  return <div className="app">
    {status
      ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><StatusPage/></Suspense>
      : pricing
      ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><PricingScreen/></Suspense>
      : showcase
      ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><ShowcaseScreen/></Suspense>
      : landingPage
      ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><LandingPageScreen/></Suspense>
      : blog
        ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><BlogScreen/></Suspense>
        : legal
          ? <Suspense fallback={<div className="app-loading"><HeartbeatLine width={400}/></div>}><LegalScreen/></Suspense>
          : <AuthGate/>}
    <CookieConsent/><TooltipLayer/>
  </div>;
}
export default App;
