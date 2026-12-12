import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripHtml } from '../fetch-news/fetch-feeds.mjs';
import {
  filterStoryContent,
  hasPanIdentifier,
  hasPrivateResidentialAddress,
  redactPanIdentifiers,
  stripPersonalWebmailAddresses,
} from '../fetch-news/filter-content.mjs';
import { splitIntoSentences } from '../fetch-news/summarize.mjs';
import { canonicalizeUrl, jaccardSimilarity } from '../fetch-news/dedupe.mjs';
import { createHostComplianceManager } from './robots.mjs';
import { extractOfficialPdfLinksFromHtml, fetchAndExtractOfficialPdf } from './pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WHITELIST_PATH = path.join(__dirname, 'trusted-domains.json');

const KNOWN_INSTITUTION_WIKI_MAP = [
  { pattern: /\b(rbi|reserve bank of india)\b/i, page: 'Reserve_Bank_of_India', entity: 'Reserve Bank of India' },
  { pattern: /\bsebi\b/i, page: 'Securities_and_Exchange_Board_of_India', entity: 'Securities and Exchange Board of India' },
  { pattern: /\b(federal reserve|us fed|fomc|fed rate)\b/i, page: 'Federal_Reserve', entity: 'Federal Reserve' },
  { pattern: /\b(bse|bombay stock exchange)\b/i, page: 'Bombay_Stock_Exchange', entity: 'Bombay Stock Exchange' },
  { pattern: /\bnse\b/i, page: 'National_Stock_Exchange_of_India', entity: 'National Stock Exchange of India' },
  { pattern: /\bspicejet\b/i, page: 'SpiceJet', entity: 'SpiceJet' },
  { pattern: /\bhdfc bank\b/i, page: 'HDFC_Bank', entity: 'HDFC Bank' },
  { pattern: /\bstate bank of india\b/i, page: 'State_Bank_of_India', entity: 'State Bank of India' },
  { pattern: /\bicici bank\b/i, page: 'ICICI_Bank', entity: 'ICICI Bank' },
  { pattern: /\binfosys\b/i, page: 'Infosys', entity: 'Infosys' },
  { pattern: /\bbroadcom\b/i, page: 'Broadcom', entity: 'Broadcom' },
  { pattern: /\bnvidia\b/i, page: 'Nvidia', entity: 'Nvidia' },
  { pattern: /\bbitcoin\b/i, page: 'Bitcoin', entity: 'Bitcoin' },
];

const TOPIC_SIGNAL_WORDS = new Set([
  'fomc', 'monetary', 'policy', 'liquidity', 'supervision', 'supervisory',
  'bonds', 'bond', 'nbfc', 'cooperative', 'ucb', 'ipo', 'drhp', 'cas', 'derivatives',
  'clearing', 'inflation', 'cpi', 'gdp', 'fiscal', 'credit', 'housing', 'infrastructure',
  'kyc', 'compliance', 'recovery', 'disclosure', 'mutual', 'etf', 'insurance', 'digital',
  'currency', 'rupee', 'dollar', 'forex', 'crypto', 'semiconductor', 'airline', 'energy',
  'treasury', 'treasuries', 'bills', 'auction', 'fednow', 'payments', 'cross', 'border',
  'directions', 'section', 'appraisal', 'mortgage', 'lending', 'leasing', 'small', 'finance',
]);

