export const MAX_FRESHNESS_HOURS = 72;
export const MAX_FRESHNESS_MS = MAX_FRESHNESS_HOURS * 60 * 60 * 1000;
export const FUTURE_SKEW_TOLERANCE_MS = 15 * 60 * 1000;

/**
 * Resolves the authoritative UTC evaluation clock (`now`) for rolling 72-hour freshness.
 * Never uses `lastSuccessfulRunAt`, ingestion timestamps, or newest-article dates.
 */
export function resolveFreshnessNowMs(nowOption) {
  if (nowOption instanceof Date && !Number.isNaN(nowOption.getTime())) {
    return nowOption.getTime();
  }
  if (typeof nowOption === 'number' && Number.isFinite(nowOption)) {
    return nowOption;
  }
  if (typeof nowOption === 'string' && nowOption.trim()) {
    const parsed = new Date(nowOption).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  const envNow = process.env.MARKETLENS_FRESHNESS_NOW;
  if (envNow && envNow.trim()) {
    const parsedEnv = new Date(envNow).getTime();
    if (!Number.isNaN(parsedEnv)) return parsedEnv;
  }
  return Date.now();
}

/**
 * Evaluates whether a publication timestamp satisfies the strict rolling 72-hour window
 * (`0 <= ageMs <= 72h`, allowing up to 15 minutes future clock skew).
 */
export function getArticleFreshnessStatus(publishedAt, options = {}) {
  if (publishedAt === null || publishedAt === undefined || String(publishedAt).trim() === '') {
    return { fresh: false, reason: 'missing_date', ageMs: null };
  }
  const pubDate = publishedAt instanceof Date ? publishedAt : new Date(String(publishedAt).trim());
  const pubMs = pubDate.getTime();
  if (Number.isNaN(pubMs)) {
    return { fresh: false, reason: 'invalid_date', ageMs: null };
  }

  const nowMs = resolveFreshnessNowMs(options.now);
  if (pubMs > nowMs + FUTURE_SKEW_TOLERANCE_MS) {
    return { fresh: false, reason: 'future_date', ageMs: pubMs - nowMs };
  }

  const ageMs = nowMs - pubMs;
  if (ageMs > MAX_FRESHNESS_MS) {
    return { fresh: false, reason: 'expired_over_72h', ageMs };
  }

  return { fresh: true, reason: 'valid_fresh', ageMs: Math.max(0, ageMs) };
}

export function isWithinRolling72Hours(publishedAt, options = {}) {
  return getArticleFreshnessStatus(publishedAt, options).fresh;
}

/**
 * Filters an article list strictly by original `publishedAt` within the latest 72 hours,
 * preserving newest-first chronological ordering.
 */
export function filterFreshNews(articles = [], options = {}) {
  if (!Array.isArray(articles)) return [];
  const nowMs = resolveFreshnessNowMs(options.now);
  return articles
    .filter((item) => item && isWithinRolling72Hours(item.publishedAt, { now: nowMs }))
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
}
