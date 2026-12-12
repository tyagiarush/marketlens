import type { APIRoute } from 'astro';

export const GET: APIRoute = async (context) => {
  const siteBase = (context.site?.toString() || process.env.SITE_URL || 'https://marketlens.in').replace(/\/$/, '');
  const body = `User-agent: *
Allow: /

# Disallow crawling dynamic query permutations on search page
Disallow: /search?*

Sitemap: ${siteBase}/sitemap-index.xml
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
