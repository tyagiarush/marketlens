import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

async function collectFiles(dir) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(full)));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function routeExistsInDist(hrefPath) {
  const clean = hrefPath.split('#')[0].split('?')[0];
  if (!clean || clean === '/') {
    try {
      await fs.access(path.join(DIST_DIR, 'index.html'));
      return true;
    } catch {
      return false;
    }
  }

  const trimmed = clean.replace(/^\//, '').replace(/\/$/, '');
  const candidates = [
    path.join(DIST_DIR, trimmed),
    path.join(DIST_DIR, `${trimmed}.html`),
    path.join(DIST_DIR, trimmed, 'index.html'),
  ];

  for (const c of candidates) {
    try {
      const stat = await fs.stat(c);
      if (stat.isFile()) return true;
    } catch {}
  }
  return false;
}

test('dist output contains core pages, SEO assets, and search index', async () => {
  const requiredPaths = [
    'index.html',
    'latest/index.html',
    'stocks/index.html',
    'search/index.html',
    'learn/index.html',
    'about/index.html',
    'contact/index.html',
    'privacy-policy/index.html',
    'terms-and-conditions/index.html',
    'disclaimer/index.html',
    'editorial-policy/index.html',
    '404.html',
    'robots.txt',
    'rss.xml',
    'search-index.json',
    'sitemap-index.xml',
  ];

  for (const rel of requiredPaths) {
    await assert.doesNotReject(
      fs.access(path.join(DIST_DIR, rel)),
      `Expected built file missing: ${rel}`
    );
  }

  const searchIndex = JSON.parse(await fs.readFile(path.join(DIST_DIR, 'search-index.json'), 'utf8'));
  assert.ok(Array.isArray(searchIndex) && searchIndex.length >= 4, 'Search index should contain learn guides and any published news');
  assert.ok(searchIndex.some((item) => item.type === 'learn'), 'Search index must include MarketLens Learn guides');
  assert.ok(searchIndex.every((item) => !item.isSample), 'Search index must not expose sample articles as real news');
});

test('all built HTML pages have SEO metadata, accessibility landmarks, no broken internal links, and no premature AdSense scripts', async () => {
  const allFiles = await collectFiles(DIST_DIR);
  const htmlFiles = allFiles.filter((f) => f.endsWith('.html'));
  assert.ok(htmlFiles.length > 20, `Expected >20 HTML pages, got ${htmlFiles.length}`);

  const brokenLinks = [];

  for (const file of htmlFiles) {
    const rel = path.relative(DIST_DIR, file);
    // Google Search Console static verification files must remain plain single-line text without layout markup
    if (/^google[a-f0-9]+\.html$/i.test(path.basename(file))) {
      const token = (await fs.readFile(file, 'utf8')).trim();
      assert.ok(token.startsWith('google-site-verification: '), `${rel} invalid verification content`);
      continue;
    }
    const html = await fs.readFile(file, 'utf8');

    assert.ok(html.includes('<html lang="en-IN">'), `${rel} missing lang="en-IN"`);
    assert.ok(/<title>[^<]+<\/title>/.test(html), `${rel} missing <title>`);
    assert.ok(/<meta name="description" content="[^"]+"/.test(html), `${rel} missing meta description`);
    assert.ok(/<link rel="canonical" href="https?:\/\/[^"]+"/.test(html), `${rel} missing canonical URL`);
    assert.ok(html.includes('<main id="main-content"'), `${rel} missing <main> landmark`);
    assert.ok(/<h1[\s>]/.test(html), `${rel} missing <h1>`);
    assert.ok(!html.includes('pagead2.googlesyndication.com'), `${rel} must not load AdSense script before enabled`);

    // Check internal links
    const hrefRegex = /href="(\/[^"]*)"/g;
    let match;
    while ((match = hrefRegex.exec(html)) !== null) {
      const target = match[1];
      if (target.startsWith('//')) continue;
      const ok = await routeExistsInDist(target);
      if (!ok) {
        brokenLinks.push(`${rel} -> ${target}`);
      }
    }

    // Check local editorial images have valid src targets, alt, and explicit dimensions
    const imgRegex = /<img\b[^>]*>/g;
    let imgMatch;
    while ((imgMatch = imgRegex.exec(html)) !== null) {
      const tag = imgMatch[0];
      assert.ok(/\balt="[^"]+"/i.test(tag), `${rel} has <img> without non-empty alt text: ${tag}`);
      assert.ok(/\bwidth="\d+"/i.test(tag) && /\bheight="\d+"/i.test(tag), `${rel} has <img> without explicit width/height: ${tag}`);
      const srcMatch = tag.match(/\bsrc="(\/[^"]+)"/i);
      if (srcMatch) {
        const imgOk = await routeExistsInDist(srcMatch[1]);
        assert.ok(imgOk, `${rel} references missing image in dist: ${srcMatch[1]}`);
      }
      const fbMatch = tag.match(/\bdata-fallback="(\/[^"]+)"/i);
      if (fbMatch) {
        const fbOk = await routeExistsInDist(fbMatch[1]);
        assert.ok(fbOk, `${rel} references missing fallback SVG in dist: ${fbMatch[1]}`);
      }
    }
  }

  assert.deepEqual(brokenLinks, [], `Broken internal links found:\n${brokenLinks.join('\n')}`);

  // Ensure no SVG contains old prohibited stock-chart phrases
  const svgFiles = allFiles.filter((f) => f.endsWith('.svg'));
  for (const svgPath of svgFiles) {
    const svg = await fs.readFile(svgPath, 'utf8');
    assert.ok(!/STOCK MARKET/i.test(svg), `Built SVG must not display prohibited stock-market banner: ${path.relative(DIST_DIR, svgPath)}`);
  }
});
