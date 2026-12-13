import type { APIRoute } from 'astro';

export const GET: APIRoute = async (context) => {
  const siteBase = (context.site?.toString() || process.env.SITE_URL || 'https://marketlens.in').replace(/\/$/, '');
  const body = `User-agent: *
Allow: /
Allow: /_astro/
Allow: /images/
Allow: /icons/

# Disallow crawling dynamic search query permutations and non-content error routes
Disallow: /search?*
Disallow: /404

Sitemap: ${siteBase}/sitemap.xml
Sitemap: ${siteBase}/sitemap-index.xml
Sitemap: ${siteBase}/news-sitemap.xml
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
