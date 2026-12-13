import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildNewsSitemapXml,
  buildSitemapIndexXml,
  buildUrlSetXml,
  chunkSitemapEntries,
  escapeXml,
} from '../src/utils/sitemap.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

async function collectHtmlFiles(dir) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectHtmlFiles(full)));
    } else if (entry.name.endsWith('.html')) {
      results.push(full);
    }
  }
  return results;
}

test('sitemap helpers split large URL sets cleanly into sitemapindex and escape Google News XML', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({
    loc: `https://marketlens.tyagiarush52.workers.dev/articles/story-${i + 1}`,
  }));
  const chunks = chunkSitemapEntries(many, 2);
  assert.equal(chunks.length, 3);
  assert.deepEqual(
    chunks.map((c) => c.length),
    [2, 2, 1]
  );

  const indexXml = buildSitemapIndexXml(
    chunks.map((_, idx) => ({
      loc: `https://marketlens.tyagiarush52.workers.dev/sitemap-${idx}.xml`,
      lastmod: '2026-12-12T00:00:00.000Z',
    }))
  );
  assert.ok(indexXml.includes('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(indexXml.includes('<loc>https://marketlens.tyagiarush52.workers.dev/sitemap-2.xml</loc>'));

  const urlSetXml = buildUrlSetXml([
    {
      loc: 'https://marketlens.tyagiarush52.workers.dev/',
      lastmod: '2026-12-12T00:00:00.000Z',
      changefreq: 'hourly',
      priority: 1.0,
    },
  ]);
  assert.ok(urlSetXml.includes('<priority>1.0</priority>'));

  const newsXml = buildNewsSitemapXml([
    {
      loc: 'https://marketlens.tyagiarush52.workers.dev/articles/test-story',
      title: 'RBI & SEBI issue Q&A <update>',
      publicationDate: '2026-12-12T10:00:00.000Z',
    },
  ]);
  assert.ok(newsXml.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"'));
  assert.ok(newsXml.includes('<news:name>MarketLens</news:name>'));
  assert.ok(newsXml.includes('<news:title>RBI &amp; SEBI issue Q&amp;A &lt;update&gt;</news:title>'));
  assert.equal(escapeXml(`"A & B"`), '&quot;A &amp; B&quot;');
});

test('dist robots.txt, sitemap.xml, sitemap-0.xml, and news-sitemap.xml satisfy technical & Google News SEO', async (t) => {
  const hasSitemap = await fs
    .access(path.join(DIST_DIR, 'sitemap.xml'))
    .then(() => true)
    .catch(() => false);
  if (!hasSitemap) {
    t.skip('dist/ not built yet');
    return;
  }

  const robots = await fs.readFile(path.join(DIST_DIR, 'robots.txt'), 'utf8');
  assert.ok(robots.includes('User-agent: *'));
  assert.ok(robots.includes('Allow: /'));
  assert.ok(robots.includes('Allow: /_astro/'));
  assert.ok(robots.includes('Allow: /images/'));
  assert.match(robots, /^Sitemap:\s+https:\/\/.+\/sitemap\.xml$/m);
  assert.match(robots, /^Sitemap:\s+https:\/\/.+\/sitemap-index\.xml$/m);
  assert.match(robots, /^Sitemap:\s+https:\/\/.+\/news-sitemap\.xml$/m);
  assert.ok(!/Disallow:\s+\/articles/m.test(robots), 'robots.txt must never block news articles');

  const sitemapXml = await fs.readFile(path.join(DIST_DIR, 'sitemap.xml'), 'utf8');
  const sitemapZero = await fs.readFile(path.join(DIST_DIR, 'sitemap-0.xml'), 'utf8');
  const newsSitemap = await fs.readFile(path.join(DIST_DIR, 'news-sitemap.xml'), 'utf8');

  assert.ok(sitemapXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(sitemapXml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(sitemapXml.includes('/latest</loc>'));
  assert.ok(sitemapXml.includes('/category/indian-stock-market</loc>'));
  assert.ok(sitemapXml.includes('/category/global-stock-market</loc>'));
  assert.ok(sitemapXml.includes('/category/ipo-news</loc>'));
  assert.ok(sitemapXml.includes('/stocks</loc>'));
  assert.ok(sitemapXml.includes('/learn</loc>'));

  // Exclude non-indexable, verification, sample, and 1:1 duplicate alias routes
  for (const xml of [sitemapXml, sitemapZero]) {
    assert.equal(xml.includes('/search</loc>') || xml.includes('/search/</loc>'), false, 'Sitemap must exclude /search');
    assert.equal(xml.includes('/404'), false, 'Sitemap must exclude /404');
    assert.equal(xml.includes('/articles/sample-'), false, 'Sitemap must exclude noindex sample templates');
    assert.equal(/google[a-f0-9]+\.html/i.test(xml), false, 'Sitemap must exclude verification HTML files');
    assert.equal(xml.includes('/category/indian-markets</loc>'), false, 'Sitemap must exclude duplicate alias /category/indian-markets');
  }

  assert.ok(newsSitemap.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"'));
});

test('built HTML pages enforce unique indexable titles/descriptions, Open Graph, Twitter cards, canonicals, and valid JSON-LD', async (t) => {
  const hasIndex = await fs
    .access(path.join(DIST_DIR, 'index.html'))
    .then(() => true)
    .catch(() => false);
  if (!hasIndex) {
    t.skip('dist/ not built yet');
    return;
  }

  const htmlFiles = await collectHtmlFiles(DIST_DIR);
  const indexableTitles = new Map();
  const indexableDescriptions = new Map();

  for (const file of htmlFiles) {
    const rel = path.relative(DIST_DIR, file).replace(/\\/g, '/');
    if (/^google[a-f0-9]+\.html$/i.test(path.basename(file))) continue;

    const html = await fs.readFile(file, 'utf8');
    const titleMatch = html.match(/<title>([^<]+)<\/title>/);
    const descMatch = html.match(/<meta name="description" content="([^"]+)"/);
    const robotsMatch = html.match(/<meta name="robots" content="([^"]+)"/);
    const canonicalMatch = html.match(/<link rel="canonical" href="([^"]+)"/);

    assert.ok(titleMatch, `${rel} missing <title>`);
    assert.ok(descMatch, `${rel} missing meta description`);
    assert.ok(robotsMatch, `${rel} missing robots meta`);
    assert.ok(canonicalMatch, `${rel} missing canonical URL`);
    assert.ok(html.includes('<meta property="og:title"'), `${rel} missing og:title`);
    assert.ok(html.includes('<meta property="og:description"'), `${rel} missing og:description`);
    assert.ok(html.includes('<meta property="og:url"'), `${rel} missing og:url`);
    assert.ok(html.includes('<meta property="og:image:alt"'), `${rel} missing og:image:alt`);
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image"'), `${rel} missing twitter:card`);
    assert.ok(html.includes('<meta name="twitter:image:alt"'), `${rel} missing twitter:image:alt`);

    const isNoindex = robotsMatch[1].includes('noindex');
    if (rel === 'search/index.html' || rel === '404.html' || rel.startsWith('articles/sample-')) {
      assert.equal(isNoindex, true, `${rel} must be noindex`);
    } else {
      assert.ok(robotsMatch[1].includes('index, follow'), `${rel} must allow indexing`);
      assert.ok(robotsMatch[1].includes('max-image-preview:large'), `${rel} must permit large image previews`);
    }

    // Parse all JSON-LD blocks and ensure unique @id values on each indexable page
    const jsonLdBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    if (!isNoindex) {
      assert.ok(jsonLdBlocks.length >= 1, `${rel} must emit JSON-LD`);
    }
    const pageIds = new Set();
    const schemas = jsonLdBlocks.map((m) => JSON.parse(m[1]));
    for (const schema of schemas) {
      assert.equal(schema['@context'], 'https://schema.org', `${rel} schema missing @context`);
      if (schema['@id']) {
        assert.equal(pageIds.has(schema['@id']), false, `${rel} has duplicate JSON-LD @id: ${schema['@id']}`);
        pageIds.add(schema['@id']);
      }
    }

    if (rel === 'index.html') {
      assert.ok(schemas.some((s) => s['@type'] === 'NewsMediaOrganization'), 'Homepage needs NewsMediaOrganization schema');
      assert.ok(schemas.some((s) => s['@type'] === 'WebSite'), 'Homepage needs WebSite schema');
      assert.ok(schemas.some((s) => s['@type'] === 'WebPage'), 'Homepage needs WebPage schema');
    }

    if (rel.startsWith('articles/') && !rel.startsWith('articles/sample-')) {
      const articleSchema = schemas.find((s) => s['@type'] === 'NewsArticle');
      assert.ok(articleSchema, `${rel} missing NewsArticle JSON-LD`);
      assert.ok(html.includes('<meta property="article:published_time"'), `${rel} missing article:published_time`);
      assert.ok(articleSchema.headline && articleSchema.datePublished && articleSchema.publisher);
    }

    if (rel.startsWith('learn/') && rel !== 'learn/index.html') {
      assert.ok(schemas.some((s) => s['@type'] === 'Article'), `${rel} missing Article JSON-LD`);
    }

    // Non-alias indexable pages must have unique titles & descriptions
    const canonicalPath = new URL(canonicalMatch[1]).pathname;
    const expectedSelf =
      rel === 'index.html' ? '/' : `/${rel.replace(/\/index\.html$/, '')}`;
    const isAliasCanonical = expectedSelf !== canonicalPath;

    if (!isNoindex && !isAliasCanonical) {
      assert.equal(
        indexableTitles.has(titleMatch[1]),
        false,
        `Duplicate title "${titleMatch[1]}" on ${rel} and ${indexableTitles.get(titleMatch[1])}`
      );
      indexableTitles.set(titleMatch[1], rel);

      assert.equal(
        indexableDescriptions.has(descMatch[1]),
        false,
        `Duplicate description "${descMatch[1]}" on ${rel} and ${indexableDescriptions.get(descMatch[1])}`
      );
      indexableDescriptions.set(descMatch[1], rel);
    }
  }
});
