import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { categorizeStory, classifyStoryCategories, extractTags } from './categorize.mjs';
import { canonicalizeUrl, isDuplicateStory } from './dedupe.mjs';
import {
  filterStoryContent,
  redactPanIdentifiers,
  stripPersonalWebmailAddresses,
} from './filter-content.mjs';
import { generateDetailedSummary } from './summarize.mjs';
import { createResearchPipeline, extractVerifiedFacts, findSupportingOfficialSources } from '../research/research.mjs';
import { generateEditorialArticle } from '../editorial/generate-article.mjs';
import { countMeaningfulBodyWords, MAX_ENRICHED_WORDS, MIN_ENRICHED_WORDS, validateKeyTakeaways } from '../editorial/quality-gate.mjs';
import {
  DEFAULT_PUBLIC_ROOT,
  loadOrInitImageLibrary,
  cleanupOrphanedGeneratedImages,
  DEFAULT_LIBRARY_PATH,
  isGenericFallbackImagePath,
  verifyImageAssetOnDisk,
} from '../media/library.mjs';
import { assignBatchImages, isCompatibleImageForArticle } from '../media/select-image.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_SOURCES_PATH = path.join(__dirname, 'sources.json');
const DEFAULT_RAW_PATH = path.join(ROOT_DIR, 'src', 'data', 'news-raw.json');
const DEFAULT_PUBLISHED_PATH = path.join(ROOT_DIR, 'src', 'data', 'published-news.json');
const DEFAULT_REVIEW_PATH = path.join(ROOT_DIR, 'src', 'data', 'review-queue.json');
const DEFAULT_STATUS_PATH = path.join(ROOT_DIR, 'src', 'data', 'feed-status.json');
const DEFAULT_HEALTH_PATH = path.join(ROOT_DIR, 'src', 'data', 'feed-health.json');

const DEFAULT_MAX_AGE_DAYS = Number(process.env.NEWS_MAX_AGE_DAYS || 14);
const DEFAULT_MAX_PUBLISHED_ITEMS = 200;
const DEFAULT_MAX_RAW_ITEMS = 250;
const DEFAULT_MAX_REVIEW_ITEMS = 200;
const FUTURE_SKEW_TOLERANCE_MS = 15 * 60 * 1000;
const EDITORIAL_SCHEMA_VERSION = 8;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
});

/**
 * Validates that a URL is well-formed and strictly uses http: or https:.
 */
