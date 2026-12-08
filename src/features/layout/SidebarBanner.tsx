import { useState } from "react";
import { ArrowUpRight, HandCoins } from "lucide-react";

import { DonateDialog } from "../support/DonateDialog";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Баннер внизу сайдбара — компактный вход в поддержку проекта.
 *
 * Вся карточка — одна кнопка с иконкой и названием: она не занимает пол-колонки и не спорит
 * с тарифом и аккаунтом за место. Пояснение убрано — в узкой колонке оно обрезалось, а
 * название помещается целиком.
 */
export function SidebarBanner() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
  <button type="button" className="sidebar-banner" onClick={() => setOpen(true)} aria-haspopup="dialog" title={t("layout.sidebar.support")}>
    <span className="sidebar-banner-icon" aria-hidden="true"><HandCoins size={15}/></span>
    <span className="sidebar-banner-copy">
      <strong>{t("layout.sidebar.support")}</strong>
    </span>
    <ArrowUpRight size={13} className="sidebar-banner-arrow" aria-hidden="true"/>
  </button>
  <DonateDialog open={open} onClose={() => setOpen(false)}/>
  </>;
}
