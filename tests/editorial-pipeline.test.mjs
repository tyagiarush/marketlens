import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRobotsTxt, isPathAllowedByRules, createHostComplianceManager } from '../scripts/research/robots.mjs';
import {
  createResearchPipeline,
  extractPrimaryPageText,
  extractVerifiedFacts,
  findSupportingOfficialSources,
} from '../scripts/research/research.mjs';
import {
  countMeaningfulBodyWords,
  countWords,
  detectRepetition,
  evaluateArticleQuality,
  validateKeyTakeaways,
} from '../scripts/editorial/quality-gate.mjs';
import { buildArticleKeyTakeaways, generateEditorialArticle } from '../scripts/editorial/generate-article.mjs';
import { runFeedIngestion } from '../scripts/fetch-news/fetch-feeds.mjs';
import { extractOfficialPdfLinksFromHtml, extractPdfTextFromBuffer } from '../scripts/research/pdf.mjs';

const FIXED_NOW = new Date('2026-12-07T06:00:00.000Z');

test('robots parser strictly enforces Disallow/Allow rules and skips 403/418 hosts', async () => {
  const rules = parseRobotsTxt(`
    User-agent: *
    Disallow: /private/
    Disallow: /css
    Allow: /public/
  `);
  assert.equal(isPathAllowedByRules('/private/secret.html', rules), false);
  assert.equal(isPathAllowedByRules('/css/site.css', rules), false);
  assert.equal(isPathAllowedByRules('/enforcement/notice-1.html', rules), true);

  const compliance = createHostComplianceManager({
    fetchImpl: async (url) => {
      if (url.includes('418.example')) return new Response('Teapot', { status: 418 });
      if (url.includes('403.example')) return new Response('Forbidden', { status: 403 });
      return new Response('User-agent: *\nDisallow: /restricted/', { status: 200 });
    },
  });

  const r418 = await compliance.checkRobots('https://418.example/page', 0);
  const r403 = await compliance.checkRobots('https://403.example/page', 0);
  const okHost = await compliance.checkRobots('https://allowed.example/press/release', 0);
  const blockedPath = await compliance.checkRobots('https://allowed.example/restricted/doc', 0);

  assert.equal(r418.allowed, false);
  assert.equal(r403.allowed, false);
  assert.equal(okHost.allowed, true);
  assert.equal(blockedPath.allowed, false);
});

