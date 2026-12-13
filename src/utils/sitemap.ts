export interface SitemapUrlEntry {
  loc: string;
  lastmod?: string;
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: number;
}

export interface NewsSitemapEntry {
  loc: string;
  title: string;
  publicationDate: string;
  publicationName?: string;
  language?: string;
}

export const MAX_SITEMAP_URLS = 45000;

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function normalizeCanonicalSiteUrl(siteBase: string, routePath: string): string {
  const base = siteBase.replace(/\/$/, '');
  if (!routePath || routePath === '/') {
    return `${base}/`;
  }
  const clean = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${base}${clean.replace(/\/+$/, '')}`;
}

export function safeIsoDate(raw?: string | Date | null): string | undefined {
  if (!raw) return undefined;
  const d = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

export function chunkSitemapEntries<T>(entries: T[], maxPerFile = MAX_SITEMAP_URLS): T[][] {
  if (entries.length === 0) return [[]];
  const chunks: T[][] = [];
  for (let i = 0; i < entries.length; i += maxPerFile) {
    chunks.push(entries.slice(i, i + maxPerFile));
  }
  return chunks;
}

export function buildUrlSetXml(entries: SitemapUrlEntry[]): string {
  const rows = entries
    .map((entry) => {
      const parts = [`<loc>${escapeXml(entry.loc)}</loc>`];
      if (entry.lastmod) parts.push(`<lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
      if (entry.changefreq) parts.push(`<changefreq>${escapeXml(entry.changefreq)}</changefreq>`);
      if (typeof entry.priority === 'number') {
        parts.push(`<priority>${entry.priority.toFixed(1)}</priority>`);
      }
      return `  <url>${parts.join('')}</url>`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    rows,
    '</urlset>',
  ].join('\n');
}

export function buildSitemapIndexXml(sitemaps: Array<{ loc: string; lastmod?: string }>): string {
  const rows = sitemaps
    .map((sm) => {
      const parts = [`<loc>${escapeXml(sm.loc)}</loc>`];
      if (sm.lastmod) parts.push(`<lastmod>${escapeXml(sm.lastmod)}</lastmod>`);
      return `  <sitemap>${parts.join('')}</sitemap>`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    rows,
    '</sitemapindex>',
  ].join('\n');
}

export function buildNewsSitemapXml(entries: NewsSitemapEntry[]): string {
  const rows = entries
    .slice(0, 1000)
    .map((entry) => {
      const pubName = escapeXml(entry.publicationName || 'MarketLens');
      const lang = escapeXml(entry.language || 'en');
      return [
        '  <url>',
        `    <loc>${escapeXml(entry.loc)}</loc>`,
        '    <news:news>',
        '      <news:publication>',
        `        <news:name>${pubName}</news:name>`,
        `        <news:language>${lang}</news:language>`,
        '      </news:publication>',
        `      <news:publication_date>${escapeXml(entry.publicationDate)}</news:publication_date>`,
        `      <news:title>${escapeXml(entry.title)}</news:title>`,
        '    </news:news>',
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">',
    rows,
    '</urlset>',
  ].join('\n');
}
