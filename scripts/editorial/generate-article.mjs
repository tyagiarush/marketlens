import {
  countWords,
  evaluateArticleQuality,
  MAX_ENRICHED_WORDS,
  MIN_PRIMARY_FACTS_FOR_ENRICHED,
  MIN_PRIMARY_WORDS_FOR_ENRICHED,
  MIN_SUMMARY_POINTS,
  MAX_SUMMARY_POINTS,
} from './quality-gate.mjs';
import { jaccardSimilarity } from '../fetch-news/dedupe.mjs';

const CATEGORY_LABELS = {
  'indian-stock-market': 'Indian financial markets and regulatory oversight',
  'global-stock-market': 'global business, central bank policy, and cross-border developments',
  'ipo-news': 'primary markets, IPO disclosures, and corporate listings',
  'company-results': 'quarterly corporate earnings and audited financial disclosures',
  'banking-and-finance': 'banking regulation, credit operations, and monetary policy',
  'business-news': 'corporate operations, industrial strategy, and commercial announcements',
  economy: 'macroeconomic indicators, fiscal policy, and public finance',
  'technology-stocks': 'technology infrastructure, semiconductors, and enterprise software',
  'mutual-funds-and-etfs': 'pooled investment vehicles, mutual funds, and household finance',
  cryptocurrency: 'digital asset regulation and distributed-ledger policy',
};

const STAKEHOLDER_PATTERNS = [
  { pattern: /\b(scheduled commercial banks|commercial banks|banks)\b/i, label: 'commercial and institutional banks' },
  { pattern: /\b(urban co-?operative banks|cooperative banks|ucbs)\b/i, label: 'urban co-operative banks' },
  { pattern: /\b(nbfc|non-banking financial compan(?:y|ies))\b/i, label: 'non-banking financial companies (NBFCs)' },
  { pattern: /\b(infrastructure|affordable housing|housing finance)\b/i, label: 'infrastructure and housing finance participants' },
  { pattern: /\b(mutual fund|amc|asset management|investor)\b/i, label: 'fund houses, intermediaries, and retail participants' },
  { pattern: /\b(clearing|derivatives|f&o|exchange|listed compan(?:y|ies)|issuer)\b/i, label: 'exchange members, listed issuers, and clearing corporations' },
  { pattern: /\b(airline|aviation|passenger|energy|oil|solar|manufacturing|exporter)\b/i, label: 'industrial operators and sector counterparties' },
  { pattern: /\b(borrower|depositor|consumer|household|customer)\b/i, label: 'borrowers, depositors, and financial consumers' },
];

