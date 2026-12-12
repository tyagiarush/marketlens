import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function findBrowserExecutable() {
  const candidates = [
    process.env.MARKETLENS_BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);

  for (const exe of candidates) {
    try {
      if (fsSync.existsSync(exe)) return exe;
    } catch {}
  }
  return null;
}

export async function verifyRenderedImagesInBrowser({
  distDir = path.join(ROOT_DIR, 'dist'),
  routes = ['/'],
  viewports = [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ],
} = {}) {
  const exe = findBrowserExecutable();
  if (!exe) {
    return { skipped: true, reason: 'No local Chrome/Edge/Chromium executable found', results: [] };
  }

  let serverHits = 0;
  const server = http.createServer(async (req, res) => {
    serverHits += 1;
    const reqPath = (req.url || '/').split('?')[0];
    const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    let filePath = path.join(distDir, rel);
    try {
      const st = await fs.stat(filePath);
      if (st.isDirectory()) filePath = path.join(filePath, 'index.html');
      const data = await fs.readFile(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-browser-check-'));
  let proc;
  let ws;

  try {
    proc = spawn(
      exe,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-extensions',
        '--disable-component-extensions-with-background-pages',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    const wsBase = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Timed out waiting for headless browser DevTools')), 12000);
      proc.stderr.on('data', (chunk) => {
        buf += chunk.toString();
        const match = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });

    const listUrl = wsBase.replace('ws://', 'http://').replace(/\/devtools.*$/, '/json/list');
    const targets = await (await fetch(listUrl)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    });

    let msgId = 1;
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = msgId++;
        const onMsg = (ev) => {
          const parsed = JSON.parse(ev.data);
          if (parsed.id === id) {
            ws.removeEventListener('message', onMsg);
            if (parsed.error) reject(new Error(parsed.error.message));
            else resolve(parsed.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send('Page.enable');
    await send('Runtime.enable');

    const results = [];
    for (const vp of viewports) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.width < 600,
      });

      for (const route of routes) {
        const loadPromise = new Promise((resolve) => {
          const t = setTimeout(resolve, 6000);
          const onEvent = (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.method === 'Page.loadEventFired') {
              clearTimeout(t);
              ws.removeEventListener('message', onEvent);
              resolve();
            }
          };
          ws.addEventListener('message', onEvent);
        });
        const navRes = await send('Page.navigate', { url: `http://127.0.0.1:${port}${route}` });
        if (navRes?.errorText) {
          throw new Error(`Navigation failed for ${route}: ${navRes.errorText}`);
        }
        await loadPromise;
        await new Promise((r) => setTimeout(r, 250));

        // Scroll page so loading="lazy" images load and reveal computed layout boxes
        const evalRes = await send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const imgs = [...document.querySelectorAll('img')];
            for (const img of imgs) {
              img.loading = 'eager';
              img.scrollIntoView({ behavior: 'instant', block: 'center' });
            }
            await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((res) => {
              const t = setTimeout(res, 2500);
              img.addEventListener('load', () => { clearTimeout(t); res(); }, { once: true });
              img.addEventListener('error', () => { clearTimeout(t); res(); }, { once: true });
            })));
            const details = imgs.map((img) => {
              const rect = img.getBoundingClientRect();
              const cs = getComputedStyle(img);
              return {
                src: img.getAttribute('src') || '',
                complete: img.complete,
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                rectWidth: Math.round(rect.width),
                rectHeight: Math.round(rect.height),
                display: cs.display,
                visibility: cs.visibility,
                opacity: cs.opacity,
              };
            });
            const broken = details.filter((d) => !d.src || !d.complete || d.naturalWidth === 0);
            const hidden = details.filter((d) => d.rectWidth === 0 || d.rectHeight === 0 || d.display === 'none' || d.visibility === 'hidden' || d.opacity === '0');
            const articleImgEls = [
              ...document.querySelectorAll('.article-figure img'),
              ...[...document.querySelectorAll('.card')]
                .filter((card) => !!card.querySelector('a[href^="/articles/"]'))
                .flatMap((card) => [...card.querySelectorAll('img')]),
            ];
            const articleGenericFallbackImgs = articleImgEls
              .map((img) => img.getAttribute('src') || '')
              .filter((src) => /^\\/images\\/(?:category-|topic-|hero-editorial\\.svg|og-default\\.svg)/i.test(src));
            const figureImg = document.querySelector('.article-figure img');
            const heroFigureOk = Boolean(figureImg && figureImg.complete && figureImg.naturalWidth > 0 && !/^\\/images\\/(?:category-|topic-)/i.test(figureImg.getAttribute('src') || ''));
            const hasEmpty72hNotice = document.body.innerText.includes('72 hours');
            const ogMeta = document.querySelector('meta[property="og:image"]');
            const ogContent = ogMeta ? ogMeta.getAttribute('content') || '' : '';
            let ogImageOk = false;
            if (ogContent) {
              try {
                const parsedOg = new URL(ogContent, location.origin);
                const ogFetch = await fetch(parsedOg.pathname);
                ogImageOk = ogFetch.ok;
              } catch {
                ogImageOk = false;
              }
            }
            const summaryHeading = document.getElementById('key-takeaways-heading');
            const summaryBox = summaryHeading ? summaryHeading.closest('.key-takeaways-box') : null;
            const summaryRect = summaryBox ? summaryBox.getBoundingClientRect() : null;
            const summaryListItems = summaryBox ? summaryBox.querySelectorAll('.key-takeaways-list li').length : 0;
            const relatedHeading = document.getElementById('related-heading');
            const summaryBeforeRelated = !!(
              summaryHeading &&
              (!relatedHeading || (summaryHeading.compareDocumentPosition(relatedHeading) & Node.DOCUMENT_POSITION_FOLLOWING))
            );
            const horizontalOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));
            return {
              href: location.href,
              readyState: document.readyState,
              total: details.length,
              broken,
              hidden,
              articleGenericFallbackImgs,
              heroFigureOk,
              hasEmpty72hNotice,
              ogImageUrl: ogContent,
              ogImageOk,
              summaryPresent: Boolean(summaryHeading && summaryRect && summaryRect.width > 0 && summaryRect.height > 0),
              summaryCount: summaryListItems,
              summaryBeforeRelated,
              horizontalOverflowPx,
            };
          })()`,
        });

        results.push({ viewport: vp.name, route, serverHits, ...evalRes.result.value });
      }
    }

    return { skipped: false, results };
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      proc?.kill();
    } catch {}
    try {
      server.close();
    } catch {}
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  verifyRenderedImagesInBrowser({
    routes: ['/', '/latest/', '/category/banking-and-finance/'],
  }).then((res) => {
    console.log(JSON.stringify(res, null, 2));
  });
}
