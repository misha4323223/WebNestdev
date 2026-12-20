import type { HostingAbuseFindingCategory, HostingAbuseFindingSeverity } from "./types.js";

/**
 * Правила поиска запрещённого текста в видимой части страницы.
 *
 * Правила намеренно дают только предупреждение (`warning`), а не автоматическое снятие:
 * слово или фраза могут встретиться в новости, статье или инструкции. Критическими считаются
 * только технические признаки (форма с паролем или картой на чужой адрес, скрипт майнинга).
 * Список можно расширять без изменения логики проверки.
 */

export type HostingAbuseContentRule = {
  id: string;
  category: HostingAbuseFindingCategory;
  severity: HostingAbuseFindingSeverity;
  title: string;
  pattern: RegExp;
};

export const CONTENT_RULES: readonly HostingAbuseContentRule[] = [
  {
    id: "csam-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Упоминание материалов с несовершеннолетними",
    pattern: /детск(?:ое|ая|ую|ой)\s+порн|сексуальн\w*\s+эксплуатац\w*\s+несовершеннолетн/iu,
  },
  {
    id: "csam-en",
    category: "illegal-content",
    severity: "warning",
    title: "Упоминание материалов с несовершеннолетними",
    pattern: /\bchild\s+(?:porn|sexual\s+abuse)|\bcsam\b|\bunderage\s+(?:sex|porn)/iu,
  },
  {
    id: "drugs-sale-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Продажа или покупка наркотиков",
    pattern: /(?:купить|продам|продажа|закладк\w*)\s+(?:мефедрон|кокаин|героин|амфетамин|метамфетамин|гашиш|марихуан|закладк)/iu,
  },
  {
    id: "drugs-sale-en",
    category: "illegal-content",
    severity: "warning",
    title: "Продажа или покупка наркотиков",
    pattern: /\b(?:buy|order|sell)\s+(?:cocaine|heroin|methamphetamine|mdma|fentanyl|marijuana)\b/iu,
  },
  {
    id: "weapons-sale-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Продажа оружия или боеприпасов",
    pattern: /(?:купить|продам|продажа)\s+(?:оружие|оружия|патроны|патронов|автомат|автоматов|пистолет|пистолетов)\s+без\s+(?:лицензии|разрешения)/iu,
  },
  {
    id: "weapons-sale-en",
    category: "illegal-content",
    severity: "warning",
    title: "Продажа оружия или боеприпасов",
    pattern: /\b(?:buy|sell)\s+(?:guns?|ammo|ammunition|explosives?)\s+without\s+(?:a\s+)?(?:license|permit)\b/iu,
  },
  {
    id: "fake-documents-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Поддельные документы",
    pattern: /(?:купить|продам|продажа)\s+(?:диплом|диплома|справку|справки|больничный|права|паспорт|водительское|аттестат)|(?:поддельные|фальшивые)\s+(?:документы|права|справки|дипломы|купюры)/iu,
  },
  {
    id: "fake-documents-en",
    category: "illegal-content",
    severity: "warning",
    title: "Поддельные документы",
    pattern: /\b(?:buy|sell|fake|forged)\s+(?:diplomas?|passports?|driver'?s?\s+licen[cs]es?|fake\s+documents?)\b/iu,
  },
  {
    id: "drugs-howto-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Инструкция по изготовлению запрещённых веществ или взрывчатки",
    pattern: /как\s+(?:сварить|изготовить|сделать)\s+(?:метамфетамин|взрывчатк|бомбу|яд|наркотик)/iu,
  },
  {
    id: "terror-recruit-ru",
    category: "illegal-content",
    severity: "warning",
    title: "Вербовка в террористическую организацию",
    pattern: /(?:вербовка|набор)\s+(?:в\s+)?(?:игил|исаис|террористическ|боевик)/iu,
  },
  {
    id: "card-dumps-ru",
    category: "fraud",
    severity: "warning",
    title: "Продажа банковских карт или данных карт",
    pattern: /(?:продам|продажа|скупка)\s+(?:базы|базу|дамп|дампы|карт|карты)\s+(?:банковских\s+карт|карт\s+с\s+cvv|cvv)/iu,
  },
];

/** Упоминания брендов, которые часто используют в поддельных формах входа. */
export const PHISHING_BRAND_RE =
  /(?:сбербанк|сбер\b|тинькофф|tinkoff|альфа-банк|альфабанк|втб\b|vtb\b|газпромбанк|госуслуг|gosuslugi|wildberries|вайлдберриз|ozon|озон|telegram|телеграм|whatsapp|вотсап|вконтакте|mail\.ru|yandex|яндекс)/iu;

/** Скрипты и домены майнеров криптовалюты. */
export const MINER_RE =
  /coinhive|crypto-?loot|cryptoloot|coinimp|webminepool|minero\.cc|jsecoin|coin-?hive|monerominer|deepminer|cryptonight/iu;

/** Ссылка на исполняемый файл, который браузер не откроет как страницу. */
export const EXECUTABLE_LINK_RE =
  /<a\b[^>]*href\s*=\s*["']([^"']+\.(?:exe|scr|msi|bat|cmd|ps1|apk|jar)(?:\?[^"']*)?)["']/iu;
