import type { MessageKey } from "../../lib/i18n/messages";
import { t } from "../../lib/i18n/translate";
import type { TemplatePreviewKind } from "./TemplatePreview";

export type TemplateTier = "free" | "pro" | "team";

/**
 * Шаблон полки. Тексты лежат в словаре по ключам, потому что полка переводится целиком:
 * название и подпись показываются в интерфейсе, а `promptKey` уходит агенту как задача
 * и поэтому тоже берётся на языке интерфейса.
 */
export type Template = {
  id: string;
  nameKey: MessageKey;
  noteKey: MessageKey;
  promptKey: MessageKey;
  preview: TemplatePreviewKind;
  tier?: Exclude<TemplateTier, "free">;
  whyKey?: MessageKey;
  featured?: boolean;
};

export type TemplateGroup = { id: string; nameKey: MessageKey; shortKey: MessageKey; blurbKey: MessageKey; templates: Template[] };

/**
 * Категории шаблонов отвечают на два разных вопроса: «что здесь вообще можно собрать» —
 * заголовок и описание, «с чего начать прямо сейчас» — карточки внутри. Шаблон выбирают
 * глазами, поэтому вместо раскрывающегося списка — полка с превью и фильтрами по направлению.
 */
export const templateGroups: TemplateGroup[] = [
  {
    id: "sites", nameKey: "home.group.sites.name", shortKey: "home.group.sites.short", blurbKey: "home.group.sites.blurb",
    templates: [
      { id: "landing", nameKey: "home.template.landing.name", noteKey: "home.template.landing.note", promptKey: "home.template.landing.prompt", preview: "landing", featured: true },
      { id: "corporate", nameKey: "home.template.corporate.name", noteKey: "home.template.corporate.note", promptKey: "home.template.corporate.prompt", preview: "corporate" },
      { id: "shop", nameKey: "home.template.shop.name", noteKey: "home.template.shop.note", promptKey: "home.template.shop.prompt", preview: "shop", featured: true, tier: "pro", whyKey: "home.template.shop.why" },
      { id: "marketplace", nameKey: "home.template.marketplace.name", noteKey: "home.template.marketplace.note", promptKey: "home.template.marketplace.prompt", preview: "marketplace", tier: "pro", whyKey: "home.template.marketplace.why" },
      { id: "blog", nameKey: "home.template.blog.name", noteKey: "home.template.blog.note", promptKey: "home.template.blog.prompt", preview: "blog" },
    ],
  },
  {
    id: "apps", nameKey: "home.group.apps.name", shortKey: "home.group.apps.short", blurbKey: "home.group.apps.blurb",
    templates: [
      { id: "mobile", nameKey: "home.template.mobile.name", noteKey: "home.template.mobile.note", promptKey: "home.template.mobile.prompt", preview: "mobile", featured: true },
      { id: "pwa", nameKey: "home.template.pwa.name", noteKey: "home.template.pwa.note", promptKey: "home.template.pwa.prompt", preview: "pwa" },
      { id: "telegram", nameKey: "home.template.telegram.name", noteKey: "home.template.telegram.note", promptKey: "home.template.telegram.prompt", preview: "telegram" },
      { id: "saas", nameKey: "home.template.saas.name", noteKey: "home.template.saas.note", promptKey: "home.template.saas.prompt", preview: "saas", tier: "pro", whyKey: "home.template.saas.why" },
    ],
  },
  {
    id: "games", nameKey: "home.group.games.name", shortKey: "home.group.games.short", blurbKey: "home.group.games.blurb",
    templates: [
      { id: "game3d", nameKey: "home.template.game3d.name", noteKey: "home.template.game3d.note", promptKey: "home.template.game3d.prompt", preview: "game3d" },
      { id: "game2d", nameKey: "home.template.game2d.name", noteKey: "home.template.game2d.note", promptKey: "home.template.game2d.prompt", preview: "game2d", featured: true },
      { id: "showcase3d", nameKey: "home.template.showcase3d.name", noteKey: "home.template.showcase3d.note", promptKey: "home.template.showcase3d.prompt", preview: "showcase3d" },
    ],
  },
  {
    id: "data", nameKey: "home.group.data.name", shortKey: "home.group.data.short", blurbKey: "home.group.data.blurb",
    templates: [
      { id: "dashboard", nameKey: "home.template.dashboard.name", noteKey: "home.template.dashboard.note", promptKey: "home.template.dashboard.prompt", preview: "dashboard", featured: true },
      { id: "crm", nameKey: "home.template.crm.name", noteKey: "home.template.crm.note", promptKey: "home.template.crm.prompt", preview: "crm", tier: "pro", whyKey: "home.template.crm.why" },
      { id: "bot", nameKey: "home.template.bot.name", noteKey: "home.template.bot.note", promptKey: "home.template.bot.prompt", preview: "bot", tier: "team", whyKey: "home.template.bot.why" },
      { id: "ai", nameKey: "home.template.ai.name", noteKey: "home.template.ai.note", promptKey: "home.template.ai.prompt", preview: "ai", featured: true, tier: "pro", whyKey: "home.template.ai.why" },
    ],
  },
];

