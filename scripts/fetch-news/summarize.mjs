import crypto from 'node:crypto';

/**
 * Deterministic, zero-AI, zero-fabrication summary generator for permitted RSS metadata.
 *
 * - Extracts clean, non-redundant sentences from permitted RSS descriptions.
 * - Splits rich multi-sentence descriptions (e.g., RBI press releases, multi-sentence
 *   newsroom abstracts) into 1–2 balanced plain-text paragraphs within a strict
 *   fair-excerpt cap (max ~680 chars) so complete third-party articles are never copied.
 * - When an RSS feed provides insufficient or title-duplicate text (e.g., SEBI),
 *   produces a concise factual metadata briefing without inventing facts or filler.
 */

const MAX_PARAGRAPH_CHARS = 340;
const MAX_TOTAL_SUMMARY_CHARS = 680;

function normalizeForCompare(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBoilerplateSentence(sentence = '') {
  return /^(read more|click here|continue reading|follow us|subscribe|for more details|disclaimer|copyright|also read)\b/i.test(
    sentence.trim()
  );
}

/**
 * Splits plain text into sentences while avoiding common abbreviations like "Rs.", "Mr.", "Ltd.", "No.", "U.S.", "St."
 */
export function splitIntoSentences(plainText = '') {
  const clean = String(plainText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  // Protect common abbreviations and institutional titles from naive period splitting
  const protectedText = clean
    .replace(/\b(Rs|Mr|Mrs|Ms|Dr|Prof|Ltd|Pvt|Co|Inc|Corp|LLC|No|Sr|Jr|Vol|Sec|Art|Vs|vs|Dept|Govt|Ref|Dt|approx|i\.e|e\.g|U\.S|U\.K|St)\./gi, '$1__DOT__')
    .replace(/([A-Z]\.[A-Z])\./g, '$1__DOT__')
    .replace(/(\d)\.(\d)/g, '$1__DOT__$2');

  const rawParts = protectedText.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(₹$£€])/);

  return rawParts
    .map((part) => part.replace(/__DOT__/g, '.').trim())
    .filter((part) => part.length >= 20 && !isBoilerplateSentence(part));
}

function formatReadableDate(isoDate) {
  if (!isoDate) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(isoDate));
  } catch {
    return '';
  }
}

export function computeSummaryFingerprint(title = '', cleanDescription = '') {
  return crypto
    .createHash('sha1')
    .update(`${String(title).trim()}|${String(cleanDescription).trim()}`)
    .digest('hex')
    .slice(0, 12);
}

