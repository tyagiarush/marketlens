import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PUBLIC_ROOT,
  createSeedLibraryFromMediaRegistry,
  cleanupOrphanedGeneratedImages,
  verifyImageAssetOnDisk,
  isGenericFallbackImagePath,
  isDarkBlueGenericSvgMarkup,
  EDITORIAL_MEDIA_PATH,
} from '../scripts/media/library.mjs';
import { assignBatchImages, extractArticleTopicSignals, isCompatibleImageForArticle } from '../scripts/media/select-image.mjs';
import { generateArticleSvg } from '../scripts/media/generate-svg.mjs';
import { inspectImageBuffer, validateRemoteImageUrl, downloadVerifiedImage } from '../scripts/media/fetch-remote.mjs';
import { validateMediaRegistry, validateJsonFiles } from '../scripts/validate-content/validate.mjs';
import { runFeedIngestion } from '../scripts/fetch-news/fetch-feeds.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('assignBatchImages enforces strict within-batch uniqueness and reuses older batch images in subsequent batches', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-imglib-'));
  const lib = await createSeedLibraryFromMediaRegistry(EDITORIAL_MEDIA_PATH);

  // Batch A: 8 banking stories (exceeds static banking seeds, so selector reuses existing banking assets first then generates unique topic SVGs)
  const batchA = Array.from({ length: 8 }, (_, idx) => ({
    id: `batchA-${idx + 1}`,
    slug: `2026-12-06-banking-story-${idx + 1}`,
    title: `Commercial Bank liquidity and credit policy update ${idx + 1}`,
    summary: 'Reserve Bank of India supervisory liquidity update for scheduled commercial banks.',
    category: 'banking-and-finance',
    tags: ['RBI', 'Banking'],
  }));

  const resA = await assignBatchImages({
    articles: batchA,
    library: lib,
    batchId: '2026-12-06T19:59',
    existingPublishedItems: [],
    allowGeneration: true,
    outputRootDir: tmpDir,
    now: new Date('2026-12-06T19:59:00.000Z'),
  });

  const imagesA = resA.articles.map((a) => a.image);
  const uniqueA = new Set(imagesA);
  assert.equal(uniqueA.size, batchA.length, 'Every article in Batch A must have a unique image');
  assert.ok(resA.stats.reusedFromLibrary > 0, 'Must prefer existing relevant images first');
  assert.ok(resA.stats.generatedNewSvgs > 0, 'Must generate new topic SVGs when batch exceeds available relevant matches');
  assert.ok(resA.stats.reusedFromLibrary + resA.stats.generatedNewSvgs === batchA.length);

  for (const art of resA.articles) {
    assert.ok(art.image.startsWith('/images/'));
    assert.ok(art.imageAlt && art.imageCredit && art.imageLicense);
  }

  // Batch B (later run): 4 banking stories -> MUST reuse existing relevant library images WITHOUT generating any new SVGs!
  const batchB = Array.from({ length: 4 }, (_, idx) => ({
    id: `batchB-${idx + 1}`,
    slug: `2026-12-07-banking-story-${idx + 1}`,
    title: `RBI issues revised NBFC lending guidance notice ${idx + 1}`,
    summary: 'New banking supervision guidelines for cooperative banks and NBFCs.',
    category: 'banking-and-finance',
    tags: ['RBI', 'Banking'],
  }));

  const resB = await assignBatchImages({
    articles: batchB,
    library: lib,
    batchId: '2026-12-07T08:00',
    existingPublishedItems: resA.articles,
    allowGeneration: true,
    outputRootDir: tmpDir,
    now: new Date('2026-12-07T08:00:00.000Z'),
  });

  const imagesB = resB.articles.map((a) => a.image);
  assert.equal(new Set(imagesB).size, batchB.length, 'Every article in Batch B must have a unique image within Batch B');
  assert.equal(resB.stats.generatedNewSvgs, 0, 'Must NOT generate unnecessary SVGs when library already holds relevant images');
  assert.equal(resB.stats.reusedFromLibrary, batchB.length, 'Must reuse existing relevant images across batches');
  assert.ok(imagesB.some((img) => imagesA.includes(img)), 'Older Batch A images may be reused in later Batch B');

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('failed image generation does not halt article assignment or valid publishing', async () => {
  const lib = await createSeedLibraryFromMediaRegistry(EDITORIAL_MEDIA_PATH);
  // Pre-consume all initial banking/regulation/business images cleanly by supplying > 25 items while generator throws
  const largeBatch = Array.from({ length: 30 }, (_, idx) => ({
    id: `failgen-${idx + 1}`,
    slug: `2026-12-07-corp-${idx + 1}`,
    title: `Corporate regulatory filing bulletin ${idx + 1}`,
    summary: 'SEBI and corporate compliance bulletin.',
    category: 'indian-stock-market',
    tags: ['SEBI'],
  }));

  const res = await assignBatchImages({
    articles: largeBatch,
    library: lib,
    batchId: '2026-12-07T10:00',
    allowGeneration: true,
    svgGeneratorFn: async () => {
      throw new Error('Disk full simulation');
    },
  });

  assert.equal(res.articles.length, 30);
  assert.equal(res.stats.generatedNewSvgs, 0);
  assert.equal(res.stats.genericFallbacks, 0, 'Phase 11 blocks generic dark-blue fallbacks completely');
  assert.ok(res.stats.heldForMissingImage > 0, 'Exhausted batch when generator fails marks remaining articles imageUnavailable cleanly');
  const assignedNonEmpty = res.articles.filter((a) => !a.imageUnavailable && Boolean(a.image));
  const heldArticles = res.articles.filter((a) => a.imageUnavailable === true);
  assert.ok(assignedNonEmpty.length > 0 && heldArticles.length > 0);
  assert.equal(
    new Set(assignedNonEmpty.map((a) => a.image)).size,
    assignedNonEmpty.length,
    'Assigned articles must NEVER silently create duplicate image filenames within a batch'
  );
  assert.equal(
    new Set(assignedNonEmpty.map((a) => a.imageId)).size,
    assignedNonEmpty.length,
    'Assigned articles must NEVER silently create duplicate imageIds within a batch'
  );
  for (const art of assignedNonEmpty) {
    assert.ok(art.image.startsWith('/images/'));
    assert.equal(isGenericFallbackImagePath(art.image), false);
    assert.ok(art.imageAlt && art.imageLicense);
  }
  for (const held of heldArticles) {
    assert.equal(held.imageQualityFailureReason, 'Image quality check failed: no suitable article-specific visual available.');
  }
});

