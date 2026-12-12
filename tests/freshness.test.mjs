import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  MAX_FRESHNESS_HOURS,
  MAX_FRESHNESS_MS,
  FUTURE_SKEW_TOLERANCE_MS,
  resolveFreshnessNowMs,
  getArticleFreshnessStatus,
  isWithinRolling72Hours,
  filterFreshNews,
} from '../scripts/editorial/freshness.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function runAstroBuild(astroBin, args, env) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await execFileAsync(process.execPath, [astroBin, ...args], { cwd: ROOT_DIR, env });
      return;
    } catch (err) {
      if (attempt < 3 && String(err.stderr || err.message || '').includes('EPERM')) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
  }
}

test('rolling 72-hour UTC freshness boundary, skew, invalid dates, timezones, and fetch/update timestamp isolation', () => {
  assert.equal(MAX_FRESHNESS_HOURS, 72);
  assert.equal(MAX_FRESHNESS_MS, 72 * 60 * 60 * 1000);
  assert.equal(FUTURE_SKEW_TOLERANCE_MS, 15 * 60 * 1000);

  const nowIso = '2026-12-11T12:00:00.000Z';
  const nowMs = Date.parse(nowIso);

  const makeItem = (publishedAt, extra = {}) => ({
    id: `item-${String(publishedAt)}`,
    publishedAt,
    fetchedAt: nowIso,
    updatedAt: nowIso,
    lastSuccessfulRunAt: nowIso,
    ...extra,
  });

  // Exact boundaries in UTC
  assert.equal(isWithinRolling72Hours(makeItem('2026-12-11T12:00:00.000Z').publishedAt, { now: nowMs }), true, '0h age must pass');
  assert.equal(isWithinRolling72Hours(makeItem('2026-12-10T12:00:00.000Z').publishedAt, { now: nowMs }), true, '24h age must pass');
  assert.equal(isWithinRolling72Hours(makeItem('2026-12-09T12:00:00.000Z').publishedAt, { now: nowMs }), true, '48h age must pass');
  assert.equal(isWithinRolling72Hours(makeItem('2026-12-08T12:00:01.000Z').publishedAt, { now: nowMs }), true, '71h59m59s age must pass');
  assert.equal(isWithinRolling72Hours(makeItem('2026-12-08T12:00:00.000Z').publishedAt, { now: nowMs }), true, 'Exact 72h00m00s boundary must pass');

  // Expired beyond 72 hours
  const justExpired = getArticleFreshnessStatus(makeItem('2026-12-08T11:59:59.000Z').publishedAt, { now: nowMs });
  assert.equal(justExpired.fresh, false, '72h00m01s age must be excluded');
  assert.equal(justExpired.reason, 'expired_over_72h');

  const fourDaysOld = getArticleFreshnessStatus(makeItem('2026-12-07T12:00:00.000Z').publishedAt, { now: nowMs });
  assert.equal(fourDaysOld.fresh, false, '96h age must be excluded even when fetchedAt/updatedAt is now');
  assert.equal(fourDaysOld.reason, 'expired_over_72h');

  // Invalid or missing publishedAt
  assert.equal(isWithinRolling72Hours('', { now: nowMs }), false);
  assert.equal(isWithinRolling72Hours(null, { now: nowMs }), false);
  assert.equal(isWithinRolling72Hours('not-a-valid-date', { now: nowMs }), false);
  assert.equal(isWithinRolling72Hours(undefined, { now: nowMs }), false);

  // Future timestamps & clock-skew tolerance (15 minutes)
  assert.equal(isWithinRolling72Hours('2026-12-11T12:10:00.000Z', { now: nowMs }), true, '+10m future skew within tolerance passes');
  assert.equal(isWithinRolling72Hours('2026-12-11T12:15:01.000Z', { now: nowMs }), false, '>15m future skew is rejected');
  assert.equal(isWithinRolling72Hours('2026-12-12T00:00:00.000Z', { now: nowMs }), false, '+12h future date is rejected');

  // Timezone offsets evaluated accurately in UTC regardless of client/source timezone
  // 2026-12-08T23:55:00+05:30 (IST midnight boundary) == 2026-12-08T18:25:00Z
  const istBoundaryRefMs = Date.parse('2026-12-11T18:25:00.000Z');
  assert.equal(isWithinRolling72Hours('2026-12-08T23:55:00+05:30', { now: istBoundaryRefMs }), true);
  assert.equal(isWithinRolling72Hours('2026-12-08T13:25:00-05:00', { now: istBoundaryRefMs }), true);
  assert.equal(isWithinRolling72Hours('2026-12-08T23:54:59+05:30', { now: istBoundaryRefMs }), false);

  // filterFreshNews excludes stale, invalid, and future-skewed records while keeping fresh ones
  const mixed = [
    makeItem('2026-12-11T11:00:00.000Z', { id: 'f-1' }),
    makeItem('2026-12-08T12:00:00.000Z', { id: 'f-72h' }),
    makeItem('2026-12-08T11:59:59.000Z', { id: 's-72h-1s' }),
    makeItem('2026-12-06T12:00:00.000Z', { id: 's-5d' }),
    makeItem('invalid', { id: 's-bad' }),
  ];
  const filtered = filterFreshNews(mixed, { now: nowMs });
  assert.deepEqual(
    filtered.map((x) => x.id),
    ['f-1', 'f-72h']
  );

  // resolveFreshnessNowMs falls back cleanly when explicit clock is unset
  assert.equal(typeof resolveFreshnessNowMs(nowIso), 'number');
  assert.equal(resolveFreshnessNowMs(nowIso), nowMs);
});