export function validateHttpUrl(rawUrl = '') {
  if (typeof rawUrl !== 'string') return null;
  let trimmed = rawUrl.trim();
  if (!trimmed) return null;
  // Normalize malformed double-prefixed links emitted by feeds like SEBI (e.g. https://www.sebi.gov.in/https://www.sebi.gov.in/...)
  trimmed = trimmed.replace(/^https?:\/\/[^/]+\/(https?:\/\/)/i, '$1');
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    parsed.pathname = parsed.pathname.replace(/\/{2,}/g, '/');
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Strips markup, scripts, styles, event handlers, and unsafe URL schemes into
 * plain text. Crucially, angle-bracket entities (&lt;, &gt;, &#60;, &#62;)
 * are NEVER decoded back into '<' or '>' so encoded tags cannot become live HTML.
 */
export function stripHtml(input = '', options = {}) {
  const { redactPii = true } = options;
  let text = String(input || '');

  // Unwrap CDATA sections first
  text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

  // Remove complete dangerous blocks (both raw and entity-encoded forms)
  text = text
    .replace(/<(script|style|noscript|iframe|object|embed|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/&lt;(script|style|noscript|iframe|object|embed|svg)\b[\s\S]*?&lt;\/\1&gt;/gi, ' ');

  // Remove any entity-encoded tags (&lt;...&gt; / &#60;...&#62; / &#x3c;...&#x3e;)
  text = text
    .replace(/(?:&lt;|&#0*60;|&#x0*3c;)[\s\S]*?(?:&gt;|&#0*62;|&#x0*3e;)/gi, ' ');

  // Remove raw HTML/XML tags
  text = text.replace(/<[^>]*>/g, ' ');

  // Strip dangerous schemes and inline event-handler fragments if any survived
  text = text
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '')
    .replace(/\bon[a-z]+\s*=\s*(['"])[\s\S]*?\1/gi, ' ');

  // Strip Cloudflare email protection obfuscation placeholders
  text = text.replace(/\[email(?:&#160;|&nbsp;|\s)*protected\]/gi, '');

  // Decode safe text punctuation & currency entities only (NEVER < or >)
  text = text
    .replace(/&amp;|&#0*38;/gi, '&')
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;|&#0*160;/gi, ' ')
    .replace(/&#0*8377;|&#x0*20b9;/gi, '₹')
    .replace(/&reg;|&#0*174;/gi, '®')
    .replace(/&rsquo;|&lsquo;|&#0*8216;|&#0*8217;/gi, "'")
    .replace(/&rdquo;|&ldquo;|&#0*8220;|&#0*8221;/gi, '"')
    .replace(/&ndash;|&#0*8211;|&#x0*2013;/gi, '-')
    .replace(/&mdash;|&#0*8212;|&#x0*2014;/gi, '—');

  // Redact personal taxpayer PAN identifiers (case-insensitive) and personal webmail addresses
  if (redactPii) {
    text = stripPersonalWebmailAddresses(redactPanIdentifiers(text));
  }

  // Final defense: remove any remaining '<' or '>' characters or unencoded lt/gt entities
  text = text
    .replace(/[<>]/g, ' ')
    .replace(/&lt;|&#0*60;|&#x0*3c;|&gt;|&#0*62;|&#x0*3e;/gi, ' ');

  return text.replace(/\s+/g, ' ').trim();
}

export function truncateSummary(text = '', maxLength = 220) {
  const clean = stripHtml(text);
  if (!clean) return '';
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 3).trimEnd()}...`;
}

export function buildSafeExcerpt(rawDesc, title, maxLength = 220) {
  const clean = truncateSummary(rawDesc, maxLength);
  if (!clean || clean.length < 25) return '';
  if (clean.toLowerCase() === title.toLowerCase()) return '';
  if (/^(read more|click here|continue reading)\b/i.test(clean)) return '';
  return clean;
}

function extractText(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object' && '#text' in val) return String(val['#text']);
  return '';
}

function extractAtomLink(linkField) {
  if (!linkField) return '';
  if (typeof linkField === 'string') return linkField;
  if (Array.isArray(linkField)) {
    const alt = linkField.find((l) => l['@_rel'] === 'alternate' || !l['@_rel']);
    return alt?.['@_href'] || linkField[0]?.['@_href'] || '';
  }
  return linkField['@_href'] || extractText(linkField);
}

const MONTH_MAP = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if ([4, 6, 9, 11].includes(month)) return 30;
  if (month >= 1 && month <= 12) return 31;
  return 0;
}

function parseTimezoneOffsetMinutes(tzRaw) {
  if (!tzRaw) return 0;
  const tz = tzRaw.trim().toUpperCase();
  if (tz === 'Z' || tz === 'GMT' || tz === 'UTC' || tz === 'UT') return 0;
  if (tz === 'IST') return 330;
  const match = tz.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3]);
  if (hours > 14 || mins > 59) return null;
  return sign * (hours * 60 + mins);
}

function buildValidatedUtcDate({ year, month, day, hour = 0, minute = 0, second = 0, offsetMinutes = 0 }) {
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const maxDay = daysInMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (!Number.isInteger(second) || second < 0 || second > 59) return null;

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60 * 1000;
  const d = new Date(utcMs);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Parses ISO 8601, RFC 822/2822, and documented SEBI date formats (e.g.
 * "04 Dec, 2026 +0530") with strict calendar bounds validation so impossible
 * dates such as "2026-02-30" or "31 Apr, 2026" are rejected rather than overflowing.
 */
export function parsePublicationDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;

  // 1. ISO 8601: YYYY-MM-DD or YYYY-MM-DDTHH:MM(:SS(.sss))?(Z|±HH:MM|±HHMM)
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i
  );
  if (isoMatch) {
    const offsetMinutes = isoMatch[7] ? parseTimezoneOffsetMinutes(isoMatch[7]) : 0;
    if (offsetMinutes === null) return null;
    return buildValidatedUtcDate({
      year: Number(isoMatch[1]),
      month: Number(isoMatch[2]),
      day: Number(isoMatch[3]),
      hour: isoMatch[4] ? Number(isoMatch[4]) : 0,
      minute: isoMatch[5] ? Number(isoMatch[5]) : 0,
      second: isoMatch[6] ? Number(isoMatch[6]) : 0,
      offsetMinutes,
    });
  }

  // 2. RFC 822/2822 and SEBI formats:
  //    Examples:
  //      "Sun, 06 Dec 2026 10:00:00 GMT"
  //      "06 Dec 2026 22:00:05 +0530"
  //      "04 Dec, 2026 +0530"
  //      "04 Dec, 2026"
  const rfcOrSebiMatch = trimmed.match(
    /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+)?(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s+(Z|GMT|UTC|UT|IST|[+-]\d{2}:?\d{2}))?$/i
  );
  if (rfcOrSebiMatch) {
    const monthKey = rfcOrSebiMatch[2].slice(0, 3).toLowerCase();
    const month = MONTH_MAP[monthKey];
    if (!month) return null;
    const offsetMinutes = rfcOrSebiMatch[7] ? parseTimezoneOffsetMinutes(rfcOrSebiMatch[7]) : 0;
    if (offsetMinutes === null) return null;
    return buildValidatedUtcDate({
      year: Number(rfcOrSebiMatch[3]),
      month,
      day: Number(rfcOrSebiMatch[1]),
      hour: rfcOrSebiMatch[4] ? Number(rfcOrSebiMatch[4]) : 0,
      minute: rfcOrSebiMatch[5] ? Number(rfcOrSebiMatch[5]) : 0,
      second: rfcOrSebiMatch[6] ? Number(rfcOrSebiMatch[6]) : 0,
      offsetMinutes,
    });
  }

  // 3. NSE India timestamp format: "08-Dec-2026 22:59:47" (IST +0530)
  const nseMatch = trimmed.match(
    /^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/i
  );
  if (nseMatch) {
    const monthKey = nseMatch[2].slice(0, 3).toLowerCase();
    const month = MONTH_MAP[monthKey];
    if (!month) return null;
    return buildValidatedUtcDate({
      year: Number(nseMatch[3]),
      month,
      day: Number(nseMatch[1]),
      hour: Number(nseMatch[4]),
      minute: Number(nseMatch[5]),
      second: Number(nseMatch[6]),
      offsetMinutes: 330,
    });
  }

  return null;
}

/**
 * Validates publication date strictly without ever falling back to current time.
 */
export function validatePublicationDate(rawDate, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const maxAgeDays =
    typeof options.maxAgeDays === 'number' && options.maxAgeDays > 0
      ? options.maxAgeDays
      : DEFAULT_MAX_AGE_DAYS;

  if (!rawDate || typeof rawDate !== 'string' || rawDate.trim().length === 0) {
    return { valid: false, reason: 'missing_publication_date', iso: null };
  }

  const parsed = parsePublicationDate(rawDate);
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return { valid: false, reason: 'invalid_publication_date', iso: null };
  }

  if (parsed.getTime() > now.getTime() + FUTURE_SKEW_TOLERANCE_MS) {
    return { valid: false, reason: 'future_publication_date', iso: null };
  }

  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  if (now.getTime() - parsed.getTime() > maxAgeMs) {
    return { valid: false, reason: 'stale_story_age', iso: null };
  }

  return { valid: true, reason: null, iso: parsed.toISOString() };
}

export function makeStoryId(title, sourceUrl) {
  return crypto
    .createHash('sha1')
    .update(`${canonicalizeUrl(sourceUrl)}|${title.toLowerCase().trim()}`)
    .digest('hex')
    .slice(0, 12);
}

export function makeStorySlug(title, publishedAtIso, id) {
  const datePrefix = (publishedAtIso || '').slice(0, 10) || 'news';
  const safeTitle = redactPanIdentifiers(String(title || ''))
    .replace(/\bpan\s*\[redacted\]/gi, ' ')
    .replace(/\[redacted\]/gi, ' ');
  const base = safeTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${datePrefix}-${base || 'market-brief'}-${id.slice(0, 6)}`;
}

export function parseFeedXml(xmlText, source, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;

  let parsed;
  try {
    parsed = xmlParser.parse(xmlText);
  } catch {
    return { items: [], rejected: [{ reason: 'malformed_xml', title: '' }] };
  }

  if (!parsed || (!parsed.rss && !parsed['rdf:RDF'] && !parsed.feed)) {
    return {
      items: [],
      rejected: [{ reason: 'malformed_or_unsupported_xml', title: '' }],
      cleanDescriptions: new Map(),
    };
  }

  let rawItems = [];
  if (parsed?.rss?.channel?.item) {
    rawItems = Array.isArray(parsed.rss.channel.item)
      ? parsed.rss.channel.item
      : [parsed.rss.channel.item];
  } else if (parsed?.['rdf:RDF']?.item) {
    rawItems = Array.isArray(parsed['rdf:RDF'].item)
      ? parsed['rdf:RDF'].item
      : [parsed['rdf:RDF'].item];
  } else if (parsed?.feed?.entry) {
    rawItems = Array.isArray(parsed.feed.entry)
      ? parsed.feed.entry
      : [parsed.feed.entry];
  }

  const items = [];
  const rejected = [];
  const cleanDescriptions = new Map();

  for (const item of rawItems) {
    const title = stripHtml(extractText(item.title));
    const rawLink =
      extractText(item.link) || extractAtomLink(item.link) || extractText(item.guid);
    const sourceUrl = validateHttpUrl(stripHtml(rawLink, { redactPii: false }));

    if (!title) {
      rejected.push({ reason: 'missing_title', title: '' });
      continue;
    }

    if (!sourceUrl) {
      rejected.push({ reason: 'invalid_or_unsafe_url', title });
      continue;
    }

    const rawPubDate =
      extractText(item.pubDate) ||
      extractText(item.published) ||
      extractText(item.updated) ||
      extractText(item['dc:date']);

    const dateCheck = validatePublicationDate(rawPubDate, { now, maxAgeDays });
    if (!dateCheck.valid) {
      rejected.push({ reason: dateCheck.reason, title });
      continue;
    }

    const rawDesc =
      extractText(item.description) ||
      extractText(item.summary) ||
      extractText(item.content);
    const cleanDesc = stripHtml(rawDesc);
    const summary = buildSafeExcerpt(rawDesc, title, 220);

    const category = categorizeStory(title, cleanDesc || summary, source.defaultCategory, {
      region: source.region,
      sourceId: source.id,
      defaultCategory: source.defaultCategory,
    });
    const tags = extractTags(title, cleanDesc || summary);
    const { detailedSummary, summaryQuality, summaryFingerprint } = generateDetailedSummary({
      title,
      cleanDescription: cleanDesc,
      sourceName: source.name,
      category,
      tags,
      officialSource: Boolean(source.officialSource),
      publishedAt: dateCheck.iso,
    });

    const id = makeStoryId(title, sourceUrl);
    const slug = makeStorySlug(title, dateCheck.iso, id);
    const contentCheck = filterStoryContent({
      title,
      summary: [summary, ...detailedSummary].filter(Boolean).join(' '),
      slug,
      sourceUrl,
    });
    if (!contentCheck.allowed) {
      rejected.push({ reason: contentCheck.reason, title });
      continue;
    }

    cleanDescriptions.set(id, cleanDesc);

    items.push({
      id,
      slug,
      title,
      summary,
      detailedSummary,
      summaryQuality,
      summaryFingerprint,
      category,
      tags,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl,
      region: source.region || 'India',
      officialSource: Boolean(source.officialSource),
      publishedAt: dateCheck.iso,
      fetchedAt: now.toISOString(),
      publishedAutomatically: true,
    });
  }

  return { items, rejected, cleanDescriptions };
}

export function parseFederalRegisterJson(rawText, source, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    return { items: [], rejected: [{ reason: 'malformed_json', title: '' }], cleanDescriptions: new Map() };
  }
  const results = Array.isArray(data?.results) ? data.results : [];
  const items = [];
  const rejected = [];
  const cleanDescriptions = new Map();

  for (const doc of results) {
    const title = stripHtml(doc?.title || '');
    const sourceUrl = validateHttpUrl(doc?.body_html_url || doc?.html_url || '');
    const pdfUrl = validateHttpUrl(doc?.pdf_url || '');
    if (!title) {
      rejected.push({ reason: 'missing_title', title: '' });
      continue;
    }
    if (!sourceUrl) {
      rejected.push({ reason: 'invalid_or_unsafe_url', title });
      continue;
    }
    const dateCheck = validatePublicationDate(String(doc?.publication_date || ''), { now, maxAgeDays });
    if (!dateCheck.valid) {
      rejected.push({ reason: dateCheck.reason, title });
      continue;
    }
    const rawDesc = doc?.abstract || '';
    const cleanDesc = stripHtml(rawDesc);
    const summary = buildSafeExcerpt(rawDesc, title, 220);
    const category = categorizeStory(title, cleanDesc || summary, source.defaultCategory, {
      region: source.region,
      sourceId: source.id,
      defaultCategory: source.defaultCategory,
    });
    const tags = extractTags(title, cleanDesc || summary);
    const { detailedSummary, summaryQuality, summaryFingerprint } = generateDetailedSummary({
      title,
      cleanDescription: cleanDesc,
      sourceName: source.name,
      category,
      tags,
      officialSource: true,
      publishedAt: dateCheck.iso,
    });
    const id = makeStoryId(title, sourceUrl);
    const slug = makeStorySlug(title, dateCheck.iso, id);
    const contentCheck = filterStoryContent({
      title,
      summary: [summary, ...detailedSummary].filter(Boolean).join(' '),
      slug,
      sourceUrl,
      ...(pdfUrl ? { pdfUrl } : {}),
    });
    if (!contentCheck.allowed) {
      rejected.push({ reason: contentCheck.reason, title });
      continue;
    }
    cleanDescriptions.set(id, cleanDesc);
    items.push({
      id,
      slug,
      title,
      summary,
      detailedSummary,
      summaryQuality,
      summaryFingerprint,
      category,
      tags,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl,
      ...(pdfUrl ? { pdfUrl } : {}),
      region: source.region || 'Global',
      officialSource: true,
      publishedAt: dateCheck.iso,
      firstSeenAt: now.toISOString(),
      fetchedAt: now.toISOString(),
      publishedAutomatically: true,
    });
  }

  return { items, rejected, cleanDescriptions };
}

export function parseNseJson(rawText, source, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  let list;
  try {
    const parsed = JSON.parse(rawText);
    list = Array.isArray(parsed) ? parsed : [];
  } catch {
    return { items: [], rejected: [{ reason: 'malformed_json', title: '' }], cleanDescriptions: new Map() };
  }

  const items = [];
  const rejected = [];
  const cleanDescriptions = new Map();

  for (const row of list) {
    const company = stripHtml(row?.sm_name || row?.symbol || '');
    const subject = stripHtml(row?.desc || '');
    const title = company && subject ? `${company}: ${subject}` : stripHtml(row?.attchmntText || subject || company);
    const sourceUrl = validateHttpUrl(row?.attchmntFile || '');
    if (!title || title.length < 15) {
      rejected.push({ reason: 'missing_title', title: title || '' });
      continue;
    }
    if (!sourceUrl) {
      rejected.push({ reason: 'invalid_or_unsafe_url', title });
      continue;
    }
    const dateCheck = validatePublicationDate(String(row?.an_dt || ''), { now, maxAgeDays });
    if (!dateCheck.valid) {
      rejected.push({ reason: dateCheck.reason, title });
      continue;
    }
    const rawDesc = row?.attchmntText || subject || '';
    const cleanDesc = stripHtml(rawDesc);
    const summary = buildSafeExcerpt(rawDesc, title, 220);
    const category = categorizeStory(title, cleanDesc || summary, source.defaultCategory, {
      region: source.region,
      sourceId: source.id,
      defaultCategory: source.defaultCategory,
    });
    const tags = extractTags(title, cleanDesc || summary);
    const { detailedSummary, summaryQuality, summaryFingerprint } = generateDetailedSummary({
      title,
      cleanDescription: cleanDesc,
      sourceName: source.name,
      category,
      tags,
      officialSource: true,
      publishedAt: dateCheck.iso,
    });
    const id = makeStoryId(title, sourceUrl);
    const slug = makeStorySlug(title, dateCheck.iso, id);
    const contentCheck = filterStoryContent({
      title,
      summary: [summary, ...detailedSummary].filter(Boolean).join(' '),
      slug,
      sourceUrl,
      pdfUrl: sourceUrl,
    });
    if (!contentCheck.allowed) {
      rejected.push({ reason: contentCheck.reason, title });
      continue;
    }
    cleanDescriptions.set(id, cleanDesc);
    items.push({
      id,
      slug,
      title,
      summary,
      detailedSummary,
      summaryQuality,
      summaryFingerprint,
      category,
      tags,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl,
      pdfUrl: sourceUrl,
      region: source.region || 'India',
      officialSource: true,
      publishedAt: dateCheck.iso,
      firstSeenAt: now.toISOString(),
      fetchedAt: now.toISOString(),
      publishedAutomatically: true,
    });
  }

  return { items, rejected, cleanDescriptions };
}

function parseFeedPayload(rawText, source, options = {}) {
  if (source.feedType === 'json_federal_register') {
    return parseFederalRegisterJson(rawText, source, options);
  }
  if (source.feedType === 'json_nse') {
    return parseNseJson(rawText, source, options);
  }
  return parseFeedXml(rawText, source, options);
}

async function fetchWithRetry(url, fetchImpl = fetch, retries = 2, options = {}) {
  const baseDelayMs = options.retryBaseMs ?? 500;
  const timeoutMs = options.timeoutMs ?? 12000;
  const userAgent = options.userAgent || 'MarketLensBot/2.0 (+https://marketlens.in; automated financial news aggregator)';
  const accept = options.accept || 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9';
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: {
          'User-Agent': userAgent,
          Accept: accept,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const err = new Error(`HTTP ${response.status} ${response.statusText}`.trim());
        err.httpStatus = response.status;
        // Retry 429 (rate limit) and 5xx only; never retry permanent 4xx blocks (403/404/418)
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          err.noRetry = true;
        }
        throw err;
      }

      return { xml: await response.text(), httpStatus: response.status };
    } catch (err) {
      lastError = err;
      if (err?.noRetry || attempt === retries) {
        throw err;
      }
      if (baseDelayMs > 0) {
        const backoff = Math.min(8000, baseDelayMs * Math.pow(2, attempt));
        await new Promise((resolve) => setTimeout(resolve, backoff));
      }
    }
  }
  throw lastError;
}

export async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await fs.writeFile(tmpPath, payload, 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function extractFeedHealthSignature(feeds = []) {
  return feeds.map(({ id, status, reachable, httpStatus, error }) => ({
    id,
    status,
    reachable: Boolean(reachable),
    httpStatus: httpStatus ?? null,
    error: error || null,
  }));
}

async function readJsonSafe(filePath, fallback) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export async function runFeedIngestion(options = {}) {
  const sourcesPath = options.sourcesPath || DEFAULT_SOURCES_PATH;
  const rawPath = options.rawPath || DEFAULT_RAW_PATH;
  const publishedPath = options.publishedPath || DEFAULT_PUBLISHED_PATH;
  const statusPath = options.statusPath || DEFAULT_STATUS_PATH;
  const isCustomTarget = path.resolve(publishedPath) !== path.resolve(DEFAULT_PUBLISHED_PATH);
  const reviewPath =
    options.reviewPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'review-queue.json')
      : DEFAULT_REVIEW_PATH);
  const healthPath =
    options.healthPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'feed-health.json')
      : DEFAULT_HEALTH_PATH);
  const libraryPath =
    options.libraryPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'image-library.json')
      : DEFAULT_LIBRARY_PATH);
  const imageOutputRoot =
    options.imageOutputRoot ||
    (isCustomTarget ? path.join(path.dirname(publishedPath), 'public', 'images', 'articles') : undefined);
  const publicRoots = [
    imageOutputRoot ? path.resolve(imageOutputRoot, '..', '..') : null,
    imageOutputRoot ? path.dirname(imageOutputRoot) : null,
    DEFAULT_PUBLIC_ROOT,
  ].filter(Boolean);
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const nowIso = now.toISOString();
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const maxPublishedItems = options.maxPublishedItems ?? DEFAULT_MAX_PUBLISHED_ITEMS;
  const maxRawItems = options.maxRawItems ?? DEFAULT_MAX_RAW_ITEMS;
  const writeFiles = options.writeFiles !== false;

  const sources = await readJsonSafe(sourcesPath, []);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const existingRaw = await readJsonSafe(rawPath, { generatedAt: null, totalItems: 0, items: [] });
  const existingPublished = await readJsonSafe(publishedPath, {
    schemaVersion: '1.0',
    updatedAt: null,
    maxItems: maxPublishedItems,
    totalItems: 0,
    items: [],
  });
  const existingReview = await readJsonSafe(reviewPath, {
    schemaVersion: '1.0',
    updatedAt: null,
    totalItems: 0,
    items: [],
  });
  const existingStatus = await readJsonSafe(statusPath, { lastRunAt: null, feeds: [] });
  const existingHealth = await readJsonSafe(healthPath, { lastAttemptedAt: null, lastSuccessfulRunAt: null, warnings: [], feeds: [] });

  const prevRawItems = Array.isArray(existingRaw.items) ? existingRaw.items : [];
  const prevPublishedItems = Array.isArray(existingPublished.items) ? existingPublished.items : [];
  const prevReviewItems = Array.isArray(existingReview.items) ? existingReview.items : [];
  const rawItems = [...prevRawItems];
  const publishedItems = [...prevPublishedItems];
  const reviewQueueItems = [...prevReviewItems];
  const imageLibrary = await loadOrInitImageLibrary(libraryPath, now);
  const prevLibraryJson = JSON.stringify(imageLibrary);
  const newBatchIds = new Set();

  const statusReport = [];
  let newlyPublished = 0;
  let heldForWordCount = 0;
  let rejectedForWordCount = 0;
  let rejectedForImage = 0;
  const fetchedBatches = [];

  function removeHeldStory(item) {
    const canonUrl = canonicalizeUrl(item.sourceUrl || '');
    for (let idx = reviewQueueItems.length - 1; idx >= 0; idx -= 1) {
      const r = reviewQueueItems[idx];
      if (r.id === item.id || (canonUrl && canonicalizeUrl(r.sourceUrl || '') === canonUrl)) {
        reviewQueueItems.splice(idx, 1);
      }
    }
  }

  function enqueueHeldStory(item, reason, wordCount = 0, extra = {}) {
    const piiGuard = filterStoryContent({
      title: item.title || '',
      summary: item.summary || '',
      slug: item.slug,
      sourceUrl: item.sourceUrl,
      pdfUrl: item.pdfUrl,
      supportingSources: item.supportingSources,
    });
    if (!piiGuard.allowed && (piiGuard.matchedRule === 'pan_identifier' || piiGuard.matchedRule === 'private_residential_address')) {
      return;
    }
    const canonUrl = canonicalizeUrl(item.sourceUrl || '');
    const idx = reviewQueueItems.findIndex(
      (r) => r.id === item.id || (canonUrl && canonicalizeUrl(r.sourceUrl || '') === canonUrl)
    );
    const existingEntry = idx !== -1 ? reviewQueueItems[idx] : null;
    const finalReason = reason || 'below_min_word_count';
    const sameReasonAndWords =
      existingEntry &&
      existingEntry.reason === finalReason &&
      Number(existingEntry.wordCount || 0) === Number(wordCount || 0);
    const entry = {
      id: item.id,
      slug: item.slug,
      title: item.title,
      summary: item.summary || existingEntry?.summary || '',
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      officialSource: item.officialSource !== undefined ? Boolean(item.officialSource) : existingEntry?.officialSource,
      category: item.category,
      tags: Array.isArray(item.tags) ? item.tags : existingEntry?.tags || [],
      publishedAt: item.publishedAt || existingEntry?.publishedAt,
      firstSeenAt: item.firstSeenAt || existingEntry?.firstSeenAt || nowIso,
      wordCount: Number(wordCount || 0),
      reason: finalReason,
      heldAt: sameReasonAndWords && existingEntry.heldAt ? existingEntry.heldAt : nowIso,
      lastCheckedSchema: extra.lastCheckedSchema ?? existingEntry?.lastCheckedSchema ?? EDITORIAL_SCHEMA_VERSION,
      ...(extra.lastReconsideredAt ? { lastReconsideredAt: extra.lastReconsideredAt } : {}),
    };
    if (idx !== -1) {
      reviewQueueItems[idx] = entry;
    } else {
      reviewQueueItems.unshift(entry);
    }
  }

  for (const source of sources) {
    if (!source.enabled) {
      statusReport.push({
        id: source.id,
        name: source.name,
        status: 'disabled',
        reachable: false,
        httpStatus: null,
        fetchedCount: 0,
        eligibleCount: 0,
        publishedCount: 0,
        rejectedCount: 0,
        duplicateCount: 0,
      });
      continue;
    }

    const validFeedUrl = validateHttpUrl(source.url);
    if (!validFeedUrl) {
      statusReport.push({
        id: source.id,
        name: source.name,
        status: 'error',
        reachable: false,
        httpStatus: null,
        error: 'Invalid or non-HTTP(S) feed URL',
        fetchedCount: 0,
        eligibleCount: 0,
        publishedCount: 0,
        rejectedCount: 0,
        duplicateCount: 0,
        checkedAt: nowIso,
      });
      console.warn(`[WARN] Invalid feed URL skipped (${source.name})`);
      continue;
    }

    try {
      const { xml, httpStatus } = await fetchWithRetry(
        validFeedUrl,
        fetchImpl,
        options.retries ?? 2,
        {
          retryBaseMs: options.retryBaseMs,
          timeoutMs: options.timeoutMs,
          userAgent: source.userAgent || (source.id === 'pib-finance' ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' : undefined),
          accept: source.feedType?.startsWith('json_') ? 'application/json, text/plain;q=0.9' : undefined,
        }
      );
      const parsed = parseFeedPayload(xml, source, { now, maxAgeDays });
      fetchedBatches.push({
        source,
        httpStatus,
        eligibleItems: parsed.items,
        rejected: [...parsed.rejected],
        cleanDescriptions: parsed.cleanDescriptions || new Map(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const httpStatus = typeof err?.httpStatus === 'number' ? err.httpStatus : null;
      statusReport.push({
        id: source.id,
        name: source.name,
        status: 'error',
        reachable: httpStatus !== null,
        httpStatus,
        error: msg,
        fetchedCount: 0,
        eligibleCount: 0,
        publishedCount: 0,
        rejectedCount: 0,
        duplicateCount: 0,
        checkedAt: nowIso,
      });
      console.warn(`[WARN] Feed failed (${source.name}): ${msg}`);
    }
  }

  const enableResearch = options.enableResearch !== false;
  const researchPipeline = enableResearch
    ? createResearchPipeline({ fetchImpl, ...(options.researchOptions || {}) })
    : null;

  const primaryPool = [
    ...publishedItems.filter((x) => x.officialSource),
    ...fetchedBatches.flatMap((b) => b.eligibleItems.filter((x) => x.officialSource)),
  ];

  async function enrichStoryWithEditorial(item, cleanDescription = '') {
    let researchBundle;
    if (!enableResearch || !researchPipeline) {
      const primaryFacts = extractVerifiedFacts(cleanDescription || item.summary || '', item.title, []);
      const supportingSources = item.sourceUrl
        ? [{ title: item.title, sourceName: item.sourceName, url: item.sourceUrl, publishedAt: item.publishedAt, role: 'primary' }]
        : [];
      researchBundle = {
        primaryFacts,
        supportingSources,
        backgroundContexts: [],
        provenance: {
          primaryPageFetched: false,
          supportingCount: supportingSources.length,
          hasBackgroundContext: false,
        },
      };
    } else {
      researchBundle = await researchPipeline.researchStory(
        { ...item, cleanDescription },
        primaryPool
      );
    }

    if (researchBundle.provenance?.sensitivePiiReason) {
      return {
        rejected: true,
        holdForReview: false,
        wordCount: 0,
        reason: researchBundle.provenance.sensitivePiiReason,
      };
    }

    const editorial = generateEditorialArticle({
      ...item,
      cleanDescription,
      researchBundle,
    });

    const sanitizedSupportingSources = editorial.supportingSources.map(({ snippet: _snippet, ...rest }) => rest);
    const postEditorialSafety = filterStoryContent({
      title: item.title || '',
      summary: [item.summary || '', ...(item.detailedSummary || [])].filter(Boolean).join(' '),
      slug: item.slug,
      sourceUrl: item.sourceUrl,
      pdfUrl: item.pdfUrl,
      articleSections: editorial.articleSections,
      keyTakeaways: editorial.keyTakeaways,
      supportingSources: sanitizedSupportingSources,
      pdfDocumentUrl: researchBundle.provenance?.pdfDocumentUrl,
    });
    if (!postEditorialSafety.allowed) {
      return {
        rejected: true,
        holdForReview: false,
        wordCount: 0,
        reason: postEditorialSafety.reason || 'prohibited_or_sensitive_content',
      };
    }

    const bodyWords = countMeaningfulBodyWords(editorial.articleSections);
    if (
      editorial.editorialStatus !== 'enriched' ||
      bodyWords < MIN_ENRICHED_WORDS ||
      bodyWords > MAX_ENRICHED_WORDS ||
      !Array.isArray(editorial.keyTakeaways) ||
      editorial.keyTakeaways.length < 3
    ) {
      return {
        rejected: true,
        holdForReview: Boolean(editorial.holdForReview),
        wordCount: editorial.wordCount || bodyWords,
        reason: editorial.qualityIssues?.[0] || 'insufficient_primary_evidence_for_300_words',
      };
    }

    const srcMeta = sourceById.get(item.sourceId);
    const bodyTextForCat = (editorial.articleSections || []).flatMap((s) => s.paragraphs || []).join(' ');
    const catResult = classifyStoryCategories({
      title: item.title,
      summary: item.summary || cleanDescription,
      bodyText: bodyTextForCat,
      sourceName: item.sourceName,
      sourceId: item.sourceId,
      region: item.region || srcMeta?.region,
      defaultCategory: srcMeta?.defaultCategory || item.category || 'indian-stock-market',
    });

    return {
      ...item,
      category: catResult.primaryCategory,
      categories: catResult.categories,
      tags: item.tags?.length ? item.tags : extractTags(item.title, bodyTextForCat),
      firstSeenAt: item.firstSeenAt || nowIso,
      lastProcessedAt: nowIso,
      editorialVersion: EDITORIAL_SCHEMA_VERSION,
      editorialStatus: 'enriched',
      wordCount: bodyWords,
      primaryWordCount: editorial.primaryWordCount,
      primaryFactCount: researchBundle.primaryFacts?.length || 0,
      readingTimeMinutes: editorial.readingTimeMinutes,
      articleSections: editorial.articleSections,
      keyTakeaways: editorial.keyTakeaways,
      supportingSources: sanitizedSupportingSources,
      researchProvenance: {
        primaryPageFetched: Boolean(researchBundle.provenance?.primaryPageFetched),
        pdfAttempted: Boolean(researchBundle.provenance?.pdfAttempted),
        pdfExtracted: Boolean(researchBundle.provenance?.pdfExtracted),
        pdfDocumentUrl: researchBundle.provenance?.pdfDocumentUrl,
        pdfFailureReason: researchBundle.provenance?.pdfFailureReason,
        supportingCount: researchBundle.provenance?.supportingCount || editorial.supportingSources.length,
        primaryFactCount: researchBundle.primaryFacts?.length || 0,
        hasBackgroundContext: false,
      },
    };
  }

  for (const batch of fetchedBatches) {
    const { source, httpStatus, eligibleItems, rejected, cleanDescriptions } = batch;
    let publishedForSource = 0;
    let duplicateForSource = 0;
    let enrichedForSource = 0;
    let heldForSource = 0;
    let pdfAttemptedForSource = 0;
    let pdfExtractedForSource = 0;
    let pdfFailedForSource = 0;

    const newestSourceDate = eligibleItems
      .map((i) => i.publishedAt)
      .filter(Boolean)
      .sort()
      .reverse()[0] || null;

    for (const item of eligibleItems) {
      let targetItem = item;
      let cleanDesc = cleanDescriptions.get(item.id) || '';

      // Commercial discovery feeds must NEVER publish snippets alone; resolve matching official primary source if any
      if (source.discoveryOnly === true || source.officialSource === false) {
        const officialMatches = findSupportingOfficialSources(item, primaryPool, 1);
        const matchedCandidate = officialMatches[0];
        const matchedPoolObj = matchedCandidate
          ? primaryPool.find((p) => canonicalizeUrl(p.sourceUrl || '') === canonicalizeUrl(matchedCandidate.url || ''))
          : null;
        const pubTime = new Date(item.publishedAt).getTime();
        const matchTime = matchedPoolObj ? new Date(matchedPoolObj.publishedAt).getTime() : 0;
        const closeInTime = matchedPoolObj && Math.abs(pubTime - matchTime) <= 7 * 24 * 3600 * 1000;

        if (!matchedPoolObj || !closeInTime) {
          rejected.push({ reason: 'commercial_discovery_no_official_source', title: item.title });
          enqueueHeldStory(item, 'commercial_discovery_no_official_source', 0);
          heldForSource += 1;
          continue;
        }
        // Promote verified official source instead of commercial headline
        targetItem = matchedPoolObj;
        cleanDesc = matchedPoolObj.summary || '';
      }

      const itemCanonUrl = canonicalizeUrl(targetItem.sourceUrl || '');
      const existingPubIdx = publishedItems.findIndex(
        (existing) =>
          existing.id === targetItem.id ||
          (itemCanonUrl && canonicalizeUrl(existing.sourceUrl || '') === itemCanonUrl)
      );

      if (existingPubIdx !== -1) {
        const existing = publishedItems[existingPubIdx];
        const existingBodyWords = countMeaningfulBodyWords(existing.articleSections);
        const existingTakeawaysOk = validateKeyTakeaways(existing.keyTakeaways, {
          title: existing.title,
          bodyText: (existing.articleSections || []).flatMap((s) => s.paragraphs || []).join(' '),
          introParagraph: existing.articleSections?.[0]?.paragraphs?.[0] || '',
        }).valid;
        const alreadyValidEnriched =
          existing.editorialStatus === 'enriched' &&
          existingBodyWords >= MIN_ENRICHED_WORDS &&
          existingBodyWords <= MAX_ENRICHED_WORDS &&
          existingTakeawaysOk &&
          existing.editorialVersion === EDITORIAL_SCHEMA_VERSION;
        const needsUpdate =
          !alreadyValidEnriched ||
          !Array.isArray(existing.detailedSummary) ||
          existing.detailedSummary.length === 0 ||
          existing.summaryFingerprint !== targetItem.summaryFingerprint;

        if (needsUpdate) {
          const enriched = await enrichStoryWithEditorial(
            {
              ...existing,
              summary: targetItem.summary || existing.summary,
              detailedSummary: targetItem.detailedSummary,
              summaryQuality: targetItem.summaryQuality,
              summaryFingerprint: targetItem.summaryFingerprint,
              pdfUrl: targetItem.pdfUrl || existing.pdfUrl,
            },
            cleanDesc
          );
          if (!enriched.rejected) {
            enrichedForSource += 1;
            publishedItems[existingPubIdx] = enriched;
            removeHeldStory(enriched);
            const existingRawIdx = rawItems.findIndex(
              (r) =>
                r.id === targetItem.id ||
                (itemCanonUrl && canonicalizeUrl(r.sourceUrl || '') === itemCanonUrl)
            );
            if (existingRawIdx !== -1) {
              rawItems[existingRawIdx] = enriched;
            }
          } else {
            // Do not keep articles failing the 300-word editorial quality gate in publishedItems
            publishedItems.splice(existingPubIdx, 1);
            const existingRawIdx = rawItems.findIndex(
              (r) =>
                r.id === targetItem.id ||
                (itemCanonUrl && canonicalizeUrl(r.sourceUrl || '') === itemCanonUrl)
            );
            if (existingRawIdx !== -1) rawItems.splice(existingRawIdx, 1);
            if (enriched.holdForReview) {
              enqueueHeldStory(existing, enriched.reason, enriched.wordCount);
              heldForWordCount += 1;
              heldForSource += 1;
              rejectedForWordCount += 1;
            }
          }
        }
        duplicateForSource += 1;
        continue;
      }

      if (isDuplicateStory(targetItem, publishedItems) || isDuplicateStory(targetItem, rawItems)) {
        duplicateForSource += 1;
        continue;
      }

      const enrichedNew = await enrichStoryWithEditorial(targetItem, cleanDesc);
      if (enrichedNew.researchProvenance?.pdfAttempted) {
        pdfAttemptedForSource += 1;
        if (enrichedNew.researchProvenance.pdfExtracted) pdfExtractedForSource += 1;
        else pdfFailedForSource += 1;
      }
      if (enrichedNew.rejected) {
        rejected.push({ reason: enrichedNew.reason, title: targetItem.title });
        if (enrichedNew.holdForReview) {
          enqueueHeldStory(targetItem, enrichedNew.reason, enrichedNew.wordCount);
          heldForWordCount += 1;
          heldForSource += 1;
          rejectedForWordCount += 1;
        } else if (String(enrichedNew.reason).includes('word_count')) {
          rejectedForWordCount += 1;
        }
        continue;
      }

      removeHeldStory(enrichedNew);
      enrichedForSource += 1;
      rawItems.unshift(enrichedNew);
      publishedItems.unshift(enrichedNew);
      newBatchIds.add(enrichedNew.id);
      publishedForSource += 1;
      newlyPublished += 1;
    }

    const rejectionBreakdown = {};
    for (const r of rejected) {
      rejectionBreakdown[r.reason] = (rejectionBreakdown[r.reason] || 0) + 1;
    }

    statusReport.push({
      id: source.id,
      name: source.name,
      officialSource: Boolean(source.officialSource),
      status: 'ok',
      reachable: true,
      httpStatus,
      fetchedCount: eligibleItems.length + rejected.length - heldForSource - (publishedForSource > 0 ? 0 : 0),
      itemsDiscovered: eligibleItems.length,
      eligibleCount: eligibleItems.length,
      newItems: publishedForSource + heldForSource,
      publishedCount: publishedForSource,
      enrichedCount: enrichedForSource,
      heldCount: heldForSource,
      rejectedCount: rejected.length,
      duplicateCount: duplicateForSource,
      pdfAttempted: pdfAttemptedForSource,
      pdfExtracted: pdfExtractedForSource,
      pdfFailures: pdfFailedForSource,
      newestPublicationDate: newestSourceDate,
      rejectionBreakdown,
      checkedAt: nowIso,
    });
  }

  // Enforce strict 300–900 word editorial gate & structured summary checks across retained articles
  if (options.backfillMissingEditorial !== false) {
    for (let i = publishedItems.length - 1; i >= 0; i -= 1) {
      const existing = publishedItems[i];
      const safety = filterStoryContent({
        ...existing,
        title: existing.title || '',
        summary: [existing.summary || '', ...(existing.detailedSummary || [])].filter(Boolean).join(' '),
      });
      if (!safety.allowed) {
        publishedItems.splice(i, 1);
        if (safety.matchedRule === 'pan_identifier' || safety.matchedRule === 'private_residential_address') {
          const rawIdx = rawItems.findIndex((r) => r.id === existing.id);
          if (rawIdx !== -1) rawItems.splice(rawIdx, 1);
        }
        continue;
      }
      const existingBodyWords = countMeaningfulBodyWords(existing.articleSections);
      const existingTakeawaysOk = validateKeyTakeaways(existing.keyTakeaways, {
        title: existing.title,
        bodyText: (existing.articleSections || []).flatMap((s) => s.paragraphs || []).join(' '),
        introParagraph: existing.articleSections?.[0]?.paragraphs?.[0] || '',
      }).valid;
      if (
        existing.editorialStatus !== 'enriched' ||
        existingBodyWords < MIN_ENRICHED_WORDS ||
        existingBodyWords > MAX_ENRICHED_WORDS ||
        !existingTakeawaysOk ||
        existing.editorialVersion !== EDITORIAL_SCHEMA_VERSION
      ) {
        const priorNarrative = Array.isArray(existing.articleSections)
          ? existing.articleSections
              .filter(
                (s) =>
                  s.heading &&
                  !['Background and Context', 'Conclusion', 'Summary: Key Takeaways', 'Related Official Disclosures'].includes(
                    s.heading
                  )
              )
              .flatMap((s) => s.paragraphs || [])
              .filter((p) => !/^(Clear primary guidance|For participants across|Readers and compliance teams|Stakeholders should track)/i.test(p))
              .join(' ')
              .replace(/\b(?:According to [^,]+,|The official record specifies that |Reporting on the measure shows that |As detailed in the filing, |Supervisory guidance notes that )/gi, '')
          : '';
        const fallbackDesc = stripHtml(priorNarrative || existing.summary || '');
        const cleanExisting = {
          ...existing,
          summary: stripHtml(existing.summary || ''),
          detailedSummary: Array.isArray(existing.detailedSummary)
            ? existing.detailedSummary.map((p) => stripHtml(p)).filter(Boolean)
            : [],
        };
        const upgraded = await enrichStoryWithEditorial(cleanExisting, fallbackDesc);
        if (upgraded.rejected) {
          publishedItems.splice(i, 1);
          const rawIdx = rawItems.findIndex((r) => r.id === existing.id);
          if (rawIdx !== -1) rawItems.splice(rawIdx, 1);
          if (upgraded.holdForReview) {
            enqueueHeldStory(existing, upgraded.reason, upgraded.wordCount);
            heldForWordCount += 1;
            rejectedForWordCount += 1;
          }
        } else {
          publishedItems[i] = upgraded;
          removeHeldStory(upgraded);
        }
      }
    }
  }

  // Re-evaluate eligible held stories in review-queue.json under the current 300-word standard
  if (options.reconsiderReviewQueue !== false && reviewQueueItems.length > 0) {
    const maxHeldReconsider = options.maxHeldReconsider ?? 120;
    let reconsideredCount = 0;
    const heldSnapshot = [...reviewQueueItems];

    for (const held of heldSnapshot) {
      if (reconsideredCount >= maxHeldReconsider) break;
      if (!held || !held.sourceUrl) continue;
      const heldPii = filterStoryContent(held);
      if (!heldPii.allowed && (heldPii.matchedRule === 'pan_identifier' || heldPii.matchedRule === 'private_residential_address')) {
        removeHeldStory(held);
        continue;
      }
      if ((held.lastCheckedSchema || 0) >= EDITORIAL_SCHEMA_VERSION) continue;
      const isCommercialUnverified = held.reason === 'commercial_discovery_no_official_source';
      if (isCommercialUnverified) {
        const matched = findSupportingOfficialSources(held, primaryPool, 1);
        if (matched.length === 0) {
          enqueueHeldStory(held, held.reason, held.wordCount, {
            lastCheckedSchema: EDITORIAL_SCHEMA_VERSION,
            lastReconsideredAt: nowIso,
          });
          continue;
        }
      }
      if (!held.officialSource && held.reason === 'commercial_discovery_no_official_source') continue;

      const pubTime = held.publishedAt ? new Date(held.publishedAt).getTime() : 0;
      const ageMs = pubTime > 0 ? now.getTime() - pubTime : Infinity;
      if (ageMs > maxAgeDays * 24 * 3600 * 1000) continue;

      const canonHeldUrl = canonicalizeUrl(held.sourceUrl);
      const alreadyPublished =
        publishedItems.some(
          (p) => p.id === held.id || (canonHeldUrl && canonicalizeUrl(p.sourceUrl || '') === canonHeldUrl)
        ) || isDuplicateStory(held, publishedItems);
      if (alreadyPublished) {
        removeHeldStory(held);
        continue;
      }

      reconsideredCount += 1;
      const candidateDesc = stripHtml(held.summary || held.title || '');
      const candidateItem = {
        id: held.id,
        slug: held.slug,
        title: held.title,
        summary: held.summary || held.title,
        detailedSummary: held.detailedSummary || (held.summary ? [held.summary] : []),
        summaryQuality: held.summary ? 'brief' : 'metadata_only',
        summaryFingerprint: held.summaryFingerprint || '',
        category: held.category || 'business-news',
        tags: Array.isArray(held.tags) ? held.tags : [],
        sourceId: held.sourceId || 'official-review',
        sourceName: held.sourceName || 'Official Regulator',
        sourceUrl: held.sourceUrl,
        region: held.region || 'Global',
        officialSource: held.officialSource !== false,
        publishedAt: held.publishedAt || nowIso,
        firstSeenAt: held.firstSeenAt || held.heldAt || nowIso,
        fetchedAt: nowIso,
        publishedAutomatically: true,
      };

      const reconsidered = await enrichStoryWithEditorial(candidateItem, candidateDesc);
      if (!reconsidered.rejected) {
        rawItems.unshift(reconsidered);
        publishedItems.unshift(reconsidered);
        newBatchIds.add(reconsidered.id);
        removeHeldStory(reconsidered);
        newlyPublished += 1;
      } else {
        enqueueHeldStory(held, reconsidered.reason || held.reason, reconsidered.wordCount || held.wordCount, {
          lastCheckedSchema: EDITORIAL_SCHEMA_VERSION,
          lastReconsideredAt: nowIso,
        });
      }
    }
  }

  // Assign reusable batch-unique images to legacy unassigned historical batches (oldest -> newest)
  const assignImages = options.assignImages !== false;
  let totalImageStats = { reusedFromLibrary: 0, generatedNewSvgs: 0, genericFallbacks: 0 };

  if (assignImages) {
    const libById = new Map(imageLibrary.images.map((i) => [i.id, i]));
    const libByFile = new Map(imageLibrary.images.map((i) => [i.filename, i]));
    const needsImageAssignmentOrUpgrade = async (item) => {
      if (!item.imageId || !item.image || !item.imageBatchId) return true;
      if (isGenericFallbackImagePath(item.image)) return true;
      if (options.forceReassignImages) return true;
      if (!item.imageType) return true;
      if (/\bcovering\s+(rbi|sebi|fed|fomc|ai|ecb|boe)\b/i.test(String(item.imageAlt || ''))) return true;
      const libEntry = libById.get(item.imageId) || libByFile.get(item.image);
      if (!libEntry || !isCompatibleImageForArticle(libEntry, item)) return true;
      const diskRes = await verifyImageAssetOnDisk(item.image, publicRoots);
      if (!diskRes.ok || diskRes.isDarkBlueGeneric) return true;
      return false;
    };

    const legacyUnassigned = [];
    for (const item of publishedItems) {
      if (!newBatchIds.has(item.id) && (await needsImageAssignmentOrUpgrade(item))) {
        legacyUnassigned.push(item);
      }
    }
    if (legacyUnassigned.length > 0) {
      const legacyIds = new Set(legacyUnassigned.map((u) => u.id));
      const legacyByBatch = new Map();
      for (const item of legacyUnassigned) {
        const key = String(item.imageBatchId || String(item.fetchedAt || item.publishedAt || nowIso).slice(0, 16));
        if (!legacyByBatch.has(key)) legacyByBatch.set(key, []);
        legacyByBatch.get(key).push(item);
      }
      const chronologicalKeys = [...legacyByBatch.keys()].sort();
      const assignedHistory = publishedItems.filter(
        (item) => !legacyIds.has(item.id) && item.imageId && item.image && item.imageBatchId
      );
      for (const bKey of chronologicalKeys) {
        const resBatch = await assignBatchImages({
          articles: legacyByBatch.get(bKey),
          library: imageLibrary,
          batchId: bKey,
          existingPublishedItems: assignedHistory,
          allowGeneration: options.allowImageGeneration !== false,
          svgGeneratorFn: options.svgGeneratorFn,
          outputRootDir: imageOutputRoot,
          forceReassign: true,
          now,
        });
        totalImageStats.reusedFromLibrary += resBatch.stats.reusedFromLibrary;
        totalImageStats.generatedNewSvgs += resBatch.stats.generatedNewSvgs;
        totalImageStats.genericFallbacks += resBatch.stats.genericFallbacks;
        for (const updated of resBatch.articles) {
          const pIdx = publishedItems.findIndex((p) => p.id === updated.id);
          if (pIdx !== -1) publishedItems[pIdx] = updated;
          const rIdx = rawItems.findIndex((r) => r.id === updated.id);
          if (rIdx !== -1) rawItems[rIdx] = updated;
          assignedHistory.push(updated);
        }
      }
    }

    // Assign batch-unique images to newly published stories in the current batch
    if (newBatchIds.size > 0) {
      const batchArticles = publishedItems.filter((item) => newBatchIds.has(item.id));
      const olderPublished = publishedItems.filter((item) => !newBatchIds.has(item.id));
      const batchSig = crypto
        .createHash('sha1')
        .update([...newBatchIds].sort().join('|'))
        .digest('hex')
        .slice(0, 6);
      const currentBatchId = options.batchId || `batch-${nowIso.slice(0, 19).replace(/[:]/g, '')}-${batchSig}`;
        const resCurrent = await assignBatchImages({
        articles: batchArticles,
        library: imageLibrary,
        batchId: currentBatchId,
        existingPublishedItems: olderPublished,
        allowGeneration: options.allowImageGeneration !== false,
        svgGeneratorFn: options.svgGeneratorFn,
        outputRootDir: imageOutputRoot,
        now,
      });
      totalImageStats.reusedFromLibrary += resCurrent.stats.reusedFromLibrary;
      totalImageStats.generatedNewSvgs += resCurrent.stats.generatedNewSvgs;
      totalImageStats.genericFallbacks += resCurrent.stats.genericFallbacks;
      for (const updated of resCurrent.articles) {
        const pIdx = publishedItems.findIndex((p) => p.id === updated.id);
        if (pIdx !== -1) publishedItems[pIdx] = updated;
        const rIdx = rawItems.findIndex((r) => r.id === updated.id);
        if (rIdx !== -1) rawItems[rIdx] = updated;
      }
    }

    // Final mandatory verified-image gate: NEVER auto-publish missing, broken, generic, or incompatible images; move to review queue
    const finalLibById = new Map(imageLibrary.images.map((i) => [i.id, i]));
    const finalLibByFile = new Map(imageLibrary.images.map((i) => [i.filename, i]));
    for (let i = publishedItems.length - 1; i >= 0; i -= 1) {
      const candidate = publishedItems[i];
      const imgCheck = await verifyImageAssetOnDisk(candidate.image, publicRoots);
      const libEntry = finalLibById.get(candidate.imageId);
      const isGeneric = isGenericFallbackImagePath(candidate.image) || imgCheck.isDarkBlueGeneric;
      const validIdMatch = Boolean(libEntry && libEntry.filename === candidate.image);
      const compatible = libEntry ? isCompatibleImageForArticle(libEntry, candidate) : false;
      if (
        candidate.imageUnavailable ||
        !imgCheck.ok ||
        isGeneric ||
        !validIdMatch ||
        !compatible ||
        !candidate.imageAlt ||
        !candidate.imageCredit ||
        !candidate.imageLicense
      ) {
        publishedItems.splice(i, 1);
        const rIdx = rawItems.findIndex((r) => r.id === candidate.id);
        if (rIdx !== -1) rawItems.splice(rIdx, 1);
        enqueueHeldStory(
          candidate,
          candidate.imageQualityFailureReason || 'Image quality check failed: no suitable article-specific visual available.',
          candidate.wordCount || countMeaningfulBodyWords(candidate.articleSections)
        );
        rejectedForImage += 1;
      }
    }
  }

  const sortedRaw = rawItems
    .filter((item) => {
      const words = countMeaningfulBodyWords(item.articleSections);
      return item.editorialStatus === 'enriched' && words >= MIN_ENRICHED_WORDS && words <= MAX_ENRICHED_WORDS;
    })
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, maxRawItems);

  const sortedPublished = publishedItems
    .filter((item) => {
      const words = countMeaningfulBodyWords(item.articleSections);
      return (
        item.editorialStatus === 'enriched' &&
        words >= MIN_ENRICHED_WORDS &&
        words <= MAX_ENRICHED_WORDS &&
        Array.isArray(item.keyTakeaways) &&
        item.keyTakeaways.length >= 3
      );
    })
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, maxPublishedItems);

  const sortedReview = reviewQueueItems
    .sort((a, b) => new Date(b.heldAt || b.publishedAt || 0).getTime() - new Date(a.heldAt || a.publishedAt || 0).getTime())
    .slice(0, DEFAULT_MAX_REVIEW_ITEMS);

  if (assignImages && options.cleanupOrphanImages !== false) {
    await cleanupOrphanedGeneratedImages({
      library: imageLibrary,
      publishedItems: sortedPublished,
      publicRoot: imageOutputRoot ? path.resolve(imageOutputRoot, '..', '..') : path.join(ROOT_DIR, 'public'),
      deleteFiles: writeFiles && !isCustomTarget,
    });
  }

  const rawChanged = JSON.stringify(sortedRaw) !== JSON.stringify(prevRawItems);
  const publishedChanged = JSON.stringify(sortedPublished) !== JSON.stringify(prevPublishedItems);
  const reviewChanged = JSON.stringify(sortedReview) !== JSON.stringify(prevReviewItems);
  const libraryChanged = JSON.stringify(imageLibrary) !== prevLibraryJson;
  const feedHealthChanged =
    JSON.stringify(extractFeedHealthSignature(statusReport)) !==
    JSON.stringify(extractFeedHealthSignature(existingStatus.feeds || []));
  const statusChanged = publishedChanged || rawChanged || feedHealthChanged;

  const rawOut = {
    generatedAt: rawChanged ? nowIso : existingRaw.generatedAt,
    totalItems: sortedRaw.length,
    items: sortedRaw,
  };

  const publishedOut = {
    schemaVersion: '1.0',
    updatedAt: publishedChanged ? nowIso : existingPublished.updatedAt,
    maxItems: maxPublishedItems,
    totalItems: sortedPublished.length,
    items: sortedPublished,
  };

  const reviewOut = {
    schemaVersion: '1.0',
    updatedAt: reviewChanged ? nowIso : existingReview.updatedAt,
    totalItems: sortedReview.length,
    items: sortedReview,
  };

  const statusOut = {
    lastRunAt: statusChanged ? nowIso : existingStatus.lastRunAt,
    feeds: statusChanged ? statusReport : existingStatus.feeds,
  };

  // Build machine-readable operational health report with persistent per-source history & warnings
  const prevHealthMap = new Map(
    (Array.isArray(existingHealth.feeds) ? existingHealth.feeds : []).map((f) => [f.id, f])
  );
  const okFeedsCount = statusReport.filter((f) => f.status === 'ok').length;
  const totalPdfFailures = statusReport.reduce((acc, f) => acc + Number(f.pdfFailures || 0), 0);
  const healthFeeds = statusReport.map((f) => {
    const prev = prevHealthMap.get(f.id) || {};
    const isOk = f.status === 'ok';
    const hasFreshDiscoveries = Number(f.newItems || 0) > 0;
    const prevStaleRuns = Number(prev.consecutiveStaleRuns || 0);
    const consecutiveStaleRuns = isOk && !hasFreshDiscoveries && Number(f.itemsDiscovered || 0) > 0 ? prevStaleRuns + 1 : hasFreshDiscoveries ? 0 : prevStaleRuns;
    return {
      id: f.id,
      name: f.name,
      officialSource: Boolean(f.officialSource),
      status: f.status,
      lastAttemptedAt: f.checkedAt || nowIso,
      lastSuccessfulFetch: isOk ? (f.checkedAt || nowIso) : (prev.lastSuccessfulFetch || null),
      httpStatus: f.httpStatus ?? null,
      itemsDiscovered: Number(f.itemsDiscovered || f.eligibleCount || 0),
      newItems: Number(f.newItems || f.publishedCount || 0),
      duplicates: Number(f.duplicateCount || 0),
      enriched: Number(f.enrichedCount || f.publishedCount || 0),
      heldForInsufficientEvidence: Number(f.heldCount || 0),
      published: Number(f.publishedCount || 0),
      pdfAttempted: Number(f.pdfAttempted || 0),
      pdfExtracted: Number(f.pdfExtracted || 0),
      pdfFailures: Number(f.pdfFailures || 0),
      newestPublicationDate: f.newestPublicationDate || prev.newestPublicationDate || null,
      consecutiveStaleRuns,
      error: f.error || null,
    };
  });

  const warnings = [];
  if (okFeedsCount === 0 && statusReport.some((f) => f.status === 'error')) {
    warnings.push('no_successful_fetches');
  }
  if (totalPdfFailures > 0) {
    warnings.push('pdf_extraction_failures');
  }
  if (statusReport.some((f) => f.error === 'Invalid or non-HTTP(S) feed URL')) {
    warnings.push('invalid_source_urls');
  }
  const staleFeedIds = healthFeeds.filter((f) => f.consecutiveStaleRuns >= 3).map((f) => f.id);
  if (staleFeedIds.length > 0) {
    warnings.push(`repeated_stale_entries:${staleFeedIds.join(',')}`);
  }
  if (
    prevPublishedItems.length >= 5 &&
    newlyPublished === 0 &&
    okFeedsCount > 0 &&
    healthFeeds.every((f) => Number(f.newItems || 0) === 0) &&
    Number(existingHealth.consecutiveZeroDiscoveryRuns || 0) >= 2
  ) {
    warnings.push('repeated_zero_new_discoveries');
  }

  const consecutiveZeroDiscoveryRuns =
    newlyPublished === 0 && okFeedsCount > 0
      ? Number(existingHealth.consecutiveZeroDiscoveryRuns || 0) + 1
      : 0;
  const healthOut = {
    schemaVersion: '1.0',
    lastAttemptedAt: statusChanged ? nowIso : (existingHealth.lastAttemptedAt || nowIso),
    lastSuccessfulRunAt: okFeedsCount > 0
      ? (statusChanged ? nowIso : (existingHealth.lastSuccessfulRunAt || nowIso))
      : (existingHealth.lastSuccessfulRunAt || null),
    consecutiveZeroDiscoveryRuns,
    warnings,
    feeds: healthFeeds,
  };
  const healthChanged = statusChanged || JSON.stringify(warnings) !== JSON.stringify(existingHealth.warnings || []);

  const prevValidEnrichedCount = prevPublishedItems.filter(
    (x) => x.editorialStatus === 'enriched' && countMeaningfulBodyWords(x.articleSections) >= MIN_ENRICHED_WORDS
  ).length;
  const okFeedCountCheck = statusReport.filter((s) => s.status === 'ok').length;
  if (
    sortedPublished.length === 0 &&
    (prevValidEnrichedCount > 0 || (prevPublishedItems.length > 0 && okFeedCountCheck === 0))
  ) {
    throw new Error(
      'Safety abort: refusing to replace non-empty published-news dataset with 0 items.'
    );
  }

  if (writeFiles) {
    if (rawChanged) {
      await writeJsonAtomic(rawPath, rawOut);
    }
    if (publishedChanged) {
      await writeJsonAtomic(publishedPath, publishedOut);
    }
    if (reviewChanged) {
      await writeJsonAtomic(reviewPath, reviewOut);
    }
    if (statusChanged) {
      await writeJsonAtomic(statusPath, statusOut);
    }
    if (healthChanged) {
      await writeJsonAtomic(healthPath, healthOut);
    }
    if (libraryChanged) {
      await writeJsonAtomic(libraryPath, imageLibrary);
    }
  }

  const enrichedTotal = sortedPublished.length;
  const briefTotal = 0;
  const okFeeds = statusReport.filter((f) => f.status === 'ok').length;
  const errFeeds = statusReport.filter((f) => f.status === 'error').length;

  // Print clean per-feed report for workflow logs
  console.log('\nFeed Run Summary:');
  for (const f of statusReport) {
    console.log(
      `  - ${f.name} [${f.status}] HTTP=${f.httpStatus ?? 'N/A'} parsed=${f.fetchedCount} eligible=${f.eligibleCount} rejected=${f.rejectedCount} duplicates=${f.duplicateCount} published=${f.publishedCount}${f.error ? ` error="${f.error}"` : ''}`
    );
  }
  console.log(
    `Automated news ingestion complete. Published ${newlyPublished} new unique stories (total dataset: ${sortedPublished.length}/${maxPublishedItems}, enriched: ${enrichedTotal}, heldForWordCount: ${heldForWordCount}, rejectedForImage: ${rejectedForImage}, changed: ${publishedChanged || rawChanged || statusChanged}).`
  );

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (writeFiles && summaryPath) {
    const lines = [
      '### MarketLens Automated Ingestion & Health Summary',
      '',
      `- **Feeds healthy / failing:** ${okFeeds} OK / ${errFeeds} Error`,
      `- **Dataset breakdown:** ${sortedPublished.length}/${maxPublishedItems} retained (${enrichedTotal} verified 300+ word reports with takeaways, ${heldForWordCount} held <300w, ${rejectedForImage} rejected missing/broken image)`,
      `- **New stories published this run:** ${newlyPublished}`,
      '',
      '| Source | Status | HTTP | Parsed | Rejected | Eligible | Duplicates | Published | Notes |',
      '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
      ...statusReport.map(
        (f) =>
          `| ${f.name} | ${f.status} | ${f.httpStatus ?? '—'} | ${f.fetchedCount} | ${f.rejectedCount} | ${f.eligibleCount} | ${f.duplicateCount} | ${f.publishedCount} | ${f.error || 'OK'} |`
      ),
      '',
    ];
    await fs.appendFile(summaryPath, lines.join('\n'), 'utf8').catch(() => {});
  }

  return {
    newlyPublished,
    changed: publishedChanged || rawChanged || statusChanged || libraryChanged || reviewChanged,
    publishedChanged,
    rawChanged,
    reviewChanged,
    statusChanged,
    healthChanged,
    libraryChanged,
    heldForWordCount,
    rejectedForWordCount,
    rejectedForImage,
    imageStats: totalImageStats,
    libraryOut: imageLibrary,
    publishedOut,
    rawOut,
    reviewOut,
    statusOut,
    healthOut,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  runFeedIngestion().catch((err) => {
    console.error('Fatal feed ingestion error:', err);
    process.exit(1);
  });
}
