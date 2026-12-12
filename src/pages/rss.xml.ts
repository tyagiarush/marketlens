import rss from '@astrojs/rss';
import type { APIRoute } from 'astro';
import { SITE_CONFIG } from '../config/site';
import { getFreshPublishedNews } from '../utils/content';

export const GET: APIRoute = async (context) => {
  const articles = await getFreshPublishedNews();
  const siteBase = context.site || new URL(process.env.SITE_URL || 'https://marketlens.in');

  return rss({
    title: `${SITE_CONFIG.name} — ${SITE_CONFIG.tagline}`,
    description: SITE_CONFIG.description,
    site: siteBase,
    items: articles.slice(0, 100).map((article) => ({
      title: article.title,
      pubDate: new Date(article.publishedAt),
      description: article.description
        ? `[${article.sourceName}] ${article.description}`
        : `Reported via ${article.sourceName}.`,
      link: `/articles/${article.slug}/`,
      categories: [article.category],
    })),
    customData: '<language>en-in</language>',
  });
};
