import type { APIRoute } from 'astro';
import { getRealPublishedNews } from '../utils/content';
import { resolveFreshnessNowMs } from '../../scripts/editorial/freshness.mjs';
import { buildNewsSitemapXml, normalizeCanonicalSiteUrl, safeIsoDate } from '../utils/sitemap';

const TWO_DAYS_MS = 48 * 60 * 60 * 1000;

export const GET: APIRoute = async (context) => {
  const siteBase = (context.site?.toString() || process.env.SITE_URL || 'https://marketlens.in').replace(/\/$/, '');
  const nowMs = resolveFreshnessNowMs();
  const articles = await getRealPublishedNews();

  // Google News sitemaps strictly cover articles published in the last 48 hours
  const recent48h = articles
    .filter((article) => {
      const pubMs = new Date(article.publishedAt).getTime();
      return !Number.isNaN(pubMs) && pubMs <= nowMs + 15 * 60 * 1000 && nowMs - pubMs <= TWO_DAYS_MS;
    })
    .slice(0, 1000)
    .map((article) => ({
      loc: normalizeCanonicalSiteUrl(siteBase, `/articles/${article.slug}`),
      title: article.title,
      publicationDate: safeIsoDate(article.publishedAt) || article.publishedAt,
      publicationName: 'MarketLens',
      language: 'en',
    }));

  const xml = buildNewsSitemapXml(recent48h);

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