test('research pipeline restricts primary scraping to whitelisted domains and cross-references official releases', async () => {
  const fetchedUrls = [];
  const rp = createResearchPipeline({
    minDelayMs: 0,
    fetchWikipedia: false,
    whitelist: {
      userAgent: 'MarketLensTest/1.0',
      defaultTimeoutMs: 3000,
      defaultMinDelayMs: 0,
      domains: {
        'www.federalreserve.gov': { label: 'Federal Reserve', primaryFetchAllowed: true, minDelayMs: 0 },
      },
    },
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      if (url.endsWith('/robots.txt')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(
        '<html><body><div id="article"><p>The Federal Reserve Board announced expanded bank supervision guidelines for regional lending institutions across quarterly capital reviews.</p><p>Under the revised supervisory guidance, commercial depository institutions must document liquidity stress testing methodologies starting in April 2027.</p></div><div id="footer">Footer chrome ignored</div></body></html>',
        { status: 200 }
      );
    },
  });

  const primaryPool = [
    {
      id: 'rbi-rel-1',
      title: 'RBI revises liquidity supervision guidelines for commercial banks',
      summary: 'Reserve Bank of India updates commercial bank liquidity rules.',
      category: 'banking-and-finance',
      sourceName: 'Reserve Bank of India',
      sourceUrl: 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=99999',
      publishedAt: '2026-12-06T09:00:00.000Z',
      officialSource: true,
      tags: ['Banking', 'RBI'],
    },
  ];

  // Commercial site NOT on whitelist must never have its HTML fetched
  const commercialRes = await rp.researchStory(
    {
      id: 'com-1',
      title: 'Commercial banks adjust liquidity buffers ahead of quarterly supervision review',
      cleanDescription: 'Banks reviewed treasury liquidity portfolios for upcoming compliance checks.',
      category: 'banking-and-finance',
      sourceName: 'Private News Publisher',
      sourceUrl: 'https://commercial-news.example/article-123',
      officialSource: false,
      tags: ['Banking'],
    },
    primaryPool
  );

  assert.equal(commercialRes.provenance.primaryPageFetched, false);
  assert.equal(fetchedUrls.some((u) => u.includes('commercial-news.example')), false);
  assert.ok(commercialRes.supportingSources.some((s) => s.role === 'related_official'));

  // Official whitelisted Fed page IS fetched cleanly respecting robots.txt
  const fedRes = await rp.researchStory(
    {
      id: 'fed-1',
      title: 'Federal Reserve Board outlines commercial bank supervision updates',
      cleanDescription: 'Fed outlines bank supervision guidance.',
      category: 'banking-and-finance',
      sourceName: 'US Federal Reserve',
      sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/test2026.htm',
      officialSource: true,
      tags: ['Banking'],
    },
    primaryPool
  );

  assert.equal(fedRes.provenance.primaryPageFetched, true);
  assert.ok(fedRes.primaryFacts.some((f) => f.includes('stress testing methodologies')));
  assert.equal(fedRes.primaryFacts.some((f) => f.includes('Footer chrome ignored')), false);
  assert.ok(
    extractPrimaryPageText('<main><p>Main content stays</p></main><nav>Menu</nav>', 'example.org').includes('Main content stays')
  );
  const fedChromeHtml = '<div id="article"><p class="article__time">December 01, 2026</p><p>The Federal Reserve Board approved operational payment rules for regional clearing members across domestic settlement windows.</p><p>Media Contacts: FRB (202) 452-2955 <a href="/cdn-cgi/l/email-protection">[email&#160;protected]</a> Last Update: December 04, 2026</p></div>';
  const cleanedFed = extractPrimaryPageText(fedChromeHtml, 'www.federalreserve.gov');
  assert.ok(cleanedFed.includes('operational payment rules'));
  assert.equal(cleanedFed.includes('Media Contacts'), false);
  assert.equal(cleanedFed.includes('2955'), false);

  const tableFacts = extractVerifiedFacts(
    '1 2 3 4 5 6 Total Reserves 6503364 699390 5407 -1509 -50498 8282 365789 13162. Scheduled commercial banks must comply with liquidity coverage disclosures starting next quarter.',
    '',
    []
  );
  assert.equal(tableFacts.some((f) => f.includes('6503364')), false, 'Raw numerical table dump must be excluded from prose facts');
  assert.equal(tableFacts.some((f) => f.includes('liquidity coverage disclosures')), true);

  assert.equal(findSupportingOfficialSources(primaryPool[0], primaryPool).length, 0);
  const unrelatedRbi = [
    { id: 'rbi-pca', title: 'Directions for Nagar Cooperative Bank Ltd', category: 'banking-and-finance', sourceName: 'Reserve Bank of India', sourceUrl: 'https://www.rbi.org.in/1', officialSource: true, tags: ['RBI', 'Banking'] },
    { id: 'rbi-tbill', title: 'Auction of 91-Day Treasury Bills', category: 'banking-and-finance', sourceName: 'Reserve Bank of India', sourceUrl: 'https://www.rbi.org.in/2', officialSource: true, tags: ['RBI'] },
  ];
  assert.equal(findSupportingOfficialSources(unrelatedRbi[0], unrelatedRbi).length, 0, 'Generic RBI/Banking tags alone must not cross-link unrelated announcements');
});

