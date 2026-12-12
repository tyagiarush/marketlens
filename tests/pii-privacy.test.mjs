import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  filterStoryContent,
  hasPanIdentifier,
  hasPrivateResidentialAddress,
  redactPanIdentifiers,
} from '../scripts/fetch-news/filter-content.mjs';
import { makeStorySlug, parseFeedXml, stripHtml } from '../scripts/fetch-news/fetch-feeds.mjs';
import { validateJsonFiles } from '../scripts/validate-content/validate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const FIXED_NOW = new Date('2026-12-07T06:00:00.000Z');

test('filterStoryContent and helpers detect uppercase and lowercase PANs across text, URLs, slugs, and supportingSources', () => {
  const synthUpper = 'XXXXX0000X';
  const synthLower = 'xxxxx0000x';
  const synthAltLower = 'zzzzz9999z';

  assert.equal(hasPanIdentifier(`Taxpayer ${synthUpper} order`), true);
  assert.equal(hasPanIdentifier(`https://www.sebi.gov.in/enforcement/order-pan-${synthLower}-_999.html`), true);
  assert.equal(hasPanIdentifier('PAN [REDACTED]'), false);

  const redacted = redactPanIdentifiers(`Order (PAN: ${synthUpper}) and ref ${synthLower}`);
  assert.equal(redacted.includes(synthUpper), false);
  assert.equal(redacted.includes(synthLower), false);

  const slug = makeStorySlug(`Regulatory order regarding ${synthUpper} compliance`, '2026-12-07T00:00:00.000Z', 'abc123def456');
  assert.equal(slug.toLowerCase().includes(synthLower), false);

  const stripped = stripHtml(`<p>Notice reference ${synthLower} issued.</p>`);
  assert.equal(stripped.toLowerCase().includes(synthLower), false);

  // Uppercase PAN in body/summary
  const upperRes = filterStoryContent({
    title: 'Official regulatory notice on compliance',
    summary: `Reference identifier ${synthUpper} cited in proceeding.`,
  });
  assert.equal(upperRes.allowed, false);
  assert.equal(upperRes.matchedRule, 'pan_identifier');

  // Lowercase PAN in sourceUrl
  const urlRes = filterStoryContent({
    title: 'Official regulatory notice on compliance',
    summary: 'Standard compliance notification summary.',
    sourceUrl: `https://www.sebi.gov.in/enforcement/notice-pan-${synthLower}-_12345.html`,
  });
  assert.equal(urlRes.allowed, false);
  assert.equal(urlRes.matchedRule, 'pan_identifier');
  assert.ok(urlRes.matchedFields.includes('sourceUrl'));

  // Lowercase PAN in slug
  const slugRes = filterStoryContent({
    title: 'Official regulatory notice on compliance',
    summary: 'Standard compliance notification summary.',
    slug: `2026-12-07-notice-pan-${synthAltLower}-abc123`,
  });
  assert.equal(slugRes.allowed, false);
  assert.equal(slugRes.matchedRule, 'pan_identifier');
  assert.ok(slugRes.matchedFields.includes('slug'));

  // PAN in nested supportingSources
  const nestedRes = filterStoryContent({
    title: 'Official regulatory notice on compliance',
    summary: 'Standard compliance notification summary.',
    supportingSources: [
      {
        title: 'Primary notice',
        sourceName: 'SEBI',
        url: `https://www.sebi.gov.in/enforcement/order-pan-${synthLower}-_54321.html`,
      },
    ],
  });
  assert.equal(nestedRes.allowed, false);
  assert.equal(nestedRes.matchedRule, 'pan_identifier');
  assert.ok(nestedRes.matchedFields.includes('supportingSources[0].url'));
});

