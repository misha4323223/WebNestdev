import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Превью шаблона — картинка-обложка из public/templates или, если обложки ещё нет,
 * маленькая сцена, собранная в DOM: заголовок, подпись и предмет в палитре платформы
 * (графит, латунь, тёплая кромка).
 *
 * Обложки лежат в двух разрешениях: 720 px по ширине в public/templates в WebP q85 (на
 * карточку 196 px этого хватает с запасом на ретину), полные исходники — в docs/template-cards.
 */
export type TemplatePreviewKind =
  | "landing" | "corporate" | "shop" | "marketplace" | "blog"
  | "repair" | "salon" | "food" | "workshop" | "coffee" | "ceramics" | "fitness" | "photo"
  | "mobile" | "pwa" | "telegram" | "saas"
  | "game3d" | "game2d" | "showcase3d"
  | "dashboard" | "crm" | "bot" | "ai"
  | "sales" | "requests" | "report";

/** Короткая подпись внутри превью: что человек увидит в этом шаблоне. */
const scenes: Record<TemplatePreviewKind, { title: MessageKey; note: MessageKey }> = {
  landing: { title: "template.landing.title", note: "template.landing.note" },
  repair: { title: "template.repair.title", note: "template.repair.note" },
  salon: { title: "template.salon.title", note: "template.salon.note" },
  food: { title: "template.food.title", note: "template.food.note" },
  workshop: { title: "template.workshop.title", note: "template.workshop.note" },
  coffee: { title: "template.coffee.title", note: "template.coffee.note" },
  ceramics: { title: "template.ceramics.title", note: "template.ceramics.note" },
  fitness: { title: "template.fitness.title", note: "template.fitness.note" },
  photo: { title: "template.photo.title", note: "template.photo.note" },
  corporate: { title: "template.corporate.title", note: "template.corporate.note" },
  shop: { title: "template.shop.title", note: "template.shop.note" },
  marketplace: { title: "template.marketplace.title", note: "template.marketplace.note" },
  blog: { title: "template.blog.title", note: "template.blog.note" },
  mobile: { title: "template.mobile.title", note: "template.mobile.note" },
  pwa: { title: "template.pwa.title", note: "template.pwa.note" },
  telegram: { title: "template.telegram.title", note: "template.telegram.note" },
  saas: { title: "template.saas.title", note: "template.saas.note" },
  game3d: { title: "template.game3d.title", note: "template.game3d.note" },
  game2d: { title: "template.game2d.title", note: "template.game2d.note" },
  showcase3d: { title: "template.showcase3d.title", note: "template.showcase3d.note" },
  dashboard: { title: "template.dashboard.title", note: "template.dashboard.note" },
  crm: { title: "template.crm.title", note: "template.crm.note" },
  bot: { title: "template.bot.title", note: "template.bot.note" },
  ai: { title: "template.ai.title", note: "template.ai.note" },
  sales: { title: "template.sales.title", note: "template.sales.note" },
  requests: { title: "template.requests.title", note: "template.requests.note" },
  report: { title: "template.report.title", note: "template.report.note" },
};

/** Шаблоны с готовой обложкой-картинкой; остальные дорисовываются сценой в DOM. */
const photos: Partial<Record<TemplatePreviewKind, string>> = {
  repair: "repair",
  salon: "salon",
  food: "food",
  workshop: "workshop",
  coffee: "coffee",
  ceramics: "ceramics",
  fitness: "fitness",
  photo: "photo",
  landing: "landing",
  corporate: "corporate",
  shop: "shop",
  marketplace: "marketplace",
  blog: "blog",
  mobile: "mobile",
  pwa: "pwa",
  telegram: "telegram",
  saas: "saas",
  crm: "crm",
  dashboard: "dashboard",
  game3d: "game3d",
  game2d: "game2d",
  showcase3d: "showcase3d",
  bot: "bot",
  ai: "ai",
};

/** Предмет сцены: у каждого шаблона свой, поэтому полку видно с первого взгляда. */
function Item({ kind }: { kind: TemplatePreviewKind }) {
  const { t } = useI18n();
  switch (kind) {
    case "landing":
      return <span className="tpl-rings"><i/><i/></span>;
    case "corporate":
      return <span className="tpl-columns"><i/><i/><i/></span>;
    case "shop":
      return <><span className="tpl-vase"/><span className="tpl-pill">1 990 ₽</span></>;
    case "marketplace":
      return <span className="tpl-tiles"><i/><i/><i/><i/></span>;
    case "blog":
      return <span className="tpl-sheets"><i/><i/><i/></span>;
    case "mobile":
      return <><span className="tpl-phone is-back"><i/></span><span className="tpl-phone"><i/></span></>;
    case "pwa":
      return <><span className="tpl-phone"><i/></span><span className="tpl-pill">{t("template.pill.offline")}</span></>;
    case "telegram":
    case "bot":
      return <>
        <span className="tpl-bubble">{kind === "bot" ? t("template.bubble.start") : t("template.bubble.hello")}</span>
        <span className="tpl-bubble is-mine">{t("template.bubble.done")}</span>
      </>;
    case "saas":
      return <><span className="tpl-plans"><i/><i/></span><span className="tpl-pill">{t("template.pill.plus")}</span></>;
    case "game3d":
      return <><span className="tpl-hills"><i/><i/><i/></span><span className="tpl-spark"/></>;
    case "game2d":
      return <><span className="tpl-pixels"><i/><i/><i/></span><span className="tpl-coin"/></>;
    case "showcase3d":
      return <><span className="tpl-vitrine"><i/></span><span className="tpl-pill">360°</span></>;
    case "dashboard":
      return <>
        <span className="tpl-bars"><i/><i/><i/><i/><i/></span>
        <span className="tpl-metric"><b>24 530</b><small>{t("template.metric.visitors")}</small></span>
      </>;
    case "crm":
      return <><span className="tpl-rows"><i/><i/><i/></span><span className="tpl-pill">{t("template.pill.inProgress")}</span></>;
    case "ai":
      return <><span className="tpl-orb"/><span className="tpl-pill">{t("template.pill.chat")}</span></>;
    case "sales":
      return <>
        <span className="tpl-bars"><i/><i/><i/><i/><i/></span>
        <span className="tpl-metric"><b>+18%</b><small>{t("template.metric.sales")}</small></span>
      </>;
    case "requests":
      return <><span className="tpl-rows"><i/><i/><i/></span><span className="tpl-pill">{t("template.pill.requests")}</span></>;
    case "report":
      return <><span className="tpl-sheets"><i/><i/><i/></span><span className="tpl-pill">{t("template.pill.report")}</span></>;
    default:
      // У бизнес-шаблонов всегда есть готовая обложка (см. photos выше).
      return null;
  }
}

export function TemplatePreview({ kind }: { kind: TemplatePreviewKind }) {
  const { t } = useI18n();
  const photo = photos[kind];
  if (photo) {
    return <span className={"starter-shot tpl is-photo tpl-" + kind}>
      <img className="tpl-img" src={"/templates/" + photo + ".webp"} alt="" loading="lazy" decoding="async"/>
    </span>;
  }
  const scene = scenes[kind];
  return <span className={"starter-shot tpl tpl-" + kind}>
    <span className="tpl-copy"><strong>{t(scene.title)}</strong><small>{t(scene.note)}</small></span>
    <span className="tpl-art"><Item kind={kind}/></span>
  </span>;
}
