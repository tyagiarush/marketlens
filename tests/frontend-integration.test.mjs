import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

test('Empty published-news.json dataset renders clean empty states and keeps sample content separated', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-empty-e2e-'));
  const emptyJsonPath = path.join(tmpDir, 'published-news.json');
  const tmpDistDir = path.join(tmpDir, 'dist');

  try {
    await fs.writeFile(
      emptyJsonPath,
      JSON.stringify({ schemaVersion: '1.0', updatedAt: null, maxItems: 200, totalItems: 0, items: [] }),
      'utf8'
    );

    const astroBin = path.join(ROOT_DIR, 'node_modules', 'astro', 'astro.js');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await execFileAsync(process.execPath, [astroBin, 'build', '--outDir', tmpDistDir], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            ASTRO_TELEMETRY_DISABLED: '1',
            MARKETLENS_PUBLISHED_NEWS_PATH: emptyJsonPath,
            SITE_URL: 'https://marketlens.in',
          },
        });
        break;
      } catch (err) {
        if (attempt < 3 && String(err.stderr || err.message || '').includes('EPERM')) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        throw err;
      }
    }

    const indexHtml = await fs.readFile(path.join(tmpDistDir, 'index.html'), 'utf8');
    const latestHtml = await fs.readFile(path.join(tmpDistDir, 'latest', 'index.html'), 'utf8');
    const rssXml = await fs.readFile(path.join(tmpDistDir, 'rss.xml'), 'utf8');
    const robotsTxt = await fs.readFile(path.join(tmpDistDir, 'robots.txt'), 'utf8');

    assert.ok(
      indexHtml.includes('No qualifying news published within the last 72 hours. Please check back later.'),
      'Homepage must show clean empty state when published-news.json is empty'
    );
    assert.ok(
      !indexHtml.includes('[Sample Template]'),
      'Homepage must never present sample template articles as real news'
    );
    assert.ok(
      !latestHtml.includes('[Sample Template]'),
      '/latest must never present sample template articles as real news'
    );
    assert.ok(
      !rssXml.includes('[Sample Template]'),
      '/rss.xml must never include sample articles as real news'
    );
    assert.ok(robotsTxt.includes('Sitemap: https://marketlens.in/sitemap-index.xml'));

    const sampleHtml = await fs.readFile(
      path.join(tmpDistDir, 'articles', 'sample-indian-market-fii-dii', 'index.html'),
      'utf8'
    );
    assert.ok(sampleHtml.includes('<meta name="robots" content="noindex,follow"'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Populated published-news.json end-to-end Astro build verifies homepage, pagination, articles, categories, search, RSS, SEO, and XSS safety', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-phase3-e2e-'));
  const fixtureJsonPath = path.join(tmpDir, 'published-news.json');
  const tmpDistDir = path.join(tmpDir, 'dist');

  try {
    // Generate 22 stories (>18 so /latest/2 pagination is generated) including:
    // - Untrusted HTML/XSS attempt in title/summary
    // - Missing summary story
    // - Unsafe javascript: URL (must be rejected)
    // - Explicitly rejected status item (must be rejected)
    // - RBI & SEBI tagged stories
    const items = [];
    for (let i = 1; i <= 20; i += 1) {
      const hour = String(20 - (i % 18)).padStart(2, '0');
      const day = i <= 10 ? '06' : '05';
      const isRbi = i === 1;
      const isSebi = i === 2;
      const isIpo = i === 3;
      const isNoExcerpt = i === 4;
      const isFedEnriched = i === 5;
      const secBlock1 =
        'Scheduled commercial banks and small finance institutions must align domestic bond issuance procedures with updated capital tier limits and supervisory reporting schedules across quarterly regulatory cycles while ensuring full documentation of reserve obligations, custody collateral, and board oversight parameters across internal treasury governance teams.';
      const secBlock2 =
        'Supervisory examiners will review institutional compliance reports, capital adequacy ratios, asset-liability stress tests, and liquidity buffer disclosures across domestic lending portfolios throughout the fiscal cycle to preserve clear operational accountability across regulated financial institutions and depositories.';
      const secBlock3 =
        'Market participants, commercial borrowers, and institutional bond investors gain greater clarity over maturity schedules, unsecured creditor ranking, and prudential risk boundaries ahead of final supervisory implementation deadlines.';

      items.push({
        id: `id-${i}`,
        slug: `2026-12-${day}-automated-story-${i}`,
        title: isRbi
          ? 'RBI releases monetary policy review <script>alert(1)</script> on banking liquidity'
          : isSebi
            ? 'SEBI approves revised corporate governance disclosure rules'
            : isIpo
              ? 'Sunrise Logistics files DRHP for upcoming mainboard IPO'
              : isFedEnriched
                ? 'Federal Reserve finalizes cross-border capital rule for commercial banking groups'
                : `Indian corporate expansion update number ${i} in manufacturing sector`,
        summary: isNoExcerpt
          ? ''
          : isRbi
            ? 'Official press release excerpt <img src=x onerror=alert(1)> summarizing liquidity stance.'
            : isFedEnriched
              ? 'Concise summary of the Federal Reserve final capital governance rule.'
              : `Factual short excerpt for automated corporate story ${i}.`,
        ...(isFedEnriched
          ? {
              editorialStatus: 'enriched',
              wordCount: 365,
              readingTimeMinutes: 2,
              articleSections: [
                {
                  heading: null,
                  paragraphs: [
                    `Federal Reserve released a formal regulatory update addressing cross-border capital requirements across internationally active financial groups. ENRICHED_UNIQUE_MARKER_BODY. ${secBlock1}`,
                  ],
                },
                {
                  heading: 'What Happened?',
                  paragraphs: [
                    `${secBlock2} ${secBlock3}`,
                    `Under revised supervisory standards approved by federal banking regulators, holding companies managing global treasury operations must maintain segregated sovereign collateral buffers across domestic and overseas clearing affiliates.`,
                  ],
                },
                {
                  heading: 'Key Details and Provisions',
                  paragraphs: [
                    `Regulated holding companies must file standardized capital adequacy reconciliation schedules, intraday wholesale liquidity metrics, and cross-jurisdictional collateral transfer disclosures across quarterly supervisory submission cycles conducted by reserve examiners. ${secBlock1}`,
                    `Authorized clearing subsidiaries and foreign depository affiliates remain governed by bilateral capital buffer proportionality standards audited independently during annual supervisory examinations and statutory compliance reviews. ${secBlock2}`,
                    `Participating institutions are additionally directed to submit semi-annual stress-testing documentation measuring foreign funding concentration risks, committed interbank liquidity facilities, and contingent capital preservation triggers across regional settlement entities.`,
                  ],
                },
              ],
              keyTakeaways: [
                'Federal Reserve finalized cross-border capital tier and supervisory reporting rules for scheduled commercial banking groups.',
                'Regulated institutions must document custody collateral, reserve obligations, and liquidity buffer stress tests across quarterly cycles.',
                'Supervisory examiners will review institutional compliance reports ahead of final regulatory implementation deadlines.',
              ],
              supportingSources: [
                {
                  title: 'Federal Reserve Final Rule Press Release',
                  sourceName: 'US Federal Reserve',
                  url: 'https://www.federalreserve.gov/newsevents/pressreleases/bcreg20261206a.htm',
                  publishedAt: '2026-12-06T12:00:00.000Z',
                  role: 'primary',
                },
              ],
            }
          : {}),
        ...(isRbi
          ? {
              detailedSummary: [
                'Official press release excerpt <img src=x onerror=alert(1)> summarizing liquidity stance for scheduled commercial banks.',
                'Detailed second paragraph on RBI systemic liquidity calibration and regulatory reserve norms <script>alert(1)</script>.',
              ],
              summaryQuality: 'detailed',
            }
          : {}),
        category: isRbi
          ? 'banking-and-finance'
          : isSebi
            ? 'indian-stock-market'
            : isIpo
              ? 'ipo-news'
              : 'business-news',
        tags: isRbi ? ['RBI', 'Banking'] : isSebi ? ['SEBI'] : isIpo ? ['IPO'] : ['Manufacturing'],
        sourceId: isRbi ? 'rbi-press' : 'sebi-updates',
        sourceName: isRbi ? 'Reserve Bank of India' : 'SEBI Official Feed',
        sourceUrl: `https://official.example.in/release-${i}`,
        region: 'India',
        officialSource: isRbi || isSebi,
        publishedAt: `2026-12-${day}T${hour}:00:00.000Z`,
        fetchedAt: '2026-12-06T21:00:00.000Z',
        publishedAutomatically: true,
      });
    }

    // Rejected & unsafe entries that must never render
    items.push({
      id: 'rejected-1',
      slug: 'rejected-story',
      title: 'Rejected story must never appear',
      summary: 'Should be skipped',
      category: 'business-news',
      sourceName: 'Test',
      sourceUrl: 'https://official.example.in/rejected',
      publishedAt: '2026-12-06T12:00:00.000Z',
      publishedAutomatically: true,
      status: 'rejected',
    });
    items.push({
      id: 'unsafe-url-1',
      slug: 'unsafe-url-story',
      title: 'Unsafe javascript URL story must be skipped',
      summary: 'Should be skipped',
      category: 'business-news',
      sourceName: 'Test',
      sourceUrl: 'javascript:alert(1)',
      publishedAt: '2026-12-06T12:00:00.000Z',
      publishedAutomatically: true,
    });

    await fs.writeFile(
      fixtureJsonPath,
      JSON.stringify({ schemaVersion: '1.0', updatedAt: '2026-12-06T21:00:00.000Z', maxItems: 200, totalItems: 22, items }),
      'utf8'
    );

    const astroBin = path.join(ROOT_DIR, 'node_modules', 'astro', 'astro.js');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await execFileAsync(process.execPath, [astroBin, 'build', '--outDir', tmpDistDir], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            ASTRO_TELEMETRY_DISABLED: '1',
            MARKETLENS_PUBLISHED_NEWS_PATH: fixtureJsonPath,
            MARKETLENS_FRESHNESS_NOW: '2026-12-06T22:00:00.000Z',
            SITE_URL: 'https://marketlens-test.pages.dev',
          },
        });
        break;
      } catch (err) {
        if (attempt < 3 && String(err.stderr || err.message || '').includes('EPERM')) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        throw err;
      }
    }

    // 1. Homepage renders real published stories & Market Pulse & Hero Visual & Category/Learn imagery & concise cards only
    const homeHtml = await fs.readFile(path.join(tmpDistDir, 'index.html'), 'utf8');
    assert.ok(homeHtml.includes('RBI releases monetary policy review'));
    assert.ok(homeHtml.includes('Market Pulse'));
    assert.ok(homeHtml.includes('/images/hero-editorial.svg'));
    assert.ok(homeHtml.includes('/images/photos/rbi-mumbai.webp'));
    assert.ok(homeHtml.includes('class="category-box-media"'));
    assert.ok(homeHtml.includes('/images/category-learn.svg'));
    assert.ok(homeHtml.includes('loading="lazy"'));
    assert.ok(homeHtml.includes('In-Depth Report'));
    assert.ok(homeHtml.includes('News Brief'));
    assert.ok(homeHtml.includes('Latest verified report:'));
    const story1Idx = homeHtml.indexOf('2026-12-06-automated-story-1');
    const story6Idx = homeHtml.indexOf('2026-12-06-automated-story-6');
    assert.ok(story1Idx > -1 && story6Idx > story1Idx, 'Homepage must order newer timestamps before earlier ones');
    assert.ok(!homeHtml.includes('ENRICHED_UNIQUE_MARKER_BODY'));
    assert.ok(!homeHtml.includes('Detailed second paragraph on RBI systemic liquidity calibration'));
    assert.ok(!homeHtml.includes('[Sample Template]'));
    assert.ok(!homeHtml.includes('Rejected story must never appear'));
    assert.ok(!homeHtml.includes('Unsafe javascript URL story'));
    assert.ok(!homeHtml.includes('<script>alert(1)</script>'));
    assert.ok(!homeHtml.includes('onerror=alert(1)'));

    // 2. Pagination and chronological ordering on /latest and /latest/2
    const latest1Html = await fs.readFile(path.join(tmpDistDir, 'latest', 'index.html'), 'utf8');
    const latest2Html = await fs.readFile(path.join(tmpDistDir, 'latest', '2', 'index.html'), 'utf8');
    const latestStory1Idx = latest1Html.indexOf('2026-12-06-automated-story-1');
    const latestStory11Idx = latest1Html.indexOf('2026-12-05-automated-story-11');
    assert.ok(latestStory1Idx > -1 && latestStory11Idx > latestStory1Idx, '/latest must order newest dates before older dates');
    assert.ok(latest1Html.includes('/latest/2'), 'Page 1 must link to /latest/2');
    assert.ok(latest2Html.includes('Page 2 of 2'), 'Page 2 must display pagination indicator');

    // 3. Individual article page (Detailed Summary section, layout order, XSS sanitization, attribution, canonical, NewsArticle JSON-LD)
    const rbiArticleHtml = await fs.readFile(
      path.join(tmpDistDir, 'articles', '2026-12-06-automated-story-1', 'index.html'),
      'utf8'
    );
    assert.ok(rbiArticleHtml.includes('Detailed Summary'));
    assert.ok(rbiArticleHtml.includes('Detailed second paragraph on RBI systemic liquidity calibration'));
    const summaryIdx = rbiArticleHtml.indexOf('id="detailed-summary-heading"');
    const attributionIdx = rbiArticleHtml.indexOf('Source Attribution &amp; Excerpt Notice:');
    const readFullIdx = rbiArticleHtml.indexOf('Read Full Story at Reserve Bank of India');
    assert.ok(summaryIdx > -1 && attributionIdx > summaryIdx && readFullIdx > attributionIdx, 'Article layout must follow Detailed Summary -> Source Attribution -> Read Full Story');
    assert.ok(rbiArticleHtml.includes('Read Original Story on Reserve Bank of India'));
    assert.ok(rbiArticleHtml.includes('https://official.example.in/release-1'));
    assert.ok(rbiArticleHtml.includes('<link rel="canonical" href="https://marketlens-test.pages.dev/articles/2026-12-06-automated-story-1"'));
    assert.ok(rbiArticleHtml.includes('"@type":"NewsArticle"'));
    assert.ok(rbiArticleHtml.includes('"isBasedOn"'));
    assert.ok(rbiArticleHtml.includes('/images/photos/rbi-mumbai.webp'));
    assert.ok(rbiArticleHtml.includes('<meta property="og:image" content="https://marketlens-test.pages.dev/images/photos/rbi-mumbai.webp"'));
    assert.ok(rbiArticleHtml.includes('data-fallback="/images/topic-rbi.svg"'));
    assert.ok(rbiArticleHtml.includes('Photo credit: Anurag Vijay 03 (Wikimedia Commons) (CC BY-SA 4.0)'));
    assert.ok(!rbiArticleHtml.includes('<script>alert(1)</script>'));
    assert.ok(!rbiArticleHtml.includes('<img src=x onerror=alert(1)>'));

    // 3b. Enriched 300+ word article page renders multi-section editorial structure, Summary: Key Takeaways, and supporting sources
    const fedEnrichedHtml = await fs.readFile(
      path.join(tmpDistDir, 'articles', '2026-12-06-automated-story-5', 'index.html'),
      'utf8'
    );
    assert.ok(fedEnrichedHtml.includes('In-Depth Editorial'));
    assert.ok(/\b3\d{2}\s+words\b/.test(fedEnrichedHtml), 'Expected >=300 words rendered in byline');
    assert.ok(fedEnrichedHtml.includes('<h2>What Happened?</h2>'));
    assert.ok(fedEnrichedHtml.includes('<h2>Key Details and Provisions</h2>'));
    assert.ok(fedEnrichedHtml.includes('ENRICHED_UNIQUE_MARKER_BODY'));
    const takeawaysIdx = fedEnrichedHtml.indexOf('id="key-takeaways-heading"');
    const sourcesIdx = fedEnrichedHtml.indexOf('id="supporting-sources-heading"');
    assert.ok(takeawaysIdx > -1 && sourcesIdx > takeawaysIdx, 'Summary: Key Takeaways must render before Primary & Supporting Public Sources');
    assert.ok(fedEnrichedHtml.includes('Summary: Key Takeaways'));
    assert.ok(fedEnrichedHtml.includes('Federal Reserve finalized cross-border capital tier'));
    assert.ok(fedEnrichedHtml.includes('Primary &amp; Supporting Public Sources'));
    assert.ok(fedEnrichedHtml.includes('https://www.federalreserve.gov/newsevents/pressreleases/bcreg20261206a.htm'));

    // 4. Article without excerpt renders gracefully
    const noExcerptHtml = await fs.readFile(
      path.join(tmpDistDir, 'articles', '2026-12-06-automated-story-4', 'index.html'),
      'utf8'
    );
    assert.ok(noExcerptHtml.includes('No permitted feed summary was provided by the publisher for this item.'));

    // 5. Rejected / unsafe articles were NOT generated
    await assert.rejects(fs.access(path.join(tmpDistDir, 'articles', 'rejected-story', 'index.html')));
    await assert.rejects(fs.access(path.join(tmpDistDir, 'articles', 'unsafe-url-story', 'index.html')));

    // 6. Category & topic routes (including RBI, SEBI, IPO, Business) render category hero visuals
    const rbiCatHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'rbi', 'index.html'), 'utf8');
    const ipoCatHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'ipo', 'index.html'), 'utf8');
    assert.ok(rbiCatHtml.includes('class="category-hero-media"'));
    assert.ok(rbiCatHtml.includes('RBI releases monetary policy review'));
    assert.ok(ipoCatHtml.includes('Sunrise Logistics files DRHP'));

    // 7. Companies (/stocks) page shows corporate news without stock prices
    const companiesHtml = await fs.readFile(path.join(tmpDistDir, 'stocks', 'index.html'), 'utf8');
    assert.ok(companiesHtml.includes('Indian corporate expansion update'));
    assert.ok(!companiesHtml.includes('Market Overview'));

    // 8. Search index contains automated stories + learn guides (no samples, no rejected)
    const searchIndex = JSON.parse(await fs.readFile(path.join(tmpDistDir, 'search-index.json'), 'utf8'));
    assert.equal(searchIndex.filter((i) => i.type === 'article').length, 20);
    assert.ok(searchIndex.some((i) => i.type === 'learn'));
    assert.ok(searchIndex.every((i) => i.url.startsWith('/')));

    // 9. RSS XML includes automated stories with source attribution, uses configured domain, and excludes samples
    const rssXml = await fs.readFile(path.join(tmpDistDir, 'rss.xml'), 'utf8');
    assert.ok(rssXml.includes('https://marketlens-test.pages.dev/articles/2026-12-06-automated-story-1/'));
    assert.ok(rssXml.includes('[Reserve Bank of India]'));
    assert.ok(!rssXml.includes('[Sample Template]'));

    // 10. Dynamic robots.txt uses SITE_URL
    const robotsTxt = await fs.readFile(path.join(tmpDistDir, 'robots.txt'), 'utf8');
    assert.ok(robotsTxt.includes('Sitemap: https://marketlens-test.pages.dev/sitemap-index.xml'));

    // 11. Parsed JSON-LD on article page verifies NewsArticle, BreadcrumbList, and isBasedOn attribution
    const jsonLdMatches = [...rbiArticleHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    const schemas = jsonLdMatches.map((m) => JSON.parse(m[1]));
    const newsSchema = schemas.find((s) => s['@type'] === 'NewsArticle');
    const breadcrumbSchema = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    assert.ok(newsSchema, 'Article HTML must embed NewsArticle JSON-LD');
    assert.ok(breadcrumbSchema, 'Article HTML must embed BreadcrumbList JSON-LD');
    assert.equal(
      newsSchema.mainEntityOfPage['@id'],
      'https://marketlens-test.pages.dev/articles/2026-12-06-automated-story-1'
    );
    assert.equal(newsSchema.isBasedOn.url, 'https://official.example.in/release-1');
    assert.equal(newsSchema.isBasedOn.publisher.name, 'Reserve Bank of India');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('three-level category fallback builds recent, older (original dates), and educational explainer states without duplicates', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-phase9-e2e-'));
  const pubJsonPath = path.join(tmpDir, 'published-news.json');
  const healthJsonPath = path.join(tmpDir, 'feed-health.json');
  const tmpDistDir = path.join(tmpDir, 'dist');

  const bodyFiller = Array.from({ length: 12 }, (_, idx) =>
    `Paragraph ${idx + 1}: Official regulatory supervision and institutional liquidity compliance disclosures under MarketLens review docket ${idx + 10} specify quarterly balance sheet custody standards, transparent governance metrics, and statutory reserve reporting schedules.`
  );

  const items = [
    {
      id: 'multi-global-1',
      slug: '2026-12-08-fed-global-economy-rule',
      title: 'Federal Reserve announces international bank liquidity supervision and inflation guidance',
      summary: 'Recent Federal Reserve monetary policy and supervision release.',
      category: 'global-stock-market',
      categories: ['global-stock-market', 'economy', 'banking-and-finance'],
      sourceId: 'fed-press',
      sourceName: 'US Federal Reserve',
      sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/bcreg20261208a.htm',
      region: 'Global',
      officialSource: true,
      publishedAt: '2026-12-08T10:00:00.000Z',
      publishedAutomatically: true,
      editorialStatus: 'enriched',
      wordCount: 340,
      articleSections: [{ heading: 'What Happened?', paragraphs: bodyFiller }],
      keyTakeaways: [
        'Federal Reserve updated international liquidity supervision and inflation guidance for global banking groups.',
        'Quarterly balance sheet custody and statutory reserve reporting schedules take effect next compliance cycle.',
        'Cross-border financial intermediaries must reconcile sovereign reserve collateral documentation systematically.',
      ],
      imageId: 'img-fed-eccles',
      imageType: 'photograph',
      image: '/images/photos/fed-eccles.webp',
      imageFallback: '/images/photos/banking-institution.webp',
      imageAlt: 'Marriner S. Eccles Federal Reserve Board Building in Washington, D.C.',
      imageCredit: 'AgnosticPreachersKid (Wikimedia Commons)',
      imageLicense: 'CC BY-SA 3.0',
    },
    {
      id: 'old-biz-2',
      slug: '2026-11-20-older-corporate-merger-review',
      title: 'Competition authority clears industrial manufacturing merger and governance restructuring',
      summary: 'Older November 20 corporate merger filing.',
      category: 'business-news',
      categories: ['business-news', 'indian-stock-market'],
      sourceId: 'sebi-updates',
      sourceName: 'SEBI',
      sourceUrl: 'https://www.sebi.gov.in/media-and-notifications/older-merger-test.html',
      region: 'India',
      officialSource: true,
      publishedAt: '2026-11-20T09:00:00.000Z',
      publishedAutomatically: true,
      editorialStatus: 'enriched',
      wordCount: 340,
      articleSections: [{ heading: 'What Happened?', paragraphs: bodyFiller }],
      keyTakeaways: [
        'Competition authority cleared the industrial manufacturing merger and governance restructuring filing.',
        'Post-merger statutory board disclosures cover quarterly balance sheet custody and compliance metrics.',
        'Shareholder and intermediary audit schedules follow published official regulatory reporting dates.',
      ],
      imageId: 'img-business-bkc',
      imageType: 'photograph',
      image: '/images/photos/business-bkc.webp',
      imageFallback: '/images/photos/banking-institution.webp',
      imageAlt: 'Corporate financial district office towers in Bandra Kurla Complex, Mumbai',
      imageCredit: 'Wikimedia Commons',
      imageLicense: 'CC BY-SA 4.0',
    },
  ];

  try {
    await fs.writeFile(
      pubJsonPath,
      JSON.stringify({ schemaVersion: '1.0', updatedAt: '2026-12-08T12:00:00.000Z', maxItems: 200, totalItems: 2, items }),
      'utf8'
    );
    await fs.writeFile(
      healthJsonPath,
      JSON.stringify({ schemaVersion: '1.0', lastAttemptedAt: '2026-12-08T12:00:00.000Z', lastSuccessfulRunAt: '2026-12-08T12:00:00.000Z', warnings: [], feeds: [] }),
      'utf8'
    );

    const astroBin = path.join(ROOT_DIR, 'node_modules', 'astro', 'astro.js');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await execFileAsync(process.execPath, [astroBin, 'build', '--outDir', tmpDistDir], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            ASTRO_TELEMETRY_DISABLED: '1',
            MARKETLENS_PUBLISHED_NEWS_PATH: pubJsonPath,
            MARKETLENS_FEED_HEALTH_PATH: healthJsonPath,
            MARKETLENS_FRESHNESS_NOW: '2026-12-08T12:00:00.000Z',
            SITE_URL: 'https://marketlens-test.pages.dev',
          },
        });
        break;
      } catch (err) {
        if (attempt < 3 && String(err.stderr || err.message || '').includes('EPERM')) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        throw err;
      }
    }

    // Multi-category canonical article appears in BOTH /category/global-markets AND /category/economy with 1 canonical slug/route
    const globalMarketsHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'global-markets', 'index.html'), 'utf8');
    const economyHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'economy', 'index.html'), 'utf8');
    assert.ok(globalMarketsHtml.includes('2026-12-08-fed-global-economy-rule'));
    assert.ok(economyHtml.includes('2026-12-08-fed-global-economy-rule'));
    const cardMatches = globalMarketsHtml.match(/<article class="card">[\s\S]*?<a href="\/articles\/2026-12-08-fed-global-economy-rule"/g) || [];
    assert.equal(cardMatches.length, 1, 'Multi-category page must never duplicate the same article card');

    // Older >72h corporate article is strictly excluded from /category/business-news (honest empty state + Learn guides)
    // while its archive permalink remains intact with preserved original date (20 Nov 2026) and Archived Report badge
    const bizHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'business-news', 'index.html'), 'utf8');
    assert.equal(bizHtml.includes('2026-11-20-older-corporate-merger-review'), false, 'Stale >72h article must never appear on category listing');
    assert.ok(bizHtml.includes('No qualifying news in the last 72 hours:'));
    const archivedHtml = await fs.readFile(path.join(tmpDistDir, 'articles', '2026-11-20-older-corporate-merger-review', 'index.html'), 'utf8');
    assert.ok(archivedHtml.includes('Archived Report:'));
    assert.ok(archivedHtml.includes('20 Nov 2026'));

    // Empty IPO news triggers educational explainer fallback (clearly labelled Explainer, NEVER Breaking)
    const ipoHtml = await fs.readFile(path.join(tmpDistDir, 'category', 'ipo-news', 'index.html'), 'utf8');
    assert.ok(ipoHtml.includes('Educational Guide'));
    assert.ok(ipoHtml.includes('Explainer'));
    assert.ok(ipoHtml.includes('/learn/'));
    assert.equal(ipoHtml.includes('badge-breaking'), false, 'Educational fallback guides must never appear as Breaking news');

    // Latest News includes only <=72h eligible articles, strictly excluding >72h stale stories
    const latestHtml = await fs.readFile(path.join(tmpDistDir, 'latest', 'index.html'), 'utf8');
    assert.ok(latestHtml.includes('2026-12-08-fed-global-economy-rule'));
    assert.equal(latestHtml.includes('2026-11-20-older-corporate-merger-review'), false, '/latest must exclude articles older than 72 hours');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
