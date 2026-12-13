import type { APIRoute } from 'astro';
import { ALL_CATEGORY_ROUTES } from '../utils/categories';
import {
  getFeedFreshnessMeta,
  getFreshPublishedNews,
  getLearnGuides,
  getRealPublishedNews,
} from '../utils/content';
import { resolveFreshnessNowMs } from '../../scripts/editorial/freshness.mjs';
import {
  buildSitemapIndexXml,
  buildUrlSetXml,
  chunkSitemapEntries,
  MAX_SITEMAP_URLS,
  normalizeCanonicalSiteUrl,
  safeIsoDate,
  type SitemapUrlEntry,
} from '../utils/sitemap';

export const GET: APIRoute = async (context) => {
  const siteBase = (context.site?.toString() || process.env.SITE_URL || 'https://marketlens.in').replace(/\/$/, '');

  const [freshArticles, allRealArticles, learnGuides, freshness] = await Promise.all([
    getFreshPublishedNews(),
    getRealPublishedNews(),
    getLearnGuides(),
    getFeedFreshnessMeta(),
  ]);

  const newestMod = safeIsoDate(freshArticles[0]?.updatedAt || freshArticles[0]?.publishedAt || freshness.latestPublishedAt);
  const entries: SitemapUrlEntry[] = [];
  const seenLocs = new Set<string>();

  const pushEntry = (routePath: string, opts: Omit<SitemapUrlEntry, 'loc'> = {}) => {
    const loc = normalizeCanonicalSiteUrl(siteBase, routePath);
    if (seenLocs.has(loc)) return;
    seenLocs.add(loc);
    entries.push({ loc, ...opts });
  };

  pushEntry('/', { lastmod: newestMod, changefreq: 'hourly', priority: 1.0 });
  pushEntry('/latest', { lastmod: newestMod, changefreq: 'hourly', priority: 0.9 });

  const totalLatestPages = Math.ceil(freshArticles.length / 18);
  for (let p = 2; p <= totalLatestPages; p += 1) {
    pushEntry(`/latest/${p}`, { lastmod: newestMod, changefreq: 'hourly', priority: 0.7 });
  }

  for (const cat of ALL_CATEGORY_ROUTES) {
    // Skip 1:1 duplicate alias routes (their <link rel="canonical"> points to the primary category)
    if (cat.isAlias && cat.filterCategory) continue;
    pushEntry(`/category/${cat.slug}`, {
      lastmod: newestMod,
      changefreq: 'daily',
      priority: 0.8,
    });
  }

  pushEntry('/stocks', { lastmod: newestMod, changefreq: 'daily', priority: 0.8 });
  pushEntry('/learn', { changefreq: 'weekly', priority: 0.8 });

  for (const guide of learnGuides) {
    pushEntry(`/learn/${guide.id}`, {
      lastmod: safeIsoDate(guide.data.updatedAt || guide.data.publishedAt),
      changefreq: 'monthly',
      priority: 0.7,
    });
  }

  for (const staticRoute of ['/about', '/contact', '/editorial-policy', '/disclaimer', '/privacy-policy', '/terms-and-conditions']) {
    pushEntry(staticRoute, { changefreq: 'monthly', priority: 0.4 });
  }

  const nowMs = resolveFreshnessNowMs();
  for (const article of allRealArticles) {
    const ageMs = nowMs - new Date(article.publishedAt).getTime();
    const isRecent = ageMs >= 0 && ageMs <= 72 * 3600 * 1000;
    pushEntry(`/articles/${article.slug}`, {
      lastmod: safeIsoDate(article.updatedAt || article.publishedAt),
      changefreq: isRecent ? 'daily' : 'monthly',
      priority: isRecent ? 0.9 : 0.6,
    });
  }

  const xml =
    entries.length > MAX_SITEMAP_URLS
      ? buildSitemapIndexXml(
          chunkSitemapEntries(entries).map((_, idx) => ({
            loc: `${siteBase}/sitemap-${idx}.xml`,
            lastmod: newestMod,
          }))
        )
      : buildUrlSetXml(entries);

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
