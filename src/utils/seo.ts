import { SITE_CONFIG } from '../config/site';

export interface BreadcrumbItem {
  name: string;
  url: string;
}

export function buildOrganizationJsonLd(siteUrl: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_CONFIG.name,
    url: siteUrl,
    logo: new URL('/icons/marketlens-logo.svg', siteUrl).toString(),
    description: SITE_CONFIG.description,
  };
}

export function buildWebSiteJsonLd(siteUrl: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_CONFIG.name,
    alternateName: SITE_CONFIG.tagline,
    url: siteUrl,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${siteUrl.replace(/\/$/, '')}/search?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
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

export function buildArticleJsonLd(params: {
  type?: 'NewsArticle' | 'Article';
  headline: string;
  description: string;
  url: string;
  image: string;
  datePublished: string;
  dateModified?: string;
  authorName: string;
  section: string;
  siteUrl: string;
  sourceUrl?: string;
  sourceName?: string;
}) {
  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': params.type || 'NewsArticle',
    headline: params.headline,
    description: params.description || params.headline,
    image: [new URL(params.image, params.siteUrl).toString()],
    datePublished: params.datePublished,
    dateModified: params.dateModified || params.datePublished,
    author: {
      '@type': 'Organization',
      name: params.authorName,
      ...(params.sourceUrl ? { url: params.sourceUrl } : { url: params.siteUrl }),
    },
    publisher: {
      '@type': 'Organization',
      name: SITE_CONFIG.name,
      logo: {
        '@type': 'ImageObject',
        url: new URL('/icons/marketlens-logo.svg', params.siteUrl).toString(),
      },
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': new URL(params.url, params.siteUrl).toString(),
    },
    articleSection: params.section,
    inLanguage: 'en-IN',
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
