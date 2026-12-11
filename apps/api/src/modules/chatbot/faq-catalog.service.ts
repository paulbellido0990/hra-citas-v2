import { readFileSync } from 'node:fs';

export type FaqCategory = 'CITAS' | 'REFERENCIAS' | 'PORTAL' | 'HORARIOS' | 'EMERGENCIAS';
export type FaqLocale = 'es' | 'qu';

export interface FaqArticleRecord {
  id: string;
  category: FaqCategory;
  locale: FaqLocale;
  humanReviewedByCompetentSpeaker: boolean;
  title: string;
  answer: string;
  procedureSource: string;
  traditionalFormRoute: string;
}

export interface FaqDataset {
  prototypeDisclaimer: string;
  articles: FaqArticleRecord[];
}

export interface FaqArticlePublicItem {
  id: string;
  category: FaqCategory;
  title: string;
  answer: string;
  procedureSource: string;
  traditionalFormRoute: string;
}

export interface FaqListResult {
  locale: FaqLocale;
  pilotLanguageAvailable: boolean;
  prototypeDisclaimer: string;
  items: FaqArticlePublicItem[];
}

function loadDefaultFaqDataset(): FaqDataset {
  const raw = readFileSync(new URL('./faq-catalog.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as FaqDataset;
}

/**
 * Serves curated prototype FAQ articles (RF-046, RF-055).
 * Strictly gates Ayacucho Quechua (`qu`) on `humanReviewedByCompetentSpeaker === true`
 * and NEVER generates unverified machine translations as institutional content.
 */
export class FaqCatalogService {
  private readonly dataset: FaqDataset;

  constructor(dataset?: FaqDataset) {
    this.dataset = dataset ?? loadDefaultFaqDataset();
  }

  listArticles(params: {
    locale: FaqLocale;
    category?: FaqCategory;
    query?: string;
    terms?: string[];
  }): FaqListResult {
    const eligibleForLocale = this.dataset.articles.filter(
      (a) => a.locale === params.locale && a.humanReviewedByCompetentSpeaker === true,
    );

    const pilotLanguageAvailable =
      params.locale === 'es'
        ? eligibleForLocale.length > 0
        : this.dataset.articles.some(
            (a) => a.locale === 'qu' && a.humanReviewedByCompetentSpeaker === true,
          );

    if (params.locale === 'qu' && !pilotLanguageAvailable) {
      return {
        locale: 'qu',
        pilotLanguageAvailable: false,
        prototypeDisclaimer: this.dataset.prototypeDisclaimer,
        items: [],
      };
    }

    let filtered = eligibleForLocale;
    if (params.category) {
      filtered = filtered.filter((a) => a.category === params.category);
    }

    const searchTokens = [
      ...(params.query ? params.query.toLowerCase().split(/\s+/).filter(Boolean) : []),
      ...(params.terms ? params.terms.map((t) => t.toLowerCase()) : []),
    ];

    if (searchTokens.length > 0) {
      const matched = filtered.filter((a) => {
        const hay = `${a.title} ${a.answer} ${a.category} ${a.procedureSource}`.toLowerCase();
        return searchTokens.some((tok) => hay.includes(tok));
      });
      if (matched.length > 0) {
        filtered = matched;
      }
    }

    return {
      locale: params.locale,
      pilotLanguageAvailable,
      prototypeDisclaimer: this.dataset.prototypeDisclaimer,
      items: filtered.slice(0, 10).map((a) => ({
        id: a.id,
        category: a.category,
        title: a.title,
        answer: a.answer,
        procedureSource: a.procedureSource,
        traditionalFormRoute: a.traditionalFormRoute,
      })),
    };
  }
}