test('editorial generator creates 300-900 word enriched articles with summaries and holds sparse items', () => {
  const richFacts = [
    'The Reserve Bank of India issued draft directions governing general purpose rupee bond issuances by commercial banks and small finance banks across domestic debt markets.',
    'Under the omnibus regulatory framework, overall bond issuance is capped at 25 per cent of Tier 1 capital as recorded on March 31 of the preceding fiscal year.',
    'Long Term Bonds raised exclusively for infrastructure lending and affordable housing finance remain outside the 25 per cent general purpose ceiling.',
    'All general purpose bonds covered under the draft rules must be fully paid, unsecured, uninsured, and rank pari-passu with other senior unsecured creditors.',
    'Banks may include a call option exercisable only after a minimum tenor of three years from the allotment date.',
    'Only Qualified Institutional Buyers defined under SEBI regulations are permitted to subscribe to these institutional bond issuances.',
    'Eligible long-term infrastructure bonds continue to receive exemptions from statutory reserve calculations alongside priority sector lending classification benefits.',
    'LTBs issued prior to the effective date will continue maturing under existing terms and legacy regulatory incentives without retroactive modification.',
    'The minimum original maturity threshold for long-term infrastructure and affordable housing bonds is reduced from seven years to five years under the revised framework.',
    'Commercial institutions issuing general purpose bonds must maintain board-approved asset-liability risk limits covering maturity mismatches across balance-sheet buckets.',
    'Reserve calculations require Cash Reserve Ratio maintenance on general purpose bond proceeds at a concessionary differential rate specified in the central bank directive.',
    'Disclosure schedules mandate semi-annual reporting of cumulative bond issuance limits, utilization across infrastructure books, and institutional investor categories to supervisory departments.',
    'Small finance banks adopting the bond framework must satisfy prudential capital adequacy thresholds across four consecutive quarters preceding issuance.',
    'Custody depositories must track institutional transfers of general purpose bonds across qualified buyer dematerialized accounts to prevent retail secondary distribution.',
    'Stakeholders and regulated lenders may submit written feedback on the draft directions through December 31 for supervisory review prior to final notification.',
  ];

  const enriched = generateEditorialArticle({
    title: 'RBI releases draft framework for bank bond issuances and infrastructure financing',
    summary: 'RBI issues draft rules on commercial bank bond issuances.',
    cleanDescription: richFacts.join(' '),
    category: 'banking-and-finance',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64132',
    publishedAt: '2026-12-06T10:00:00.000Z',
    tags: ['RBI', 'Banking'],
    officialSource: true,
    detailedSummary: [richFacts[0]],
    researchBundle: {
      primaryFacts: richFacts,
      supportingSources: [
        {
          title: 'RBI releases draft framework for bank bond issuances',
          sourceName: 'Reserve Bank of India',
          url: 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64132',
          publishedAt: '2026-12-06T10:00:00.000Z',
          role: 'primary',
        },
      ],
      backgroundContexts: [
        {
          entity: 'Reserve Bank of India',
          extract: 'The Reserve Bank of India is India\'s central bank and regulatory body responsible for regulation of the Indian banking system.',
          url: 'https://en.wikipedia.org/wiki/Reserve_Bank_of_India',
          license: 'CC BY-SA 4.0',
        },
      ],
    },
  });

  assert.equal(enriched.editorialStatus, 'enriched');
  assert.ok(enriched.wordCount >= 300 && enriched.wordCount <= 900, `Expected 300-900 words, got ${enriched.wordCount}`);
  assert.ok(enriched.wordCount >= 400 && enriched.wordCount <= 600, `Expected preferred 400-600 words for medium evidence, got ${enriched.wordCount}`);
  assert.ok(enriched.readingTimeMinutes >= 2);
  assert.ok(enriched.articleSections.some((s) => s.heading === 'What Happened?'));
  assert.ok(enriched.articleSections.some((s) => s.heading === 'Key Details and Provisions'));
  assert.ok(Array.isArray(enriched.keyTakeaways) && enriched.keyTakeaways.length >= 3 && enriched.keyTakeaways.length <= 5);

  // Verify zero Wikipedia padding & no generic boilerplate sections
  const allText = enriched.articleSections.flatMap((s) => s.paragraphs).join(' ');
  assert.equal(allText.includes('public reference documentation notes:'), false);
  assert.equal(enriched.articleSections.some((s) => s.heading === 'Conclusion'), false);
  assert.equal(allText.includes('lTBs'), false);
  assert.ok(allText.includes('LTBs'));

  // Sparse feed item must NOT fabricate filler words to hit 300 words
  const sparse = generateEditorialArticle({
    title: 'SEBI issues procedural circular on reporting timelines',
    summary: 'SEBI issues procedural circular on reporting timelines.',
    cleanDescription: 'SEBI issues procedural circular on reporting timelines.',
    category: 'sebi',
    sourceName: 'SEBI',
    sourceUrl: 'https://www.sebi.gov.in/circular-1.html',
    publishedAt: '2026-12-06T10:00:00.000Z',
    officialSource: true,
    detailedSummary: ['SEBI issued an official procedural notice on reporting timelines.'],
    researchBundle: {
      primaryFacts: ['SEBI issued a short circular updating reporting timelines.'],
      supportingSources: [
        {
          title: 'SEBI circular',
          sourceName: 'SEBI',
          url: 'https://www.sebi.gov.in/circular-1.html',
          role: 'primary',
        },
      ],
      backgroundContexts: [],
    },
  });

  assert.equal(sparse.editorialStatus, 'rejected');
  assert.equal(sparse.holdForReview, true);
  assert.equal(sparse.articleSections.length, 0);

  // Thin ~110-word primary source must ALSO be rejected even with Wikipedia context (never pad with boilerplate to reach 300w)
  const thin110Facts = [
    'Federal Reserve Board adjusted consumer credit dollar exemption limits based on annual CPI-W inflation changes.',
    'The revised statutory consumer leasing threshold applies to transactions signed on or after January 1.',
    'Covered lenders administering retail contracts must update annual Truth in Lending Act disclosure schedules.',
    'Private education loans and real estate mortgage contracts remain covered regardless of underlying dollar thresholds.',
    'Interagency notices aligned implementing rules across supervising banking boards following inflation reviews.',
  ];
  const thinResult = generateEditorialArticle({
    title: 'Agencies adjust annual consumer credit exemption thresholds',
    summary: 'Annual CPI-W adjustment to consumer credit rules.',
    cleanDescription: thin110Facts.join(' '),
    category: 'global-stock-market',
    sourceName: 'US Federal Reserve',
    sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/test-thin.htm',
    publishedAt: '2026-12-06T10:00:00.000Z',
    officialSource: true,
    researchBundle: {
      primaryFacts: thin110Facts,
      supportingSources: [],
      backgroundContexts: [{ entity: 'Federal Reserve', extract: 'The Federal Reserve System is the central banking system of the United States created in 1913.', url: 'https://en.wikipedia.org/wiki/Federal_Reserve' }],
    },
  });
  assert.equal(thinResult.editorialStatus, 'rejected', 'Thin <150-word primary sources must not be padded to 300w');
  assert.equal(thinResult.holdForReview, true);
});

