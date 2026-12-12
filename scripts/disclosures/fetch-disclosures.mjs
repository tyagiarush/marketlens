import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { stripHtml, truncateSummary, validateHttpUrl, validatePublicationDate } from '../fetch-news/fetch-feeds.mjs';
import { canonicalizeUrl } from '../fetch-news/dedupe.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const SOURCES_PATH = path.join(__dirname, 'disclosure-sources.json');
const DISCLOSURES_PATH = path.join(ROOT_DIR, 'src', 'data', 'company-disclosures.json');

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
});

function extractText(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && '#text' in val) return String(val['#text']);
  return '';
}

function makeDisclosureId(title, url) {
  return crypto
    .createHash('sha1')
    .update(`${canonicalizeUrl(url)}|${title.toLowerCase().trim()}`)
    .digest('hex')
    .slice(0, 12);
}

export function parseOfficialDisclosureXml(xmlText, source) {
  const parsed = xmlParser.parse(xmlText);
  let rawItems = [];
  if (parsed?.rss?.channel?.item) {
    rawItems = Array.isArray(parsed.rss.channel.item)
      ? parsed.rss.channel.item
      : [parsed.rss.channel.item];
  } else if (parsed?.feed?.entry) {
    rawItems = Array.isArray(parsed.feed.entry) ? parsed.feed.entry : [parsed.feed.entry];
  }

  const out = [];
  for (const item of rawItems) {
    const announcementTitle = stripHtml(extractText(item.title));
    const originalDocumentUrl = validateHttpUrl(stripHtml(extractText(item.link) || extractText(item.guid)));
    const rawDesc = extractText(item.description) || extractText(item.summary);
    const pubDate = extractText(item.pubDate) || extractText(item.published) || extractText(item.updated);

    if (!announcementTitle || !originalDocumentUrl) {
      continue;
    }

    const dateCheck = validatePublicationDate(pubDate, { maxAgeDays: 90 });
    if (!dateCheck.valid) {
      continue;
    }
    const filingDate = dateCheck.iso;

    out.push({
      id: makeDisclosureId(announcementTitle, originalDocumentUrl),
      companyName: source.entityName || source.officialSourceName,
      announcementTitle,
      filingDate,
      reportingPeriod: null,
      officialSourceName: source.officialSourceName,
      originalDocumentUrl,
      shortFactualDescription: truncateSummary(rawDesc, 200) || `Official release published by ${source.officialSourceName}.`,
      financialFigures: null,
      editorialVerificationStatus: 'pending_review',
    });
  }
  return out;
}

export async function runDisclosureFetch(options = {}) {
  const sourcesPath = options.sourcesPath || SOURCES_PATH;
  const disclosuresPath = options.disclosuresPath || DISCLOSURES_PATH;
  const fetchImpl = options.fetchImpl || fetch;

  const sources = JSON.parse(await fs.readFile(sourcesPath, 'utf8'));
  const existing = JSON.parse(await fs.readFile(disclosuresPath, 'utf8'));
  const items = Array.isArray(existing.items) ? [...existing.items] : [];
  const seenUrls = new Set(items.map((i) => canonicalizeUrl(i.originalDocumentUrl || '')));

  let added = 0;
  for (const source of sources) {
    if (!source.enabled || source.feedType !== 'rss' || !source.url) {
      continue;
    }

    try {
      const res = await fetchImpl(source.url, {
        headers: {
          'User-Agent': 'MarketLensBot/2.0 (+https://marketlens.in; official disclosure index)',
          Accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const xml = await res.text();
      const parsed = parseOfficialDisclosureXml(xml, source);
      for (const entry of parsed) {
        const canon = canonicalizeUrl(entry.originalDocumentUrl);
        if (seenUrls.has(canon)) continue;
        seenUrls.add(canon);
        items.unshift(entry);
        added += 1;
      }
    } catch (err) {
      console.warn(
        `[WARN] Official disclosure feed unavailable (${source.officialSourceName}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  const trimmed = items
    .sort((a, b) => new Date(b.filingDate).getTime() - new Date(a.filingDate).getTime())
    .slice(0, 200);

  const nextPayload = {
    ...existing,
    updatedAt: new Date().toISOString(),
    items: trimmed,
  };

  if (options.writeFile !== false) {
    await fs.writeFile(disclosuresPath, JSON.stringify(nextPayload, null, 2) + '\n', 'utf8');
  }

  console.log(`Official disclosure sync complete. Added ${added} pending items for editorial verification.`);
  return nextPayload;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  runDisclosureFetch().catch((err) => {
    console.error('Disclosure fetch failed:', err);
    process.exit(1);
  });
}
