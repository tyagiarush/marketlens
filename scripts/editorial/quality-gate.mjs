import { filterStoryContent } from '../fetch-news/filter-content.mjs';
import { jaccardSimilarity } from '../fetch-news/dedupe.mjs';
import { splitIntoSentences } from '../fetch-news/summarize.mjs';
import { validateHttpUrl } from '../fetch-news/fetch-feeds.mjs';

export const MIN_ENRICHED_WORDS = 300;
export const PREFERRED_MIN_WORDS = 400;
export const PREFERRED_MAX_WORDS = 600;
export const MAX_ENRICHED_WORDS = 900;
export const MIN_PRIMARY_WORDS_FOR_ENRICHED = 150;
export const MIN_PRIMARY_FACTS_FOR_ENRICHED = 5;
export const MIN_SUMMARY_POINTS = 3;
export const MAX_SUMMARY_POINTS = 5;

const EXCLUDED_HEADING_PATTERN =
  /^(?:summary\s*:?\s*key\s*takeaways|key\s*takeaways|summary|background\s+and\s+context|conclusion|related\s+(?:articles?|stories)|navigation|contact(?:\s+details)?|footer)$/i;

const GENERIC_TEMPLATE_PATTERN =
  /^(?:this article discusses|clear primary guidance|for participants across|readers and compliance teams|stakeholders should track|stay tuned for more|in conclusion,|overall, this marks|for further developments,\s*readers)/i;

const WIKIPEDIA_ATTR_PATTERN =
  /\b(?:public reference documentation notes:|according to wikipedia|from wikipedia|en\.wikipedia\.org)\b/i;

