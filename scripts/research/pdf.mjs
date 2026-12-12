import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const DEFAULT_PDF_MAX_PAGES = 15;
export const DEFAULT_PDF_TIMEOUT_MS = 10000;

/**
 * Normalizes extracted PDF text by collapsing control whitespace and removing
 * common page-numbering headers/footers without inventing any content.
 */
export function cleanExtractedPdfText(rawText = '') {
  return String(rawText || '')
    .replace(/\u0000/g, ' ')
    .replace(/\bPage\s+\d+\s+of\s+\d+\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts text locally from an in-memory PDF buffer using unpdf (zero paid APIs).
 * Rejects invalid headers, oversized buffers, and scanned/image-only documents.
 */
export async function extractPdfTextFromBuffer(pdfBytes, options = {}) {
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || []);
  const maxBytes = options.maxBytes ?? MAX_PDF_BYTES;
  const maxPages = options.maxPages ?? DEFAULT_PDF_MAX_PAGES;

  if (bytes.length < 16 || bytes.length > maxBytes) {
    return {
      ok: false,
      reason: bytes.length > maxBytes ? 'pdf_exceeds_size_limit' : 'pdf_empty_or_too_small',
      text: '',
      pageCount: 0,
      wordCount: 0,
    };
  }

  const headerSig = Buffer.from(bytes.subarray(0, 5)).toString('ascii');
  if (headerSig !== '%PDF-') {
    return {
      ok: false,
      reason: 'invalid_pdf_signature',
      text: '',
      pageCount: 0,
      wordCount: 0,
    };
  }

  let pdf = null;
  try {
    pdf = await getDocumentProxy(bytes);
    const totalPages = Number(pdf?.numPages || 0);
    if (totalPages === 0) {
      return { ok: false, reason: 'pdf_no_pages', text: '', pageCount: 0, wordCount: 0 };
    }

    const extractLimit = Math.min(totalPages, maxPages);
    const extractedParts = [];
    if (totalPages <= maxPages) {
      const { text } = await extractText(pdf, { mergePages: true });
      extractedParts.push(text || '');
    } else {
      // Extract page slices cleanly up to resource limit when document exceeds maxPages
      for (let p = 1; p <= extractLimit; p += 1) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        const pageText = (content?.items || []).map((it) => it?.str || '').join(' ');
        extractedParts.push(pageText);
      }
    }

    const clean = cleanExtractedPdfText(extractedParts.join(' '));
    const words = clean.split(/\s+/).filter(Boolean);
    const readableAsciiTokens = words.filter((w) => /[A-Za-z0-9]/.test(w));

    // Reject scanned/image-only PDFs or garbled glyph streams cleanly
    if (readableAsciiTokens.length < 25) {
      return {
        ok: false,
        reason: 'scanned_or_unreadable_pdf',
        text: '',
        pageCount: totalPages,
        wordCount: readableAsciiTokens.length,
      };
    }

    return {
      ok: true,
      reason: 'ok',
      text: clean,
      pageCount: totalPages,
      extractedPages: extractLimit,
      wordCount: words.length,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `pdf_parse_error:${err instanceof Error ? err.message : 'unknown'}`,
      text: '',
      pageCount: 0,
      wordCount: 0,
    };
  } finally {
    if (pdf && typeof pdf.destroy === 'function') {
      await pdf.destroy().catch(() => {});
    }
  }
}

/**
 * Resolves PDF attachment URLs embedded in official HTML pages (e.g. SEBI viewer iframes).
 */
export function extractOfficialPdfLinksFromHtml(html = '', pageUrl = '', whitelistDomains = {}) {
  if (!html || !pageUrl) return [];
  const matches = new Set();

  // SEBI viewer links often look like ../../../web/?file=https://www.sebi.gov.in/sebi_data/attachdocs/...pdf
  const fileParamMatches = html.matchAll(/[?&]file=([^"'&\s>]+\.pdf)/gi);
  for (const m of fileParamMatches) {
    try {
      const resolved = new URL(decodeURIComponent(m[1]), pageUrl).toString();
      matches.add(resolved);
    } catch {}
  }

  const hrefMatches = html.matchAll(/href\s*=\s*['"]([^'"]+\.pdf(?:\?[^'"]*)?)['"]/gi);
  for (const m of hrefMatches) {
    try {
      const resolved = new URL(m[1], pageUrl).toString();
      matches.add(resolved);
    } catch {}
  }

  return [...matches].filter((u) => {
    try {
      const host = new URL(u).hostname.toLowerCase();
      return Boolean(whitelistDomains?.[host]?.pdfFetchAllowed);
    } catch {
      return false;
    }
  });
}

/**
 * Downloads and locally extracts text from an official whitelisted PDF URL
 * with strict robots.txt, rate-limit, byte-cap, and timeout guards.
 */
export async function fetchAndExtractOfficialPdf(
  pdfUrl,
  domainRule,
  complianceManager,
  options = {}
) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_PDF_BYTES;
  const userAgent = domainRule?.userAgent || options.userAgent || 'MarketLensResearchBot/1.0 (+https://marketlens.in)';

  if (!domainRule?.pdfFetchAllowed) {
    return { ok: false, reason: 'pdf_fetch_disabled_for_domain', text: '', pageCount: 0, wordCount: 0 };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(pdfUrl);
  } catch {
    return { ok: false, reason: 'invalid_pdf_url', text: '', pageCount: 0, wordCount: 0 };
  }

  if (complianceManager) {
    const robots = await complianceManager.checkRobots(pdfUrl, options.minDelayMs ?? domainRule?.minDelayMs ?? 400);
    if (!robots.allowed) {
      return { ok: false, reason: robots.reason || 'robots_disallowed_pdf', text: '', pageCount: 0, wordCount: 0 };
    }
    await complianceManager.waitPoliteDelay(parsedUrl.hostname.toLowerCase(), options.minDelayMs ?? domainRule?.minDelayMs ?? 400);
  }

  try {
    const res = await fetchImpl(pdfUrl, {
      headers: {
        'User-Agent': userAgent,
        Accept: 'application/pdf, application/octet-stream;q=0.9',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return { ok: false, reason: `pdf_http_${res.status}`, text: '', pageCount: 0, wordCount: 0 };
    }

    const declaredLen = Number(res.headers.get('content-length') || 0);
    if (declaredLen > maxBytes) {
      return { ok: false, reason: 'pdf_exceeds_size_limit', text: '', pageCount: 0, wordCount: 0 };
    }

    const buf = new Uint8Array(await res.arrayBuffer());
    return await extractPdfTextFromBuffer(buf, {
      maxBytes,
      maxPages: options.maxPages ?? DEFAULT_PDF_MAX_PAGES,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `pdf_fetch_error:${err instanceof Error ? err.message : 'unknown'}`,
      text: '',
      pageCount: 0,
      wordCount: 0,
    };
  }
}
