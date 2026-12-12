import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { categorizeStory, extractTags } from '../scripts/fetch-news/categorize.mjs';
import { canonicalizeUrl, jaccardSimilarity, isDuplicateStory } from '../scripts/fetch-news/dedupe.mjs';
import { filterStoryContent } from '../scripts/fetch-news/filter-content.mjs';
import {
  parseFeedXml,
  parseFederalRegisterJson,
  parseNseJson,
  parsePublicationDate,
  stripHtml,
  truncateSummary,
  validateHttpUrl,
  validatePublicationDate,
  runFeedIngestion,
} from '../scripts/fetch-news/fetch-feeds.mjs';
import {
  generateDetailedSummary,
  computeSummaryFingerprint,
  splitIntoSentences,
} from '../scripts/fetch-news/summarize.mjs';
import { validateJsonFiles } from '../scripts/validate-content/validate.mjs';

function makeRichDescription(topicLabel, uid = 1) {
  return [
    `${topicLabel} formally notified updated regulatory operational norms under supervisory docket ML-${uid} across domestic financial and corporate operations.`,
    `The comprehensive framework applies directly to scheduled institutions, corporate treasuries, audit firms, and registered clearing entities operating under benchmark reference ${uid * 13}.`,
    `Compliance teams at covered organizations must document internal liquidity buffers, sovereign collateral valuation procedures, and electronic audit trails during quarterly board committee reviews.`,
    `Supervisory filings submitted through official regulatory gateways now require structured disclosures covering capital adequacy obligations, counterparty concentration thresholds, and custodial segregation.`,
    `Participating entities operating below statutory asset limits retain streamlined reporting templates without redundant semi-annual third-party verification schedules.`,
    `Intermediaries managing institutional client escrow accounts must reconcile settlement balances daily under revised risk governance and operational accountability standards.`,
    `Industry associations reviewed draft technical provisions ahead of publication to align implementation timelines neatly with statutory annual financial audit cycles.`,
    `Central depositories, clearing corporations, and registrar participants will upgrade digital reporting interfaces prior to the next regulatory compliance window.`,
    `Senior risk committees are formally expected to certify internal control readiness in accordance with updated statutory disclosure and capital governance mandates.`,
    `Detailed operational appendices outlining reporting schemas, submission deadlines, and officer responsibilities remain accessible via the regulator notification portal reference ${uid}.`,
    `Examiners emphasized that uniform prudential recordkeeping strengthens transparency across wholesale payment settlement windows and corporate debt issuance channels.`,
    `Independent directors overseeing financial reporting committees received additional guidance governing related-party contract verification and vendor governance disclosures.`,
    `Regional administrative offices will host structured consultative workshops helping institutional compliance officers transition legacy reporting workflows smoothly.`,
    `Auditors reviewing semi-annual compliance filings must attest that asset-liability maturity mismatches comply strictly with approved board tolerance bands.`,
    `Custodial trustees holding statutory reserve securities must publish quarterly verification statements confirming unencumbered asset balances across domestic depository ledgers.`,
    `Offshore branches of domestic financial institutions remain subject to consolidated home-country liquidity reporting schedules submitted to supervisory examination desks.`,
    `Electronic filing portals will validate cryptographic digital signatures, entity identifiers, and reconciliation totals prior to acknowledging statutory submission receipts.`,
    `Transitional grace provisions allow smaller cooperative lenders ninety calendar days to upgrade legacy accounting software modules to match revised reporting formats.`,
    `Board risk committees must maintain written contingency funding protocols documenting collateral valuation haircuts across domestic sovereign debt portfolios.`,
    `Supervisory audit logs covering intraday clearing settlement accounts must remain archived electronically for seven fiscal years under regulatory inspection rules.`,
    `Designated compliance officers must notify supervisory departments promptly of any material breach of quarterly liquidity coverage ratios or custodial limits.`,
    `Interbank clearing houses will distribute updated message validation schemas aligned with real-time settlement cutoff schedules across regional branches.`,
    `Further transitional guidance addressing legacy institutional contracts and cross-entity custodial arrangements will be circulated ahead of the effective implementation quarter.`,
  ].join(' ');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const FIXED_NOW = new Date('2026-12-07T06:00:00.000Z');

test('categorizeStory maps financial headlines with word-boundary precision', () => {
  assert.equal(
    categorizeStory('ABC Infra files DRHP with SEBI for Rs 1,200 crore IPO', ''),
    'ipo-news'
  );
  assert.equal(
    categorizeStory('RBI keeps repo rate unchanged at MPC meeting; banking liquidity steady', ''),
    'banking-and-finance'
  );
  assert.equal(
    categorizeStory('Q3 net profit rises 18% YoY on strong operating margins', ''),
    'company-results'
  );
  assert.equal(
    categorizeStory('India CPI inflation eases while GST collections stay resilient', ''),
    'economy'
  );
  // Ensure "AI" does not match inside "retail" or "paid"
  assert.equal(
    categorizeStory('Retail banking credit growth paid off in rural branches', '', 'banking-and-finance'),
    'banking-and-finance'
  );
});

test('extractTags returns editorial topic tags without stock-price dependencies', () => {
  const tags = extractTags('RBI policy update and SEBI corporate governance circular on IPO filings', '');
  assert.ok(tags.includes('RBI'));
  assert.ok(tags.includes('SEBI'));
  assert.ok(tags.includes('IPO'));
  assert.ok(tags.includes('Corporate Governance'));
});

test('dedupe canonicalizes tracking params, preserves meaningful query params, and detects similar titles', () => {
  assert.equal(
    canonicalizeUrl('https://example.com/news/rbi-update/?utm_source=rss&utm_medium=feed'),
    'https://example.com/news/rbi-update'
  );
  assert.equal(
    canonicalizeUrl('https://pib.gov.in/PressReleasePage.aspx?PRID=202601&utm_source=rss'),
    'https://pib.gov.in/pressreleasepage.aspx?prid=202601'
  );

  const existing = [
    {
      title: 'RBI keeps repo rate unchanged in latest monetary policy review',
      sourceUrl: 'https://rbi.org.in/press/123',
    },
  ];

  assert.equal(
    isDuplicateStory(
      {
        title: 'RBI keeps repo rate unchanged in latest monetary policy review!',
        sourceUrl: 'https://other-site.example/rbi-policy',
      },
      existing
    ),
    true
  );

  assert.ok(
    jaccardSimilarity('Infosys announces cloud partnership', 'SEBI issues mutual fund circular') < 0.5
  );
});

test('stripHtml prevents HTML-entity tag resurrection and strips scripts/styles/handlers', () => {
  const malicious = [
    'Hello &lt;script&gt;alert(1)&lt;/script&gt; world',
    '&lt;img src=x onerror=alert(1)&gt;',
    '&#60;svg onload=alert(1)&#62;',
    '<style>body{display:none}</style>',
    '<a href="javascript:alert(1)" onclick="steal()">Read</a>',
    'Amount &#8377;500 crore [email&#160;protected]',
  ].join(' ');

  const cleaned = stripHtml(malicious);
  assert.ok(!cleaned.includes('<'), 'Cleaned output must never contain <');
  assert.ok(!cleaned.includes('>'), 'Cleaned output must never contain >');
  assert.ok(!/script|onerror|onload|javascript:/i.test(cleaned), `Unsafe residue found: ${cleaned}`);
  assert.ok(cleaned.includes('Hello'));
  assert.ok(cleaned.includes('world'));
  assert.ok(cleaned.includes('Read'));
  assert.ok(cleaned.includes('₹500 crore'));
  assert.ok(!cleaned.includes('email'));
});

test('validateHttpUrl accepts only well-formed http/https URLs and repairs SEBI double prefixes', () => {
  assert.equal(validateHttpUrl('https://www.rbi.org.in/press.xml'), 'https://www.rbi.org.in/press.xml');
  assert.equal(validateHttpUrl('http://pib.gov.in/RssMain.aspx?ModId=6'), 'http://pib.gov.in/RssMain.aspx?ModId=6');
  assert.equal(
    validateHttpUrl('https://www.sebi.gov.in/https://www.sebi.gov.in/sebi_data/order.pdf'),
    'https://www.sebi.gov.in/sebi_data/order.pdf'
  );
  assert.equal(
    validateHttpUrl('https://www.ecb.europa.eu//press/inter/2026.html'),
    'https://www.ecb.europa.eu/press/inter/2026.html'
  );
  assert.equal(parsePublicationDate('08-Dec-2026 22:59:47')?.toISOString(), '2026-12-08T17:29:47.000Z');
  assert.equal(validateHttpUrl('javascript:alert(1)'), null);
  assert.equal(validateHttpUrl('data:text/html,<script>'), null);
  assert.equal(validateHttpUrl('ftp://example.com/feed.xml'), null);
  assert.equal(validateHttpUrl('not a url'), null);
});

test('validatePublicationDate parses RFC 2822, ISO 8601, and SEBI formats while rejecting impossible dates', () => {
  assert.equal(validatePublicationDate('', { now: FIXED_NOW }).reason, 'missing_publication_date');
  assert.equal(validatePublicationDate(null, { now: FIXED_NOW }).reason, 'missing_publication_date');
  assert.equal(validatePublicationDate('not-a-date', { now: FIXED_NOW }).reason, 'invalid_publication_date');
  assert.equal(
    validatePublicationDate('2026-12-08T12:00:00Z', { now: FIXED_NOW }).reason,
    'future_publication_date'
  );
  assert.equal(
    validatePublicationDate('2026-11-01T10:00:00Z', { now: FIXED_NOW, maxAgeDays: 14 }).reason,
    'stale_story_age'
  );

  // Impossible calendar dates must be rejected cleanly (no Date rollover)
  for (const impossible of [
    '2026-02-29T10:00:00Z',
    '2026-02-30',
    '2026-13-01',
    '31 Apr, 2026 +0530',
    '99 Dec, 2026 +0530',
    '06 Dec 2026 25:00:00 +0530',
  ]) {
    assert.equal(
      validatePublicationDate(impossible, { now: FIXED_NOW }).reason,
      'invalid_publication_date',
      `Impossible date must be rejected: "${impossible}"`
    );
  }

  // Valid leap-year date parses accurately
  const leap = parsePublicationDate('2024-02-29T10:00:00Z');
  assert.equal(leap?.toISOString(), '2024-02-29T10:00:00.000Z');

  // SEBI documented RSS date formats
  const sebiItemDate = validatePublicationDate('04 Dec, 2026 +0530', { now: FIXED_NOW, maxAgeDays: 14 });
  assert.equal(sebiItemDate.valid, true);
  assert.equal(sebiItemDate.iso, '2026-12-03T18:30:00.000Z');

  const sebiFullDate = validatePublicationDate('06 Dec 2026 22:00:05 +0530', { now: FIXED_NOW, maxAgeDays: 14 });
  assert.equal(sebiFullDate.valid, true);
  assert.equal(sebiFullDate.iso, '2026-12-06T16:30:05.000Z');

  const valid = validatePublicationDate('Sun, 06 Dec 2026 10:00:00 GMT', { now: FIXED_NOW, maxAgeDays: 14 });
  assert.equal(valid.valid, true);
  assert.equal(valid.iso, '2026-12-06T10:00:00.000Z');
});

test('filterStoryContent blocks prohibited stock-price, index, chart, and gainer/loser items', () => {
  const prohibitedSamples = [
    'Top gainers and losers today on Dalal Street',
    'Concurrent gainers: 4 stocks gain for 5 days in a row',
    'Weekly Winners! 7 Nifty 500 stocks delivered double-digit returns of up to 24%',
    'Infosys share price today: IT major hits 52-week high',
    'Divis Laboratories among 4 stocks hitting 52-week highs; stock rallies up to 27% in a month',
    'Why IBM shares are surging amid growing encryption concerns',
    'Indian equities may rebound in 2027, Nifty 50 seen at 28,500 as earnings growth accelerates',
    'Sensex surges 450 points, Nifty 50 closes at 24,500',
    'Nifty 50 ends higher as banking stocks rally',
    'Brokerage sets target price of Rs 1,850 for HDFC Bank',
    'Technical chart shows bullish candlestick breakout and RSI divergence',
    'Stocks to buy today: 5 intraday calls with stop-loss',
    'Shares of ABC Corp jump 8.5% in afternoon session',
  ];

  for (const title of prohibitedSamples) {
    const res = filterStoryContent({ title, summary: '' });
    assert.equal(res.allowed, false, `Expected rejection for: "${title}"`);
  }
});

test('filterStoryContent allows legitimate corporate, IPO, earnings, regulatory, and macro news', () => {
  const allowedSamples = [
    'Tata Motors reports Q3 net profit growth on higher commercial vehicle demand',
    'ABC Logistics files DRHP with SEBI for upcoming mainboard IPO',
    'SEBI introduces revised corporate governance disclosure norms for listed companies',
    'Reliance Industries board approves strategic acquisition in renewable energy',
    'RBI Monetary Policy Committee emphasizes inflation vigilance and banking liquidity',
    'Ministry of Finance releases monthly GST revenue collection figures',
    'HDFC Bank publishes annual report highlighting rural branch expansion',
    'Infosys announces multi-year cloud transformation partnership and leadership update',
    'BSE corporate announcement: Larsen & Toubro wins infrastructure contract',
  ];

  for (const title of allowedSamples) {
    const res = filterStoryContent({ title, summary: 'Detailed official corporate announcement and operational context.' });
    assert.equal(res.allowed, true, `Expected allowance for: "${title}" (rejected by ${res.reason})`);
  }
});

test('parseFeedXml parses RSS 2.0, RDF, and Atom feeds and rejects undated/unsafe items', () => {
  const longDesc = 'A'.repeat(350);
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Test Feed</title>
        <item>
          <title><![CDATA[RBI issues updated NBFC liquidity guidelines &amp; compliance notes]]></title>
          <link>https://www.rbi.org.in/press/2026-nbfc</link>
          <description>&lt;p&gt;${longDesc}&lt;/p&gt;</description>
          <pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate>
        </item>
        <item>
          <title>Undated item should be rejected</title>
          <link>https://www.rbi.org.in/press/undated</link>
        </item>
        <item>
          <title>Unsafe link scheme</title>
          <link>javascript:alert(1)</link>
          <pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate>
        </item>
      </channel>
    </rss>`;

  const source = { id: 'rbi-press', name: 'RBI', defaultCategory: 'banking-and-finance', region: 'India', officialSource: true };
  const { items, rejected } = parseFeedXml(rssXml, source, { now: FIXED_NOW });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'RBI issues updated NBFC liquidity guidelines & compliance notes');
  assert.ok(items[0].summary.length <= 220);
  assert.ok(items[0].summary.endsWith('...'));
  assert.equal(rejected.length, 2);

  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Federal Reserve releases monetary policy minutes</title>
        <link rel="alternate" href="https://federalreserve.gov/newsevents/pressreleases/2026.htm" />
        <summary>Summary of global central bank policy discussion.</summary>
        <updated>2026-12-06T12:00:00Z</updated>
      </entry>
    </feed>`;

  const atomRes = parseFeedXml(
    atomXml,
    { id: 'fed', name: 'Fed', defaultCategory: 'global-stock-market', region: 'Global' },
    { now: FIXED_NOW }
  );
  assert.equal(atomRes.items.length, 1);
  assert.equal(atomRes.items[0].category, 'global-stock-market');
  assert.equal(truncateSummary('Short text', 220), 'Short text');
});

test('runFeedIngestion auto-publishes eligible stories, enforces rolling cap, and isolates feed failures', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-pipeline-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      {
        id: 'blocked-source',
        name: 'Blocked Publisher',
        url: 'https://blocked.example/rss',
        defaultCategory: 'business-news',
        region: 'India',
        officialSource: true,
        enabled: true,
      },
      {
        id: 'official-source',
        name: 'SEBI',
        url: 'https://sebi.example/rss',
        defaultCategory: 'indian-stock-market',
        region: 'India',
        officialSource: true,
        enabled: true,
      },
    ]),
    'utf8'
  );

  const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>SEBI updates IPO disclosure timeline for mainboard issuers</title>
        <link>https://sebi.example/circular-1</link>
        <description>${makeRichDescription('SEBI primary market division', 101)}</description>
        <pubDate>Sun, 06 Dec 2026 11:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Top gainers today: 5 stocks surge 10%</title>
        <link>https://sebi.example/prohibited</link>
        <pubDate>Sun, 06 Dec 2026 11:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Ministry of Finance announces digital customs reform for exporters</title>
        <link>https://sebi.example/circular-2</link>
        <description>${makeRichDescription('Ministry of Finance customs desk', 102)}</description>
        <pubDate>Sun, 06 Dec 2026 09:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Corporate governance framework review issued by regulator</title>
        <link>https://sebi.example/circular-3</link>
        <description>${makeRichDescription('Corporate governance committee', 103)}</description>
        <pubDate>Sun, 06 Dec 2026 08:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;

  const res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    maxPublishedItems: 2,
    retries: 0,
    fetchImpl: async (url) => {
      if (url.includes('blocked.example')) {
        return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
      }
      return new Response(feedXml, { status: 200 });
    },
  });

  assert.equal(res.newlyPublished, 3);
  assert.equal(res.changed, true);
  assert.equal(res.publishedOut.items.length, 2, 'Rolling cap must enforce maxPublishedItems=2');
  assert.equal(res.publishedOut.items[0].publishedAutomatically, true);
  assert.equal(res.statusOut.feeds[0].status, 'error');
  assert.equal(res.statusOut.feeds[0].httpStatus, 403);
  assert.equal(res.statusOut.feeds[1].status, 'ok');
  assert.equal(res.statusOut.feeds[1].httpStatus, 200);
  assert.equal(res.statusOut.feeds[1].eligibleCount, 3);
  assert.equal(res.statusOut.feeds[1].rejectedCount, 1);

  // Repeat identical run: must report changed=false and avoid unnecessary writes/commits
  const repeatRes = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-07T10:00:00.000Z'),
    maxPublishedItems: 2,
    retries: 0,
    fetchImpl: async (url) => {
      if (url.includes('blocked.example')) {
        return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
      }
      return new Response(feedXml, { status: 200 });
    },
  });
  assert.equal(repeatRes.newlyPublished, 0);
  assert.equal(repeatRes.changed, false, 'Identical repeat run must not produce timestamp-only diffs');
  assert.equal(repeatRes.publishedOut.updatedAt, FIXED_NOW.toISOString());

  // Outage run: previously published stories MUST remain preserved when feeds fail
  const outageRes = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-07T14:00:00.000Z'),
    maxPublishedItems: 2,
    retries: 0,
    fetchImpl: async () => new Response('Unavailable', { status: 503, statusText: 'Service Unavailable' }),
  });
  assert.equal(outageRes.publishedOut.items.length, 2, 'Outage must never erase previously published stories');

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('runFeedIngestion enforces the default 200-story rolling cap on large feeds', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-cap200-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      {
        id: 'bulk-official',
        name: 'Official Press',
        url: 'https://official.example/rss',
        defaultCategory: 'economy',
        region: 'India',
        officialSource: true,
        enabled: true,
      },
    ]),
    'utf8'
  );

  const sectors = ['Aviation', 'Railways', 'Logistics', 'Textiles', 'Pharma', 'Banking', 'Energy', 'Telecom', 'Retail', 'Steel', 'Chemicals', 'Ports', 'Agriculture', 'Housing', 'Software'];
  const actions = ['approval', 'framework', 'modernization', 'compliance', 'audit', 'expansion', 'guidelines', 'infrastructure', 'export', 'licensing', 'procurement', 'governance', 'digitalization', 'subsidiary'];
  const buildBatchXml = (start, end, dayStr) => {
    const items = [];
    for (let i = start; i <= end; i += 1) {
      const idxInDay = i - start + 1;
      const mins = String(idxInDay % 60).padStart(2, '0');
      const hrs = String(Math.floor(idxInDay / 60)).padStart(2, '0');
      const sec = sectors[i % sectors.length];
      const act = actions[Math.floor(i / sectors.length) % actions.length];
      items.push(`<item>
        <title>${sec} ${act} bulletin code${i} alpha${i * 7} issued by ministry</title>
        <link>https://official.example/item-${i}</link>
        <description>${makeRichDescription(`${sec} ${act} authority`, i)}</description>
        <pubDate>2026-12-${dayStr}T${hrs}:${mins}:00Z</pubDate>
      </item>`);
    }
    return `<rss version="2.0"><channel>${items.join('')}</channel></rss>`;
  };

  const batch1Res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-05T23:00:00.000Z'),
    retries: 0,
    fetchImpl: async () => new Response(buildBatchXml(1, 105, '05'), { status: 200 }),
  });
  assert.equal(batch1Res.newlyPublished, 105);

  const batch2Res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 0,
    fetchImpl: async () => new Response(buildBatchXml(106, 210, '06'), { status: 200 }),
  });

  assert.equal(batch2Res.newlyPublished, 105);
  assert.equal(batch2Res.publishedOut.items.length, 200, 'Default 200-story maximum must be strictly enforced');
  assert.ok(batch2Res.publishedOut.items.every((item) => item.editorialStatus === 'enriched' && item.wordCount >= 300 && item.wordCount <= 900 && Array.isArray(item.keyTakeaways) && item.keyTakeaways.length >= 3));
  assert.ok(batch2Res.publishedOut.items.every((item) => item.image && item.image.startsWith('/images/')));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('Source registries have valid HTTP/HTTPS URLs and zero duplicate feed URLs', async () => {
  const newsSources = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'scripts', 'fetch-news', 'sources.json'), 'utf8')
  );
  const discSources = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'scripts', 'disclosures', 'disclosure-sources.json'), 'utf8')
  );

  const seen = new Set();
  for (const s of newsSources) {
    assert.ok(validateHttpUrl(s.url), `Invalid feed URL in sources.json: ${s.url}`);
    const canon = canonicalizeUrl(s.url);
    assert.equal(seen.has(canon), false, `Duplicate URL in sources.json: ${s.url}`);
    seen.add(canon);
  }

  for (const d of discSources) {
    if (d.url) {
      assert.ok(validateHttpUrl(d.url), `Invalid feed URL in disclosure-sources.json: ${d.url}`);
      assert.equal(seen.has(canonicalizeUrl(d.url)), false, `Duplicate feed URL across registries: ${d.url}`);
    }
  }
});

