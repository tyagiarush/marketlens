import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { categorizeStory, classifyStoryCategories } from '../scripts/fetch-news/categorize.mjs';
import { filterStoryContent } from '../scripts/fetch-news/filter-content.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('SEBI source guard blocks global-stock-market and filterStoryContent blocks non-financial TTB viticultural notices', () => {
  const sebiGlobalPhrase = classifyStoryCategories({
    title: 'SEBI adjudication order regarding global equity disclosures and overseas depository receipts',
    summary: 'Securities and Exchange Board of India regulatory order under SEBI Act proceedings.',
    sourceName: 'SEBI',
    sourceId: 'sebi-updates',
    region: 'Global',
    defaultCategory: 'global-stock-market',
  });
  assert.equal(sebiGlobalPhrase.categories.includes('global-stock-market'), false);
  assert.ok(sebiGlobalPhrase.categories.includes('indian-stock-market'));

  const wineNotice = filterStoryContent({
    title: 'Proposed Establishment of the Loess Hills Viticultural Area',
    summary: 'The Alcohol and Tobacco Tax and Trade Bureau proposes establishing a grape wine appellation viticultural area.',
    sourceId: 'federal-register-econ',
  });
  assert.equal(wineNotice.allowed, false);
  assert.equal(wineNotice.reason, 'non_financial_regulatory_notice');

  const realTreasury = filterStoryContent({
    title: 'Treasury and IRS issue final guidance on corporate alternative minimum tax compliance',
    summary: 'Internal Revenue Service and US Treasury published final tax accounting regulations for corporations.',
    sourceId: 'federal-register-econ',
  });
  assert.equal(realTreasury.allowed, true);
});

test('classifier handles ambiguous keywords, preserves region boundaries, and assigns genuine multi-categories', () => {
  // RBI Variable Rate Repo allotment notice must NOT falsely match ipo-news
  assert.notEqual(
    categorizeStory(
      'Result of the 14-day Variable Rate Repo (VRR) auction held on December 08, 2026',
      'Weighted average allotment rate settled under Reserve Bank liquidity operations.',
      'banking-and-finance',
      { region: 'India', sourceId: 'rbi-press' }
    ),
    'ipo-news'
  );

  // Global SEC filing mentioning "equity markets" must NOT be hijacked into indian-stock-market
  const secClassification = classifyStoryCategories({
    title: 'SEC Approves Proposed Rule Change Governing Equity Markets Trading Halts',
    summary: 'US Securities and Exchange Commission rule amendment for national exchanges and listed companies.',
    sourceName: 'US SEC Press Releases',
    sourceId: 'sec-press',
    region: 'Global',
    defaultCategory: 'global-stock-market',
  });
  assert.equal(secClassification.categories.includes('indian-stock-market'), false);
  assert.ok(secClassification.categories.includes('global-stock-market'));
  assert.ok(secClassification.categories.includes('business-news'));

  // Global central bank monetary decision -> economy + global-stock-market
  const fedClassification = classifyStoryCategories({
    title: 'Federal Reserve issues FOMC monetary policy statement on inflation and interest rates',
    summary: 'Federal Reserve Bank policy update covering inflation expectations and banking reserves.',
    sourceName: 'US Federal Reserve',
    sourceId: 'fed-press',
    region: 'Global',
    defaultCategory: 'global-stock-market',
  });
  assert.ok(fedClassification.categories.includes('global-stock-market'));
  assert.ok(fedClassification.categories.includes('economy'));
  assert.equal(fedClassification.categories.includes('indian-stock-market'), false);

  // Indian SEBI IPO DRHP filing -> ipo-news + indian-stock-market (never banking-and-finance)
  const ipoClassification = classifyStoryCategories({
    title: 'Apex Logistics Files DRHP with SEBI for Mainboard Initial Public Offering',
    summary: 'Draft red herring prospectus filed for upcoming Indian equity listing.',
    sourceName: 'SEBI',
    sourceId: 'sebi-updates',
    region: 'India',
    defaultCategory: 'indian-stock-market',
  });
  assert.equal(ipoClassification.primaryCategory, 'ipo-news');
  assert.ok(ipoClassification.categories.includes('indian-stock-market'));
  assert.equal(ipoClassification.categories.includes('banking-and-finance'), false);
});

test('live dist main category routes build cleanly with zero empty broken sections or duplicate article links', async (t) => {
  const distExists = await fs.access(path.join(ROOT_DIR, 'dist', 'index.html')).then(() => true).catch(() => false);
  if (!distExists) {
    t.skip('dist/ not built yet');
    return;
  }

  const requiredRoutes = [
    'latest/index.html',
    'category/indian-stock-market/index.html',
    'category/indian-markets/index.html',
    'category/global-stock-market/index.html',
    'category/global-markets/index.html',
    'category/companies/index.html',
    'category/business-news/index.html',
    'category/business/index.html',
    'category/ipo-news/index.html',
    'category/ipo/index.html',
    'category/economy/index.html',
    'stocks/index.html',
    'learn/index.html',
  ];

  for (const rel of requiredRoutes) {
    const html = await fs.readFile(path.join(ROOT_DIR, 'dist', rel), 'utf8');
    const cardLinks = [...html.matchAll(/<article class="card">[\s\S]*?<a href="(\/(?:articles|learn)\/[^"]+)"/g)].map((m) => m[1]);
    if (rel === 'latest/index.html' || rel === 'stocks/index.html') {
      assert.ok(
        cardLinks.length > 0 || html.includes('72 hours'),
        `Feed route ${rel} must show qualifying 72h cards or honest empty-state notice`
      );
    } else {
      assert.ok(cardLinks.length > 0, `Main route ${rel} must display populated content cards (news or educational guides)`);
    }
    assert.equal(new Set(cardLinks).size, cardLinks.length, `Route ${rel} must not contain duplicate card links`);
  }
});