export function generateDetailedSummary({
  title = '',
  cleanDescription = '',
  sourceName = '',
  category = '',
  tags = [],
  officialSource = false,
  publishedAt = '',
} = {}) {
  const normTitle = normalizeForCompare(title);
  const cleanDesc = String(cleanDescription || '').replace(/\s+/g, ' ').trim();
  const normDesc = normalizeForCompare(cleanDesc);
  const fingerprint = computeSummaryFingerprint(title, cleanDesc);

  const categoryLabels = {
    'indian-stock-market': 'Indian financial markets and regulation',
    'global-stock-market': 'global business and central bank developments',
    'ipo-news': 'primary markets and IPO filings',
    'company-results': 'corporate financial results',
    'banking-and-finance': 'banking and financial-sector policy',
    'business-news': 'corporate and industry developments',
    'economy': 'macroeconomic indicators and fiscal policy',
    'technology-stocks': 'technology and IT sector updates',
    'mutual-funds-and-etfs': 'mutual funds, ETFs, and personal finance',
    'cryptocurrency': 'digital asset regulation and industry news',
  };

  // Case 1: Feed has no distinct description (empty, too short, or repeats headline)
  const isDistinctDesc =
    cleanDesc.length >= 35 &&
    normDesc !== normTitle &&
    !normTitle.startsWith(normDesc) &&
    !(normDesc.startsWith(normTitle) && cleanDesc.length - title.length < 30);

  if (!isDistinctDesc) {
    const dateText = formatReadableDate(publishedAt);
    const topicLabel = categoryLabels[category] || 'financial and business news';
    const tagClause =
      Array.isArray(tags) && tags.length > 0
        ? ` Key topics referenced in the notice include ${tags.join(', ')}.`
        : '';
    const issuerKind = officialSource ? 'official announcement' : 'news report';
    const dateClause = dateText ? ` published on ${dateText}` : '';

    return {
      detailedSummary: [
        `${sourceName || 'The primary publisher'} issued this ${issuerKind}${dateClause} covering ${topicLabel}.${tagClause} Because the source RSS feed supplies only the headline and link without a detailed abstract, readers should refer to the original document below for complete details.`,
      ],
      summaryQuality: 'metadata_only',
      summaryFingerprint: fingerprint,
    };
  }

  // Extract sentences that do not merely repeat the headline
  const sentences = splitIntoSentences(cleanDesc).filter((s) => {
    const ns = normalizeForCompare(s);
    return ns !== normTitle && ns.length >= 20;
  });

  // Fallback if description had no clear sentence punctuation
  if (sentences.length === 0) {
    const clipped =
      cleanDesc.length <= MAX_PARAGRAPH_CHARS
        ? cleanDesc
        : `${cleanDesc.slice(0, MAX_PARAGRAPH_CHARS - 3).trimEnd()}...`;
    return {
      detailedSummary: [clipped],
      summaryQuality: 'brief',
      summaryFingerprint: fingerprint,
    };
  }

  // Build Paragraph 1 from initial factual sentences up to budget
  const para1Sentences = [];
  let para1Len = 0;
  let idx = 0;

  while (idx < sentences.length) {
    const next = sentences[idx];
    const projected = para1Len === 0 ? next.length : para1Len + 1 + next.length;
    if (para1Sentences.length > 0 && projected > MAX_PARAGRAPH_CHARS) {
      break;
    }
    if (para1Sentences.length === 0 && next.length > MAX_PARAGRAPH_CHARS) {
      para1Sentences.push(`${next.slice(0, MAX_PARAGRAPH_CHARS - 3).trimEnd()}...`);
      idx += 1;
      break;
    }
    para1Sentences.push(next);
    para1Len = projected;
    idx += 1;
    if (para1Sentences.length >= 2 && para1Len >= 180) {
      break;
    }
  }

  const paragraphs = [para1Sentences.join(' ')];

  // Build Paragraph 2 only if additional distinct factual sentences exist in the RSS excerpt
  if (idx < sentences.length) {
    const para2Sentences = [];
    let para2Len = 0;
    let totalUsed = paragraphs[0].length;

    while (idx < sentences.length) {
      const next = sentences[idx];
      const projectedP2 = para2Len === 0 ? next.length : para2Len + 1 + next.length;
      if (totalUsed + projectedP2 > MAX_TOTAL_SUMMARY_CHARS) {
        break;
      }
      if (para2Sentences.length > 0 && projectedP2 > MAX_PARAGRAPH_CHARS) {
        break;
      }
      if (para2Sentences.length === 0 && next.length > MAX_PARAGRAPH_CHARS) {
        const remainingBudget = Math.min(MAX_PARAGRAPH_CHARS, MAX_TOTAL_SUMMARY_CHARS - totalUsed);
        if (remainingBudget >= 80) {
          para2Sentences.push(`${next.slice(0, remainingBudget - 3).trimEnd()}...`);
        }
        break;
      }
      para2Sentences.push(next);
      para2Len = projectedP2;
      idx += 1;
    }

    if (para2Sentences.length > 0) {
      paragraphs.push(para2Sentences.join(' '));
    }
  }

  return {
    detailedSummary: paragraphs,
    summaryQuality: paragraphs.length >= 2 ? 'detailed' : 'brief',
    summaryFingerprint: fingerprint,
  };
}