test('generateDetailedSummary creates 1-2 factual paragraphs from permitted descriptions without fabrication', () => {
  const rich = generateDetailedSummary({
    title: 'RBI tightens co-lending disclosure guidelines for banks and NBFCs',
    cleanDescription:
      'The Reserve Bank of India directed scheduled commercial banks and non-banking finance companies to standardize customer disclosures under co-lending agreements. Lenders must report partner-level exposure quarterly starting next fiscal year. The framework aims to improve operational transparency and supervisory oversight across retail credit portfolios. Read more on RBI portal <script>alert(1)</script>.',
    sourceName: 'Reserve Bank of India',
    category: 'rbi',
    tags: ['RBI', 'NBFC', 'Banking'],
    officialSource: true,
    publishedAt: '2026-12-06T10:00:00.000Z',
  });

  assert.equal(rich.summaryQuality, 'detailed');
  assert.equal(rich.detailedSummary.length, 2);
  assert.ok(!rich.detailedSummary.join(' ').includes('Read more'));
  assert.ok(!rich.detailedSummary.join(' ').includes('<script>'));
  assert.ok(rich.detailedSummary[0].includes('Reserve Bank of India'));
  assert.ok(rich.detailedSummary[1].includes('operational transparency'));

  const brief = generateDetailedSummary({
    title: 'Federal Reserve announces community bank supervision workshop',
    cleanDescription: 'The Federal Reserve will host its annual community banking conference in October for regional institutions.',
    sourceName: 'Federal Reserve',
    category: 'global-markets',
    tags: ['Fed'],
    officialSource: true,
    publishedAt: '2026-12-06T10:00:00.000Z',
  });
  assert.equal(brief.summaryQuality, 'brief');
  assert.equal(brief.detailedSummary.length, 1);
  assert.ok(brief.detailedSummary[0].includes('community banking conference'));

  const repeatedTitle = generateDetailedSummary({
    title: 'SEBI consultation paper on mutual fund expense frameworks',
    cleanDescription: 'SEBI consultation paper on mutual fund expense frameworks',
    sourceName: 'SEBI',
    category: 'sebi',
    tags: ['SEBI', 'Mutual Funds'],
    officialSource: true,
    publishedAt: '2026-12-06T10:00:00.000Z',
  });
  assert.equal(repeatedTitle.summaryQuality, 'metadata_only');
  assert.equal(repeatedTitle.detailedSummary.length, 1);
  assert.ok(repeatedTitle.detailedSummary[0].includes('SEBI'));
  assert.ok(repeatedTitle.detailedSummary[0].includes('Mutual Funds'));

  assert.equal(splitIntoSentences('Dr. Sharma met R.B.I. officials today. Markets reacted calmly.').length, 2);
});