test('Astro build strictly enforces 72h freshness across homepage, pagination, categories, search, related, stocks, RSS, and archived permalinks', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-fresh-build-'));
  const pubPath = path.join(tmpDir, 'published-news.json');
  const healthPath = path.join(tmpDir, 'feed-status.json');
  const distPopulated = path.join(tmpDir, 'dist-populated');
  const distEmpty = path.join(tmpDir, 'dist-empty');

  const nowIso = '2026-12-11T12:00:00.000Z';
  const filler =
    'Scheduled commercial banks and corporate issuers must maintain documented liquidity reserves, statutory custody reconciliation ledgers, and quarterly regulatory filings reviewed by institutional governance committees across domestic market infrastructure.';
  const sections = [
    { heading: null, paragraphs: [`${filler} ${filler}`] },
    { heading: 'What Happened?', paragraphs: [`${filler} ${filler}`] },
  ];
  const takeaways = [
    'Regulators standardized quarterly statutory liquidity disclosures across reporting entities.',
    'Authorized intermediaries must file verified custody reconciliation metrics on schedule.',
    'Governance committees oversee institutional compliance Ahead of supervisory reviews.',
  ];

  // 20 fresh items (spans 0h..72h across banking, indian-markets, global-markets, business, economy) -> forces 2 pages (18 + 2)
  const freshItems = Array.from({ length: 20 }, (_, idx) => {
    const i = idx + 1;
    const ageHours = idx === 19 ? 72 : idx * 3;
    const ts = new Date(Date.parse(nowIso) - ageHours * 3600 * 1000).toISOString();
    const isGlobal = i % 4 === 0;
    const isCompanies = i % 4 === 3;
    const category = isGlobal ? 'global-stock-market' : isCompanies ? 'business-news' : 'banking-and-finance';
    return {
      id: `fresh-${i}`,
      slug: `2026-12-fresh-story-${i}`,
      title: `Fresh verified regulatory announcement number ${i}`,
      summary: `Concise official summary for fresh story ${i}.`,
      category,
      categories: isGlobal ? ['global-stock-market', 'economy'] : [category, 'indian-stock-market'],
      companyTags: isCompanies ? ['Sample Industrial Ltd'] : [],
      tags: [isGlobal ? 'Global' : 'RBI', 'Regulation'],
      sourceId: isGlobal ? 'fed-press' : 'rbi-press',
      sourceName: isGlobal ? 'US Federal Reserve' : 'Reserve Bank of India',
      sourceUrl: `https://official.example.org/fresh-${i}`,
      region: isGlobal ? 'Global' : 'India',
      officialSource: true,
      publishedAt: ts,
      fetchedAt: nowIso,
      publishedAutomatically: true,
      editorialStatus: 'enriched',
      wordCount: 340,
      imageId: isGlobal ? 'img-fed-eccles' : 'img-rbi-mumbai',
      imageType: 'photograph',
      image: isGlobal ? '/images/photos/fed-eccles.webp' : '/images/photos/rbi-mumbai.webp',
      imageFallback: '/images/photos/banking-institution.webp',
      imageAlt: isGlobal ? 'Federal Reserve Board building' : 'Reserve Bank of India central office building',
      imageCredit: 'Wikimedia Commons',
      imageLicense: 'CC BY-SA 4.0',
      articleSections: sections,
      keyTakeaways: takeaways,
    };
  });

  // Stale items (>72h) including 72h+1s boundary, an IPO story, and a company story — even with fetchedAt == nowIso
  const staleItems = [
    {
      ...freshItems[0],
      id: 'stale-72h-plus-1s',
      slug: '2026-12-08-stale-boundary-item',
      title: 'Stale boundary regulatory announcement 72h and 1s old',
      publishedAt: '2026-12-08T11:59:59.000Z',
      fetchedAt: nowIso,
    },
    {
      ...freshItems[0],
      id: 'stale-ipo-96h',
      slug: '2026-12-07-stale-ipo-filing',
      title: 'Stale IPO DRHP prospectus announcement older than 72h',
      category: 'ipo-news',
      categories: ['ipo-news', 'indian-stock-market'],
      companyTags: ['Stale Ventures Ltd'],
      publishedAt: '2026-12-07T10:00:00.000Z',
      fetchedAt: nowIso,
    },
  ];

  const allItems = [...freshItems, ...staleItems];

  try {
    await fs.writeFile(
      pubPath,
      JSON.stringify({ schemaVersion: '1.0', updatedAt: nowIso, maxItems: 200, totalItems: allItems.length, items: allItems }),
      'utf8'
    );
    await fs.writeFile(
      healthPath,
      JSON.stringify({ schemaVersion: '1.0', lastAttemptedAt: nowIso, lastSuccessfulRunAt: nowIso, warnings: [], feeds: [] }),
      'utf8'
    );

    const astroBin = path.join(ROOT_DIR, 'node_modules', 'astro', 'astro.js');
    await runAstroBuild(astroBin, ['build', '--outDir', distPopulated], {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: '1',
      MARKETLENS_PUBLISHED_NEWS_PATH: pubPath,
      MARKETLENS_FEED_HEALTH_PATH: healthPath,
      MARKETLENS_FRESHNESS_NOW: nowIso,
      SITE_URL: 'https://marketlens-test.pages.dev',
    });

    const staleSlugs = staleItems.map((s) => s.slug);
    const checkRoutesNoStale = [
      'index.html',
      'latest/index.html',
      'latest/2/index.html',
      'category/indian-stock-market/index.html',
      'category/global-stock-market/index.html',
      'category/business-news/index.html',
      'category/ipo-news/index.html',
      'category/economy/index.html',
      'stocks/index.html',
      'search-index.json',
      'rss.xml',
      `articles/${freshItems[0].slug}/index.html`,
    ];

    for (const rel of checkRoutesNoStale) {
      const content = await fs.readFile(path.join(distPopulated, rel), 'utf8');
      for (const staleSlug of staleSlugs) {
        assert.equal(content.includes(staleSlug), false, `Route ${rel} must NOT contain stale slug ${staleSlug}`);
      }
    }

    // Exact 72h item IS included, while 72h+1s is excluded; pagination splits 20 fresh items (Page 1 = 18, Page 2 = 2)
    const latest1 = await fs.readFile(path.join(distPopulated, 'latest', 'index.html'), 'utf8');
    const latest2 = await fs.readFile(path.join(distPopulated, 'latest', '2', 'index.html'), 'utf8');
    assert.ok(latest1.includes('Page 1 of 2'));
    assert.ok(latest2.includes('Page 2 of 2'));
    assert.ok(latest2.includes('2026-12-fresh-story-20'), 'Exact 72h article must appear on page 2 after filtering');

    // Empty IPO category shows honest 72h empty notice + Learn guides, and NEVER stale IPO news
    const ipoHtml = await fs.readFile(path.join(distPopulated, 'category', 'ipo-news', 'index.html'), 'utf8');
    assert.ok(ipoHtml.includes('No qualifying news in the last 72 hours:'));
    assert.ok(ipoHtml.includes('/learn/'));

    // Search index excludes stale articles while preserving fresh news and Learn guides
    const searchIdx = JSON.parse(await fs.readFile(path.join(distPopulated, 'search-index.json'), 'utf8'));
    const searchNewsUrls = searchIdx.filter((d) => d.type === 'article').map((d) => d.url);
    const searchLearnUrls = searchIdx.filter((d) => d.type === 'learn').map((d) => d.url);
    assert.equal(searchNewsUrls.length, 20, 'Search index must contain exact 20 qualifying <=72h articles');
    assert.ok(searchLearnUrls.length >= 10, 'Search index must retain evergreen Learn guides');

    // Stocks/Companies route includes fresh company story and excludes stale company story
    const stocksHtml = await fs.readFile(path.join(distPopulated, 'stocks', 'index.html'), 'utf8');
    assert.ok(stocksHtml.includes('2026-12-fresh-story-3'));
    assert.equal(stocksHtml.includes('2026-12-07-stale-ipo-filing'), false);

    // Archived article permalink renders cleanly with Archived Report notice & original IST timestamp
    const archivedHtml = await fs.readFile(path.join(distPopulated, 'articles', staleItems[1].slug, 'index.html'), 'utf8');
    assert.ok(archivedHtml.includes('Archived Report:'));
    assert.ok(archivedHtml.includes('more than 72 hours ago'));

    // Build B: Future clock where ALL articles are >72h old (0 fresh articles anywhere)
    await runAstroBuild(astroBin, ['build', '--outDir', distEmpty], {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: '1',
      MARKETLENS_PUBLISHED_NEWS_PATH: pubPath,
      MARKETLENS_FEED_HEALTH_PATH: healthPath,
      MARKETLENS_FRESHNESS_NOW: '2026-12-20T12:00:00.000Z',
      SITE_URL: 'https://marketlens-test.pages.dev',
    });

    const emptyHome = await fs.readFile(path.join(distEmpty, 'index.html'), 'utf8');
    const emptyLatest = await fs.readFile(path.join(distEmpty, 'latest', 'index.html'), 'utf8');
    const emptySearch = JSON.parse(await fs.readFile(path.join(distEmpty, 'search-index.json'), 'utf8'));
    assert.ok(emptyHome.includes('No qualifying news published within the last 72 hours'));
    assert.ok(emptyLatest.includes('No qualifying news published within the last 72 hours'));
    assert.equal(emptyHome.includes('2026-12-fresh-story-1'), false);
    assert.equal(emptyLatest.includes('2026-12-fresh-story-1'), false);
    assert.equal(emptySearch.filter((d) => d.type === 'article').length, 0);
    assert.ok(emptySearch.filter((d) => d.type === 'learn').length >= 10);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
