import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowserExecutable, verifyRenderedImagesInBrowser } from '../scripts/validate-content/verify-browser-images.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

test('Rendered browser DOM confirms zero broken or hidden images across homepage, listings, categories, and article pages', async (t) => {
  if (!fsSync.existsSync(path.join(DIST_DIR, 'index.html'))) {
    t.skip('dist/index.html not built yet');
    return;
  }
  if (!findBrowserExecutable()) {
    t.skip('No Chrome/Edge executable available in test environment');
    return;
  }

  const routes = [
    '/',
    '/latest/',
    '/category/indian-stock-market/',
    '/category/global-stock-market/',
    '/category/global-markets/',
    '/category/companies/',
    '/category/business-news/',
    '/category/ipo-news/',
    '/category/economy/',
    '/category/banking-and-finance/',
    '/category/technology-stocks/',
    '/stocks/',
    '/learn/',
    '/search/',
  ];
  try {
    const pub = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'src', 'data', 'published-news.json'), 'utf8'));
    const items = pub?.items || [];
    const firstPhoto = items.find((i) => !String(i.image || '').endsWith('.svg')) || items[0];
    const firstSvg = items.find((i) => String(i.image || '').endsWith('.svg'));
    if (firstPhoto?.slug) {
      routes.push(`/articles/${firstPhoto.slug}/`);
    }
    if (firstSvg?.slug && firstSvg.slug !== firstPhoto?.slug) {
      routes.push(`/articles/${firstSvg.slug}/`);
    }
  } catch {}

  const report = await verifyRenderedImagesInBrowser({
    distDir: DIST_DIR,
    routes,
  });

  if (report.skipped) {
    t.skip(report.reason);
    return;
  }

  assert.ok(report.results.length >= routes.length * 2, 'Expected both desktop and mobile viewport checks');
  for (const res of report.results) {
    const allowsEmptyFeed = res.route === '/latest/' || res.route === '/stocks/';
    if (allowsEmptyFeed && res.hasEmpty72hNotice) {
      assert.ok(res.total >= 0);
    } else {
      assert.ok(res.total > 0, `Expected visible images on route ${res.route} (${res.viewport}), saw total=${res.total}`);
    }
    assert.deepEqual(res.broken, [], `Broken images detected on ${res.route} (${res.viewport}): ${JSON.stringify(res.broken)}`);
    assert.deepEqual(res.hidden, [], `Hidden/zero-size images detected on ${res.route} (${res.viewport}): ${JSON.stringify(res.hidden)}`);
    assert.deepEqual(
      res.articleGenericFallbackImgs,
      [],
      `Generic dark-blue fallback image rendered on article element for ${res.route} (${res.viewport}): ${JSON.stringify(res.articleGenericFallbackImgs)}`
    );
    assert.equal(res.ogImageOk, true, `og:image meta URL must resolve HTTP 200 on ${res.route} (${res.viewport}): ${res.ogImageUrl}`);
    assert.equal(res.horizontalOverflowPx, 0, `Horizontal overflow detected on ${res.route} (${res.viewport}): ${res.horizontalOverflowPx}px`);
    if (res.route.startsWith('/articles/')) {
      assert.equal(res.heroFigureOk, true, `Article featured figure image must render with non-generic visual on ${res.route} (${res.viewport})`);
      assert.equal(res.summaryPresent, true, `Summary: Key Takeaways box must be visibly rendered on ${res.route} (${res.viewport})`);
      assert.ok(res.summaryCount >= 3 && res.summaryCount <= 5, `Expected 3-5 takeaway bullets on ${res.route} (${res.viewport}), saw ${res.summaryCount}`);
      assert.equal(res.summaryBeforeRelated, true, `Summary: Key Takeaways must render before Related Stories on ${res.route} (${res.viewport})`);
    }
  }
});