test('runFeedIngestion updates detailedSummary when fingerprint changes and rejects prohibited description text', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-summary-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');

  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      {
        id: 'rbi-press',
        name: 'Reserve Bank of India',
        url: 'https://official.example/rss',
        defaultCategory: 'rbi',
        region: 'India',
        officialSource: true,
        enabled: true,
      },
    ]),
    'utf8'
  );

  const initialDesc = `Initial release outlines liquidity coverage ratio rules for tier-3 urban cooperative banks across regulated states. ${makeRichDescription('RBI Cooperative Supervision', 301)}`;
  const initialXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>RBI issues revised liquidity guidelines for urban cooperative banks</title>
        <link>https://official.example/ucb-liquidity</link>
        <description>${initialDesc}</description>
        <pubDate>2026-12-06T10:00:00Z</pubDate>
      </item>
      <item>
        <title>Manufacturing credit update</title>
        <link>https://official.example/bad-price</link>
        <description>Bank credit expanded smoothly. Meanwhile Sensex up 450 pts at close today.</description>
        <pubDate>2026-12-06T11:00:00Z</pubDate>
      </item>
    </channel></rss>`;

  const firstRun = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 0,
    fetchImpl: async () => new Response(initialXml, { status: 200 }),
  });
  assert.equal(firstRun.newlyPublished, 1, 'Item with prohibited stock-index phrase in description must be rejected');
  assert.ok(Array.isArray(firstRun.publishedOut.items[0].detailedSummary));
  assert.ok(firstRun.publishedOut.items[0].summaryFingerprint);

  const updatedDesc = `Updated circular expands liquidity coverage ratio rules to tier-4 urban cooperative banks across India starting next fiscal quarter. Quarterly supervisory reporting templates are now mandatory for treasury operations and reserve buffers. ${makeRichDescription('RBI Tier-4 Supervisory Division', 302)}`;
  const updatedXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>RBI issues revised liquidity guidelines for urban cooperative banks</title>
        <link>https://official.example/ucb-liquidity</link>
        <description>${updatedDesc}</description>
        <pubDate>2026-12-06T10:00:00Z</pubDate>
      </item>
    </channel></rss>`;

  const secondRun = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: FIXED_NOW,
    retries: 0,
    fetchImpl: async () => new Response(updatedXml, { status: 200 }),
  });

  assert.equal(secondRun.newlyPublished, 0, 'Updated item must not duplicate existing entry');
  assert.equal(secondRun.publishedChanged, true, 'Changed source fingerprint must update stored detailedSummary');
  assert.equal(secondRun.publishedOut.items.length, 1);
  assert.equal(secondRun.publishedOut.items[0].summaryQuality, 'detailed');
  assert.ok(secondRun.publishedOut.items[0].detailedSummary.join(' ').includes('tier-4 urban cooperative banks'));
  assert.equal(
    secondRun.publishedOut.items[0].summaryFingerprint,
    computeSummaryFingerprint(
      'RBI issues revised liquidity guidelines for urban cooperative banks',
      updatedDesc
    )
  );

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('validateJsonFiles rejects sub-300-word stubs, missing summaries, and missing or broken images in published-news.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-val-gate-'));
  const pubPath = path.join(tmpDir, 'published-news.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const revPath = path.join(tmpDir, 'review-queue.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');
  const healthPath = path.join(tmpDir, 'feed-health.json');
  const libPath = path.join(ROOT_DIR, 'src', 'data', 'image-library.json');

  await fs.writeFile(rawPath, JSON.stringify({ generatedAt: null, totalItems: 0, items: [] }), 'utf8');
  await fs.writeFile(revPath, JSON.stringify({ schemaVersion: '1.0', updatedAt: null, totalItems: 0, items: [] }), 'utf8');
  await fs.writeFile(statusPath, JSON.stringify({ lastRunAt: null, feeds: [] }), 'utf8');
  await fs.writeFile(healthPath, JSON.stringify({ schemaVersion: '1.0', lastAttemptedAt: null, lastSuccessfulRunAt: null, warnings: [], feeds: [] }), 'utf8');
  await fs.writeFile(
    pubPath,
    JSON.stringify({
      schemaVersion: '1.0',
      updatedAt: FIXED_NOW.toISOString(),
      maxItems: 200,
      totalItems: 2,
      items: [
        {
          id: 'stub-1',
          slug: '2026-12-06-stub-1',
          title: 'Short stub article under 300 words',
          summary: 'Only twenty words.',
          category: 'banking-and-finance',
          sourceName: 'Reserve Bank of India',
          sourceUrl: 'https://www.rbi.org.in/stub-1',
          publishedAt: '2026-12-06T10:00:00.000Z',
          editorialStatus: 'brief',
          articleSections: [{ heading: 'Overview', paragraphs: ['Too short to publish.'] }],
          image: '',
          imageAlt: '',
          imageCredit: '',
          imageLicense: '',
        },
        {
          id: 'broken-img-1',
          slug: '2026-12-06-broken-img-1',
          title: 'Article referencing a non-existent image file',
          summary: 'Valid summary.',
          category: 'economy',
          sourceName: 'PIB India',
          sourceUrl: 'https://pib.gov.in/test-1',
          publishedAt: '2026-12-06T10:00:00.000Z',
          editorialStatus: 'enriched',
          articleSections: [{ heading: 'Body', paragraphs: Array.from({ length: 55 }, (_, k) => `Verified regulatory paragraph segment number ${k + 1} reporting distinct institutional details cleanly.`) }],
          image: '/images/does-not-exist-anywhere.webp',
          imageAlt: 'Missing file',
          imageCredit: 'Test',
          imageLicense: 'Original MarketLens Asset',
        },
      ],
    }),
    'utf8'
  );

  const prevEnv = {
    pub: process.env.MARKETLENS_PUBLISHED_NEWS_PATH,
    raw: process.env.MARKETLENS_RAW_PATH,
    rev: process.env.MARKETLENS_REVIEW_QUEUE_PATH,
    st: process.env.MARKETLENS_STATUS_PATH,
    hl: process.env.MARKETLENS_FEED_HEALTH_PATH,
    lib: process.env.MARKETLENS_IMAGE_LIBRARY_PATH,
  };
  process.env.MARKETLENS_PUBLISHED_NEWS_PATH = pubPath;
  process.env.MARKETLENS_RAW_PATH = rawPath;
  process.env.MARKETLENS_REVIEW_QUEUE_PATH = revPath;
  process.env.MARKETLENS_STATUS_PATH = statusPath;
  process.env.MARKETLENS_FEED_HEALTH_PATH = healthPath;
  process.env.MARKETLENS_IMAGE_LIBRARY_PATH = libPath;

  try {
    const res = await validateJsonFiles();
    assert.ok(res.errors.some((e) => e.includes('stub-1') && e.includes('editorialStatus')));
    assert.ok(res.errors.some((e) => e.includes('stub-1') && e.includes('meaningful words')));
    assert.ok(res.errors.some((e) => e.includes('stub-1') && e.includes('keyTakeaways validation failed')));
    assert.ok(res.errors.some((e) => e.includes('stub-1') && e.includes('missing mandatory local /images/ path')));
    assert.ok(res.errors.some((e) => e.includes('broken-img-1') && e.includes('missing_image_file')));
  } finally {
    for (const [key, envKey] of [
      ['pub', 'MARKETLENS_PUBLISHED_NEWS_PATH'],
      ['raw', 'MARKETLENS_RAW_PATH'],
      ['rev', 'MARKETLENS_REVIEW_QUEUE_PATH'],
      ['st', 'MARKETLENS_STATUS_PATH'],
      ['hl', 'MARKETLENS_FEED_HEALTH_PATH'],
      ['lib', 'MARKETLENS_IMAGE_LIBRARY_PATH'],
    ]) {
      if (prevEnv[key] === undefined) delete process.env[envKey];
      else process.env[envKey] = prevEnv[key];
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('JSON official feed parsers (Federal Register & NSE) and commercial discovery primary-source gate work cleanly', async () => {
  const frJson = JSON.stringify({
    results: [
      {
        title: 'SEC Adopts Clearing Agency Governance Rule',
        body_html_url: 'https://www.federalregister.gov/documents/2026/12/08/2026-111/sec-clearing',
        pdf_url: 'https://www.govinfo.gov/content/pkg/FR-2026-12-08/pdf/2026-111.pdf',
        publication_date: '2026-12-08',
        abstract: 'Final rulemaking strengthening board independence and risk committee oversight across registered clearing agencies.',
      },
    ],
  });
  const frParsed = parseFederalRegisterJson(
    frJson,
    { id: 'federal-register-econ', name: 'Federal Register', defaultCategory: 'economy', region: 'Global' },
    { now: new Date('2026-12-08T18:00:00.000Z') }
  );
  assert.equal(frParsed.items.length, 1);
  assert.equal(frParsed.items[0].pdfUrl, 'https://www.govinfo.gov/content/pkg/FR-2026-12-08/pdf/2026-111.pdf');

  const nseJson = JSON.stringify([
    {
      sm_name: 'National Aluminium Company Limited',
      symbol: 'NATIONALUM',
      desc: 'Board approves capacity expansion framework',
      an_dt: '08-Dec-2026 19:30:00',
      attchmntFile: 'https://nsearchives.nseindia.com/corporate/NATIONALUM_expansion.pdf',
      attchmntText: 'Official filing outlining smelter capital expenditure timeline.',
    },
  ]);
  const nseParsed = parseNseJson(
    nseJson,
    { id: 'nse-announcements', name: 'NSE Corporate Announcements', defaultCategory: 'business-news', region: 'India' },
    { now: new Date('2026-12-08T18:00:00.000Z') }
  );
  assert.equal(nseParsed.items.length, 1);
  assert.equal(nseParsed.items[0].publishedAt, '2026-12-08T14:00:00.000Z');

  // Commercial discovery RSS alone without matching official primary source must NEVER publish
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-discovery-'));
  const sourcesPath = path.join(tmpDir, 'sources.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const publishedPath = path.join(tmpDir, 'published-news.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify([
      { id: 'com-disc', name: 'Commercial Wire', url: 'https://commercial.example/rss', defaultCategory: 'business-news', officialSource: false, discoveryOnly: true, enabled: true },
    ]),
    'utf8'
  );
  const discXml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>Corporate bond policy consultation review highlighted</title><link>https://commercial.example/story-1</link><description>${makeRichDescription('Commercial wire', 909)}</description><pubDate>2026-12-08T10:00:00Z</pubDate></item>
  </channel></rss>`;
  const res = await runFeedIngestion({
    sourcesPath,
    rawPath,
    publishedPath,
    statusPath,
    now: new Date('2026-12-08T12:00:00.000Z'),
    retries: 0,
    fetchImpl: async () => new Response(discXml, { status: 200 }),
  });
  assert.equal(res.newlyPublished, 0, 'Commercial discovery item without matching official primary source must NEVER publish');
  assert.equal(res.publishedOut.items.length, 0);
  assert.ok(res.reviewOut.items.some((r) => r.reason === 'commercial_discovery_no_official_source'));
  await fs.rm(tmpDir, { recursive: true, force: true });
});
