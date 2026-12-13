import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const siteUrl = (process.env.SITE_URL || 'https://marketlens.in').replace(/\/$/, '');

const ALIAS_SLUGS = new Set([
  'indian-markets',
  'global-markets',
  'business',
  'banking',
  'corporate-results',
  'ipo',
  'personal-finance',
  'global-business',
]);

export default defineConfig({
  site: siteUrl,
  output: 'static',
  compressHTML: true,
  integrations: [
    sitemap({
      changefreq: 'daily',
      priority: 0.7,
      lastmod: new Date(),
      filter: (page) => {
        const pathname = new URL(page).pathname.replace(/\/+$/, '') || '/';
        if (pathname === '/search' || pathname === '/404') return false;
        if (pathname.startsWith('/articles/sample-')) return false;
        if (/^\/google[a-f0-9]+\.html$/i.test(pathname)) return false;
        const catMatch = pathname.match(/^\/category\/([^/]+)$/);
        if (catMatch && ALIAS_SLUGS.has(catMatch[1])) return false;
        return true;
      },
      serialize: (item) => {
        const u = new URL(item.url);
        const cleanPath = u.pathname === '/' ? '/' : u.pathname.replace(/\/+$/, '');
        return {
          ...item,
          url: `${u.origin}${cleanPath}`,
        };
      },
    }),
  ],
  build: {
    inlineStylesheets: 'auto',
  },
});
