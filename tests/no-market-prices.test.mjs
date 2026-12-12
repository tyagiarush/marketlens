import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

async function exists(relPath) {
  try {
    await fs.access(path.join(ROOT_DIR, relPath));
    return true;
  } catch {
    return false;
  }
}

test('No MarketOverview, MarketAttribution, or market-data files exist in repository', async () => {
  const removedPaths = [
    'scripts/market-data',
    'src/data/market-snapshot.json',
    'src/data/market-data-sources.json',
    'src/components/MarketOverview.astro',
    'src/components/MarketAttribution.astro',
    'tests/market-data-licensing.test.mjs',
  ];

  for (const rel of removedPaths) {
    assert.equal(await exists(rel), false, `Expected removed path still exists: ${rel}`);
  }
});

test('No fetch-markets / fetch:markets command exists in package.json or workflows', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const workflow = await fs.readFile(
    path.join(ROOT_DIR, '.github', 'workflows', 'update-feeds.yml'),
    'utf8'
  );

  assert.equal(pkg.scripts['fetch:markets'], undefined, 'fetch:markets script must be removed');
  assert.ok(!JSON.stringify(pkg.scripts).includes('fetch-markets'), 'fetch-markets reference must be removed');
  assert.ok(!workflow.includes('fetch:markets'), 'Workflow must not call fetch:markets');
  assert.ok(!workflow.includes('market-snapshot'), 'Workflow must not reference market-snapshot');
});

test('Homepage renders Market Pulse and no stock-price dashboard or index-value cards', async () => {
  const indexHtml = await fs.readFile(path.join(DIST_DIR, 'index.html'), 'utf8');

  assert.ok(indexHtml.includes('Market Pulse'), 'Homepage must render Market Pulse section');
  assert.ok(!indexHtml.includes('Market Overview'), 'Market Overview must not be rendered');
  assert.ok(!indexHtml.includes('index-card'), 'Index-value cards must not be rendered');
  assert.ok(!indexHtml.includes('market-grid'), 'Market price grid must not be rendered');
  assert.ok(!indexHtml.includes('Yahoo Finance'), 'Yahoo Finance reference must not exist');
  assert.ok(!indexHtml.includes('Top Gainers') && !indexHtml.includes('Top Losers'), 'Gainers/losers must not be rendered');
});

test('Companies navigation and /stocks page build cleanly without market-price widgets', async () => {
  const indexHtml = await fs.readFile(path.join(DIST_DIR, 'index.html'), 'utf8');
  const companiesHtml = await fs.readFile(path.join(DIST_DIR, 'stocks', 'index.html'), 'utf8');

  assert.match(indexHtml, /<a[^>]*href="\/stocks"[^>]*>\s*Companies\s*<\/a>/, 'Header/nav must label /stocks as Companies');
  assert.match(companiesHtml, /<h1[^>]*>\s*Companies\s*<\/h1>/, '/stocks page must have Companies heading');
  assert.ok(
    companiesHtml.includes('Official Company &amp; Regulatory Disclosures') ||
      companiesHtml.includes('Official Company & Regulatory Disclosures'),
    'Companies page must render OfficialDisclosures section'
  );
  assert.ok(!companiesHtml.includes('Market Overview'), 'Companies page must not render MarketOverview');
  assert.ok(!companiesHtml.includes('index-card'), 'Companies page must not render index-value cards');
});

test('No prohibited market-price endpoints or stock-price widget references remain in codebase or dist', async () => {
  const dirsToScan = ['src', 'scripts', '.github', 'dist'];
  const matches = [];
  const forbidden = /(query1\.finance\.yahoo|yahoo\s*finance|market-snapshot|market-data-sources|MarketOverview|MarketAttribution|fetch-markets|fetch:markets)/i;

  async function scanDir(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await scanDir(full);
      } else if (/\.(astro|mjs|ts|js|json|yml|yaml|html)$/i.test(entry.name)) {
        const rel = path.relative(ROOT_DIR, full).replace(/\\/g, '/');
        if (rel === 'scripts/validate-content/validate.mjs') continue;
        const text = await fs.readFile(full, 'utf8');
        if (forbidden.test(text)) {
          matches.push(rel);
        }
      }
    }
  }

  for (const d of dirsToScan) {
    await scanDir(path.join(ROOT_DIR, d));
  }

  assert.deepEqual(matches, [], `Found prohibited market-price references in: ${matches.join(', ')}`);
});
