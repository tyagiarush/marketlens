export function canonicalizeUrl(rawUrl = '') {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const trackingParams = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'ref',
      'fbclid',
      'gclid',
    ];
    for (const param of trackingParams) {
      parsed.searchParams.delete(param);
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`.toLowerCase();
  } catch {
    return '';
  }
}

export function normalizeTitle(title = '') {
  return title
    .toLowerCase()
    .replace(/&amp;/g, 'and')
    .replace(/\bmln\b/g, 'million')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(normalizedTitle) {
  const stopWords = new Set([
    'the',
    'a',
    'an',
    'in',
    'on',
    'of',
    'to',
    'for',
    'and',
    'with',
    'at',
    'by',
    'as',
    'is',
    'are',
  ]);
  return new Set(normalizedTitle.split(' ').filter((w) => w.length > 1 && !stopWords.has(w)));
}

export function jaccardSimilarity(titleA, titleB) {
  const setA = tokenSet(normalizeTitle(titleA));
  const setB = tokenSet(normalizeTitle(titleB));
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isDuplicateStory(candidate, existingItems = []) {
  const candUrl = canonicalizeUrl(candidate.sourceUrl || '');
  const candNorm = normalizeTitle(candidate.title || '');

  for (const existing of existingItems) {
    if (candUrl && canonicalizeUrl(existing.sourceUrl || '') === candUrl) {
      return true;
    }
    const existingNorm = normalizeTitle(existing.title || '');
    if (candNorm && existingNorm === candNorm) {
      return true;
    }
    if (jaccardSimilarity(candidate.title, existing.title) >= 0.72) {
      return true;
    }
  }
  return false;
}