const tierKeys: Record<TemplateTier, MessageKey> = {
  free: "home.tier.free",
  pro: "home.tier.pro",
  team: "home.tier.team",
};

export function tierLabel(tier: TemplateTier) {
  return t(tierKeys[tier]);
}

export function templateTier(template: Template): TemplateTier {
  return template.tier ?? "free";
}

/** Фильтры над полкой: «для вас» — отобранное, «все» и по одному на каждое направление. */
export const starterFilters: Array<{ id: string; labelKey: MessageKey }> = [
  { id: "featured", labelKey: "home.filter.featured" },
  { id: "all", labelKey: "home.filter.all" },
  ...templateGroups.map(group => ({ id: group.id, labelKey: group.shortKey })),
];

/** Карточки выбранного фильтра. «Для вас» смешивает направления, но остаётся одной строкой. */
export function starterItemsFor(filter: string) {
  if (filter === "featured") {
    return templateGroups.flatMap(group => group.templates.filter(template => template.featured).map(template => ({ group, template })));
  }
  const groups = filter === "all" ? templateGroups : templateGroups.filter(group => group.id === filter);
  return groups.flatMap(group => group.templates.map(template => ({ group, template })));
}

/**
 * Шаблон не сразу пишет код и не открывает обычный чат: рабочая область показывает окно
 * планирования, где агент задаёт пару вопросов и собирает резюме. Кнопка в этом окне затем
 * переводит его в режим разработчика.
 */
export function templateKickoff(group: TemplateGroup, template: Template) {
  return t("home.kickoff", {
    group: t(group.nameKey),
    template: t(template.nameKey),
    task: t(template.promptKey),
  });
}

/** Название проекта для быстрого старта: по нему полка открывает готовый чат. */
export function templateKickoffTitle(template: Template) {
  return t("home.starters.kickoffTitle", { name: t(template.nameKey) });
}

/** Вход в блог с главной. Материалы показываются обложками, как шаблоны и статьи в самом блоге. */
export const guideLinks = [
  { href: "/blog/what-you-can-build", tagKey: "home.guide.build.tag", titleKey: "home.guide.build.title", noteKey: "home.guide.build.note", cover: "/blog/build.webp" },
  { href: "/blog/publish-and-domain", tagKey: "home.guide.publish.tag", titleKey: "home.guide.publish.title", noteKey: "home.guide.publish.note", cover: "/blog/publish.webp" },
  { href: "/blog/connectors", tagKey: "home.guide.connectors.tag", titleKey: "home.guide.connectors.title", noteKey: "home.guide.connectors.note", cover: "/blog/connectors.webp" },
] satisfies Array<{ href: string; tagKey: MessageKey; titleKey: MessageKey; noteKey: MessageKey; cover: string }>;