test('Phase 8 word counting boundaries (299 vs 300 vs 900), exclusions, primary-evidence rules, and keyTakeaways uniqueness', () => {
  const makeUniqueWords = (count, topic = 'supervisory') =>
    Array.from({ length: count }, (_, idx) => {
      if (idx % 20 === 19) return `${topic}rule${idx}.`;
      return `${topic}term${idx}`;
    }).join(' ');

  const validTakeaways = [
    'Supervisory directives establish quarterly capital adequacy reporting schedules across domestic regulated banks.',
    'Regulated lenders must verify sovereign liquidity buffers under updated statutory reserve compliance frameworks.',
    'Regional credit institutions will implement automated settlement disclosures beginning next fiscal cycle.',
  ];

  const baseInput = {
    title: 'Central bank supervision framework sets domestic bank reporting standards',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=77001',
    hasSufficientPrimaryEvidence: true,
    primaryWordCount: 180,
    primaryFactCount: 6,
  };

  // Inject matching terms into body so summary grounding matches
  const sharedIntro =
    'Supervisory directives establish quarterly capital adequacy reporting schedules across domestic regulated banks and lenders verifying sovereign liquidity buffers under statutory compliance frameworks for regional credit settlement disclosures.';

  const buildBodyWithExactWords = (targetWords) => {
    const introCount = countWords(sharedIntro);
    const needed = targetWords - introCount;
    return [
      { heading: 'What Happened?', paragraphs: [sharedIntro] },
      { heading: 'Key Details and Provisions', paragraphs: [makeUniqueWords(needed, 'bank')] },
    ];
  };

  // 299 words rejected (holdable)
  const res299 = evaluateArticleQuality({
    ...baseInput,
    articleSections: buildBodyWithExactWords(299),
    keyTakeaways: validTakeaways,
  });
  assert.equal(res299.status, 'rejected');
  assert.equal(res299.holdable, true);
  assert.equal(res299.wordCount, 299);

  // 300 words accepted
  const res300 = evaluateArticleQuality({
    ...baseInput,
    articleSections: buildBodyWithExactWords(300),
    keyTakeaways: validTakeaways,
  });
  assert.equal(res300.status, 'enriched');
  assert.equal(res300.wordCount, 300);

  // 900 words accepted
  const res900 = evaluateArticleQuality({
    ...baseInput,
    articleSections: buildBodyWithExactWords(900),
    keyTakeaways: validTakeaways,
  });
  assert.equal(res900.status, 'enriched');
  assert.equal(res900.wordCount, 900);

  // Wikipedia, generic template filler, summary section, contact/footer text, and duplicate paragraphs excluded from count
  const body250 = buildBodyWithExactWords(250);
  const inflatedSections = [
    ...body250,
    { heading: 'Background and Context', paragraphs: ['Public reference documentation notes: ' + makeUniqueWords(80, 'wiki')] },
    { heading: 'Conclusion', paragraphs: ['Clear primary guidance from the regulator shapes institutional operations across the economy. ' + makeUniqueWords(60, 'tpl')] },
    { heading: 'Summary: Key Takeaways', paragraphs: [makeUniqueWords(70, 'sum')] },
    { heading: 'Regulatory Scope', paragraphs: ['For media inquiries contact press@rbi.org.in Phone no: 022-22660502. ' + makeUniqueWords(60, 'foot')] },
    { heading: 'Extra Section', paragraphs: [sharedIntro] },
  ];
  assert.equal(countMeaningfulBodyWords(inflatedSections), 250, 'Non-body sections/boilerplate/Wikipedia/duplicates must not inflate word count');

  const inflatedGate = evaluateArticleQuality({
    ...baseInput,
    articleSections: inflatedSections,
    keyTakeaways: validTakeaways,
  });
  assert.equal(inflatedGate.status, 'rejected', 'Inflated 250w body must fail 300w gate despite Wikipedia/template/summary/footer/duplicates');
  assert.equal(inflatedGate.wordCount, 250);

  // Primary words < 150 rejected even when body has >= 300 words; facts < 5 rejected cleanly
  const lowPrimary = evaluateArticleQuality({
    ...baseInput,
    primaryWordCount: 149,
    primaryFactCount: 6,
    articleSections: buildBodyWithExactWords(320),
    keyTakeaways: validTakeaways,
  });
  assert.equal(lowPrimary.status, 'rejected');
  assert.equal(lowPrimary.holdable, true);

  const fewFacts = evaluateArticleQuality({
    ...baseInput,
    primaryWordCount: 200,
    primaryFactCount: 4,
    articleSections: buildBodyWithExactWords(320),
    keyTakeaways: validTakeaways,
  });
  assert.equal(fewFacts.status, 'rejected');
  assert.equal(fewFacts.holdable, true);

  // Ungrounded or duplicate summaries rejected cleanly
  const badSummary = validateKeyTakeaways(
    [
      'Astronomical space shuttle launches occurred across lunar craters yesterday.',
      'Marine biologists discovered coral reefs across arctic oceanic trenches.',
      'Volcanic magma shifted continental plates beneath alpine mountain chains.',
    ],
    { title: baseInput.title, bodyText: sharedIntro }
  );
  assert.equal(badSummary.valid, false);
  assert.ok(badSummary.errors.some((e) => e.startsWith('ungrounded_key_takeaway:')));

  const seenSet = new Set();
  assert.equal(
    validateKeyTakeaways(validTakeaways, { title: baseInput.title, bodyText: sharedIntro, seenSignatures: seenSet }).valid,
    true
  );
  const dupSummary = validateKeyTakeaways(validTakeaways, { title: baseInput.title, bodyText: sharedIntro, seenSignatures: seenSet });
  assert.equal(dupSummary.valid, false);
  assert.ok(dupSummary.errors.includes('non_unique_article_summary'));
});

