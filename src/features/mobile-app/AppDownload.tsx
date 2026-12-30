import { useEffect,useId,useState } from "react";
import { Smartphone } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { MOBILE_APP_DOWNLOAD_URL } from "../../lib/mobile-app";

/** Общие атрибуты ссылки на APK: скачивание, а не уход со страницы. */
export const MOBILE_APP_LINK_PROPS = {
  href: MOBILE_APP_DOWNLOAD_URL,
  download: "nestdev-android.apk",
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

/** Запускает скачивание APK после подтверждения. */
export function triggerAppDownload() {
  const link = document.createElement("a");
  Object.assign(link, MOBILE_APP_LINK_PROPS);
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Маленькое окно подтверждения «Скачать приложение?» с кнопками «Да» и «Нет». */
export function AppDownloadConfirm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="app-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="app-confirm-card">
      <h2 id={titleId}>{t("home.app.confirmTitle")}</h2>
      <div className="app-confirm-actions">
        <button type="button" className="app-confirm-yes" onClick={() => { onClose(); triggerAppDownload(); }}>{t("home.app.confirmYes")}</button>
        <button type="button" className="app-confirm-no" onClick={onClose}>{t("home.app.confirmNo")}</button>
      </div>
    </div>
  </div>;
}

/** Иконка в нижнем доке левой колонки: под колокольчиком, в одном стиле с разделами. */
export function RailAppDownload() {
  const { t } = useI18n();
  const [confirm,setConfirm]=useState(false);
  return <>
    <button type="button" className="rail-nav-item rail-app-download" aria-label={t("home.rail.app.aria")} onClick={()=>setConfirm(true)}>
      <Smartphone size={18}/><span>{t("home.rail.app.label")}</span>
    </button>
    {confirm&&<AppDownloadConfirm onClose={()=>setConfirm(false)}/>}
  </>;
}
