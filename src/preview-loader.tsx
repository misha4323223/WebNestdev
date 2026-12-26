import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Eye, Rocket } from "lucide-react";
import { PREVIEW_LOADER_VARIANTS } from "./features/preview/PreviewLoaderArt";
import { StartProgress } from "./features/preview/PreviewStart";
import "./styles.css";

/**
 * Локальная витрина заставок запуска предпросмотра (`/preview-loader.html`):
 * пять вариантов в настоящей ширине панели и пример кнопки-глаза в шапке.
 */
function PreviewLoaderShowcase() {
  return (
    <div className="preview-loader-showcase">
      <header className="topbar preview-loader-topbar">
        <span className="brand brand-home">
          <img className="brand-wordmark" src="/brand/nestdev-wordmark.webp" width="562" height="96" alt="NestDev" />
        </span>
        <div className="topbar-actions">
          <span className="preview-loader-topbar-note">Кнопка предпросмотра в шапке — глаз</span>
          <button className="icon-button preview-toggle active" aria-label="Скрыть предпросмотр" title="Скрыть предпросмотр">
            <Eye size={16} />
            <span className="preview-toggle-dot" aria-hidden="true" />
          </button>
          <button className="icon-button preview-toggle" aria-label="Показать предпросмотр" title="Показать предпросмотр">
            <Eye size={16} />
          </button>
          <span className="topbar-divider" aria-hidden="true" />
          <button className="icon-button topbar-deploy" aria-label="Развернуть" title="Развернуть">
            <Rocket size={15} />
          </button>
        </div>
      </header>
      <main className="preview-loader-grid">
        {PREVIEW_LOADER_VARIANTS.map((variant) => (
          <section className="preview-loader-card" key={variant.id}>
            <div className="preview-loader-card-head">
              <strong>Вариант {variant.id} · {variant.name}</strong>
              <span>{variant.hint}</span>
            </div>
            <div className="preview preview-loader-panel">
              <div className="preview-head">
                <div className="preview-title">
                  <span className="eyebrow">Рабочая область</span>
                  <div className="preview-title-line"><strong>Предпросмотр</strong></div>
                </div>
              </div>
              <div className="preview-body">
                <StartProgress variant={variant.id} idleLabelOverride="Режим простоя · 3 минуты" />
              </div>
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PreviewLoaderShowcase />
  </StrictMode>,
);
