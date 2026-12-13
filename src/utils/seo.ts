import { SITE_CONFIG } from '../config/site';

export interface BreadcrumbItem {
  name: string;
  url: string;
}

export function buildOrganizationJsonLd(siteUrl: string) {
  const base = siteUrl.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'NewsMediaOrganization',
    '@id': `${base}/#organization`,
    name: SITE_CONFIG.name,
    url: `${base}/`,
    logo: {
      '@type': 'ImageObject',
      url: new URL('/icons/marketlens-logo.svg', base).toString(),
      width: 160,
      height: 36,
    },
    description: SITE_CONFIG.description,
    publishingPrinciples: new URL('/editorial-policy', base).toString(),
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'editorial',
      url: new URL('/contact', base).toString(),
      availableLanguage: ['English'],
    },
    areaServed: ['IN', 'Global'],
  };
}

export function buildWebSiteJsonLd(siteUrl: string) {
  const base = siteUrl.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${base}/#website`,
    name: SITE_CONFIG.name,
    alternateName: SITE_CONFIG.tagline,
    description: SITE_CONFIG.description,
    url: `${base}/`,
    inLanguage: SITE_CONFIG.language,
    publisher: {
      '@id': `${base}/#organization`,
    },
    potentialAction: {
      '@type': 'SearchAction',
      target: `${base}/search?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
}

export function buildWebPageJsonLd(params: {
  type?: 'WebPage' | 'CollectionPage' | 'AboutPage' | 'ContactPage';
  name: string;
  description: string;
  url: string;
  siteUrl: string;
  dateModified?: string;
}) {
  const base = params.siteUrl.replace(/\/$/, '');
  const fullUrl = new URL(params.url, base).toString();
  return {
    '@context': 'https://schema.org',
    '@type': params.type || 'WebPage',
    '@id': `${fullUrl}#webpage`,
    url: fullUrl,
    name: params.name,
    description: params.description,
    inLanguage: SITE_CONFIG.language,
    isPartOf: {
      '@id': `${base}/#website`,
    },
    ...(params.dateModified ? { dateModified: params.dateModified } : {}),
  };
}

export function buildBreadcrumbJsonLd(items: BreadcrumbItem[], siteUrl: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: new URL(item.url, siteUrl).toString(),
    })),
  };
}

export function buildArticleMetaDescription(params: {
  title: string;
  description?: string;
  sourceName: string;
  dateLabel?: string;
  maxLength?: number;
}): string {
  const maxLen = params.maxLength || 160;
  const cleanTitle = String(params.title || '').replace(/\s+/g, ' ').trim();
  const cleanDesc = String(params.description || '').replace(/\s+/g, ' ').trim();

  let raw: string;
  if (!cleanDesc) {
    raw = params.dateLabel
      ? `${cleanTitle} — Reported via ${params.sourceName} (${params.dateLabel}) on MarketLens.`
      : `${cleanTitle} — Reported via ${params.sourceName} on MarketLens.`;
  } else {
    const titleWords = cleanTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    const descLower = cleanDesc.toLowerCase();
    const matched = titleWords.filter((w) => descLower.includes(w)).length;
    const overlapRatio = titleWords.length > 0 ? matched / titleWords.length : 1;

    // Combine headline + summary when summary is generic feed boilerplate or short
    raw =
      overlapRatio < 0.45 || cleanDesc.length < 100
        ? `${cleanTitle} — ${cleanDesc}`
        : cleanDesc;
  }

  if (raw.length <= maxLen) return raw;
  const slice = raw.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[,:;.\-–—\s]+$/, '')}…`;
}

export function buildArticleJsonLd(params: {
  type?: 'NewsArticle' | 'Article';
  headline: string;
  description: string;
  url: string;
  image: string;
  imageAlt?: string;
  datePublished: string;
  dateModified?: string;
  authorName: string;
  section: string;
  siteUrl: string;
  sourceUrl?: string;
  sourceName?: string;
  keywords?: string[];
  wordCount?: number;
}) {
  const base = params.siteUrl.replace(/\/$/, '');
  const fullArticleUrl = new URL(params.url, base).toString();
  const fullImageUrl = new URL(params.image, base).toString();
  const cleanKeywords = (params.keywords || []).map((k) => k.trim()).filter(Boolean);

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': params.type || 'NewsArticle',
    '@id': `${fullArticleUrl}#article`,
    headline: params.headline,
    description: params.description || params.headline,
    image: [fullImageUrl],
    thumbnailUrl: fullImageUrl,
    datePublished: params.datePublished,
    dateModified: params.dateModified || params.datePublished,
    author: {
      '@type': 'Organization',
      name: params.authorName,
      url: params.sourceUrl || base,
    },
    publisher: {
      '@type': 'Organization',
      '@id': `${base}/#organization`,
      name: SITE_CONFIG.name,
      url: `${base}/`,
      logo: {
        '@type': 'ImageObject',
        url: new URL('/icons/marketlens-logo.svg', base).toString(),
        width: 160,
        height: 36,
      },
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': fullArticleUrl,
    },
    isPartOf: {
      '@id': `${base}/#website`,
    },
    articleSection: params.section,
    inLanguage: SITE_CONFIG.language,
    isAccessibleForFree: true,
    ...(cleanKeywords.length > 0 ? { keywords: cleanKeywords.join(', ') } : {}),
    ...(params.wordCount && params.wordCount > 0 ? { wordCount: params.wordCount } : {}),
  };

  if (params.sourceUrl) {
    schema.isBasedOn = {
      '@type': 'NewsArticle',
      url: params.sourceUrl,
      ...(params.sourceName ? { publisher: { '@type': 'Organization', name: params.sourceName } } : {}),
    };
  }

  return schema;
}