export async function loadTrustedDomains(whitelistPath = DEFAULT_WHITELIST_PATH) {
  const raw = await fs.readFile(whitelistPath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Extracts primary content HTML block safely (avoiding navigation bars, headers, footers, scripts)
 * from permitted official announcements.
 */
export function extractPrimaryPageText(html = '', hostname = '') {
  if (!html || typeof html !== 'string') return '';
  let fragment = html;

  // Prefer official Federal Reserve article container when present
  if (hostname.includes('federalreserve.gov')) {
    const start = html.indexOf('<div id="article"');
    const footer = html.indexOf('<div id="footer"');
    if (start !== -1) {
      fragment = footer > start ? html.slice(start, footer) : html.slice(start, start + 30000);
      // Remove Federal Reserve release timestamp, share toolbar, media contacts, and Cloudflare email protection chrome
      fragment = fragment
        .replace(/<(?:div|p)[^>]*class="[^"]*(?:share|article__time)[^"]*"[^>]*>[\s\S]*?<\/(?:div|p)>/gi, ' ')
        .replace(/<a[^>]*email-protection[^>]*>[\s\S]*?<\/a>/gi, ' ');
      const cutMarkers = [
        'For media inquiries',
        'Media Contacts:',
        'Related Content',
        'Last Update:',
      ];
      let cutAt = -1;
      for (const marker of cutMarkers) {
        const idx = fragment.indexOf(marker);
        if (idx !== -1 && (cutAt === -1 || idx < cutAt)) {
          cutAt = idx;
        }
      }
      if (cutAt !== -1) {
        fragment = fragment.slice(0, cutAt);
      }
    }
  } else if (hostname.includes('sec.gov')) {
    const startIdx = html.search(/<(?:main\b|div[^>]*class="[^"]*article-body[^"]*")/i);
    if (startIdx !== -1) {
      const footerIdx = html.indexOf('<footer', startIdx);
      fragment = footerIdx > startIdx ? html.slice(startIdx, footerIdx) : html.slice(startIdx, startIdx + 35000);
      const cutAt = fragment.search(/(?:###\s*$|Last Reviewed or Updated:|Related Materials|Media Inquiries)/im);
      if (cutAt > 150) fragment = fragment.slice(0, cutAt);
    }
  } else if (
    hostname.includes('ecb.europa.eu') ||
    hostname.includes('bankofengland.co.uk') ||
    hostname.includes('fca.org.uk') ||
    hostname.includes('rba.gov.au') ||
    hostname.includes('bankofcanada.ca')
  ) {
    const startIdx = html.search(/<(?:main\b|article\b|div[^>]*id="content")/i);
    if (startIdx !== -1) {
      const endMatch = html.slice(startIdx).search(/<(?:footer\b|aside\b|section[^>]*class="[^"]*related)/i);
      fragment = endMatch > 0 ? html.slice(startIdx, startIdx + endMatch) : html.slice(startIdx, startIdx + 35000);
      fragment = fragment.replace(/<div[^>]*class="[^"]*(?:breadcrumb|share|cookie|language|toc|social|newsletter)[^"]*"[^>]*>[\s\S]*?<\/div>/gi, ' ');
    }
  } else if (hostname.includes('sebi.gov.in')) {
    const startIdx = html.search(/<(?:main|section\b[^>]*class="[^"]*main[_-]?section[^"]*"|div\b[^>]*class="[^"]*main[_-]?content[^"]*")/i);
    if (startIdx !== -1) {
      const footerIdx = html.indexOf('<footer', startIdx);
      fragment = footerIdx > startIdx ? html.slice(startIdx, footerIdx) : html.slice(startIdx, startIdx + 35000);
    }
  } else {
    const articleMatch = html.match(/<(?:article|main)\b[^>]*>([\s\S]*?)<\/(?:article|main)>/i);
    if (articleMatch) {
      fragment = articleMatch[0];
    }
  }

  fragment = fragment
    .replace(/<(script|style|noscript|nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  return stripHtml(fragment);
}

function isTabularDataDump(sentence = '') {
  const s = String(sentence || '').trim();
  if (!s) return true;
  if (/(?:@\s*--|@@|\^\^|--\s*\([ivx]+\)|--\s+--|\bSr\.?\s*No\.?\b|\bVolume\s*\(One Leg\)|\bVariation over Fortnight\b|\bItem\s+Outstanding as on\b|\bReserve Position @|\bRBI Operations @|\bTenor\s*\((?:Days|Year)\)|\bWeighted Average Rate\b)/i.test(s)) {
    return true;
  }
  if (/\b(?:Overnight Segment|Call Money|Triparty Repo|Market Repo|Cash Reserves Position|Standing Deposit Facility|Marginal Standing Facility|Notice Money|Term Money|Treasury Bills?)\b.*(?:\d[\d,]*\.\d+|--)/i.test(s)) {
    return true;
  }
  if (/\bRe-issue of \d+\.\d+%|\b\d{3,4}\s+\d+\s+(?:Yield|Price)\b|\bTotal\s+\d{4,}\b/i.test(s)) {
    return true;
  }
  if (/\b1\s+2\s+3\s+4\s+5\b/.test(s)) {
    return true;
  }
  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length >= 8) {
    const numericOrDash = tokens.filter((t) => /^[+\-–—₹$€£]?\d[\d,.\-%]*(?:\^[+*#]+)?$|^[-–—@*#Δ^]+$|^\([ivx]+\)$/i.test(t)).length;
    if (numericOrDash >= 3 && numericOrDash / tokens.length >= 0.30) {
      return true;
    }
  }
  return false;
}

function isBoilerplateSentence(sentence = '', title = '') {
  const trimmed = sentence.trim();
  if (trimmed.length < 28) return true;
  if (isTabularDataDump(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (/^(skip to main content|skip to search|an official website|here's how you know|share this|last update|last reviewed|media inquiries|media contacts|related content|read more|click here|board of governors|please note|for media queries|for release at|board votes|ajit prasad|corporate office:|regd\.?\s*office:|registered office:|federal register :: request access)/i.test(lower)) {
    return true;
  }
  if (/\b(?:aggressive automated scraping|programmatic access to these sites is limited|extensive developer apis|federalregister\.gov and ecfr\.gov)\b/i.test(lower)) {
    return true;
  }
  if (/^(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2},\s+\d{4}\b/i.test(lower)) {
    return true;
  }
  if (/^(est|edt|pst|ist)\s+share\b/i.test(lower) || /--\s*--\s*--/.test(trimmed)) {
    return true;
  }
  if (/(?:\(\d{3}\)\s*\d{3}-\d{4}|Phone no:\s*022-|\[email\s*protected\]|Press Release:\s*\d{4}-\d{4}|\bCIN:\s*[A-Z]\d{5}|\bTel\.?:\s*\d{3,5}-|\bPR No\.\s*\d+\/\d{4}\b)/i.test(trimmed)) {
    return true;
  }
  // Reject non-English Hindi/Unicode header fragments (e.g. bilingual Indian PSU PDF letterheads) cleanly
  const nonAsciiLetters = (trimmed.match(/[^\x00-\x7F]/g) || []).length;
  if (nonAsciiLetters / trimmed.length > 0.25) {
    return true;
  }
  if (/\b(?:press releases|rss feeds?|subscribe|all rights reserved|back to top|pdf\s*\(\d+\s*kb\)|view attachment|cookie policy|javascript must be enabled)\b/i.test(lower)) {
    return true;
  }
  if (title && jaccardSimilarity(trimmed, title) >= 0.85) return true;
  return false;
}

/**
 * Deduplicates and filters factual sentences so no prohibited stock-price or duplicate filler
 * enters the research bundle.
 */
export function extractVerifiedFacts(rawText = '', title = '', existingFacts = []) {
  const sentences = splitIntoSentences(rawText);
  const out = [...existingFacts];

  for (const s of sentences) {
    if (isBoilerplateSentence(s, title)) continue;
    const check = filterStoryContent({ title: title || 'Verified primary source fact', summary: s });
    if (!check.allowed) continue;
    const isDup = out.some((prev) => prev.toLowerCase() === s.toLowerCase() || jaccardSimilarity(prev, s) >= 0.72);
    if (!isDup) {
      out.push(s.replace(/\s+\d{1,2}\.$/, '.').trim());
    }
  }
  return out;
}

/**
 * Matches supporting official announcements (RBI, SEBI, Fed, PIB) from the already-ingested
 * official pool using overlapping domain keywords and named entities.
 */
export function findSupportingOfficialSources(item, primaryPool = [], maxMatches = 3) {
  const genericIssuerWords = new Set(['rbi', 'sebi', 'fed', 'federal', 'reserve', 'bank', 'banks', 'banking', 'india']);
  const itemText = `${item.title || ''} ${item.summary || ''} ${(item.tags || []).filter((t) => !genericIssuerWords.has(t.toLowerCase())).join(' ')}`.toLowerCase();
  const itemTokens = new Set(
    itemText
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !genericIssuerWords.has(w) && (TOPIC_SIGNAL_WORDS.has(w) || (item.tags || []).some((t) => t.toLowerCase() === w)))
  );
  if (itemTokens.size === 0) return [];

  const itemCanonUrl = canonicalizeUrl(item.sourceUrl || '');
  const seenCanonUrls = new Set(itemCanonUrl ? [itemCanonUrl] : []);
  const scored = [];
  for (const cand of primaryPool) {
    if (!cand || cand.sourceUrl === item.sourceUrl || cand.id === item.id) continue;
    if (!cand.officialSource) continue;
    const candCanonUrl = canonicalizeUrl(cand.sourceUrl || '');
    if (candCanonUrl && seenCanonUrls.has(candCanonUrl)) continue;
    if (candCanonUrl) seenCanonUrls.add(candCanonUrl);

    const candText = `${cand.title || ''} ${cand.summary || ''} ${(cand.tags || []).filter((t) => !genericIssuerWords.has(t.toLowerCase())).join(' ')}`.toLowerCase();
    const candWords = new Set(candText.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/));

    let overlap = 0;
    for (const tok of itemTokens) {
      if (candWords.has(tok)) overlap += 1;
    }

    if (overlap >= 2 || (overlap === 1 && cand.category === item.category && item.officialSource === false)) {
      scored.push({ cand, overlap });
    }
  }

  return scored
    .sort((a, b) => b.overlap - a.overlap || new Date(b.cand.publishedAt).getTime() - new Date(a.cand.publishedAt).getTime())
    .slice(0, maxMatches)
    .map(({ cand }) => ({
      title: cand.title,
      sourceName: cand.sourceName,
      url: cand.sourceUrl,
      publishedAt: cand.publishedAt,
      role: 'related_official',
      snippet: cand.summary || cand.title,
    }));
}

export function createResearchPipeline(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const whitelistConfigPromise = options.whitelist
    ? Promise.resolve(options.whitelist)
    : loadTrustedDomains(options.whitelistPath);
  const pageCache = options.pageCache || new Map();
  const pdfCache = options.pdfCache || new Map();
  const wikiCache = options.wikiCache || new Map();

  let complianceManagerPromise = null;
  async function getComplianceManager() {
    if (!complianceManagerPromise) {
      const wl = await whitelistConfigPromise;
      complianceManagerPromise = Promise.resolve(
        createHostComplianceManager({
          fetchImpl,
          userAgent: wl.userAgent,
          timeoutMs: options.timeoutMs ?? wl.defaultTimeoutMs ?? 5000,
          robotsCache: options.robotsCache,
        })
      );
    }
    return complianceManagerPromise;
  }

  async function fetchPermittedPage(urlString, domainRule) {
    if (pageCache.has(urlString)) return pageCache.get(urlString);
    const manager = await getComplianceManager();
    const wl = await whitelistConfigPromise;

    const robots = await manager.checkRobots(urlString, options.minDelayMs ?? domainRule?.minDelayMs ?? wl.defaultMinDelayMs);
    if (!robots.allowed) {
      const blocked = { ok: false, reason: robots.reason, httpStatus: robots.httpStatus, text: '' };
      pageCache.set(urlString, blocked);
      return blocked;
    }

    const hostname = new URL(urlString).hostname.toLowerCase();
    await manager.waitPoliteDelay(hostname, options.minDelayMs ?? domainRule?.minDelayMs ?? wl.defaultMinDelayMs);

    try {
      const res = await fetchImpl(urlString, {
        headers: {
          'User-Agent': domainRule?.userAgent || wl.userAgent,
          Accept: 'text/html,application/json;q=0.9,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? wl.defaultTimeoutMs ?? 7000),
      });

      if (res.status === 403 || res.status === 404 || res.status === 418 || res.status === 429) {
        const skipped = { ok: false, reason: `http_${res.status}`, httpStatus: res.status, text: '', pdfLinks: [] };
        pageCache.set(urlString, skipped);
        return skipped;
      }

      if (!res.ok) {
        const failed = { ok: false, reason: `http_${res.status}`, httpStatus: res.status, text: '', pdfLinks: [] };
        pageCache.set(urlString, failed);
        return failed;
      }

      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('application/pdf') || /\.pdf(?:$|\?)/i.test(urlString)) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        const { extractPdfTextFromBuffer } = await import('./pdf.mjs');
        const pdfRes = await extractPdfTextFromBuffer(bytes, options.pdfOptions);
        const result = {
          ok: pdfRes.ok,
          reason: pdfRes.reason,
          httpStatus: res.status,
          text: pdfRes.text || '',
          isDirectPdf: true,
          pdfPageCount: pdfRes.pageCount || 0,
          pdfLinks: [],
        };
        pageCache.set(urlString, result);
        return result;
      }

      const raw = await res.text();
      if (/captcha|verify you are human|cloudflare|access denied|request access|aggressive automated scraping|programmatic access to these sites is limited/i.test(raw.slice(0, 4000))) {
        const gated = { ok: false, reason: 'access_gated', httpStatus: res.status, text: '', pdfLinks: [] };
        pageCache.set(urlString, gated);
        return gated;
      }

      const cleanText = extractPrimaryPageText(raw, hostname);
      const pdfLinks = extractOfficialPdfLinksFromHtml(raw, urlString, wl.domains || {});
      const result = { ok: true, reason: 'ok', httpStatus: res.status, text: cleanText, pdfLinks };
      pageCache.set(urlString, result);
      return result;
    } catch (err) {
      const errored = {
        ok: false,
        reason: err instanceof Error ? err.message : 'fetch_error',
        httpStatus: null,
        text: '',
        pdfLinks: [],
      };
      pageCache.set(urlString, errored);
      return errored;
    }
  }

  async function fetchWikiContext(textForMatch) {
    const wl = await whitelistConfigPromise;
    const wikiDomain = wl.domains?.['en.wikipedia.org'];
    if (!wikiDomain?.primaryFetchAllowed) return [];

    const matched = [];
    for (const entry of KNOWN_INSTITUTION_WIKI_MAP) {
      if (entry.pattern.test(textForMatch)) {
        matched.push(entry);
      }
      if (matched.length >= 2) break;
    }
    if (matched.length === 0) return [];

    const results = [];
    const manager = await getComplianceManager();
    for (const target of matched) {
      if (wikiCache.has(target.page)) {
        const cached = wikiCache.get(target.page);
        if (cached) results.push(cached);
        continue;
      }

      const apiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${target.page}`;
      await manager.waitPoliteDelay('en.wikipedia.org', options.minDelayMs ?? wikiDomain.minDelayMs ?? 200);
      try {
        const res = await fetchImpl(apiUrl, {
          headers: {
            'User-Agent': wl.userAgent,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(options.timeoutMs ?? wl.defaultTimeoutMs ?? 5000),
        });
        if (!res.ok) {
          wikiCache.set(target.page, null);
          continue;
        }
        const ctype = res.headers.get('content-type') || '';
        if (ctype && !ctype.includes('json')) {
          wikiCache.set(target.page, null);
          continue;
        }
        const payload = await res.json();
        const extract = stripHtml(payload?.extract || '');
        const pageUrl = payload?.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${target.page}`;
        const safety = filterStoryContent({
          title: `${target.entity} institutional overview`,
          summary: extract,
        });
        if (extract.length >= 60 && safety.allowed) {
          const item = {
            entity: target.entity,
            extract,
            url: pageUrl,
            license: 'CC BY-SA 4.0',
            sourceName: 'Wikipedia',
          };
          wikiCache.set(target.page, item);
          results.push(item);
        } else {
          wikiCache.set(target.page, null);
        }
      } catch {
        wikiCache.set(target.page, null);
      }
    }
    return results;
  }

  async function researchStory(item, primaryPool = []) {
    const wl = await whitelistConfigPromise;
    let hostname = '';
    try {
      hostname = new URL(item.sourceUrl).hostname.toLowerCase();
    } catch {}

    const domainRule = wl.domains?.[hostname];
    let primaryFacts = extractVerifiedFacts(item.cleanDescription || item.summary || '', item.title, []);
    let primaryPageFetched = false;
    let pdfAttempted = false;
    let pdfExtracted = false;
    let pdfFailureReason = '';
    let pdfDocumentUrl = '';
    let robotsChecked = false;
    let blockedOrSkippedReason = '';
    let sensitivePiiReason = '';
    let discoveredPdfLinks = [];

    if (hasPanIdentifier(item.sourceUrl || '') || hasPanIdentifier(item.pdfUrl || '')) {
      sensitivePiiReason = 'personal_identifier_pan';
    }

    if (item.pdfUrl) {
      discoveredPdfLinks.push(item.pdfUrl);
    }

    // Only attempt primary HTML/PDF fetch for whitelisted official/permitted primary hosts
    const isDirectPdfUrl = /\.pdf(?:$|\?)/i.test(item.sourceUrl || '');
    if (domainRule && (domainRule.primaryFetchAllowed || (isDirectPdfUrl && domainRule.pdfFetchAllowed))) {
      robotsChecked = true;
      if (isDirectPdfUrl) {
        pdfAttempted = true;
      }
      const pageRes = await fetchPermittedPage(item.sourceUrl, domainRule);
      if (pageRes.ok && pageRes.text) {
        primaryPageFetched = true;
        if (pageRes.isDirectPdf) {
          pdfExtracted = true;
          pdfDocumentUrl = item.sourceUrl;
        }
        if (hasPrivateResidentialAddress(pageRes.text)) {
          sensitivePiiReason = sensitivePiiReason || 'private_residential_address';
        }
        const safePageText = stripPersonalWebmailAddresses(redactPanIdentifiers(pageRes.text));
        primaryFacts = extractVerifiedFacts(safePageText, item.title, primaryFacts);
      } else {
        blockedOrSkippedReason = pageRes.reason;
        if (isDirectPdfUrl) pdfFailureReason = pageRes.reason || 'pdf_extract_failed';
      }
      if (Array.isArray(pageRes.pdfLinks) && pageRes.pdfLinks.length > 0) {
        discoveredPdfLinks.push(...pageRes.pdfLinks);
      }
    } else {
      blockedOrSkippedReason = domainRule ? 'scraping_disabled_for_domain' : 'domain_not_in_primary_whitelist';
    }

    // Extract up to 2 attached official PDFs when primary HTML/RSS words alone are under ~400 words
    let currentFactWords = primaryFacts.join(' ').split(/\s+/).filter(Boolean).length;
    if (discoveredPdfLinks.length > 0 && currentFactWords < 420) {
      for (const candidatePdf of [...new Set(discoveredPdfLinks)].slice(0, 2)) {
        if (currentFactWords >= 380) break;
        if (!candidatePdf || candidatePdf === item.sourceUrl) continue;
        let pdfHost = '';
        try {
          pdfHost = new URL(candidatePdf).hostname.toLowerCase();
        } catch {}
        const pdfRule = wl.domains?.[pdfHost];
        if (!pdfRule?.pdfFetchAllowed) continue;

        pdfAttempted = true;
        let pdfRes = pdfCache.get(candidatePdf);
        if (!pdfRes) {
          const manager = await getComplianceManager();
          pdfRes = await fetchAndExtractOfficialPdf(
            candidatePdf,
            pdfRule,
            pdfRule.respectRobotsTxt === false ? null : manager,
            { fetchImpl, minDelayMs: options.minDelayMs, ...(options.pdfOptions || {}) }
          );
          pdfCache.set(candidatePdf, pdfRes);
        }
        if (pdfRes.ok && pdfRes.text) {
          pdfExtracted = true;
          if (!pdfDocumentUrl) pdfDocumentUrl = candidatePdf;
          if (hasPanIdentifier(candidatePdf)) {
            sensitivePiiReason = sensitivePiiReason || 'personal_identifier_pan';
          }
          if (hasPrivateResidentialAddress(pdfRes.text)) {
            sensitivePiiReason = sensitivePiiReason || 'private_residential_address';
          }
          const safePdfText = stripPersonalWebmailAddresses(redactPanIdentifiers(pdfRes.text));
          primaryFacts = extractVerifiedFacts(safePdfText, item.title, primaryFacts);
          currentFactWords = primaryFacts.join(' ').split(/\s+/).filter(Boolean).length;
        } else if (!pdfFailureReason) {
          pdfFailureReason = pdfRes.reason || 'pdf_extract_failed';
        }
      }
    }

    const matchedRelatedOfficials = findSupportingOfficialSources(item, primaryPool, 3);
    // When primary evidence is still concise (< 320w), check tightly matched official filings on the same development
    if (currentFactWords < 320 && matchedRelatedOfficials.length > 0) {
      for (const rel of matchedRelatedOfficials.slice(0, 1)) {
        const sameTopicScore = jaccardSimilarity(item.title || '', rel.title || '');
        const itemTime = new Date(item.publishedAt || 0).getTime();
        const relTime = new Date(rel.publishedAt || 0).getTime();
        const withinWindow = itemTime > 0 && relTime > 0 && Math.abs(itemTime - relTime) <= 7 * 24 * 3600 * 1000;
        if (!withinWindow || sameTopicScore < 0.25) continue;
        let relHost = '';
        try {
          relHost = new URL(rel.url).hostname.toLowerCase();
        } catch {}
        const relRule = wl.domains?.[relHost];
        if (relRule?.primaryFetchAllowed) {
          const relRes = await fetchPermittedPage(rel.url, relRule);
          if (relRes.ok && relRes.text) {
            primaryFacts = extractVerifiedFacts(relRes.text, item.title, primaryFacts);
            currentFactWords = primaryFacts.join(' ').split(/\s+/).filter(Boolean).length;
          }
        }
      }
    }

    const supportingSources = [
      {
        title: item.title,
        sourceName: item.sourceName,
        url: item.sourceUrl,
        publishedAt: item.publishedAt,
        role: 'primary',
      },
      ...(pdfDocumentUrl && pdfDocumentUrl !== item.sourceUrl
        ? [
            {
              title: `${item.title} (Official PDF Attachment)`,
              sourceName: item.sourceName,
              url: pdfDocumentUrl,
              publishedAt: item.publishedAt,
              role: 'primary_document',
            },
          ]
        : []),
      ...matchedRelatedOfficials.map((s) => ({
        title: s.title,
        sourceName: s.sourceName,
        url: s.url,
        publishedAt: s.publishedAt,
        role: s.role,
        snippet: s.snippet,
      })),
    ];

    // Never inject Wikipedia padding into enriched articles (strict policy)
    const backgroundContexts = [];

    const primaryFactWords = primaryFacts.join(' ').split(/\s+/).filter(Boolean).length;

    return {
      primaryFacts,
      supportingSources,
      backgroundContexts,
      provenance: {
        primaryPageFetched,
        pdfAttempted,
        pdfExtracted,
        pdfDocumentUrl: pdfDocumentUrl || undefined,
        pdfFailureReason: pdfFailureReason || undefined,
        robotsChecked,
        blockedOrSkippedReason: blockedOrSkippedReason || undefined,
        sensitivePiiReason: sensitivePiiReason || undefined,
        sourceWordCount: primaryFactWords,
        primaryFactCount: primaryFacts.length,
        supportingCount: supportingSources.length,
        hasBackgroundContext: false,
        generatedAt: new Date().toISOString(),
      },
    };
  }

  return {
    researchStory,
    fetchPermittedPage,
    fetchWikiContext,
    pageCache,
    wikiCache,
  };
}