test('parseFeedXml redacts PANs before slug generation and rejects feeds with PAN-embedded source URLs', () => {
  const synthLower = 'xxxxx0000x';
  const synthUpper = 'ZZZZZ9999Z';
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item>
      <title>Official notice regarding ${synthUpper} compliance</title>
      <link>https://www.sebi.gov.in/enforcement/notice-pan-${synthLower}-_1001.html</link>
      <description>Official regulatory recovery notice for ${synthUpper}.</description>
      <pubDate>2026-12-06T12:00:00Z</pubDate>
    </item>
    <item>
      <title>RBI updates liquidity framework for commercial banks</title>
      <link>https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=88888</link>
      <description>Reserve Bank of India updates liquidity risk management rules for scheduled commercial banks.</description>
      <pubDate>2026-12-06T12:00:00Z</pubDate>
    </item>
  </channel></rss>`;

  const parsed = parseFeedXml(
    xml,
    { id: 'sebi-updates', name: 'SEBI', defaultCategory: 'indian-stock-market', region: 'India', officialSource: true },
    { now: FIXED_NOW, maxAgeDays: 14 }
  );

  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].sourceUrl, 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=88888');
  assert.ok(parsed.rejected.some((r) => r.reason === 'personal_identifier_pan'));
});

test('filterStoryContent rejects private residential addresses while preserving corporate registered offices and legitimate news', () => {
  const copyToAddr = 'Copy to: Sample Individual, 42 Test Residency, Sample Street, Sample City 110099.';
  const residingAddr = 'Notice issued to person residing at Flat No. 12, Demo Apartment, Example Road 400099.';
  const corpOffice =
    'Example Manufacturing Limited, incorporated under the Companies Act, has its registered office at Industrial Estate, Hadapsar, Pune 411013.';

  assert.equal(hasPrivateResidentialAddress(copyToAddr), true);
  assert.equal(hasPrivateResidentialAddress(residingAddr), true);
  assert.equal(hasPrivateResidentialAddress(corpOffice), false);

  const rejectedCopyTo = filterStoryContent({
    title: 'Regulatory attachment notice issued',
    summary: 'Summary of official order.',
    articleSections: [{ heading: 'Details', paragraphs: [copyToAddr] }],
  });
  assert.equal(rejectedCopyTo.allowed, false);
  assert.equal(rejectedCopyTo.matchedRule, 'private_residential_address');

  const allowedOfficial = filterStoryContent({
    title: 'SEBI issues exemption order for corporate restructuring',
    summary: corpOffice,
    sourceUrl: 'https://www.sebi.gov.in/enforcement/orders/dec-2026/exemption-order_99999.html',
  });
  assert.equal(allowedOfficial.allowed, true);

  // Stock-price restrictions remain intact
  const priceTip = filterStoryContent({
    title: 'Top 5 stocks to buy today with target price upside',
    summary: 'Analysts see up to 20% upside in Sensex and Nifty prediction.',
  });
  assert.equal(priceTip.allowed, false);
});

test('validateJsonFiles detects PANs and residential addresses across published-news, news-raw, and review-queue without leaking sensitive values in error output', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-pii-val-'));
  const pubPath = path.join(tmpDir, 'published-news.json');
  const rawPath = path.join(tmpDir, 'news-raw.json');
  const revPath = path.join(tmpDir, 'review-queue.json');
  const statusPath = path.join(tmpDir, 'feed-status.json');
  const healthPath = path.join(tmpDir, 'feed-health.json');
  const libPath = path.join(ROOT_DIR, 'src', 'data', 'image-library.json');

  const synthPubPan = 'aaaaa1111a';
  const synthRawPan = 'bbbbb2222b';
  const synthRevPan = 'ccccc3333c';
  const synthAddr = 'Copy to: Sample Person, 99 Synthetic Apartment, Demo Lane, Sample City 110099.';

  await fs.writeFile(
    pubPath,
    JSON.stringify({
      schemaVersion: '1.0',
      updatedAt: FIXED_NOW.toISOString(),
      maxItems: 200,
      totalItems: 1,
      items: [
        {
          id: 'pub-pii-1',
          slug: '2026-12-06-valid-slug-pubpii',
          title: 'Official regulatory disclosure notice',
          summary: 'Summary without sensitive values.',
          category: 'indian-stock-market',
          sourceName: 'SEBI',
          sourceUrl: 'https://www.sebi.gov.in/legal-order.html',
          publishedAt: '2026-12-06T10:00:00.000Z',
          editorialStatus: 'enriched',
          articleSections: [
            {
              heading: 'Overview',
              paragraphs: [
                ...Array.from({ length: 45 }, (_, k) => `Verified regulatory paragraph segment number ${k + 1} reporting institutional rules cleanly.`),
                synthAddr,
              ],
            },
          ],
          keyTakeaways: [
            'First key regulatory takeaway covering statutory compliance schedule.',
            'Second key regulatory takeaway covering institutional disclosure timelines.',
            'Third key regulatory takeaway covering supervisory reporting updates.',
          ],
          supportingSources: [
            {
              title: 'Supporting source',
              sourceName: 'SEBI',
              url: `https://www.sebi.gov.in/enforcement/pan-${synthPubPan}-_1.html`,
            },
          ],
          image: '/images/topic-sebi.svg',
          imageAlt: 'SEBI institutional building graphic',
          imageCredit: 'MarketLens',
          imageLicense: 'Original MarketLens Asset',
        },
      ],
    }),
    'utf8'
  );

  await fs.writeFile(
    rawPath,
    JSON.stringify({
      generatedAt: FIXED_NOW.toISOString(),
      totalItems: 1,
      items: [
        {
          id: 'raw-pii-1',
          slug: `2026-12-06-notice-pan-${synthRawPan}-rawpii`,
          title: 'Raw record with leaked slug identifier',
          sourceUrl: 'https://www.sebi.gov.in/raw-order.html',
        },
      ],
    }),
    'utf8'
  );

  await fs.writeFile(
    revPath,
    JSON.stringify({
      schemaVersion: '1.0',
      updatedAt: FIXED_NOW.toISOString(),
      totalItems: 1,
      items: [
        {
          id: 'rev-pii-1',
          slug: '2026-12-06-held-item-revpii',
          title: 'Held item with leaked URL identifier',
          sourceUrl: `https://www.sebi.gov.in/enforcement/order-pan-${synthRevPan}-_2.html`,
        },
      ],
    }),
    'utf8'
  );

  await fs.writeFile(statusPath, JSON.stringify({ lastRunAt: null, feeds: [] }), 'utf8');
  await fs.writeFile(
    healthPath,
    JSON.stringify({ schemaVersion: '1.0', lastAttemptedAt: null, lastSuccessfulRunAt: null, warnings: [], feeds: [] }),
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
    const joined = res.errors.join('\n');

    assert.ok(res.errors.some((e) => e.includes('published-news.json (pub-pii-1)') && e.includes('supportingSources[0].url')));
    assert.ok(res.errors.some((e) => e.includes('published-news.json (pub-pii-1)') && e.includes('private residential address')));
    assert.ok(res.errors.some((e) => e.includes('news-raw.json (raw-pii-1)') && e.includes('slug')));
    assert.ok(res.errors.some((e) => e.includes('review-queue.json (rev-pii-1)') && e.includes('sourceUrl')));

    // Error messages must never expose the actual sensitive values
    assert.equal(joined.includes(synthPubPan), false);
    assert.equal(joined.includes(synthRawPan), false);
    assert.equal(joined.includes(synthRevPan), false);
    assert.equal(joined.includes('Synthetic Apartment'), false);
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
