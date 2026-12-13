import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFeedXml, runFeedIngestion } from '../scripts/fetch-news/fetch-feeds.mjs';
import { runAtomicPublish } from '../scripts/fetch-news/atomic-publish.mjs';
import { validateMediaRegistry, detectExposedSecrets } from '../scripts/validate-content/validate.mjs';
import { filterStoryContent } from '../scripts/fetch-news/filter-content.mjs';
import { generateEditorialArticle } from '../scripts/editorial/generate-article.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const FIXED_NOW = new Date('2026-12-07T06:00:00.000Z');

test('parseFeedXml rejects malformed RSS/HTML, invalid dates, future dates, and stale (>14d) articles', () => {
  const source = {
    id: 'test-src',
    name: 'Test Official Feed',
    defaultCategory: 'economy',
    officialSource: true,
  };

  // Garbage HTML instead of XML
  const garbageRes = parseFeedXml('<html><body>Login required</body></html>', source, { now: FIXED_NOW });
  assert.equal(garbageRes.items.length, 0);
  assert.equal(garbageRes.rejected[0].reason, 'malformed_or_unsupported_xml');

  const mixedXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Valid corporate fiscal update for current window</title>
        <link>https://official.example/valid-1</link>
        <pubDate>2026-12-06T10:00:00Z</pubDate>
      </item>
      <item>
        <title>Future-dated bond announcement beyond tolerance window</title>
        <link>https://official.example/future-1</link>
        <pubDate>2026-12-09T10:00:00Z</pubDate>
      </item>
      <item>
        <title>Stale industrial policy release older than 14 days</title>
        <link>https://official.example/stale-1</link>
        <pubDate>2026-11-10T10:00:00Z</pubDate>
      </item>
      <item>
        <title>Impossible calendar date February 30 release</title>
        <link>https://official.example/bad-date</link>
        <pubDate>2026-02-30T10:00:00Z</pubDate>
      </item>
    </channel></rss>`;

  const parsed = parseFeedXml(mixedXml, source, { now: FIXED_NOW, maxAgeDays: 14 });
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, 'Valid corporate fiscal update for current window');
  const reasons = parsed.rejected.map((r) => r.reason);
  assert.ok(reasons.includes('future_publication_date'));
  assert.ok(reasons.includes('stale_story_age'));
  assert.ok(reasons.includes('invalid_publication_date'));
});

test('runFeedIngestion handles partial failures, total outages, transient retry backoff, and full recovery', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-resilience-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      { id: 'feed-a', name: 'Feed Alpha', url: 'https://alpha.example/rss', defaultCategory: 'economy', officialSource: true, enabled: true },
      { id: 'feed-b', name: 'Feed Beta', url: 'https://beta.example/rss', defaultCategory: 'banking-and-finance', officialSource: true, enabled: true },
    ]),
    'utf8'
  );

  const makeBody = (issuer, ref) => [
    `${issuer} released updated policy supervision guidance under regulatory directive ML-${ref} for commercial financial entities and registered domestic intermediaries.`,
    `The directive establishes uniform liquidity coverage reporting, board risk committee accountability, and structured supervisory verification timelines across covered institutions.`,
    `Participating banks and regulated financial intermediaries must align sovereign collateral custodial accounts and maturity bucketing disclosures accordingly.`,
    `Examiners highlighted that transparent operational liquidity buffers safeguard interbank settlement continuity during seasonal systemic funding fluctuations.`,
    `Smaller institutions operating beneath statutory balance thresholds retain simplified disclosure schedules without incremental semi-annual reporting burdens.`,
    `Internal treasury audits must reconcile unencumbered liquid asset reserves and wholesale funding concentration metrics consistently across fiscal periods.`,
    `Industry working groups consulted prior to publication reviewed operational schema definitions across automated electronic reporting portals.`,
    `Clearing facilities, depositories, and custodial agents will publish technical interface documentation supporting the updated statutory compliance cadence.`,
    `Senior risk committees are responsible for approving internal stress-testing assumptions tied directly to statutory reserve buffer obligations.`,
    `Independent directors on compliance committees must attest that asset-liability maturity tables adhere strictly to board-approved risk tolerance limits.`,
    `Regional supervision offices will coordinate technical onboarding briefings so compliance teams align legacy reporting procedures smoothly across branches.`,
    `Auditors verifying institutional filings must examine custodial collateral valuation records alongside unencumbered sovereign securities holdings in segregated accounts.`,
    `Contingency funding plans must outline bilateral settlement protocols, central bank liquidity window readiness, and board escalation criteria.`,
    `Consolidated prudential returns will integrate domestic treasury operations, regional lending portfolios, and custodial escrow reconciliation tables consistently.`,
    `Operational appendices specifying data submission schemas and verification signatures remain available on the official regulator portal reference ${ref}.`,
    `Compliance committees must file digital supervisory attestations confirming unencumbered sovereign reserve pools reconcile against daily clearing settlement obligations.`,
    `Custodial depositories holding eligible collateral instruments are instructed to implement standardized electronic balance-verification interfaces across domestic ledgers.`,
    `Supervisory review teams will publish quarterly FAQ clarifications addressing cross-entity treasury transfers and interbank liquidity window eligibility.`,
    `Board risk committees must maintain documented stress-testing protocols measuring wholesale deposit concentration and committed clearing credit availability.`,
    `Licensed institutions must archive statutory liquidity returns and collateral pledge reconciliations across automated electronic compliance repositories for supervisory inspection.`,
    `External auditors must verify quarterly capital adequacy ratios, tier-one leverage buffers, and sovereign debt valuation adjustments under uniform accounting standards.`,
    `Clearing corporations must establish intraday margin call thresholds and segregated client collateral accounts to mitigate bilateral settlement contagion.`,
    `Treasury desks must reconcile foreign currency swap exposures and overnight repo funding limits against approved board risk appetite statements.`,
    `Regulatory examination teams will conduct semi-annual onsite systems audits of automated transaction surveillance and sanction screening controls.`,
    `Credit underwriting committees must document independent cash-flow sensitivity assessments before approving syndicated industrial project debt extensions.`,
    `Compliance officers must submit certified quarterly attestation filings confirming adherence to prudential exposure limits and statutory reserve ratios.`,
    `Transitional implementation circulars addressing existing institutional contracts will be distributed sequentially by regional supervision offices.`,
  ].join(' ');

  let alphaAttempts = 0;
  const alphaXml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>Alpha regulatory bulletin published after transient retry</title><link>https://alpha.example/a1</link><description>${makeBody('Feed Alpha Supervision', 11)}</description><pubDate>2026-12-06T12:00:00Z</pubDate></item>
  </channel></rss>`;
  const betaXml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>Beta commercial banking notice recovered online</title><link>https://beta.example/b1</link><description>${makeBody('Feed Beta Banking Division', 22)}</description><pubDate>2026-12-06T13:00:00Z</pubDate></item>
  </channel></rss>`;

  // Run 1: Alpha succeeds on retry (503 -> 200), Beta fails (503 all retries)
  const run1 = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 1,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async (url) => {
      if (url.includes('alpha.example')) {
        alphaAttempts += 1;
        if (alphaAttempts === 1) return new Response('Busy', { status: 503 });
        return new Response(alphaXml, { status: 200 });
      }
      return new Response('Down', { status: 503 });
    },
  });
  assert.equal(alphaAttempts, 2, 'Transient 503 must retry with backoff');
  assert.equal(run1.publishedOut.items.length, 1);
  assert.ok(run1.healthOut.feeds.some((f) => f.id === 'feed-a' && f.lastSuccessfulFetch));

  // Run 2: All feeds unavailable -> previously published Alpha story must remain preserved & operational warning raised
  const run2 = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-07T10:00:00.000Z'),
    retries: 0,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async () => new Response('Unavailable', { status: 503 }),
  });
  assert.equal(run2.publishedOut.items.length, 1);
  assert.equal(run2.publishedOut.items[0].title, 'Alpha regulatory bulletin published after transient retry');
  assert.ok(run2.healthOut.warnings.includes('no_successful_fetches'));
  assert.ok(run2.healthOut.feeds.find((f) => f.id === 'feed-a')?.lastSuccessfulFetch, 'Must retain lastSuccessfulFetch across outages');

  // Run 3: Beta recovers -> both Alpha (preserved) and Beta (newly recovered) present
  const run3 = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-07T14:00:00.000Z'),
    retries: 0,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async (url) =>
      new Response(url.includes('alpha.example') ? alphaXml : betaXml, { status: 200 }),
  });
  assert.equal(run3.newlyPublished, 1);
  assert.equal(run3.publishedOut.items.length, 2);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('runAtomicPublish rolls back cleanly if validation or tests fail, preserving previous published-news.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-atomic-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  const validSections = [
    {
      heading: 'What Happened?',
      paragraphs: [
        'Reserve Bank of India announced comprehensive supervisory guidance requiring scheduled commercial banks to document internal treasury liquidity buffers across domestic settlement accounts.',
        'Covered depository lenders and non-banking finance subsidiaries must reconcile sovereign security custody pledges monthly using standardized electronic regulatory templates.',
      ],
    },
    {
      heading: 'Key Details and Provisions',
      paragraphs: [
        'Asset-liability management committees must review thirty-day wholesale certificate rollover exposures alongside committed contingency credit facilities at board risk sessions.',
        'Regional credit institutions holding total assets below prescribed statutory thresholds remain exempt from duplicate semi-annual balance-sheet certifications during fiscal transitions.',
        'Clearing corporations and custodial depositories will validate automated reporting schema definitions ahead of upcoming quarterly supervisory submission windows nationwide.',
        'Internal statutory auditors verifying balance-sheet returns must certify daily reconciliation of unencumbered sovereign reserve ledger postings across treasury desks.',
        'Compliance officers must submit certified quarterly attestation filings confirming adherence to prudential concentration limits and statutory liquidity buffers.',
        'Board risk committees must maintain documented stress-testing protocols measuring wholesale deposit concentration and bilateral clearing settlement margins across branches.',
        'External auditors must verify quarterly capital adequacy ratios, tier-one leverage buffers, and sovereign debt valuation adjustments under uniform reporting standards.',
        'Credit underwriting teams must document independent cash-flow sensitivity assessments prior to approving syndicated industrial debt restructuring schedules.',
        'Offshore banking subsidiaries maintaining domestic clearing links remain subject to consolidated home-office liquidity buffer monitoring during supervisory examinations.',
        'Transitional implementation guidance and technical compliance circulars will be issued sequentially across supervised regional banking jurisdictions.',
      ],
    },
  ];
  const initialPublished = {
    schemaVersion: '1.0',
    updatedAt: '2026-12-06T00:00:00.000Z',
    maxItems: 200,
    totalItems: 1,
    items: [
      {
        id: 'known-good-1',
        slug: '2026-12-06-known-good-1',
        title: 'Existing known-good banking policy announcement',
        summary: 'Known-good summary preserved on failure.',
        category: 'banking-and-finance',
        sourceName: 'Reserve Bank of India',
        sourceUrl: 'https://www.rbi.org.in/known-good',
        publishedAt: '2026-12-06T00:00:00.000Z',
        publishedAutomatically: true,
        editorialVersion: 6,
        editorialStatus: 'enriched',
        wordCount: 315,
        primaryWordCount: 300,
        primaryFactCount: 12,
        articleSections: validSections,
        keyTakeaways: [
          'Reserve Bank of India directed scheduled commercial banks to document internal treasury liquidity buffers across settlement accounts.',
          'Asset-liability management committees must review thirty-day wholesale certificate rollover exposures and contingency credit lines.',
          'Internal statutory auditors must certify daily reconciliation of unencumbered sovereign reserve ledger postings.',
        ],
        imageId: 'img-rbi-mumbai',
        image: '/images/photos/rbi-mumbai.webp',
        imageFallback: '/images/photos/rbi-mumbai.webp',
        imageAlt: 'Reserve Bank of India central office building in Mumbai',
        imageCredit: 'Anurag Vijay 03 (Wikimedia Commons)',
        imageLicense: 'CC BY-SA 4.0',
      },
    ],
  };

  await fs.writeFile(publishedPath, JSON.stringify(initialPublished, null, 2), 'utf8');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      { id: 'rbi-press', name: 'Reserve Bank of India', url: 'https://www.rbi.org.in/rss', defaultCategory: 'banking-and-finance', officialSource: true, enabled: true },
    ]),
    'utf8'
  );

  const newDesc = [
    'Reserve Bank of India issued an updated circular standardizing commercial bank liquidity reserve disclosures across domestic treasury books and institutional desks.',
    'Under the new directive, scheduled commercial lenders and urban cooperative institutions must verify custodial collateral balances monthly through supervisory reporting schedules.',
    'Asset-liability committees must review overnight wholesale funding maturity mismatches alongside statutory reserve maintenance metrics during board governance meetings.',
    'Regional credit institutions maintain proportional exemptions from duplicate semi-annual balance-sheet certifications under revised supervisory reporting tiers.',
    'Supervisory departments emphasized operational transparency across payment settlement windows, clearing facilities, and interbank liquidity management operations.',
    'Clearing corporations and custodial participants will deploy updated electronic reporting schema definitions ahead of upcoming regulatory filing cycles.',
    'Treasury officers must align internal risk controls with formal board oversight frameworks described in the published official regulatory annexure.',
    'Priority sector credit allocations remain governed by existing statutory guidelines without retroactive operational modifications across agricultural and housing books.',
    'Internal compliance auditors verifying statutory returns must certify that high-quality liquid asset reserves reconcile daily against segregated custodial accounts.',
    'Banking associations consulted ahead of notification reviewed standardized reporting templates designed to streamline electronic submissions across branch networks.',
    'Senior risk officers must document funding concentration assumptions covering institutional deposits, wholesale certificates, and secured clearing lines.',
    'Contingency liquidity tests must model thirty-day wholesale funding rollovers across sovereign treasury holdings and committed clearing bank lines.',
    'Offshore banking units affiliated with domestic scheduled lenders remain bound by parallel currency-specific reserve reporting instructions under supervisory oversight.',
    'Technical documentation outlining validation rules, data fields, and electronic submission certificates has been circulated directly to chief compliance officers.',
    'Compliance feedback submitted by financial institutions informed phased transition dates finalized across the published central bank regulatory schedule.',
    'Offshore clearing participants settled through domestic correspondent accounts must reconcile overnight currency reserve balances under uniform supervisory instructions.',
    'Custodial depositories must certify monthly unencumbered treasury holdings in alignment with board-approved risk appetite and contingency reserve policies.',
    'Supervisory reviewers noted that transparent institutional reporting stabilizes wholesale funding expectations across domestic banking and payment networks.',
    'Board audit committees at covered depository lenders must verify daily unencumbered sovereign reserve ledger postings ahead of statutory supervisory examinations.',
    'Electronic reporting portals will validate institutional asset-liability maturity tables and digital compliance certificates before confirming filing receipts.',
    'Detailed implementation instructions, statutory disclosure forms, and procedural formats remain published on the central bank notification portal for institutional review.',
  ].join(' ');
  const newXml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>Incoming RBI circular awaiting atomic validation</title><link>https://www.rbi.org.in/new-1</link><description>${newDesc}</description><pubDate>2026-12-06T12:00:00Z</pubDate></item>
  </channel></rss>`;

  // Simulate validation failure during atomic staging
  await assert.rejects(
    runAtomicPublish({
      sourcesPath,
      rawPath,
      publishedPath,
      statusPath,
      now: FIXED_NOW,
      retries: 0,
      retryBaseMs: 0,
      enableResearch: false,
      fetchImpl: async () => new Response(newXml, { status: 200 }),
      validateFn: async () => {
        throw new Error('Simulated validation failure');
      },
    }),
    /Simulated validation failure/
  );

  // Verify original published-news.json is completely unchanged
  const afterFailure = JSON.parse(await fs.readFile(publishedPath, 'utf8'));
  assert.equal(afterFailure.items.length, 1);
  assert.equal(afterFailure.items[0].id, 'known-good-1');

  // Now run with passing validation + verify -> atomic promote succeeds cleanly
  const okRes = await runAtomicPublish({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 0,
    retryBaseMs: 0,
    enableResearch: false,
    fetchImpl: async () => new Response(newXml, { status: 200 }),
    validateFn: async () => {},
    verifyFn: async () => {},
  });
  assert.equal(okRes.promotedPublished, true);

  const afterSuccess = JSON.parse(await fs.readFile(publishedPath, 'utf8'));
  assert.equal(afterSuccess.items.length, 2);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('image license validator rejects invalid licenses and failed image metadata never stops valid brief publishing', async () => {
  const badRegistry = {
    'unlicensed-photo': {
      path: '/images/photos/rbi-mumbai.webp',
      fallbackPath: '/images/topic-rbi.svg',
      alt: 'Unlicensed image',
      credit: 'Unknown Site',
      license: 'All rights reserved',
      sourceUrl: 'https://example.org/photo',
    },
    'missing-attrib-url': {
      path: '/images/photos/rbi-mumbai.webp',
      fallbackPath: '/images/topic-rbi.svg',
      alt: 'Missing URL',
      credit: 'Author',
      license: 'CC BY 4.0',
      sourceUrl: '',
    },
  };
  const errors = await validateMediaRegistry(badRegistry, { checkDiskFiles: false });
  assert.ok(errors.some((e) => e.includes('unapproved or invalid image license')));
  assert.ok(errors.some((e) => e.includes('missing valid sourceUrl')));

  // Thin < 300 word story must never fabricate filler or enter published dataset
  const heldThin = generateEditorialArticle({
    title: 'Short banking announcement without downloadable imagery',
    summary: 'Routine operational update that stays concise without filler padding.',
    category: 'banking-and-finance',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/press-test',
    publishedAt: '2026-12-06T10:00:00.000Z',
    researchBundle: { primaryFacts: ['Routine update.'], supportingSources: [], backgroundContexts: [] },
  });
  assert.equal(heldThin.editorialStatus, 'rejected');
  assert.equal(heldThin.holdForReview, true);
});

test('GitHub Actions workflow enforces concurrency, timeouts, minimal permissions, and zero leaked secrets in data/dist', async () => {
  const updateYml = await fs.readFile(path.join(ROOT_DIR, '.github', 'workflows', 'update-feeds.yml'), 'utf8');
  const cronMatch = updateYml.match(/^\s*-\s*cron:\s*'([^']+)'/m);
  assert.ok(cronMatch, 'update-feeds.yml must define a scheduled cron expression');
  const cronFields = cronMatch[1].trim().split(/\s+/);
  assert.equal(cronFields.length, 5, 'GitHub Actions cron must have 5 valid POSIX fields (min hour dom month dow)');
  const [cronMin, cronHour, cronDom, cronMonth, cronDow] = cronFields;
  assert.match(cronMin, /^\d+$/, 'Cron minute must be a numeric literal');
  const cronMinuteNum = Number(cronMin);
  assert.ok(cronMinuteNum >= 1 && cronMinuteNum <= 59, 'Cron must use a non-zero off-peak minute (1-59)');
  assert.equal(cronHour, '*/4', 'Cron must run every 4 hours (*/4)');
  assert.equal(cronDom, '*', 'Cron day-of-month must be *');
  assert.equal(cronMonth, '*', 'Cron month must be *');
  assert.equal(cronDow, '*', 'Cron day-of-week must be *');
  assert.ok(updateYml.includes("cron: '17 */4 * * *'"));
  assert.ok(updateYml.includes('workflow_dispatch:'));
  assert.ok(updateYml.includes('group: marketlens-feed-update'));
  assert.ok(updateYml.includes('cancel-in-progress: false'));
  assert.ok(updateYml.includes('timeout-minutes: 15'));
  assert.ok(updateYml.includes('permissions: {}'));
  assert.ok(updateYml.includes('contents: write'));
  const usesLines = [...updateYml.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
  assert.ok(usesLines.length >= 2, 'Workflow must declare third-party GitHub Actions cleanly');
  for (const actionRef of usesLines) {
    assert.match(actionRef, /^[^@]+@[a-f0-9]{40}$/i, `Action must be pinned to a 40-char commit SHA: ${actionRef}`);
  }
  assert.ok(updateYml.includes('npm run publish:safe'));
  assert.equal(updateYml.includes('[skip ci]'), false);
  assert.ok(updateYml.includes('CLOUDFLARE_DEPLOY_HOOK_URL'));

  // Secret detector catches common credential leaks (concatenated so push-protection scanners do not flag synthetic fixtures)
  const sampleGithubToken = ['token=ghp', '_1234567890abcdef1234567890'].join('');
  const sampleGoogleApiKey = ['key=AIza', 'SyA1234567890123456789012345678901'].join('');
  const samplePrivateKeyHeader = ['-----BEGIN ', 'RSA PRIVATE ', 'KEY-----'].join('');
  assert.deepEqual(detectExposedSecrets(sampleGithubToken), ['github_token']);
  assert.deepEqual(detectExposedSecrets(sampleGoogleApiKey), ['google_api_key']);
  assert.deepEqual(detectExposedSecrets(samplePrivateKeyHeader), ['private_key']);

  // Generated dataset & dist pages must contain zero secrets
  const dataFiles = ['published-news.json', 'news-raw.json', 'feed-status.json', 'editorial-media.json'];
  for (const file of dataFiles) {
    const raw = await fs.readFile(path.join(ROOT_DIR, 'src', 'data', file), 'utf8');
    assert.deepEqual(detectExposedSecrets(raw), [], `Unexpected secret pattern in src/data/${file}`);
  }
  const homeHtml = await fs.readFile(path.join(ROOT_DIR, 'dist', 'index.html'), 'utf8');
  assert.deepEqual(detectExposedSecrets(homeHtml), [], 'Unexpected secret pattern in dist/index.html');
});

test('filterStoryContent blocks stock recommendations, technical breakouts, live bullion rates, and index predictions', () => {
  const prohibitedSamples = [
    'Stock recommendations for 7 December from brokerage firm',
    'Auto maker among 5 stocks showing White Marubozu pattern',
    'EV maker among 3 stocks that closed above VWAP today',
    'Positive breakout: These 7 stocks close above their 200-DMA',
    'Gold, Silver Rates Live Updates: Gold rallies Rs 6,000 per 10 gram',
    'Stock market outlook today: Sensex, Nifty prediction for weekly expiry',
    'Largecap stocks brokerage sees rising up to 23% in medium term',
    'Market analyst recommends three stocks for 7 December trading session',
  ];
  for (const title of prohibitedSamples) {
    const res = filterStoryContent({ title, summary: title });
    assert.equal(res.allowed, false, `Expected prohibited rejection for: ${title}`);
  }
});
