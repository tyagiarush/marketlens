import fs from 'node:fs/promises';
import path from 'node:path';
import { getCollection, type CollectionEntry } from 'astro:content';
import { SITE_CONFIG } from '../config/site';
import { CATEGORIES, getCategoryBySlug } from './categories';
import { resolveArticleMedia } from './editorial-media';
import {
  filterFreshNews,
  isWithinRolling72Hours,
} from '../../scripts/editorial/freshness.mjs';

export type ArticleCollectionEntry = CollectionEntry<'articles'>;
export type LearnEntry = CollectionEntry<'learn'>;

export interface UnifiedArticle {
  slug: string;
  kind: 'automated' | 'editorial';
  title: string;
  description: string;
  detailedSummary?: string[];
  summaryQuality?: 'detailed' | 'brief' | 'metadata_only';
  editorialStatus?: 'enriched' | 'brief';
  wordCount?: number;
  readingTimeMinutes?: number;
  articleSections?: Array<{ heading: string | null; paragraphs: string[] }>;
  keyTakeaways?: string[];
  supportingSources?: Array<{
    title: string;
    sourceName: string;
    url: string;
    publishedAt?: string;
    role: string;
  }>;
  category: string;
  categories: string[];
  publishedAt: string;
  updatedAt?: string;
  author: string;
  sourceName: string;
  sourceUrl: string;
  image: string;
  imageType?: 'photograph' | 'illustration';
  imageFallback?: string;
  imageAlt: string;
  imageCredit: string;
  imageLicense: string;
  tags: string[];
  companies: string[];
  officialSource: boolean;
  breaking: boolean;
  featured: boolean;
  editorPick: boolean;
  isSample: boolean;
  publishedAutomatically: boolean;
  markdownEntry?: ArticleCollectionEntry;
}

const VALID_CATEGORIES = new Set(CATEGORIES.map((c) => c.slug));