test('quality gate catches duplicate paragraphs, repeated sentences, copied blocks, unsafe HTML, and prohibited stock-price content', () => {
  const repeatedPara = 'The regulator updated liquidity ratios across commercial lending institutions for fiscal reporting periods starting April.'.repeat(2);
  assert.equal(detectRepetition([repeatedPara, repeatedPara]).repeated, true);
  assert.equal(countWords('one two three four'), 4);

  const dupGate = evaluateArticleQuality({
    title: 'RBI updates commercial bank reserve framework',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/press-1',
    hasSufficientPrimaryEvidence: true,
    articleSections: [
      { heading: 'Overview', paragraphs: Array(6).fill('The regulator updated liquidity norms for banks with extended reporting timelines and strict governance.') },
    ],
  });
  assert.equal(dupGate.status, 'rejected', 'Duplicate paragraphs inflating word count must fail quality gate');

  const rawPara = 'This exact unedited source paragraph runs well past one hundred eighty characters without a single editorial change and describes commercial credit portfolio rules in full detail for regulatory reporting.';
  const copiedGate = evaluateArticleQuality({
    title: 'RBI releases commercial credit portfolio norms',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/press-2',
    rawSourceText: rawPara,
    hasSufficientPrimaryEvidence: true,
    articleSections: [
      { heading: 'What Happened?', paragraphs: [rawPara] },
    ],
  });
  assert.equal(copiedGate.status, 'rejected');
  assert.ok(copiedGate.issues.includes('copied_verbatim_source_paragraph'));

  const prohibitedGate = evaluateArticleQuality({
    title: 'Banking liquidity and market overview',
    sourceName: 'Test Publisher',
    sourceUrl: 'https://example.org/news',
    hasSufficientPrimaryEvidence: false,
    detailedSummary: ['Sensex up 450 pts as banking shares rally in late trade.'],
  });
  assert.equal(prohibitedGate.status, 'rejected');

  const xssGate = evaluateArticleQuality({
    title: 'Valid corporate disclosure headline',
    sourceName: 'Test Publisher',
    sourceUrl: 'https://example.org/news',
    hasSufficientPrimaryEvidence: false,
    detailedSummary: ['Corporate filing <script>alert(1)</script> notice.'],
  });
  assert.equal(xssGate.status, 'rejected');
});