const CONTACT_FOOTER_PATTERN =
  /(?:\b(?:for media inquiries|media contacts?:|tel\.?:|phone no:|toll[- ]?free|helpline|subscribe to our newsletter|all rights reserved|copyright\s+\d{4}|privacy policy|terms of (?:use|service)|cookie policy|javascript must be enabled|skip to main content|back to top)\b|©\s*\d{4}|\[email\s*protected\]|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i;

export function countWords(text = '') {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function isExcludedSectionHeading(heading = '') {
  const clean = String(heading || '').trim();
  if (!clean) return false;
  return EXCLUDED_HEADING_PATTERN.test(clean);
}

export function isNonBodyBoilerplateParagraph(paragraph = '') {
  const clean = String(paragraph || '').trim();
  if (!clean) return true;
  if (GENERIC_TEMPLATE_PATTERN.test(clean)) return true;
  if (WIKIPEDIA_ATTR_PATTERN.test(clean)) return true;
  if (CONTACT_FOOTER_PATTERN.test(clean)) return true;
  return false;
}

/**
 * Counts meaningful words strictly inside verified, unique article body paragraphs
 * (excluding headlines, section headings, summary sections, metadata, image captions,
 * Wikipedia text, generic templates, duplicate paragraphs, contact details, and footers).
 */
export function countMeaningfulBodyWords(articleSections = []) {
  if (!Array.isArray(articleSections)) return 0;
  const uniqueQualifyingParagraphs = [];

  for (const section of articleSections) {
    if (!section || isExcludedSectionHeading(section.heading)) continue;
    const paras = Array.isArray(section.paragraphs) ? section.paragraphs : [];
    for (const raw of paras) {
      const clean = String(raw || '').trim();
      if (!clean || isNonBodyBoilerplateParagraph(clean)) continue;
      const isDuplicate = uniqueQualifyingParagraphs.some(
        (prev) => clean.toLowerCase() === prev.toLowerCase() || jaccardSimilarity(clean, prev) >= 0.72
      );
      if (!isDuplicate) {
        uniqueQualifyingParagraphs.push(clean);
      }
    }
  }

  return countWords(uniqueQualifyingParagraphs.join(' '));
}

/**
 * Checks whether any long verbatim paragraph (>= 180 chars) from the raw permitted source
 * was copied untouched into the generated editorial body.
 */
function hasCopiedSourceParagraph(paragraphs = [], rawSourceText = '') {
  if (!rawSourceText || rawSourceText.length < 180) return false;
  const normSource = rawSourceText.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const para of paragraphs) {
    const normPara = String(para || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (normPara.length >= 180 && normSource.includes(normPara)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects duplicate/near-duplicate paragraphs or repeated sentences inside generated prose.
 */
export function detectRepetition(paragraphs = []) {
  const seenParagraphs = [];
  const seenSentences = new Set();

  for (const p of paragraphs) {
    const trimmed = String(p || '').trim();
    if (!trimmed) continue;

    for (const prev of seenParagraphs) {
      if (trimmed.toLowerCase() === prev.toLowerCase() || jaccardSimilarity(trimmed, prev) >= 0.72) {
        return { repeated: true, reason: 'duplicate_or_near_duplicate_paragraph' };
      }
    }
    seenParagraphs.push(trimmed);

    for (const s of splitIntoSentences(trimmed)) {
      const norm = s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (norm.length < 30) continue;
      if (seenSentences.has(norm)) {
        return { repeated: true, reason: 'duplicate_sentence' };
      }
      seenSentences.add(norm);
    }
  }

  return { repeated: false };
}

const STOP_SIGNAL_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'under', 'over', 'after',
  'before', 'across', 'between', 'within', 'their', 'these', 'those', 'will', 'must', 'have',
  'has', 'are', 'was', 'were', 'been', 'being', 'about', 'also', 'such', 'other', 'more',
  'official', 'report', 'announcement', 'update', 'guidance', 'rules', 'measures',
]);

function extractContentTokens(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s%]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_SIGNAL_WORDS.has(w));
}

/**
 * Validates the structured 3–5 bullet "Summary: Key Takeaways" list against
 * formatting, safety, internal uniqueness, and factual grounding rules.
 */
export function validateKeyTakeaways(keyTakeaways, options = {}) {
  const errors = [];
  if (!Array.isArray(keyTakeaways)) {
    return { valid: false, errors: ['missing_key_takeaways'] };
  }
  if (keyTakeaways.length < MIN_SUMMARY_POINTS || keyTakeaways.length > MAX_SUMMARY_POINTS) {
    errors.push(`invalid_key_takeaways_count:${keyTakeaways.length}`);
  }

  const bodyTokens = new Set(extractContentTokens(`${options.title || ''} ${options.bodyText || ''}`));
  const normalizedIntro = String(options.introParagraph || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const seenBullets = [];

  for (let i = 0; i < keyTakeaways.length; i += 1) {
    const bullet = String(keyTakeaways[i] || '').trim();
    if (!bullet || countWords(bullet) < 5) {
      errors.push(`key_takeaway_too_short:${i}`);
      continue;
    }
    if (/[<>]/.test(bullet) || /\b(?:javascript|vbscript):/i.test(bullet)) {
      errors.push(`unsafe_html_in_key_takeaway:${i}`);
      continue;
    }
    if (isNonBodyBoilerplateParagraph(bullet)) {
      errors.push(`boilerplate_in_key_takeaway:${i}`);
      continue;
    }
    if (
      normalizedIntro &&
      (bullet.toLowerCase() === normalizedIntro || jaccardSimilarity(bullet, normalizedIntro) >= 0.85)
    ) {
      errors.push(`key_takeaway_repeats_intro:${i}`);
    }
    const isDup = seenBullets.some(
      (prev) => prev.toLowerCase() === bullet.toLowerCase() || jaccardSimilarity(prev, bullet) >= 0.68
    );
    if (isDup) {
      errors.push(`duplicate_key_takeaway:${i}`);
    }
    seenBullets.push(bullet);

    const safety = filterStoryContent({
      title: options.title || 'MarketLens article summary',
      summary: bullet,
    });
    if (!safety.allowed) {
      errors.push(`prohibited_key_takeaway:${safety.reason}`);
    }

    if (bodyTokens.size >= 8) {
      const bulletTokens = extractContentTokens(bullet);
      const matched = bulletTokens.filter((tok) => bodyTokens.has(tok)).length;
      if (bulletTokens.length >= 3 && matched < 2) {
        errors.push(`ungrounded_key_takeaway:${i}`);
      }
    }
  }

  const signature = seenBullets.join(' | ').toLowerCase();
  if (signature && options.seenSignatures instanceof Set) {
    if (options.seenSignatures.has(signature)) {
      errors.push('non_unique_article_summary');
    } else {
      options.seenSignatures.add(signature);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Evaluates generated editorial content against safety, provenance, repetition,
 * copy-avoidance, structured summary, and strict 300–900 word body quality gates.
 *
 * Returns status: 'enriched' | 'rejected' (with holdable: true if safe but lacking words/evidence).
 */
export function evaluateArticleQuality({
  title,
  summary = '',
  sourceName = '',
  sourceUrl = '',
  detailedSummary = [],
  articleSections = [],
  keyTakeaways,
  supportingSources = [],
  rawSourceText = '',
  hasSufficientPrimaryEvidence = false,
  primaryWordCount,
  primaryFactCount,
}) {
  const issues = [];

  if (!title || title.trim().length < 10) {
    return { status: 'rejected', holdable: false, issues: ['invalid_title'], wordCount: 0 };
  }
  if (!validateHttpUrl(sourceUrl) || !sourceName) {
    return { status: 'rejected', holdable: false, issues: ['invalid_source_provenance'], wordCount: 0 };
  }

  // Validate supporting source URLs
  for (const src of supportingSources) {
    if (!src || !validateHttpUrl(src.url) || !src.sourceName) {
      return { status: 'rejected', holdable: false, issues: ['invalid_supporting_source_url'], wordCount: 0 };
    }
  }

  // Safety & no-stock-price checks across all text fields
  const takeawayText = Array.isArray(keyTakeaways) ? keyTakeaways : [];
  const allParagraphs = [
    ...detailedSummary,
    ...takeawayText,
    ...articleSections.flatMap((s) => [s.heading || '', ...(s.paragraphs || [])]),
  ].filter(Boolean);

  for (const block of allParagraphs) {
    if (/[<>]/.test(block) || /\b(?:javascript|vbscript):/i.test(block)) {
      return { status: 'rejected', holdable: false, issues: ['unsafe_html_detected'], wordCount: 0 };
    }
  }

  const safetyCheck = filterStoryContent({
    title,
    summary: [summary, ...allParagraphs].join(' '),
  });
  if (!safetyCheck.allowed) {
    return { status: 'rejected', holdable: false, issues: [`prohibited_content:${safetyCheck.reason}`], wordCount: 0 };
  }

  // Count strictly meaningful, non-boilerplated, unique article body words (never headings, summary, captions, Wikipedia, or links)
  const sectionParagraphs = articleSections
    .filter((s) => !isExcludedSectionHeading(s?.heading))
    .flatMap((s) => s.paragraphs || [])
    .filter(Boolean);
  const wordCount = countMeaningfulBodyWords(articleSections);

  if (!hasSufficientPrimaryEvidence || sectionParagraphs.length === 0) {
    return {
      status: 'rejected',
      holdable: true,
      issues: ['insufficient_primary_evidence_for_300_words'],
      wordCount,
    };
  }

  if (typeof primaryFactCount === 'number' && primaryFactCount < MIN_PRIMARY_FACTS_FOR_ENRICHED) {
    return {
      status: 'rejected',
      holdable: true,
      issues: [`below_min_primary_facts:${primaryFactCount}`],
      wordCount,
    };
  }

  if (typeof primaryWordCount === 'number' && primaryWordCount < MIN_PRIMARY_WORDS_FOR_ENRICHED) {
    return {
      status: 'rejected',
      holdable: true,
      issues: [`below_min_primary_words:${primaryWordCount}`],
      wordCount,
    };
  }

  if (wordCount < MIN_ENRICHED_WORDS) {
    issues.push(`below_min_word_count:${wordCount}`);
  }
  if (wordCount > MAX_ENRICHED_WORDS) {
    issues.push(`above_max_word_count:${wordCount}`);
  }

  const repCheck = detectRepetition(sectionParagraphs);
  if (repCheck.repeated) {
    issues.push(repCheck.reason);
  }

  if (hasCopiedSourceParagraph(sectionParagraphs, rawSourceText)) {
    issues.push('copied_verbatim_source_paragraph');
  }

  const summaryRes = validateKeyTakeaways(keyTakeaways, {
    title,
    bodyText: sectionParagraphs.join(' '),
    introParagraph: articleSections?.[0]?.paragraphs?.[0] || '',
  });
  if (!summaryRes.valid) {
    issues.push(...summaryRes.errors);
  }

  if (issues.length > 0) {
    const onlyWordCountShortfall = issues.every((i) => i.startsWith('below_min_word_count:'));
    return {
      status: 'rejected',
      holdable: onlyWordCountShortfall,
      issues,
      wordCount,
    };
  }

  return {
    status: 'enriched',
    holdable: false,
    issues: [],
    wordCount,
  };
}