test('image assignments remain stable across repeat runs and cleanup retains referenced images', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-stableimg-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');
  const libraryPath = path.join(tmpDir, 'image-library.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      { id: 'rbi-press', name: 'Reserve Bank of India', url: 'https://rbi.example/rss', defaultCategory: 'banking-and-finance', officialSource: true, enabled: true },
    ]),
    'utf8'
  );

  const richDesc = [
    'The Reserve Bank of India released comprehensive liquidity management guidelines governing scheduled commercial banks and regional rural credit institutions.',
    'Under the revised framework, domestic banks must document net cumulative liquidity outflow horizons across overnight and thirty-day supervisory buckets.',
    'Treasury committees are instructed to hold high-quality unencumbered government securities inside segregated custodial accounts approved by central examiners.',
    'Cooperative banking institutions exceeding specified deposit thresholds will file monthly liquidity coverage statements through electronic supervisory portals.',
    'Supervisory departments highlighted that uniform buffer norms preserve interbank settlement resilience during seasonal credit demand fluctuations.',
    'Lenders must reconcile wholesale funding maturity profiles alongside retail stable deposit classifications quarterly for risk committee review.',
    'Foreign bank branches operating domestically remain subject to local currency liquidity maintenance thresholds specified in the supervisory annex.',
    'Implementation guidelines take effect in sequential quarters allowing treasury systems sufficient lead time for automated reporting calibration.',
    'Priority sector credit allocations continue uninterrupted alongside core statutory liquidity obligations across domestic branch networks.',
    'Audit committees across scheduled lenders must verify collateral valuation models and stress-testing scenarios semi-annually under board supervision.',
    'Clearing corporations and payment settlement intermediaries will adopt standardized electronic liquidity disclosure schemas ahead of regulatory examinations.',
    'Capital buffers held against intraday clearing exposures must remain separated from statutory cash reserve balances maintained with regional reserve offices.',
    'Independent compliance reviewers are tasked with certifying liquidity coverage calculations across consolidated banking subsidiaries and offshore affiliates.',
    'Scheduled lenders maintaining domestic branch networks must deploy automated treasury ledger integrations ahead of mandatory semi-annual reconciliation audits.',
    'Risk management officers must file quarterly stress-testing appendices verifying net stable funding ratios under severe wholesale deposit withdrawal scenarios.',
    'Examiners emphasized that standardized public liquidity reporting reduces counterparty settlement risk across overnight interbank money market facilities.',
    'Regional cooperative banks maintaining clearing accounts with scheduled lenders must align intraday cash reserve buffers with revised regulatory limits.',
    'Treasury governance committees must document contingency funding haircuts and stress survival horizons across consolidated domestic reporting returns.',
    'Electronic supervision returns must validate digital signatures and asset-liability maturity bucket totals prior to scheduled regulatory acceptance.',
    'Senior treasury officers must submit board-attested statutory liquidity coverage reconciliations verifying unencumbered sovereign bond buffers across settlement accounts.',
    'Supervisory departments will issue quarterly operational guidance notes specifying contingency credit line haircuts and intraday settlement reporting formats.',
    'Scheduled lenders must align branch liquidity stress-testing assumptions with conservative wholesale funding runoff projections approved annually by risk committees.',
    'Revised operational guidance consolidates prior circulars covering contingency funding plans, unencumbered sovereign debt pools, and interbank borrowing caps.',
    'Stakeholder feedback received from industry bodies shaped operational disclosure templates enclosed within the final central bank policy notification.',
  ].join(' ');
  const feedXml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>RBI issues liquidity management guidelines for commercial banks</title><link>https://rbi.example/1</link><description>${richDesc}</description><pubDate>2026-12-06T12:00:00Z</pubDate></item>
  </channel></rss>`;

  const run1 = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    libraryPath,
    now: new Date('2026-12-07T06:00:00.000Z'),
    retries: 0,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async () => new Response(feedXml, { status: 200 }),
  });

  const assigned1 = run1.publishedOut.items[0];
  assert.ok(assigned1.imageId && assigned1.image);

  const run2 = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    libraryPath,
    now: new Date('2026-12-07T10:00:00.000Z'),
    retries: 0,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async () => new Response(feedXml, { status: 200 }),
  });

  assert.equal(run2.changed, false, 'Unchanged repeat run must leave assigned images & library untouched');
  assert.equal(run2.publishedOut.items[0].image, assigned1.image);
  assert.equal(run2.publishedOut.items[0].imageId, assigned1.imageId);

  // Orphan cleanup must preserve images still referenced by retained articles
  const mockLib = {
    images: [
      { id: 'gen-active', filename: '/images/articles/banking/active.svg', generationMethod: 'local_svg_generator', createdAt: '2026-12-01T00:00:00Z' },
      ...Array.from({ length: 90 }, (_, i) => ({
        id: `gen-orphan-${i}`,
        filename: `/images/articles/banking/orphan-${i}.svg`,
        generationMethod: 'local_svg_generator',
        createdAt: `2026-12-02T00:${String(i % 60).padStart(2, '0')}:00Z`,
      })),
    ],
  };
  const cleanup = await cleanupOrphanedGeneratedImages({
    library: mockLib,
    publishedItems: [{ id: 'a1', imageId: 'gen-active', image: '/images/articles/banking/active.svg' }],
    deleteFiles: false,
    maxGenerated: 85,
  });
  assert.ok(cleanup.removedCount > 0);
  assert.ok(mockLib.images.some((i) => i.id === 'gen-active'), 'Referenced generated image must never be deleted');

  // Verify topic keyword extraction maps M&A and infrastructure accurately
  assert.equal(extractArticleTopicSignals({ title: 'Major pharmaceutical merger announced', category: 'business-news' }).targetFolder, 'mergers');
  assert.equal(extractArticleTopicSignals({ title: 'Solar power plant expansion in Gujarat', category: 'business-news' }).targetFolder, 'infrastructure');

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('validateMediaRegistry rejects external hotlinks and unapproved image licenses', async () => {
  const errs = await validateMediaRegistry(
    {
      badExt: {
        path: 'https://copyrighted-news.example/photo.jpg',
        fallbackPath: '/images/category-business.svg',
        alt: 'External unverified',
        credit: 'Unknown',
        license: 'Proprietary',
      },
    },
    { checkDiskFiles: false }
  );
  assert.ok(errs.some((e) => e.includes('unapproved or invalid image license')));
  assert.ok(errs.some((e) => e.includes('unapproved external or unsafe image path')));
});

test('resuming a partial publishing batch with the same imageBatchId preserves uniqueness and accurate usage counts', async () => {
  const lib = await createSeedLibraryFromMediaRegistry(EDITORIAL_MEDIA_PATH);
  const partialFirst = [
    {
      id: 'partial-1',
      slug: '2026-12-07-partial-1',
      title: 'Reserve Bank of India updates bank liquidity rule',
      summary: 'RBI regulatory framework update.',
      category: 'banking-and-finance',
      tags: ['RBI', 'Banking'],
    },
  ];

  const batchId = 'batch-resumed-001';
  const step1 = await assignBatchImages({
    articles: partialFirst,
    library: lib,
    batchId,
    existingPublishedItems: [],
    allowGeneration: false,
    now: new Date('2026-12-07T12:00:00.000Z'),
  });
  const firstPickedId = step1.articles[0].imageId;

  // Retry adds a second article to the SAME batchId
  const partialSecond = [
    {
      id: 'partial-2',
      slug: '2026-12-07-partial-2',
      title: 'Reserve Bank of India issues second bank liquidity notice',
      summary: 'RBI regulatory framework update.',
      category: 'banking-and-finance',
      tags: ['RBI', 'Banking'],
    },
  ];
  const step2 = await assignBatchImages({
    articles: partialSecond,
    library: lib,
    batchId,
    existingPublishedItems: step1.articles,
    allowGeneration: false,
    now: new Date('2026-12-07T12:00:30.000Z'),
  });

  assert.notEqual(
    step2.articles[0].image,
    step1.articles[0].image,
    'Resumed batch sharing imageBatchId must never collide with images already assigned in that batch'
  );

  // Re-running assignBatchImages directly on step1 with forceReassign=false must keep exact assignment & usageCount
  const usedBefore = lib.images.find((i) => i.id === firstPickedId).usageCount;
  const rerunSame = await assignBatchImages({
    articles: step1.articles,
    library: lib,
    batchId,
    existingPublishedItems: [],
    allowGeneration: false,
  });
  assert.equal(rerunSame.articles[0].imageId, firstPickedId);
  assert.equal(
    lib.images.find((i) => i.id === firstPickedId).usageCount,
    usedBefore,
    'Re-running existing batch must NOT inflate usageCount'
  );
});

test('word-boundary keyword matching prevents false positive matches on substrings like ai or fed', async () => {
  const retailSignals = extractArticleTopicSignals({
    title: 'Retail airline buffered demand maintains steady margins',
    summary: 'Domestic aviation passenger traffic rises across quarterly schedules.',
    category: 'business-news',
  });
  assert.equal(retailSignals.keywords.includes('ai'), false, 'Substring "ai" inside retail/maintain/airline must not match AI keyword');
  assert.equal(retailSignals.keywords.includes('fed'), false, 'Substring "fed" inside buffered must not match Fed keyword');
});

test('verifyImageAssetOnDisk rejects broken/missing files and assignBatchImages falls back cleanly to valid assets', async () => {
  const tmpPublic = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-imgverify-'));
  const brokenSvgDir = path.join(tmpPublic, 'images', 'articles', 'banking');
  await fs.mkdir(brokenSvgDir, { recursive: true });
  await fs.writeFile(path.join(brokenSvgDir, 'corrupt.svg'), 'not-valid-xml-or-too-short', 'utf8');
  await fs.writeFile(path.join(brokenSvgDir, 'bad.webp'), 'INVALID_HEADER_BYTES_LONG_ENOUGH_1234567890_1234567890_1234567890_1234567890_1234567890_1234567890_1234567890', 'utf8');

  assert.equal((await verifyImageAssetOnDisk('/images/articles/banking/missing.svg', tmpPublic)).ok, false);
  assert.equal((await verifyImageAssetOnDisk('/images/articles/banking/corrupt.svg', tmpPublic)).ok, false);
  assert.equal((await verifyImageAssetOnDisk('/images/articles/banking/bad.webp', tmpPublic)).ok, false);
  assert.equal((await verifyImageAssetOnDisk('/images/photos/rbi-mumbai.webp')).ok, true);
  assert.equal((await verifyImageAssetOnDisk('/images/category-banking.svg')).isDarkBlueGeneric, true);

  // If highest-scoring library entry points to a missing/corrupt file, selector skips it and assigns a readable asset
  const customLib = {
    schemaVersion: '1.0',
    images: [
      {
        id: 'broken-top-candidate',
        filename: '/images/articles/banking/corrupt.svg',
        fallbackFilename: '/images/photos/banking-institution.webp',
        category: 'banking',
        siteCategories: ['banking-and-finance'],
        keywords: ['rbi', 'banking', 'liquidity'],
        description: 'Corrupted candidate that must be skipped',
        attribution: 'Test',
        license: 'Original MarketLens Asset',
        usageCount: 0,
        usedInArticles: [],
      },
      {
        id: 'valid-second-candidate',
        filename: '/images/photos/banking-institution.webp',
        fallbackFilename: '/images/photos/banking-institution.webp',
        category: 'banking',
        siteCategories: ['banking-and-finance'],
        imageType: 'photograph',
        region: 'India',
        keywords: ['banking'],
        description: 'Valid banking institution photograph',
        attribution: 'Wikimedia Commons',
        license: 'CC BY-SA 4.0',
        usageCount: 0,
        usedInArticles: [],
      },
    ],
  };

  const assigned = await assignBatchImages({
    articles: [
      {
        id: 'fb-test-1',
        slug: '2026-12-07-fb-test-1',
        title: 'RBI liquidity framework update for banking sector',
        summary: 'RBI banking supervision announcement.',
        category: 'banking-and-finance',
        tags: ['RBI', 'Banking'],
      },
    ],
    library: customLib,
    batchId: 'batch-corrupt-skip',
    allowGeneration: true,
    publicRoot: tmpPublic,
    outputRootDir: path.join(tmpPublic, 'images', 'articles'),
  });

  assert.notEqual(assigned.articles[0].image, '/images/articles/banking/corrupt.svg', 'Corrupt image must never be assigned');
  assert.ok((await verifyImageAssetOnDisk(assigned.articles[0].image, [tmpPublic, DEFAULT_PUBLIC_ROOT])).ok, 'Assigned image must be verified readable');

  await fs.rm(tmpPublic, { recursive: true, force: true });
});

test('Phase 10 relevance guard blocks cross-region/institution mismatches and prevents stale SVG alt inheritance', async () => {
  const lib = await createSeedLibraryFromMediaRegistry(EDITORIAL_MEDIA_PATH);

  // Add a legacy generated SVG with stale description/keywords to ensure formatImageAssignment ignores stale text
  lib.images.push({
    id: 'img-gen-legacy-stale',
    filename: '/images/category-tech.svg',
    fallbackFilename: '/images/category-tech.svg',
    category: 'infrastructure',
    siteCategories: ['technology-stocks'],
    region: 'Global',
    exclusiveInstitution: null,
    imageType: 'illustration',
    keywords: ['software'],
    description: 'Original MarketLens editorial illustration covering rbi',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    license: 'Original MarketLens Asset',
    usageCount: 0,
    usedInArticles: [],
  });

  const batch = [
    {
      id: 'us-sec-case',
      slug: '2026-12-08-sec-charges-fraud',
      sourceId: 'sec-press',
      sourceName: 'U.S. Securities and Exchange Commission',
      title: 'SEC Charges 26 Individuals in Nationwide Telemarketing Penny Stock Fraud Scheme',
      summary: 'SEC enforcement division filed civil charges in federal court.',
      category: 'global-stock-market',
      tags: ['US Markets', 'SEC', 'Regulation'],
    },
    {
      id: 'ecb-rate-case',
      slug: '2026-12-08-ecb-monetary-policy',
      sourceId: 'ecb-press',
      sourceName: 'European Central Bank',
      title: 'European Central Bank sets eurozone liquidity and monetary policy stance',
      summary: 'Governing Council reviewed Frankfurt euro liquidity conditions and inflation outlook.',
      category: 'global-stock-market',
      tags: ['ECB', 'Eurozone'],
    },
    {
      id: 'sebi-scam-case',
      slug: '2026-12-08-sebi-whatsapp-warning',
      sourceId: 'sebi-updates',
      sourceName: 'SEBI',
      title: 'SEBI Investor Awareness Alert on Fraudulent Social Media Trading Tips',
      summary: 'Securities and Exchange Board of India warned retail investors against unregistered trading scams.',
      category: 'indian-stock-market',
      tags: ['SEBI', 'Regulation'],
    },
  ];

  const assigned = await assignBatchImages({
    articles: batch,
    library: lib,
    batchId: 'batch-phase10-compat',
    allowGeneration: false,
    now: new Date('2026-12-08T19:00:00.000Z'),
  });

  const [secArt, ecbArt, sebiArt] = assigned.articles;
  assert.ok(!secArt.image.includes('sebi') && !secArt.image.includes('rbi') && !secArt.image.includes('bse'),
    `SEC fraud article must not get Indian regulator/exchange imagery (got ${secArt.image})`);
  assert.ok(secArt.image === '/images/photos/legal-gavel.jpg' || secArt.image === '/images/photos/us-sec-dc.jpg',
    `Expected legal-gavel or us-sec-dc photo for SEC article, got ${secArt.image}`);
  assert.ok(ecbArt.image.includes('ecb'), `Expected ECB photo for ECB story, got ${ecbArt.image}`);
  assert.ok(
    sebiArt.image === '/images/photos/sebi-bhavan.jpg' || sebiArt.image === '/images/photos/legal-gavel.jpg',
    `Expected SEBI Bhavan or legal-gavel photo for SEBI warning, got ${sebiArt.image}`
  );
  assert.notEqual(sebiArt.image, '/images/photos/manufacturing-plant.webp', 'SEBI warning must never receive manufacturing plant photo');
  assert.ok(!/covering rbi/i.test(secArt.imageAlt) && !/covering rbi/i.test(ecbArt.imageAlt));

  // Verify direct compatibility helper blocks India RBI image on Global IRS story
  const rbiEntry = lib.images.find((i) => i.id === 'img-rbi-mumbai');
  assert.equal(
    isCompatibleImageForArticle(rbiEntry, {
      sourceId: 'federal-register-econ',
      sourceName: 'Federal Register',
      title: 'Federal Scholarship Tax Credit regulations under IRS Section 25F',
      category: 'global-stock-market',
    }),
    false
  );
});

test('Phase 10 remote fetcher enforces HTTPS allowlist, binary signatures, HTML rejection, and minimum dimensions', async () => {
  assert.equal(validateRemoteImageUrl('http://upload.wikimedia.org/a.jpg').ok, false);
  assert.equal(validateRemoteImageUrl('https://127.0.0.1/a.jpg').ok, false);
  assert.equal(validateRemoteImageUrl('https://untrusted.example.com/a.jpg').ok, false);
  assert.equal(validateRemoteImageUrl('https://upload.wikimedia.org/wikipedia/commons/test.jpg').ok, true);

  assert.equal(inspectImageBuffer(Buffer.from('<html><body>404 Not Found</body></html>'.repeat(5)), '.jpg').ok, false);

  const tmpPhotos = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-remote-dl-'));
  const htmlBlocked = await downloadVerifiedImage('https://upload.wikimedia.org/wikipedia/commons/bad.jpg', 'bad.jpg', {
    photosDir: tmpPhotos,
    fetchImpl: async () =>
      new Response('<!DOCTYPE html><html><head><title>Error</title></head><body>Blocked</body></html>'.repeat(3), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
  });
  assert.equal(htmlBlocked.ok, false);
  await fs.rm(tmpPhotos, { recursive: true, force: true });
});

test('Phase 11 blocks dark-blue generic placeholders, generates crisp editorial-v2 SVGs, and holds image failures cleanly', async () => {
  assert.equal(isGenericFallbackImagePath('/images/category-banking.svg'), true);
  assert.equal(isGenericFallbackImagePath('/images/topic-rbi.svg'), true);
  assert.equal(isGenericFallbackImagePath('/images/photos/rbi-mumbai.webp'), false);

  assert.equal(
    isDarkBlueGenericSvgMarkup('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect fill="#0B1F33" width="800" height="450"/><linearGradient id="bg"><stop stop-color="#1E3A5F"/></linearGradient></svg>'),
    true
  );

  // Newly generated Phase 11 editorial-v2 SVG passes inspection and is NOT dark-blue generic
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-svgv2-'));
  const gen = await generateArticleSvg({
    folder: 'banking',
    topicTitle: 'Federal Reserve approves cross-border bank capital governance rule',
    keywords: ['federal reserve', 'capital', 'supervision'],
    sourceName: 'US Federal Reserve',
    variantIndex: 1,
    outputRootDir: tmpOut,
  });
  const relSvg = gen.filename.replace(/^\/images\/articles\//, '');
  const svgBody = await fs.readFile(path.join(tmpOut, relSvg), 'utf8');
  assert.ok(svgBody.includes('data-marketlens-style="editorial-v2"'));
  assert.equal(isDarkBlueGenericSvgMarkup(svgBody), false);
  assert.equal(inspectImageBuffer(Buffer.from(svgBody, 'utf8'), '.svg').ok, true);

  // Undersized raster image (< 320x180 PNG) and unclosed SVG tag fail inspectImageBuffer cleanly
  const tinyPng = Buffer.alloc(120, 0);
  tinyPng[0] = 0x89;
  tinyPng[1] = 0x50;
  tinyPng[2] = 0x4e;
  tinyPng[3] = 0x47;
  tinyPng.writeUInt32BE(120, 16);
  tinyPng.writeUInt32BE(80, 20);
  assert.equal(inspectImageBuffer(tinyPng, '.png').ok, false);
  assert.equal(inspectImageBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450"/>', 'utf8'), '.svg').ok, false);

  // Validator rejects generic category-*.svg and imageId mismatches on published articles
  const dataTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-valimg-'));
  await fs.mkdir(path.join(dataTmp, 'data'), { recursive: true });
  await fs.writeFile(path.join(dataTmp, 'data', 'sources.json'), '[]', 'utf8');
  await fs.writeFile(path.join(dataTmp, 'data', 'editorial-media.json'), await fs.readFile(EDITORIAL_MEDIA_PATH, 'utf8'), 'utf8');
  await fs.writeFile(path.join(dataTmp, 'data', 'image-library.json'), JSON.stringify({ schemaVersion: '1.0', totalImages: 1, images: [{ id: 'img-rbi-mumbai', filename: '/images/photos/rbi-mumbai.webp', category: 'banking', attribution: 'Wikimedia Commons', license: 'CC BY-SA 4.0', usageCount: 1, usedInArticles: ['bad-art-1'] }] }), 'utf8');
  await fs.writeFile(path.join(dataTmp, 'data', 'news-raw.json'), JSON.stringify({ schemaVersion: '1.0', updatedAt: '2026-12-08T12:00:00.000Z', totalItems: 0, items: [] }), 'utf8');
  await fs.writeFile(path.join(dataTmp, 'data', 'feed-status.json'), JSON.stringify({ schemaVersion: '1.0', lastAttemptedAt: '2026-12-08T12:00:00.000Z', lastSuccessfulRunAt: '2026-12-08T12:00:00.000Z', feeds: [] }), 'utf8');
  await fs.writeFile(path.join(dataTmp, 'data', 'review-queue.json'), JSON.stringify({ schemaVersion: '1.0', updatedAt: '2026-12-08T12:00:00.000Z', totalItems: 0, items: [] }), 'utf8');

  const baseParagraph = 'Reserve Bank of India published a regulatory banking circular detailing quarterly capital liquidity metrics, statutory reserve holdings, and governance oversight benchmarks for scheduled commercial lenders across domestic settlements. '.repeat(3);
  const badPublished = {
    schemaVersion: '1.0',
    updatedAt: '2026-12-08T12:00:00.000Z',
    totalItems: 1,
    items: [
      {
        id: 'bad-art-1',
        slug: '2026-12-08-bad-img',
        title: 'RBI circular with forbidden category placeholder image',
        summary: 'RBI banking circular summary.',
        category: 'banking-and-finance',
        sourceName: 'Reserve Bank of India',
        sourceUrl: 'https://www.rbi.org.in/test',
        publishedAt: '2026-12-08T10:00:00.000Z',
        editorialStatus: 'enriched',
        wordCount: 310,
        primaryWordCount: 180,
        primaryFactCount: 6,
        articleSections: [{ heading: 'What Happened?', paragraphs: [baseParagraph, baseParagraph, baseParagraph] }],
        keyTakeaways: [
          'Reserve Bank of India published quarterly capital liquidity disclosure updates for commercial lenders.',
          'Scheduled banks must maintain verified statutory reserve buffers across settlement accounts.',
          'Supervisory auditors will review quarterly compliance filings across domestic institutions.',
        ],
        imageId: 'wrong-id-123',
        image: '/images/category-banking.svg',
        imageAlt: 'Generic banking fallback',
        imageCredit: 'MarketLens Editorial Illustration (Original SVG)',
        imageLicense: 'Original MarketLens Asset',
      },
    ],
  };
  await fs.writeFile(path.join(dataTmp, 'data', 'published-news.json'), JSON.stringify(badPublished), 'utf8');
  const prevPubEnv = process.env.MARKETLENS_PUBLISHED_NEWS_PATH;
  process.env.MARKETLENS_PUBLISHED_NEWS_PATH = path.join(dataTmp, 'data', 'published-news.json');
  try {
    const valResult = await validateJsonFiles();
    assert.ok(valResult.errors.length > 0, 'Validator must reject generic category-*.svg and imageId mismatches');
    assert.ok(
      valResult.errors.some((e) => e.includes('generic') || e.includes('dark-blue') || e.includes('missing or unreadable') || e.includes('category-banking')),
      `Expected generic/placeholder rejection error, got: ${JSON.stringify(valResult.errors)}`
    );
  } finally {
    if (prevPubEnv === undefined) delete process.env.MARKETLENS_PUBLISHED_NEWS_PATH;
    else process.env.MARKETLENS_PUBLISHED_NEWS_PATH = prevPubEnv;
    await fs.rm(tmpOut, { recursive: true, force: true });
    await fs.rm(dataTmp, { recursive: true, force: true });
  }
});
