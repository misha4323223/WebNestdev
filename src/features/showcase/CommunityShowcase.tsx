import { useEffect, useState } from "react";
import { ArrowUpRight, Globe2, Sparkles } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { getCommunityShowcase, type CommunityShowcaseEntry, type ShowcaseCategory } from "../../lib/showcase-api";
import "./community.css";

const CATEGORY_KEYS: Record<ShowcaseCategory, MessageKey> = {
  site: "showcase.category.site",
  shop: "showcase.category.shop",
  app: "showcase.category.app",
  game: "showcase.category.game",
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Блок «Создано в NestDev» на витрине. Список приходит с публичного API после загрузки
 * страницы: готовый HTML витрины остаётся прежним, а карточки пользователей всегда свежие.
 * Если карточек нет или API недоступен, блок не занимает место.
 */
export function CommunityShowcase() {
  const { t } = useI18n();
  const [entries, setEntries] = useState<CommunityShowcaseEntry[]>([]);

  useEffect(() => {
    let alive = true;
    void getCommunityShowcase().then(list => {
      if (alive) setEntries(list);
    });
    return () => { alive = false; };
  }, []);

  if (entries.length === 0) return null;

  return <section className="section showcase-community" id="community">
    <div className="wrap">
      <div className="showcase-community-head">
        <span className="showcase-community-badge"><Sparkles size={12} aria-hidden="true"/> {t("showcase.community.eyebrow")}</span>
        <h2>{t("showcase.community.title")}</h2>
        <span className="showcase-community-rule" aria-hidden="true"/>
        <p className="showcase-community-statement">{t("showcase.community.statement")}</p>
        <p className="showcase-community-lead">{t("showcase.community.lead")}</p>
      </div>
      <div className="showcase-community-grid">
        {entries.map(entry => <a
          className="showcase-community-card"
          key={entry.siteId}
          href={entry.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <div className="showcase-community-shot">
            {entry.coverUrl
              ? <img src={entry.coverUrl} alt="" loading="lazy"/>
              : <div className="showcase-community-fallback"><Globe2 size={26}/><span>{hostOf(entry.url)}</span></div>}
          </div>
          <div className="showcase-community-body">
            <span className="showcase-community-cat">{t(CATEGORY_KEYS[entry.category])}</span>
            <strong>{entry.title}</strong>
            {entry.summary ? <p>{entry.summary}</p> : null}
            <div className="showcase-community-foot">
              <span className="showcase-community-author">{entry.authorName}</span>
              <span className="showcase-community-open">{t("showcase.community.open")} <ArrowUpRight size={12}/></span>
            </div>
          </div>
        </a>)}
      </div>
    </div>
  </section>;
}