export function validateSafeHttpUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function sanitizePlainText(input: unknown): string {
  return String(input || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeSlug(rawSlug: unknown): string {
  if (typeof rawSlug !== 'string') return '';
  return rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Pure normalization function for published-news.json payloads.
 * Filters rejected/invalid entries, enforces safe URLs & text, deduplicates slugs,
 * and sorts newest-first.
 */
export function normalizePublishedNewsPayload(payload: unknown): UnifiedArticle[] {
  const rawItems = Array.isArray((payload as { items?: unknown[] })?.items)
    ? ((payload as { items: unknown[] }).items)
    : [];

  const seenSlugs = new Set<string>();
  const normalized: UnifiedArticle[] = [];

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;

    if (item.status === 'rejected' || item.rejected === true) continue;
    if (item.publishedAutomatically === false) continue;

    const title = sanitizePlainText(item.title);
    if (title.length < 10) continue;

    const publishedAtRaw = typeof item.publishedAt === 'string' ? item.publishedAt : '';
    const pubDate = new Date(publishedAtRaw);
    if (!publishedAtRaw || Number.isNaN(pubDate.getTime())) continue;

    const sourceUrl = validateSafeHttpUrl(item.sourceUrl);
    if (!sourceUrl) continue;

    const rawCat = typeof item.category === 'string' ? item.category : 'business-news';
    const category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'business-news';
    const rawCategories = Array.isArray(item.categories)
      ? item.categories.filter((c): c is string => typeof c === 'string' && VALID_CATEGORIES.has(c))
      : [];
    const categories = [category, ...rawCategories.filter((c) => c !== category)];
    const catMeta = getCategoryBySlug(category);

    let slug = sanitizeSlug(item.slug || item.id);
    if (!slug) continue;
    if (seenSlugs.has(slug)) {
      const suffix = sanitizeSlug(item.id) || String(normalized.length + 1);
      slug = `${slug}-${suffix}`;
      if (seenSlugs.has(slug)) continue;
    }
    seenSlugs.add(slug);

    const summary = sanitizePlainText(item.summary);
    const rawDetailed = Array.isArray(item.detailedSummary)
      ? item.detailedSummary.map((p) => sanitizePlainText(p)).filter(Boolean).slice(0, 2)
      : [];
    const detailedSummary = rawDetailed.length > 0 ? rawDetailed : summary ? [summary] : [];
    const summaryQuality =
      item.summaryQuality === 'detailed' ||
      item.summaryQuality === 'brief' ||
      item.summaryQuality === 'metadata_only'
        ? item.summaryQuality
        : detailedSummary.length > 1
          ? 'detailed'
          : summary
            ? 'brief'
            : 'metadata_only';
    const sourceName = sanitizePlainText(item.sourceName) || 'External Source';
    const tags = Array.isArray(item.tags)
      ? item.tags.map((t) => sanitizePlainText(t)).filter(Boolean).slice(0, 6)
      : [];

    const sourceId = typeof item.sourceId === 'string' ? item.sourceId : '';
    const rawSections = Array.isArray(item.articleSections)
      ? item.articleSections
          .map((sec) => {
            if (!sec || typeof sec !== 'object') return null;
            const secObj = sec as { heading?: unknown; paragraphs?: unknown };
            const heading = secObj.heading ? sanitizePlainText(secObj.heading) : null;
            const paragraphs = Array.isArray(secObj.paragraphs)
              ? secObj.paragraphs.map((p) => sanitizePlainText(p)).filter(Boolean)
              : [];
            return paragraphs.length > 0 ? { heading, paragraphs } : null;
          })
          .filter((s): s is { heading: string | null; paragraphs: string[] } => s !== null)
      : [];

    const supportingSources = Array.isArray(item.supportingSources)
      ? item.supportingSources
          .map((s) => {
            if (!s || typeof s !== 'object') return null;
            const sObj = s as {
              title?: unknown;
              sourceName?: unknown;
              url?: unknown;
              publishedAt?: unknown;
              role?: unknown;
            };
            const url = validateSafeHttpUrl(sObj.url);
            const titleText = sanitizePlainText(sObj.title);
            const srcName = sanitizePlainText(sObj.sourceName);
            if (!url || !titleText || !srcName) return null;
            return {
              title: titleText,
              sourceName: srcName,
              url,
              publishedAt: typeof sObj.publishedAt === 'string' ? sObj.publishedAt : undefined,
              role: typeof sObj.role === 'string' ? sanitizePlainText(sObj.role) : 'reference',
            };
          })
          .filter(
            (
              s
            ): s is {
              title: string;
              sourceName: string;
              url: string;
              publishedAt: string | undefined;
              role: string;
            } => s !== null
          )
      : [];

    const keyTakeaways = Array.isArray(item.keyTakeaways)
      ? item.keyTakeaways
          .map((point) => sanitizePlainText(point))
          .filter((point) => point.length > 0)
          .slice(0, 5)
      : [];

    const excludedHeadingRe = /^(?:summary\s*:?\s*key\s*takeaways|key\s*takeaways|summary|background\s+and\s+context|conclusion|related\s+(?:articles?|stories)|navigation|contact(?:\s+details)?|footer)$/i;
    const bodyTextForCount = rawSections
      .filter((s) => !s.heading || !excludedHeadingRe.test(s.heading.trim()))
      .flatMap((s) => s.paragraphs)
      .join(' ')
      .trim();
    const computedSectionWords = bodyTextForCount
      ? bodyTextForCount.split(/\s+/).filter(Boolean).length
      : 0;
    const editorialStatus =
      item.editorialStatus === 'enriched' &&
      rawSections.length > 0 &&
      computedSectionWords >= 300 &&
      computedSectionWords <= 900
        ? 'enriched'
        : 'brief';
    const wordCount =
      typeof item.wordCount === 'number' && item.wordCount > 0 && editorialStatus !== 'enriched'
        ? item.wordCount
        : editorialStatus === 'enriched'
          ? computedSectionWords
          : detailedSummary.join(' ').trim().split(/\s+/).filter(Boolean).length;
    const readingTimeMinutes =
      typeof item.readingTimeMinutes === 'number' && item.readingTimeMinutes > 0
        ? item.readingTimeMinutes
        : Math.max(1, Math.ceil(wordCount / 200));

    const hasAssignedImage =
      typeof item.image === 'string' &&
      item.image.startsWith('/images/') &&
      !item.image.includes('..');

    const resolvedFallback = resolveArticleMedia({
      title,
      summary,
      category,
      sourceId,
      tags,
    });

    const finalImage = hasAssignedImage ? String(item.image) : resolvedFallback.image;
    const finalFallback =
      typeof item.imageFallback === 'string' && item.imageFallback.startsWith('/images/')
        ? item.imageFallback
        : resolvedFallback.imageFallback;
    const finalAlt = sanitizePlainText(item.imageAlt) || resolvedFallback.imageAlt;
    const finalCredit = sanitizePlainText(item.imageCredit) || resolvedFallback.imageCredit;
    const finalLicense = sanitizePlainText(item.imageLicense) || resolvedFallback.imageLicense;

    normalized.push({
      slug,
      kind: 'automated',
      title,
      description: summary,
      detailedSummary,
      summaryQuality,
      editorialStatus,
      wordCount,
      readingTimeMinutes,
      articleSections: rawSections,
      keyTakeaways,
      supportingSources,
      category,
      categories,
      publishedAt: pubDate.toISOString(),
      author: `${sourceName} (via MarketLens Automated Feed)`,
      sourceName,
      sourceUrl,
      image: finalImage,
      imageType:
        item.imageType === 'photograph' || item.imageType === 'illustration'
          ? item.imageType
          : String(finalImage).toLowerCase().endsWith('.svg')
            ? 'illustration'
            : 'photograph',
      imageFallback: finalFallback,
      imageAlt: finalAlt,
      imageCredit: finalCredit,
      imageLicense: finalLicense,
      tags,
      companies: [],
      officialSource: Boolean(item.officialSource),
      breaking: false,
      featured: false,
      editorPick: Boolean(item.officialSource),
      isSample: false,
      publishedAutomatically: true,
    });
  }

  return normalized.sort(
    (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );
}

function mapMarkdownArticle(entry: ArticleCollectionEntry): UnifiedArticle {
  const { data } = entry;
  const catMeta = getCategoryBySlug(data.category);
  const fallbackImg = catMeta?.image || '/images/category-business.svg';
  return {
    slug: entry.id,
    kind: 'editorial',
    title: data.title,
    description: data.description,
    category: data.category,
    categories: [data.category],
    publishedAt: new Date(data.publishedAt).toISOString(),
    updatedAt: data.updatedAt ? new Date(data.updatedAt).toISOString() : undefined,
    author: data.author,
    sourceName: data.sourceName,
    sourceUrl: validateSafeHttpUrl(data.sourceUrl),
    image: data.image || fallbackImg,
    imageFallback: fallbackImg,
    imageAlt: data.imageAlt || catMeta?.imageAlt || 'MarketLens editorial illustration',
    imageCredit: data.imageCredit,
    imageLicense: data.imageLicense,
    tags: data.tags,
    companies: data.companies,
    officialSource: false,
    breaking: data.breaking,
    featured: data.featured,
    editorPick: data.editorPick,
    isSample: data.isSample,
    publishedAutomatically: false,
    markdownEntry: entry,
  };
}

export interface FeedFreshnessMeta {
  lastSuccessfulRunAt: string | null;
  lastAttemptedAt: string | null;
  latestPublishedAt: string | null;
}

export async function getFeedFreshnessMeta(): Promise<FeedFreshnessMeta> {
  const healthTarget = process.env.MARKETLENS_FEED_HEALTH_PATH
    ? path.resolve(process.env.MARKETLENS_FEED_HEALTH_PATH)
    : path.resolve(process.cwd(), 'src', 'data', 'feed-health.json');
  const statusTarget = process.env.MARKETLENS_STATUS_PATH
    ? path.resolve(process.env.MARKETLENS_STATUS_PATH)
    : path.resolve(process.cwd(), 'src', 'data', 'feed-status.json');

  let lastSuccessfulRunAt: string | null = null;
  let lastAttemptedAt: string | null = null;

  try {
    const hRaw = JSON.parse(await fs.readFile(healthTarget, 'utf8'));
    if (typeof hRaw?.lastSuccessfulRunAt === 'string') lastSuccessfulRunAt = hRaw.lastSuccessfulRunAt;
    if (typeof hRaw?.lastAttemptedAt === 'string') lastAttemptedAt = hRaw.lastAttemptedAt;
  } catch {
    try {
      const sRaw = JSON.parse(await fs.readFile(statusTarget, 'utf8'));
      if (typeof sRaw?.lastRunAt === 'string') {
        lastSuccessfulRunAt = sRaw.lastRunAt;
        lastAttemptedAt = sRaw.lastRunAt;
      }
    } catch {}
  }

  const realNews = await getAutomatedNews();
  const latestPublishedAt = realNews[0]?.publishedAt || null;
  return { lastSuccessfulRunAt, lastAttemptedAt, latestPublishedAt };
}

export async function getAutomatedNews(): Promise<UnifiedArticle[]> {
  const customPath = process.env.MARKETLENS_PUBLISHED_NEWS_PATH;
  const targetPath = customPath
    ? path.resolve(customPath)
    : path.resolve(process.cwd(), 'src', 'data', 'published-news.json');

  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    return normalizePublishedNewsPayload(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function getEditorialArticles(options: { includeSamples?: boolean } = {}): Promise<UnifiedArticle[]> {
  const entries = await getCollection('articles');
  return entries
    .filter((entry) => (options.includeSamples ? true : !entry.data.isSample))
    .map(mapMarkdownArticle)
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
}

/**
 * Returns real published news (automated RSS briefs + non-sample editorial articles).
 * Sample templates are strictly excluded so they never appear as real news.
 */
export async function getRealPublishedNews(): Promise<UnifiedArticle[]> {
  const [automated, editorial] = await Promise.all([
    getAutomatedNews(),
    getEditorialArticles({ includeSamples: false }),
  ]);

  const seenSlugs = new Set<string>();
  const combined: UnifiedArticle[] = [];

  for (const item of [...editorial, ...automated]) {
    if (seenSlugs.has(item.slug)) continue;
    seenSlugs.add(item.slug);
    combined.push(item);
  }

  return combined.sort(
    (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );
}

/**
 * Returns real published news published strictly within the rolling 72-hour window
 * based on original `publishedAt` timestamps and actual UTC evaluation time (`now`).
 */
export async function getFreshPublishedNews(now?: Date): Promise<UnifiedArticle[]> {
  const real = await getRealPublishedNews();
  return filterFreshNews(real, now ? { now } : {});
}

export { isWithinRolling72Hours };

/**
 * Returns all article routes to generate (real published news archive + sample preview
 * templates when MARKETLENS_SHOW_SAMPLES !== 'false').
 */
export async function getAllRenderableArticles(): Promise<UnifiedArticle[]> {
  const real = await getRealPublishedNews();
  if (!SITE_CONFIG.showSampleContent) {
    return real;
  }

  const samples = (await getEditorialArticles({ includeSamples: true })).filter((a) => a.isSample);
  const seen = new Set(real.map((r) => r.slug));
  return [...real, ...samples.filter((s) => !seen.has(s.slug))];
}

export async function getLearnGuides(): Promise<LearnEntry[]> {
  const all = await getCollection('learn');
  return all.sort((a, b) => a.data.order - b.data.order);
}

export function getRelatedArticles(
  current: UnifiedArticle,
  pool: UnifiedArticle[],
  limit = 3,
  now?: Date
): UnifiedArticle[] {
  const currentTags = new Set(current.tags.map((t) => t.toLowerCase()));
  const freshPool = filterFreshNews(pool, now ? { now } : {});
  return freshPool
    .filter((item) => item.slug !== current.slug)
    .map((item) => {
      let score = item.category === current.category ? 3 : 0;
      for (const tag of item.tags) {
        if (currentTags.has(tag.toLowerCase())) score += 1;
      }
      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function filterArticlesByCategoryDef(
  articles: UnifiedArticle[],
  catDef: { slug: string; filterCategory?: string; filterCategories?: string[]; filterTag?: string }
): UnifiedArticle[] {
  const seen = new Set<string>();
  const matched: UnifiedArticle[] = [];

  if (catDef.filterTag) {
    const targetTag = catDef.filterTag.toLowerCase();
    for (const a of articles) {
      if (seen.has(a.slug)) continue;
      if (
        a.tags.some((t) => t.toLowerCase() === targetTag) ||
        a.title.toLowerCase().includes(targetTag)
      ) {
        seen.add(a.slug);
        matched.push(a);
      }
    }
    return matched;
  }

  const targetCats = new Set(
    Array.isArray(catDef.filterCategories) && catDef.filterCategories.length > 0
      ? catDef.filterCategories
      : [catDef.filterCategory || catDef.slug]
  );

  for (const a of articles) {
    if (seen.has(a.slug)) continue;
    const articleCats =
      Array.isArray(a.categories) && a.categories.length > 0 ? a.categories : [a.category];
    if (targetCats.has(a.category) || articleCats.some((c) => targetCats.has(c))) {
      seen.add(a.slug);
      matched.push(a);
    }
  }
  return matched;
}

export function getLearnGuidesForCategory(
  guides: LearnEntry[],
  catDef: { slug: string; filterCategory?: string; filterCategories?: string[]; filterTag?: string }
): LearnEntry[] {
  if (!Array.isArray(guides) || guides.length === 0) return [];
  if (catDef.filterTag) {
    const targetTag = catDef.filterTag.toLowerCase();
    return guides.filter(
      (g) =>
        (g.data.tags || []).some((t) => t.toLowerCase() === targetTag) ||
        g.data.title.toLowerCase().includes(targetTag)
    );
  }
  const targetCats = new Set(
    Array.isArray(catDef.filterCategories) && catDef.filterCategories.length > 0
      ? catDef.filterCategories
      : [catDef.filterCategory || catDef.slug]
  );
  return guides.filter((g) => (g.data.categories || []).some((c) => targetCats.has(c)));
}

export function partitionCategoryArticlesByFreshness(
  matchedArticles: UnifiedArticle[],
  now?: Date | string | null
): { recent: UnifiedArticle[]; older: UnifiedArticle[] } {
  const opts = now ? { now } : {};
  const recent: UnifiedArticle[] = [];
  const older: UnifiedArticle[] = [];

  for (const article of matchedArticles) {
    if (isWithinRolling72Hours(article.publishedAt, opts)) {
      recent.push(article);
    } else {
      older.push(article);
    }
  }
  return { recent, older };
}

export function paginateItems<T>(items: T[], page: number, pageSize = 18) {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: safePage,
    pageSize,
    totalItems,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}