test('runFeedIngestion automatically publishes approved enriched and brief articles while skipping unchanged re-runs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-phase7-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      {
        id: 'fed-press',
        name: 'US Federal Reserve',
        url: 'https://www.federalreserve.gov/feeds/press_all.xml',
        defaultCategory: 'banking-and-finance',
        region: 'Global',
        officialSource: true,
        enabled: true,
      },
    ]),
    'utf8'
  );

  const longStatements = [
    'The Federal Reserve Board announced finalized supervisory standards governing bank capital buffers across large financial institutions operating nationwide and maintaining domestic clearing operations.',
    'Under the revised framework, depository institutions exceeding threshold asset tiers must maintain supplementary operational liquidity reserves at quarterly measurement dates verified by treasury officers.',
    'Supervisors noted that the updated liquidity calculation aligns risk weighting with sovereign treasury collateral held in segregated custody accounts across regional clearing facilities.',
    'Regional banks below the threshold asset limit remain governed by simplified leverage reporting templates without additional quarterly filings or ancillary audit schedules.',
    'The Board emphasized that clear liquidity governance supports operational resilience during unexpected funding shifts across institutional money markets and overnight interbank settlement windows.',
    'Participating financial institutions are required to file internal treasury testing documentation ahead of the annual supervisory cycle with board risk committees.',
    'Stress-testing guidelines additionally specify liquidity horizon projections over thirty-day wholesale funding windows so institutions can validate unencumbered collateral buffers reliably.',
    'Supervisory examination manuals will reflect uniform liquidity buffer reconciliation procedures across interstate depository subsidiaries and federally chartered trust entities.',
    'Custodial institutions holding eligible high-quality liquid assets must reconcile settlement balances daily and document concentration limits across sovereign obligations.',
    'Implementation begins next fiscal quarter following final operational instructions distributed directly to regional Federal Reserve supervisory offices.',
    'Compliance committees across participating commercial institutions must certify quarterly liquidity reconciliation tables alongside custodial escrow account documentation.',
    'Treasury risk officers must align wholesale certificate issuance limits with updated board-approved balance-sheet contingency liquidity frameworks across branches.',
    'Offshore banking subsidiaries maintaining dollar clearing accounts remain subject to consolidated home-office liquidity buffer monitoring schedules during examinations.',
    'Supervisory directives confirm that institutions failing quarterly stress buffer tests must submit remediation capital plans within thirty business days.',
    'Custodial depositories holding high-grade sovereign collateral must file automated daily margin reconciliation records across federal reserve settlement accounts.',
    'Quarterly board audit disclosures must verify independent stress-testing validation metrics covering wholesale certificate rollover assumptions.',
    'Electronic filing systems at regional Federal Reserve supervisory centers will validate net stable funding ratios and liquid collateral coverage daily without manual reconciliation delays.',
    'Banking groups maintaining international settlement accounts must furnish certified statutory auditor opinions covering cross-border contingency liquidity credit lines semi-annually.',
    'Supervisory examination teams will coordinate transition readiness briefings for senior compliance executives prior to mandatory quarterly reporting activation.',
    'Public banking supervision committees reviewed institutional feedback from community lenders and credit unions before adopting the final measure.',
  ];

  const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Federal Reserve finalizes liquidity governance framework for commercial banks</title>
        <link>https://www.federalreserve.gov/newsevents/pressreleases/bcreg20261206a.htm</link>
        <description>${longStatements.slice(0, 2).join(' ')}</description>
        <pubDate>2026-12-06T12:00:00Z</pubDate>
      </item>
      <item>
        <title>Federal Reserve issues brief scheduling update for community bank forum</title>
        <link>https://www.federalreserve.gov/newsevents/pressreleases/other20261206b.htm</link>
        <description>Short administrative schedule announcement only.</description>
        <pubDate>2026-12-06T11:00:00Z</pubDate>
      </item>
    </channel></rss>`;

  const res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 0,
    researchOptions: { minDelayMs: 0, fetchWikipedia: false },
    fetchImpl: async (url) => {
      if (url.endsWith('/press_all.xml')) return new Response(feedXml, { status: 200 });
      if (url.endsWith('/robots.txt')) return new Response('Not Found', { status: 404 });
      if (url.includes('bcreg20261206a.htm')) {
        return new Response(
          `<html><body><div id="article">${longStatements.map((s) => `<p>${s}</p>`).join('')}</div></body></html>`,
          { status: 200 }
        );
      }
      return new Response('<html><body><div id="article"><p>Brief schedule update.</p></div></body></html>', { status: 200 });
    },
  });

  assert.equal(res.newlyPublished, 1, 'Only 300+ word enriched story may publish to published-news.json');
  assert.equal(res.heldForWordCount, 1, 'Short story under 300 words must be held in review queue');
  const enrichedItem = res.publishedOut.items.find((i) => i.title.includes('finalizes liquidity governance'));
  assert.ok(enrichedItem);
  assert.equal(enrichedItem.editorialStatus, 'enriched');
  assert.ok(enrichedItem.wordCount >= 300);
  assert.ok(Array.isArray(enrichedItem.keyTakeaways) && enrichedItem.keyTakeaways.length >= 3 && enrichedItem.keyTakeaways.length <= 5);
  assert.equal(res.publishedOut.items.some((i) => i.title.includes('brief scheduling update')), false);
  assert.ok(res.reviewOut.items.some((i) => i.title.includes('brief scheduling update')));

  // Unchanged re-run must not regenerate articles or commit diffs
  const repeat = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-07T10:00:00.000Z'),
    retries: 0,
    researchOptions: { minDelayMs: 0, fetchWikipedia: false },
    fetchImpl: async (url) => {
      if (url.endsWith('/press_all.xml')) return new Response(feedXml, { status: 200 });
      if (url.endsWith('/robots.txt')) return new Response('Not Found', { status: 404 });
      return new Response('', { status: 200 });
    },
  });
  assert.equal(repeat.changed, false);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('local PDF extractor validates signatures, rejects invalid/scanned PDFs, and extracts SEBI iframe PDF links', async () => {
  const notPdf = await extractPdfTextFromBuffer(Buffer.from('<html>Not a PDF document</html>'));
  assert.equal(notPdf.ok, false);
  assert.equal(notPdf.reason, 'invalid_pdf_signature');

  const scannedFakePdf = await extractPdfTextFromBuffer(Buffer.from('%PDF-1.4\n%%EOF\n' + ' '.repeat(64)));
  assert.equal(scannedFakePdf.ok, false);

  const sebiHtml = `<iframe src="../../../web/?file=https://www.sebi.gov.in/sebi_data/attachdocs/dec-2026/1796746467797.pdf"></iframe>`;
  const pdfLinks = extractOfficialPdfLinksFromHtml(
    sebiHtml,
    'https://www.sebi.gov.in/media-and-notifications/press-releases/dec-2026/test.html',
    { 'www.sebi.gov.in': { pdfFetchAllowed: true } }
  );
  assert.deepEqual(pdfLinks, ['https://www.sebi.gov.in/sebi_data/attachdocs/dec-2026/1796746467797.pdf']);
});

test('held official items qualifying under 300-word standard are promoted with original timestamps and distinct summaries', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-phase8-held-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const reviewPath = path.join(tmpDir, 'review-queue.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');
  const healthPath = path.join(tmpDir, 'feed-health.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      {
        id: 'rbi-notifications',
        name: 'Reserve Bank of India (Notifications)',
        url: 'https://www.rbi.org.in/notifications_rss.xml',
        defaultCategory: 'banking-and-finance',
        region: 'India',
        officialSource: true,
        enabled: true,
      },
    ]),
    'utf8'
  );

  const qualifyingFacts = [
    'The Reserve Bank of India amended foreign exchange debt instrument regulations covering overseas portfolio investments across corporate bond markets.',
    'Authorized dealer Category I banks must report daily debt allocation inflows and settlement utilization totals to central monitoring portals.',
    'Foreign portfolio investors utilizing voluntary retention routes must hold minimum capital allocations above 75 per cent for three years.',
    'Custodian banks administering clearing accounts are directed to verify statutory investment concentration ceilings before confirming primary subscriptions.',
    'Updated compliance reporting formats become effective from January 15 across domestic depository participants and scheduled clearing members.',
    'Scheduled lenders must audit collateral custody pledges every quarter and reconcile foreign currency repatriation disclosures systematically.',
    'Market intermediaries must maintain three-year digital audit trails recording coupon settlement disbursements and debt maturity extensions.',
    'Regulatory circulars clarify transitional procedures covering legacy debt instruments allotted before revised allocation limits took force.',
    'Exemption clauses remain preserved for sovereign supranational institutional debt instruments guaranteed under statutory bilateral frameworks.',
    'Supervised domestic custodian participants may seek operational clarifications from regional foreign exchange departments prior to quarterly submission.',
    'Depositories processing institutional secondary debt transfers must tag qualified foreign investor accounts under distinct statutory identifiers daily.',
    'Treasury governance boards across scheduled banks must certify consolidated overseas borrowing compliance statements during semi-annual board reviews.',
    'Designated monitoring agencies will reconcile daily debt ceiling utilization statistics across electronic clearing settlement platforms nationwide.',
    'External statutory auditors must validate overseas debt allocation ledgers and reserve retention certificates across annual financial audit cycles.',
  ];

  // Seed review-queue with one qualifying 320w item held under old schema and one ultra-thin 40w item
  await fs.writeFile(
    reviewPath,
    JSON.stringify({
      schemaVersion: '1.0',
      updatedAt: '2026-12-06T08:00:00.000Z',
      totalItems: 2,
      items: [
        {
          id: 'held-qualifying-1',
          slug: '2026-12-05-rbi-fema-debt-amendment',
          title: 'RBI amends Foreign Exchange Management debt instrument regulations',
          summary: qualifyingFacts.join(' '),
          sourceId: 'rbi-notifications',
          sourceName: 'Reserve Bank of India (Notifications)',
          sourceUrl: 'https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=12999',
          officialSource: true,
          category: 'banking-and-finance',
          publishedAt: '2026-12-05T09:15:00.000Z',
          wordCount: 280,
          reason: 'below_min_word_count:280',
          heldAt: '2026-12-06T08:00:00.000Z',
        },
        {
          id: 'held-still-thin',
          slug: '2026-12-05-rbi-thin-notice',
          title: 'RBI schedules brief holiday clearing settlement adjustment notice',
          summary: 'RBI announced a brief holiday clearing adjustment for commercial banks.',
          sourceId: 'rbi-notifications',
          sourceName: 'Reserve Bank of India (Notifications)',
          sourceUrl: 'https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=13000',
          officialSource: true,
          category: 'banking-and-finance',
          publishedAt: '2026-12-05T10:00:00.000Z',
          wordCount: 30,
          reason: 'insufficient_primary_evidence_for_500_words',
          heldAt: '2026-12-06T08:00:00.000Z',
        },
      ],
    }),
    'utf8'
  );

  // Live RSS feed publishes a distinct new SEC/ECB-like announcement too, verifying per-article distinct takeaways
  const liveFacts = [
    'Reserve Bank of India issued supervisory cyber resilience guidelines covering payment system operators and urban cooperative clearing houses.',
    'Regulated payment operators must deploy real-time incident detection logs covering core retail settlement switches and API gateways.',
    'Senior information security officers must submit quarterly penetration test certifications directly to central payment oversight departments.',
    'Disaster recovery drills testing secondary settlement site switchover within two hours become mandatory biannually across Tier 1 operators.',
    'Customer fraud liability reporting windows require preliminary breach notifications within six hours of detecting unauthorized ledger access.',
    'Cloud infrastructure service contracts must incorporate statutory supervisory audit access clauses and domestic data residency commitments.',
    'Board audit committees at urban co-operative banks must review vendor concentration risk registers ahead of annual system certifications.',
    'Operators failing mandatory uptime continuity benchmarks face progressive supervisory transaction caps until verified remediation completes.',
    'Implementation phases run through March 31 for multi-tier domestic payment switching hubs nationwide.',
    'Participating clearing networks must test real-time cryptographic settlement failover protocols quarterly with supervised correspondent banks.',
    'Independent security assessors accredited under statutory digital standards must audit access control matrices annually across settlement nodes.',
    'Network liquidity administrators must document emergency batch clearing contingencies covering bilateral interbank settlement disruptions nationwide.',
    'Regional supervision departments will publish technical onboarding checklists assisting smaller urban cooperative lenders during phased compliance migration.',
  ];
  const liveXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>RBI sets updated cyber resilience guidelines for payment system operators</title>
        <link>https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=13055</link>
        <description>${liveFacts.join(' ')}</description>
        <pubDate>2026-12-07T04:00:00Z</pubDate>
      </item>
    </channel></rss>`;

  const res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    reviewPath,
    statusPath,
    healthPath,
    now: new Date('2026-12-07T06:00:00.000Z'),
    retries: 0,
    enableResearch: false,
    fetchImpl: async () => new Response(liveXml, { status: 200 }),
  });

  assert.equal(res.publishedOut.items.length, 2, 'Live qualifying item AND held qualifying item should publish');
  const promoted = res.publishedOut.items.find((i) => i.id === 'held-qualifying-1');
  const fresh = res.publishedOut.items.find((i) => i.sourceUrl.includes('Id=13055'));
  assert.ok(promoted, 'Previously held ~320w item must be promoted under 300w standard');
  assert.equal(promoted.publishedAt, '2026-12-05T09:15:00.000Z', 'Original publication date must be preserved');
  assert.ok(promoted.wordCount >= 300);
  assert.ok(fresh);
  assert.notEqual(promoted.keyTakeaways.join(' '), fresh.keyTakeaways.join(' '), 'Distinct articles must receive different summaries');
  assert.equal(res.reviewOut.items.some((r) => r.id === 'held-qualifying-1'), false, 'Promoted item must be removed from review queue');
  assert.ok(res.reviewOut.items.some((r) => r.id === 'held-still-thin'), 'Truly thin item must remain in review queue');

  await fs.rm(tmpDir, { recursive: true, force: true });
});
