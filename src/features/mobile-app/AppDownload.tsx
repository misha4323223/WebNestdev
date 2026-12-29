import { Download, Smartphone } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { MOBILE_APP_DOWNLOAD_URL } from "../../lib/mobile-app";

/** Общие атрибуты ссылки на APK: скачивание, а не уход со страницы. */
export const MOBILE_APP_LINK_PROPS = {
  href: MOBILE_APP_DOWNLOAD_URL,
  download: "nestdev-android.apk",
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

/** Кнопка на главной: заметная плашка под полем идеи, рядом со ссылкой на блог. */
export function HomeAppDownload() {
  const { t } = useI18n();
  return <a className="home-app-download" {...MOBILE_APP_LINK_PROPS} aria-label={t("home.app.aria")}>
    <span className="home-app-download-icon" aria-hidden="true"><Smartphone size={17}/></span>
    <span className="home-app-download-copy">
      <strong>{t("home.app.title")}</strong>
      <small>{t("home.app.note")}</small>
    </span>
    <span className="home-app-download-go" aria-hidden="true"><Download size={14}/></span>
  </a>;
}

/** Иконка в нижнем доке левой колонки: под колокольчиком, в одном стиле с разделами. */
export function RailAppDownload() {
  const { t } = useI18n();
  return <a className="rail-nav-item rail-app-download" {...MOBILE_APP_LINK_PROPS} aria-label={t("home.rail.app.aria")}>
    <Smartphone size={18}/><span>{t("home.rail.app.label")}</span>
  </a>;
}