function formatDateReadable(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

/**
 * Rewrites a verified factual sentence with journalistic attribution transitions so
 * output reads as original financial reporting without changing numbers, dates, or claims.
 */
function paraphraseVerifiedFact(sentence = '', sourceName = '', idx = 0) {
  let text = String(sentence || '').trim();
  if (!text) return '';

  text = text
    .replace(/^On a review,\s*and with the objective of/i, 'Following a regulatory review aimed at')
    .replace(/^The extant regulatory framework/i, 'Existing supervisory rules')
    .replace(/^It has been decided to/i, `Under the latest communication from ${sourceName},`)
    .replace(/^Further,\s*based on/i, 'Based on')
    .replace(/^In order to/i, 'To')
    .replace(/^With a view to/i, 'With the stated objective of')
    .replace(/^As regards/i, 'Regarding')
    .replace(/^Comments\s*\/\s*suggestions/i, 'Stakeholder comments and suggestions')
    .replace(/\bmay be submitted\b/gi, 'can be filed')
    .replace(/\bwith immediate effect\b/gi, 'taking effect immediately')
    .replace(/\band\/or\b/gi, 'or')
    .replace(/\bviz\.,?\s*/gi, 'specifically ');

  const leadIns = [
    `According to ${sourceName}, `,
    'The official record specifies that ',
    'Reporting on the measure shows that ',
    'As detailed in the filing, ',
    'Supervisory guidance notes that ',
  ];

  // Apply journalistic attribution phrasing across alternating facts so paragraphs synthesize rather than copy raw text blocks
  if (!/^(according to|as detailed|under the latest|following a|based on|the official record|reporting on|supervisory guidance)/i.test(text)) {
    const firstChar = text.charAt(0).toLowerCase();
    const rest = text.slice(1);
    const startsWithAcronym = /^[A-Z]{2,}[a-z]*\b/.test(text) || /^(Reserve Bank|Federal Reserve|Securities and Exchange|India|United States|State|Government)/.test(text);
    text = `${leadIns[idx % leadIns.length]}${startsWithAcronym ? text : firstChar + rest}`;
  }

  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function groupIntoParagraphs(sentences = [], targetSentencesPerPara = 3, maxParagraphs = 2) {
  const clean = sentences.map((s) => s.trim()).filter(Boolean);
  if (clean.length === 0) return [];
  const paragraphs = [];
  for (let i = 0; i < clean.length && paragraphs.length < maxParagraphs; i += targetSentencesPerPara) {
    paragraphs.push(clean.slice(i, i + targetSentencesPerPara).join(' '));
  }
  return paragraphs;
}

function detectAffectedStakeholders(combinedText = '') {
  const found = [];
  for (const item of STAKEHOLDER_PATTERNS) {
    if (item.pattern.test(combinedText)) {
      found.push(item.label);
    }
  }
  return [...new Set(found)];
}

function tightenBulletSentence(sentence = '', maxWords = 45) {
  let clean = String(sentence || '')
    .replace(/\s+/g, ' ')
    .replace(/^According to [^,]+,\s*/i, '')
    .replace(/^The official record specifies that\s+/i, '')
    .replace(/^Reporting on the measure shows that\s+/i, '')
    .replace(/^As detailed in the filing,\s*/i, '')
    .replace(/^Supervisory guidance notes that\s+/i, '')
    .trim();
  if (!clean) return '';
  // Remove trailing unmatched open-parenthetical fragment or lone preposition left by truncation
  clean = clean.replace(/\s*\([^)]{0,45}$/, '').trim();
  clean = clean.charAt(0).toUpperCase() + clean.slice(1);
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) {
    let slice = words.slice(0, maxWords);
    while (
      slice.length > 12 &&
      /^(the|a|an|of|for|in|on|to|with|by|and|or|as|at|from|this|that|its|their|under|into)$/i.test(
        slice[slice.length - 1]
      )
    ) {
      slice.pop();
    }
    const truncated = slice.join(' ').replace(/[,;:—–-]+$/, '').trim();
    clean = `${truncated}.`;
  } else {
    clean = clean.replace(/\s+(?:the|a|an|of|for|in|on|to|with|by|and|or|as|at|from)\.$/i, '.');
  }
  clean = clean.replace(/\s+\./g, '.');
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

/**
 * Builds 3–5 concise, article-specific "Summary: Key Takeaways" bullets strictly from
 * verified primary facts without introducing new claims, predictions, or repeating the intro.
 */
export function buildArticleKeyTakeaways({
  title = '',
  primaryFacts = [],
  introParagraph = '',
}) {
  const candidates = primaryFacts
    .map((f) => String(f || '').trim())
    .filter((f) => f.length >= 25);
  if (candidates.length === 0) return [];

  const titleTerms = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !['with', 'that', 'this', 'from', 'self', 'regulatory', 'organizations', 'notice', 'filing', 'proposed', 'rule', 'change'].includes(w));

  const picked = [];
  const usedIndices = new Set();
  const normIntro = introParagraph.toLowerCase().trim();

  const tryAdd = (idx) => {
    if (idx < 0 || idx >= candidates.length || usedIndices.has(idx)) return false;
    const bullet = tightenBulletSentence(candidates[idx], 45);
    if (!bullet || countWords(bullet) < 6) return false;
    if (normIntro && (bullet.toLowerCase() === normIntro || jaccardSimilarity(bullet, normIntro) >= 0.8)) {
      return false;
    }
    const isDup = picked.some(
      (prev) => prev.toLowerCase() === bullet.toLowerCase() || jaccardSimilarity(prev, bullet) >= 0.6
    );
    if (isDup) return false;
    usedIndices.add(idx);
    picked.push(bullet);
    return true;
  };

  // 1. Prefer an early sentence referencing specific subject keywords from the article title
  const titleMatchIdx =
    titleTerms.length > 0
      ? candidates.findIndex((s) => titleTerms.filter((t) => s.toLowerCase().includes(t)).length >= 2)
      : -1;
  tryAdd(titleMatchIdx !== -1 ? titleMatchIdx : 0);

  // 2. Quantitative figure, threshold, rate, currency, or clause (preferring title-specific sentences first)
  const figureIdx = candidates.findIndex(
    (s, idx) =>
      !usedIndices.has(idx) &&
      /(?:\d+(?:\.\d+)?%|[₹$€£]\s*\d|\b\d{1,3}(?:,\d{3})+\b|\b(?:million|billion|crore|lakh|basis points|tier\s*1|section\s*\d+|rule\s*\d+)\b)/i.test(s)
  );
  if (figureIdx !== -1) tryAdd(figureIdx);

  // 3. Affected institutions, borrowers, issuers, or investors
  const stakeholderIdx = candidates.findIndex(
    (s, idx) => !usedIndices.has(idx) && STAKEHOLDER_PATTERNS.some((sp) => sp.pattern.test(s))
  );
  if (stakeholderIdx !== -1) tryAdd(stakeholderIdx);

  // 4. Confirmed date, deadline, effective rule, or official next step
  const nextStepIdx = candidates.findIndex(
    (s, idx) =>
      !usedIndices.has(idx) &&
      /\b(?:effective(?:\s+from|\s+on)?|deadline|comments?\s+(?:due|invited|can be filed|may be submitted)|takes?\s+effect|implementation|scheduled\s+(?:for|to))\b/i.test(s)
  );
  if (nextStepIdx !== -1) tryAdd(nextStepIdx);

  // 5. Fill up to 4–5 distinct takeaways (guaranteed minimum 3) from remaining unique facts
  const targetCount = Math.min(MAX_SUMMARY_POINTS, Math.max(MIN_SUMMARY_POINTS, Math.min(4, candidates.length)));
  for (let i = 0; i < candidates.length && picked.length < targetCount; i += 1) {
    tryAdd(i);
  }
  for (let i = 0; i < candidates.length && picked.length < MIN_SUMMARY_POINTS; i += 1) {
    tryAdd(i);
  }

  return picked.slice(0, MAX_SUMMARY_POINTS);
}

/**
 * Generates an evidence-backed original MarketLens editorial article requiring >= 300
 * meaningful body words (preferring 400–600 words, allowing up to 900 words for dense official reports)
 * plus a 3–5 bullet Summary: Key Takeaways, or holds sparse items safely.
 */
export function generateEditorialArticle({
  title,
  summary = '',
  cleanDescription = '',
  category = 'business-news',
  sourceName = 'Primary Source',
  sourceUrl = '',
  publishedAt = '',
  tags = [],
  officialSource = false,
  detailedSummary = [],
  researchBundle = {},
}) {
  const primaryFacts = Array.isArray(researchBundle.primaryFacts) ? researchBundle.primaryFacts : [];
  const supportingSources = Array.isArray(researchBundle.supportingSources)
    ? researchBundle.supportingSources
    : sourceUrl
      ? [{ title, sourceName, url: sourceUrl, publishedAt, role: 'primary' }]
      : [];

  const primaryWordCount = countWords(primaryFacts.join(' '));
  const hasSufficientPrimaryEvidence =
    primaryFacts.length >= MIN_PRIMARY_FACTS_FOR_ENRICHED &&
    primaryWordCount >= MIN_PRIMARY_WORDS_FOR_ENRICHED;

  const rawSourceText = [cleanDescription, ...primaryFacts].filter(Boolean).join('\n');

  if (!hasSufficientPrimaryEvidence) {
    const quality = evaluateArticleQuality({
      title,
      summary,
      sourceName,
      sourceUrl,
      detailedSummary,
      articleSections: [],
      keyTakeaways: [],
      supportingSources,
      rawSourceText,
      hasSufficientPrimaryEvidence: false,
      primaryWordCount,
      primaryFactCount: primaryFacts.length,
    });

    return {
      editorialStatus: 'rejected',
      holdForReview: Boolean(quality.holdable),
      wordCount: quality.wordCount,
      primaryWordCount,
      readingTimeMinutes: 1,
      articleSections: [],
      keyTakeaways: [],
      supportingSources,
      qualityIssues: quality.issues,
    };
  }

  const dateText = formatDateReadable(publishedAt);
  const synthesizedFacts = primaryFacts.map((f, i) => paraphraseVerifiedFact(f, sourceName, i));

  // Classify facts dynamically into article-specific sections with zero duplication across sections
  const assigned = new Set();

  // What Happened? always leads with the earliest 2-4 core facts
  const whatHappenedIndices = [];
  for (let i = 0; i < Math.min(3, synthesizedFacts.length); i += 1) {
    whatHappenedIndices.push(i);
    assigned.add(i);
  }

  // What Happens Next?: confirmed dates, comment deadlines, or implementation schedules
  const forwardIndices = [];
  for (let i = 0; i < synthesizedFacts.length && forwardIndices.length < 3; i += 1) {
    if (assigned.has(i)) continue;
    if (
      /\b(?:effective(?:\s+from|\s+on|\s+date)?|deadline|comment|suggestion|takes?\s+effect|implementation|scheduled|consultation closes|will\s+take\s+effect)\b/i.test(
        synthesizedFacts[i]
      )
    ) {
      forwardIndices.push(i);
      assigned.add(i);
    }
  }

  // Who Is Affected?: only when >= 2 verified sentences explicitly name regulated/affected groups
  const affectedIndices = [];
  for (let i = 0; i < synthesizedFacts.length && affectedIndices.length < 3; i += 1) {
    if (assigned.has(i)) continue;
    if (STAKEHOLDER_PATTERNS.some((sp) => sp.pattern.test(synthesizedFacts[i]))) {
      affectedIndices.push(i);
      assigned.add(i);
    }
  }
  if (affectedIndices.length < 2) {
    for (const idx of affectedIndices) assigned.delete(idx);
    affectedIndices.length = 0;
  }

  // Why This Matters: only when >= 2 verified sentences address policy/market/supervisory significance
  const whyMattersIndices = [];
  for (let i = 0; i < synthesizedFacts.length && whyMattersIndices.length < 3; i += 1) {
    if (assigned.has(i)) continue;
    if (
      /\b(?:aimed at|objective of|strengthen|investor protection|financial stability|liquidity|resilience|transparency|efficiency|systemic|cross-border|transmission|competition|capital adequacy|risk management)\b/i.test(
        synthesizedFacts[i]
      )
    ) {
      whyMattersIndices.push(i);
      assigned.add(i);
    }
  }
  if (whyMattersIndices.length < 2) {
    for (const idx of whyMattersIndices) assigned.delete(idx);
    whyMattersIndices.length = 0;
  }

  // Key Details and Provisions: remaining substantive verified facts
  const keyDetailIndices = [];
  for (let i = 0; i < synthesizedFacts.length; i += 1) {
    if (!assigned.has(i)) {
      keyDetailIndices.push(i);
      assigned.add(i);
    }
  }

  const pickFacts = (indices) => indices.map((idx) => synthesizedFacts[idx]);
  const sections = [];

  // 1. Introduction (crisp factual lede citing issuer and date — never generic template copy)
  const leadHeadlineRest = title.replace(/\.$/, '');
  const introParagraph = `${sourceName} issued this official announcement${dateText ? ` on ${dateText}` : ''}: "${leadHeadlineRest}."`;
  sections.push({
    heading: null,
    paragraphs: [introParagraph],
  });

  // 2. What Happened?
  const whatHappenedFacts = pickFacts(whatHappenedIndices);
  if (whatHappenedFacts.length > 0) {
    sections.push({
      heading: 'What Happened?',
      paragraphs: groupIntoParagraphs(whatHappenedFacts, 2, 2),
    });
  }

  // 3. Key Details and Provisions
  const keyDetailFacts = pickFacts(keyDetailIndices);
  if (keyDetailFacts.length > 0) {
    sections.push({
      heading: 'Key Details and Provisions',
      paragraphs: groupIntoParagraphs(keyDetailFacts, 3, 10),
    });
  }

  // 4. Who Is Affected? (strictly evidence-backed)
  const affectedFacts = pickFacts(affectedIndices);
  if (affectedFacts.length >= 2) {
    sections.push({
      heading: 'Who Is Affected?',
      paragraphs: groupIntoParagraphs(affectedFacts, 2, 2),
    });
  }

  // 5. Related Official Disclosures (when verified linked primary releases exist)
  const relatedDocs = supportingSources.filter((s) => s.role === 'related_official');
  if (relatedDocs.length > 0) {
    const docTitles = relatedDocs.map((d) => `"${d.title}" (${d.sourceName})`).join('; ');
    sections.push({
      heading: 'Related Official Disclosures',
      paragraphs: [
        `Related primary disclosures tracked across official portals include ${docTitles}.`,
      ],
    });
  }

  // 6. Why This Matters (strictly evidence-backed)
  const whyMattersFacts = pickFacts(whyMattersIndices);
  if (whyMattersFacts.length >= 2) {
    sections.push({
      heading: 'Why This Matters',
      paragraphs: groupIntoParagraphs(whyMattersFacts, 2, 2),
    });
  }

  // 7. What Happens Next? (confirmed dates/procedures only)
  const forwardFacts = pickFacts(forwardIndices);
  if (forwardFacts.length > 0) {
    sections.push({
      heading: 'What Happens Next?',
      paragraphs: groupIntoParagraphs(forwardFacts, 3, 1),
    });
  }

  // Bound total body words safely within 300–900 words (trimming gracefully at paragraph boundaries)
  const trimToMaxWords = (secList, maxWords = 885) => {
    const out = secList.map((s) => ({ ...s, paragraphs: [...s.paragraphs] }));
    const getTotal = () => countWords(out.flatMap((s) => s.paragraphs).join(' '));

    for (let i = out.length - 1; i >= 1 && getTotal() > maxWords; i -= 1) {
      while (out[i].paragraphs.length > 1 && getTotal() > maxWords) {
        out[i].paragraphs.pop();
      }
      if (getTotal() > maxWords && out.length > 3) {
        out.splice(i, 1);
      }
    }
    // Final trim of individual sentences inside oversized paragraphs without breaching word cap
    for (let i = out.length - 1; i >= 1 && getTotal() > maxWords; i -= 1) {
      const lastIdx = out[i].paragraphs.length - 1;
      const sentences = out[i].paragraphs[lastIdx].split(/(?<=[.!?])\s+/);
      while (sentences.length > 1 && getTotal() > maxWords) {
        sentences.pop();
        out[i].paragraphs[lastIdx] = sentences.join(' ');
      }
    }
    return out;
  };

  const boundedSections = trimToMaxWords(sections, Math.min(885, MAX_ENRICHED_WORDS));
  const keyTakeaways = buildArticleKeyTakeaways({
    title,
    primaryFacts,
    introParagraph,
  });

  const gate = evaluateArticleQuality({
    title,
    summary,
    sourceName,
    sourceUrl,
    detailedSummary,
    articleSections: boundedSections,
    keyTakeaways,
    supportingSources,
    rawSourceText,
    hasSufficientPrimaryEvidence: true,
    primaryWordCount,
    primaryFactCount: primaryFacts.length,
  });

  if (gate.status !== 'enriched') {
    return {
      editorialStatus: 'rejected',
      holdForReview: Boolean(gate.holdable),
      wordCount: gate.wordCount,
      primaryWordCount,
      readingTimeMinutes: Math.max(1, Math.ceil(gate.wordCount / 200)),
      articleSections: [],
      keyTakeaways: [],
      supportingSources,
      qualityIssues: gate.issues,
    };
  }

  return {
    editorialStatus: 'enriched',
    wordCount: gate.wordCount,
    primaryWordCount,
    readingTimeMinutes: Math.max(1, Math.ceil(gate.wordCount / 200)),
    articleSections: boundedSections,
    keyTakeaways,
    supportingSources,
    qualityIssues: [],
  };
}
