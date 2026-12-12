import path from 'node:path';
import { ALLOWED_ARTICLE_MEDIA_DIRS, generateArticleSvg } from './generate-svg.mjs';
import {
  DEFAULT_PUBLIC_ROOT,
  MAX_LIBRARY_GENERATED_SVGS,
  MAX_USAGE_HISTORY_PER_IMAGE,
  cleanupOrphanedGeneratedImages,
  isDarkBlueGenericSvgMarkup,
  isGenericFallbackImagePath,
  verifyImageAssetOnDisk,
} from './library.mjs';

const DOMAIN_KEYWORDS = [
  'rbi', 'reserve bank', 'sebi', 'federal reserve', 'fed', 'fomc', 'ecb', 'european central bank',
  'bank of england', 'boe', 'bank of canada', 'boc', 'sec', 'irs', 'treasury',
  'ipo', 'drhp', 'bank', 'banking', 'nbfc', 'bond', 'liquidity', 'inflation', 'gdp', 'rupee', 'dollar',
  'gold', 'silver', 'oil', 'crude', 'gas', 'solar', 'energy', 'renewable',
  'chip', 'semiconductor', 'ai', 'cloud', 'software', 'cyberattack', 'tech',
  'airline', 'aviation', 'manufacturing', 'factory', 'cement', 'steel', 'auto', 'housing',
  'merger', 'acquisition', 'm&a', 'dividend', 'earnings', 'profit', 'loss', 'fundraise',
  'bitcoin', 'crypto', 'tokenised', 'mutual fund', 'etf', 'fta', 'tariff', 'export', 'trade', 'shipping',
  'fii', 'derivatives', 'auction', 'cas', 'kyc', 'recovery', 'regulation', 'disclosure',
  'charge', 'charges', 'charged', 'fraud', 'scam', 'enforcement', 'lawsuit', 'court', 'penalty',
];

const INDIA_SOURCE_IDS = new Set([
  'rbi-press',
  'sebi-updates',
  'sebi-press',
  'pib-economy',
  'nse-press',
  'bse-press',
  'indian-market',
]);

const GLOBAL_SOURCE_IDS = new Set([
  'fed-press',
  'ecb-press',
  'boe-press',
  'boc-press',
  'sec-press',
  'federal-register-econ',
  'au-rba-media',
  'mas-press',
]);

function inferArticleRegionAndInstitution(article = {}, combined = '') {
  const sourceId = String(article.sourceId || '').toLowerCase();
  const sourceName = String(article.sourceName || '').toLowerCase();
  const category = String(article.category || '').toLowerCase();
  const explicitRegion = String(article.region || '').trim();
  const fullText = `${combined} ${sourceName}`.toLowerCase();

  let institution = null;
  if (sourceId === 'rbi-press' || /\b(reserve bank of india)\b/i.test(fullText)) {
    institution = 'rbi';
  } else if (sourceId === 'sebi-updates' || sourceId === 'sebi-press' || /\b(sebi|securities and exchange board of india)\b/i.test(fullText)) {
    institution = 'sebi';
  } else if (sourceId === 'fed-press' || /\b(federal reserve|fomc|fed chair|powell)\b/i.test(fullText)) {
    institution = 'fed';
  } else if (sourceId === 'ecb-press' || /\b(ecb|european central bank|eurozone|lagarde)\b/i.test(fullText)) {
    institution = 'ecb';
  } else if (sourceId === 'boe-press' || /\b(bank of england|threadneedle|bailey)\b/i.test(fullText)) {
    institution = 'boe';
  } else if (sourceId === 'boc-press' || /\b(bank of canada|macklem)\b/i.test(fullText)) {
    institution = 'boc';
  } else if (sourceId === 'sec-press' || /\b(u\.?s\.?\s+sec|securities and exchange commission)\b/i.test(fullText)) {
    institution = 'sec';
  } else if (sourceId === 'au-rba-media' || /\b(reserve bank of australia)\b/i.test(fullText)) {
    institution = 'rba';
  } else if (/\brbi\b/i.test(fullText) && !/australia/i.test(fullText)) {
    institution = 'rbi';
  } else if (/\bsec\b/i.test(fullText) && !/\bsebi\b/i.test(fullText)) {
    institution = 'sec';
  }

  let region = 'Neutral';
  if (explicitRegion === 'India' || explicitRegion === 'Global') {
    region = explicitRegion;
  } else if (INDIA_SOURCE_IDS.has(sourceId) || institution === 'rbi' || institution === 'sebi') {
    region = 'India';
  } else if (
    GLOBAL_SOURCE_IDS.has(sourceId) ||
    ['fed', 'ecb', 'boe', 'boc', 'sec', 'rba'].includes(institution)
  ) {
    region = 'Global';
  } else if (
    category === 'indian-stock-market' ||
    /\b(india|indian|bse|nse|sensex|nifty|mumbai|delhi|rupee|inr)\b/i.test(fullText)
  ) {
    region = 'India';
  } else if (
    category === 'global-stock-market' ||
    /\b(federal register|internal revenue|irs|washington|wall street|nyse|nasdaq|london|uk|euro|frankfurt|canada|ottawa|australia|sydney|singapore)\b/i.test(
      fullText
    )
  ) {
    region = 'Global';
  }

  return { region, institution };
}

function escapeRegExp(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(combinedText = '', keywordList = [], kw = '') {
  const normKw = String(kw || '').toLowerCase().trim();
  if (!normKw) return false;
  if (keywordList.includes(normKw)) return true;
  const rx = new RegExp(`\\b${escapeRegExp(normKw)}\\b`, 'i');
  return rx.test(combinedText);
}

export function extractArticleTopicSignals(article = {}) {
  const title = String(article.title || '');
  const summary = String(article.summary || article.description || '');
  const tags = Array.isArray(article.tags) ? article.tags : [];
  const rawCategory = String(article.category || 'business-news');
  const sourceName = String(article.sourceName || '');
  const combined = `${title} ${summary} ${tags.join(' ')} ${sourceName}`.toLowerCase();

  let targetFolder = ALLOWED_ARTICLE_MEDIA_DIRS[rawCategory] || 'business';
  if (/\b(merger|acquisition|acquires|takeover|stake sale|buyout|demerger)\b/i.test(combined)) {
    targetFolder = 'mergers';
  } else if (/\b(ipo|drhp|listing|public issue|sme issue)\b/i.test(combined)) {
    targetFolder = 'ipo';
  } else if (/\b(sebi|sec|charge|charges|fraud|scam|circular|enforcement|recovery proceeding|regulation|disclosure|kyc|cas)\b/i.test(combined)) {
    targetFolder = 'regulation';
  } else if (/\b(rbi|reserve bank|ecb|bank of england|bank of canada|bank|nbfc|credit|deposit|loan|treasury bill|state government securities)\b/i.test(combined)) {
    targetFolder = 'banking';
  } else if (/\b(q1|q2|q3|q4|results|net profit|net loss|revenue|ebitda|dividend)\b/i.test(combined)) {
    targetFolder = 'earnings';
  } else if (/\b(solar|wind|energy|oil|gas|power|factory|manufacturing|plant|aviation|airline|chip|semiconductor|ai|data center|software)\b/i.test(combined)) {
    targetFolder = 'infrastructure';
  } else if (/\b(fed|fomc|inflation|gdp|rupee|dollar|trade|export|tariff|fta|bond|yield|gold|silver|macro|tax|treasury|federal register)\b/i.test(combined)) {
    targetFolder = 'economy';
  }

  const keywords = new Set(tags.map((t) => String(t).toLowerCase()).filter(Boolean));
  for (const kw of DOMAIN_KEYWORDS) {
    if (matchesKeyword(combined, [], kw)) {
      keywords.add(kw);
    }
  }

  const { region, institution } = inferArticleRegionAndInstitution(article, combined);

  return {
    targetFolder,
    siteCategory: rawCategory,
    region,
    institution,
    keywords: [...keywords],
    combinedText: combined,
  };
}

/**
 * Checks strict geographic and institutional compatibility so India/US/UK/EU/CA assets
 * never leak across jurisdictions or unrelated institutions.
 */
export function isCompatibleImageForArticle(img, articleOrSignals = {}) {
  if (!img || (!img.filename && !img.image)) return false;
  const targetPath = img.filename || img.image;
  if (img.isGenericCategoryFallback || isGenericFallbackImagePath(targetPath)) {
    return false;
  }
  const signals =
    articleOrSignals && typeof articleOrSignals.combinedText === 'string'
      ? articleOrSignals
      : extractArticleTopicSignals(articleOrSignals);

  const imgRegion = String(img.region || 'Neutral');
  if (imgRegion === 'India' && signals.region === 'Global') {
    return false;
  }
  if (imgRegion === 'Global' && signals.region === 'India') {
    return false;
  }

  if (img.exclusiveInstitution) {
    if (signals.institution && signals.institution !== img.exclusiveInstitution) {
      return false;
    }
    const instMatch = matchesKeyword(signals.combinedText, signals.keywords, img.exclusiveInstitution);
    if (!instMatch && signals.institution !== img.exclusiveInstitution) {
      // Allow RBI/Fed/ECB/BoE/BoC/SEBI/SEC dedicated photos ONLY when the article matches that institution
      return false;
    }
  }

  if (img.strictKeywordMatch) {
    const imgKeywords = Array.isArray(img.keywords) ? img.keywords : [];
    const hasTopicHit = imgKeywords.some((kw) => matchesKeyword(signals.combinedText, signals.keywords, kw));
    if (!hasTopicHit) {
      return false;
    }
  }

  return true;
}

export function scoreImageForArticle(img, signals, activeUsageCounts = new Map()) {
  if (!img || !img.filename) return -1;
  if (!isCompatibleImageForArticle(img, signals)) return -100;

  let score = 0;

  if (img.category === signals.targetFolder) {
    score += 10;
  }
  const sameSiteCat = Array.isArray(img.siteCategories) && img.siteCategories.includes(signals.siteCategory);
  if (sameSiteCat) {
    score += 7;
  }
  if (img.exclusiveInstitution && signals.institution === img.exclusiveInstitution) {
    score += 18;
  }

  const imgKeywords = Array.isArray(img.keywords) ? img.keywords.map((k) => k.toLowerCase()) : [];
  let kwMatches = 0;
  for (const kw of imgKeywords) {
    if (matchesKeyword(signals.combinedText, signals.keywords, kw)) {
      kwMatches += 1;
    }
  }
  score += Math.min(kwMatches, 5) * 6;

  // Prefer verified real editorial photography over generated SVG illustrations when compatible & relevant
  if (
    (img.imageType === 'photograph' || img.generationMethod === 'curated_open_license') &&
    (kwMatches > 0 || sameSiteCat || (img.exclusiveInstitution && signals.institution === img.exclusiveInstitution))
  ) {
    score += 12;
  }

  // Prefer less frequently used images and avoid sharing unnecessarily with active published articles
  const historicalUses = Number(img.usageCount || 0);
  const activeUses = Number(activeUsageCounts.get(img.id) || 0);
  score -= Math.min(historicalUses, 10) * 0.3;
  score -= Math.min(activeUses, 10) * 0.45;

  return score;
}

async function buildGenericFallback(article, signals, batchUsedIds, batchUsedFilenames, publicRoots) {
  const cat = signals.siteCategory;
  const fallbackMap = {
    'indian-stock-market': '/images/category-indian-markets.svg',
    'global-stock-market': '/images/category-global-markets.svg',
    'ipo-news': '/images/category-ipo.svg',
    'company-results': '/images/category-results.svg',
    'banking-and-finance': '/images/category-banking.svg',
    'business-news': '/images/category-business.svg',
    economy: '/images/category-economy.svg',
    'technology-stocks': '/images/category-tech.svg',
    'mutual-funds-and-etfs': '/images/category-funds.svg',
    cryptocurrency: '/images/category-crypto.svg',
  };
  const primarySvg = fallbackMap[cat] || '/images/category-business.svg';
  const orderedCandidates = [
    { id: `fallback-${cat}`, path: primarySvg },
    { id: 'fallback-hero-editorial', path: '/images/hero-editorial.svg' },
    { id: 'fallback-og-default', path: '/images/og-default.svg' },
    ...Object.entries(fallbackMap)
      .filter(([slug]) => slug !== cat)
      .map(([slug, p]) => ({ id: `fallback-${slug}`, path: p })),
  ];

  for (const cand of orderedCandidates) {
    if (!batchUsedIds.has(cand.id) && !batchUsedFilenames.has(cand.path)) {
      const check = await verifyImageAssetOnDisk(cand.path, publicRoots);
      if (!check.ok) continue;
      batchUsedIds.add(cand.id);
      batchUsedFilenames.add(cand.path);
      return {
        imageId: cand.id,
        image: cand.path,
        imageType: 'illustration',
        imageFallback: primarySvg,
        imageAlt: `Original MarketLens editorial illustration for ${cat.replace(/-/g, ' ')}: ${String(article.title || '').slice(0, 80)}`,
        imageCredit: 'MarketLens Editorial Illustration (Original SVG)',
        imageLicense: 'Original MarketLens Asset',
        imageSourceUrl: '',
      };
    }
  }

  // All generic fallbacks also exhausted or unreadable in this batch
  return {
    imageId: '',
    image: '',
    imageType: 'illustration',
    imageFallback: '',
    imageAlt: '',
    imageCredit: '',
    imageLicense: '',
    imageSourceUrl: '',
    imageUnavailable: true,
  };
}

function formatImageAssignment(img, article, batchId, signals = null) {
  const cleanTitle = String(article.title || '').trim();
  const isPhoto = img.imageType === 'photograph' || img.generationMethod === 'curated_open_license';
  let alt;
  if (isPhoto) {
    const baseDesc = String(img.description || 'Editorial financial photograph').trim();
    alt = cleanTitle && baseDesc.length < 95 ? `${baseDesc} — ${cleanTitle.slice(0, 65)}` : baseDesc;
  } else {
    const sourceOrCat =
      String(article.sourceName || '').trim() ||
      String(signals?.siteCategory || article.category || 'financial news').replace(/-/g, ' ');
    alt = cleanTitle
      ? `Original MarketLens editorial illustration for ${sourceOrCat}: ${cleanTitle.slice(0, 90)}`
      : `Original MarketLens editorial illustration for ${sourceOrCat}`;
  }
  return {
    imageId: img.id,
    image: img.filename,
    imageType: isPhoto ? 'photograph' : 'illustration',
    imageFallback: img.fallbackFilename || '/images/category-business.svg',
    imageAlt: alt,
    imageCredit: img.attribution || 'MarketLens Editorial Illustration (Original SVG)',
    imageLicense: img.license || 'Original MarketLens Asset',
    imageSourceUrl: img.sourceUrl || '',
    imageBatchId: batchId,
  };
}

/**
 * Assigns relevant, batch-unique images to a publishing batch using the priority order:
 * 1) Relevant existing unused-in-batch image (preferring less frequently used older assets)
 * 2) Generate a new original SVG illustration in the topic folder when library has no match
 * 3) Relaxed relevant image not used in current batch if generation fails or caps reached
 * 4) Generic editorial fallback if no suitable image is available
 */
export async function assignBatchImages({
  articles = [],
  library,
  batchId,
  existingPublishedItems = [],
  allowGeneration = true,
  svgGeneratorFn = generateArticleSvg,
  outputRootDir,
  publicRoot,
  now = new Date(),
  forceReassign = false,
}) {
  const publicRoots = [
    publicRoot,
    outputRootDir ? path.resolve(outputRootDir, '..', '..') : null,
    DEFAULT_PUBLIC_ROOT,
  ].filter(Boolean);
  const diskCheckCache = new Map();
  async function isImageValidOnDisk(webPath) {
    if (!webPath) return false;
    if (diskCheckCache.has(webPath)) return diskCheckCache.get(webPath);
    const res = await verifyImageAssetOnDisk(webPath, publicRoots);
    if (res.ok && !res.isDarkBlueGeneric) {
      diskCheckCache.set(webPath, true);
      return true;
    }
    if (outputRootDir && webPath.startsWith('/images/articles/')) {
      const relSub = webPath.replace(/^\/images\/articles\//, '');
      const directPath = path.resolve(outputRootDir, relSub);
      try {
        const directRes = await verifyImageAssetOnDisk(`/images/${relSub}`, path.dirname(outputRootDir));
        const nestedRes = await verifyImageAssetOnDisk('/images/articles/' + relSub, path.resolve(outputRootDir, '..', '..'));
        if ((directRes.ok && !directRes.isDarkBlueGeneric) || (nestedRes.ok && !nestedRes.isDarkBlueGeneric)) {
          diskCheckCache.set(webPath, true);
          return true;
        }
        const text = await import('node:fs/promises').then((m) => m.readFile(directPath, 'utf8').catch(() => ''));
        if (text.length >= 100 && /<svg\b/i.test(text) && /<\/svg>/i.test(text) && !isDarkBlueGenericSvgMarkup(text)) {
          diskCheckCache.set(webPath, true);
          return true;
        }
      } catch {}
    }
    diskCheckCache.set(webPath, false);
    return false;
  }

  const batchUsedIds = new Set();
  const batchUsedFilenames = new Set();
  const activeUsageCounts = new Map();

  for (const item of existingPublishedItems) {
    if (item?.imageId) {
      activeUsageCounts.set(item.imageId, (activeUsageCounts.get(item.imageId) || 0) + 1);
    }
    // Pre-seed same-batch items from any partial/resumed batch run so retries never duplicate within a batch
    if (batchId && item?.imageBatchId === batchId) {
      if (item.imageId) batchUsedIds.add(item.imageId);
      if (item.image) batchUsedFilenames.add(item.image);
    }
  }

  let generatedCount = 0;
  let reusedCount = 0;
  let fallbackCount = 0;
  const nowIso = now.toISOString();

  const updatedArticles = [];

  for (const article of articles) {
    const signals = extractArticleTopicSignals(article);

    // Preserve already-assigned stable images ONLY if compatible, clean, readable on disk, and not already used in batch
    if (!forceReassign && article.image && article.imageId && article.imageBatchId) {
      const matchedLibEntry = library.images.find(
        (i) => i.id === article.imageId || i.filename === article.image
      );
      const hasStaleAlt = /\bcovering\s+(rbi|sebi|fed|fomc|ai|ecb|boe)\b/i.test(String(article.imageAlt || ''));
      if (
        matchedLibEntry &&
        !hasStaleAlt &&
        isCompatibleImageForArticle(matchedLibEntry, signals) &&
        !batchUsedIds.has(article.imageId) &&
        (await isImageValidOnDisk(article.image))
      ) {
        batchUsedIds.add(article.imageId);
        batchUsedFilenames.add(article.image);
        updatedArticles.push(article);
        continue;
      }
    }

    // Rank existing library entries excluding images already assigned in THIS batch
    const rankedCandidates = library.images
      .filter((img) => !batchUsedIds.has(img.id) && !batchUsedFilenames.has(img.filename))
      .filter((img) => isCompatibleImageForArticle(img, signals))
      .map((img) => ({
        img,
        score: scoreImageForArticle(img, signals, activeUsageCounts),
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const aTime = a.img.lastUsedAt ? new Date(a.img.lastUsedAt).getTime() : 0;
        const bTime = b.img.lastUsedAt ? new Date(b.img.lastUsedAt).getTime() : 0;
        return aTime - bTime;
      });

    // Rule 5 & 6: Prefer an existing sufficiently relevant compatible image (score >= 14) verified readable on disk
    let bestRelevant = null;
    for (const candidate of rankedCandidates) {
      if (candidate.score < 14) break;
      if (await isImageValidOnDisk(candidate.img.filename)) {
        bestRelevant = candidate;
        break;
      }
    }
    if (bestRelevant) {
      const picked = bestRelevant.img;
      picked.usageCount = Number(picked.usageCount || 0) + 1;
      picked.lastUsedAt = nowIso;
      picked.usedInArticles = [
        {
          articleId: article.id,
          slug: article.slug,
          batchId,
          assignedAt: nowIso,
        },
        ...(Array.isArray(picked.usedInArticles) ? picked.usedInArticles : []),
      ].slice(0, MAX_USAGE_HISTORY_PER_IMAGE);

      batchUsedIds.add(picked.id);
      batchUsedFilenames.add(picked.filename);
      activeUsageCounts.set(picked.id, (activeUsageCounts.get(picked.id) || 0) + 1);
      reusedCount += 1;

      updatedArticles.push({
        ...article,
        ...formatImageAssignment(picked, article, batchId, signals),
      });
      continue;
    }

    // Rule 7: Generate a new original SVG only when library has no unused relevant image
    let currentGeneratedTotal = library.images.filter(
      (i) => i.generationMethod === 'local_svg_generator'
    ).length;

    if (allowGeneration && currentGeneratedTotal >= MAX_LIBRARY_GENERATED_SVGS) {
      await cleanupOrphanedGeneratedImages({
        library,
        publishedItems: [...existingPublishedItems, ...updatedArticles],
        deleteFiles: false,
        maxGenerated: MAX_LIBRARY_GENERATED_SVGS - 1,
      });
      currentGeneratedTotal = library.images.filter(
        (i) => i.generationMethod === 'local_svg_generator'
      ).length;
    }

    let generatedAsset = null;
    if (allowGeneration && currentGeneratedTotal < MAX_LIBRARY_GENERATED_SVGS) {
      try {
        const variantNumber = currentGeneratedTotal + 1;
        generatedAsset = await svgGeneratorFn({
          folder: signals.targetFolder,
          keywords: signals.keywords,
          topicTitle: article.title,
          sourceName: article.sourceName || '',
          variantIndex: variantNumber,
          outputRootDir,
          now,
        });
      } catch {
        generatedAsset = null;
      }
    }

    if (generatedAsset) {
      let validGen = false;
      if (outputRootDir && generatedAsset.filename.startsWith('/images/articles/')) {
        const directDisk = path.resolve(outputRootDir, generatedAsset.filename.replace(/^\/images\/articles\//, ''));
        try {
          const text = await import('node:fs/promises').then((m) => m.readFile(directDisk, 'utf8'));
          validGen = text.length >= 100 && /<svg\b/i.test(text) && /<\/svg>/i.test(text);
        } catch {
          validGen = false;
        }
      } else {
        validGen = await isImageValidOnDisk(generatedAsset.filename);
      }
      if (validGen) {
        diskCheckCache.set(generatedAsset.filename, true);
        generatedAsset.usageCount = 1;
        generatedAsset.lastUsedAt = nowIso;
        generatedAsset.usedInArticles = [
          {
            articleId: article.id,
            slug: article.slug,
            batchId,
            assignedAt: nowIso,
          },
        ];
        library.images.push(generatedAsset);
        library.totalImages = library.images.length;
        batchUsedIds.add(generatedAsset.id);
        batchUsedFilenames.add(generatedAsset.filename);
        activeUsageCounts.set(generatedAsset.id, 1);
        generatedCount += 1;

        updatedArticles.push({
          ...article,
          ...formatImageAssignment(generatedAsset, article, batchId, signals),
        });
        continue;
      }
    }

    // Rule 8: If generation failed or cap hit, select another compatible readable library image not used in current batch
    let relaxedMatch = null;
    for (const candidate of rankedCandidates) {
      if (candidate.score < -20) break;
      if (await isImageValidOnDisk(candidate.img.filename)) {
        relaxedMatch = candidate;
        break;
      }
    }
    if (relaxedMatch) {
      const picked = relaxedMatch.img;
      picked.usageCount = Number(picked.usageCount || 0) + 1;
      picked.lastUsedAt = nowIso;
      picked.usedInArticles = [
        {
          articleId: article.id,
          slug: article.slug,
          batchId,
          assignedAt: nowIso,
        },
        ...(Array.isArray(picked.usedInArticles) ? picked.usedInArticles : []),
      ].slice(0, MAX_USAGE_HISTORY_PER_IMAGE);
      batchUsedIds.add(picked.id);
      batchUsedFilenames.add(picked.filename);
      activeUsageCounts.set(picked.id, (activeUsageCounts.get(picked.id) || 0) + 1);
      reusedCount += 1;

      updatedArticles.push({
        ...article,
        ...formatImageAssignment(picked, article, batchId, signals),
      });
      continue;
    }

    // Rule 9: Never assign generic dark-blue fallback SVGs as valid article images; mark unavailable for review queue
    fallbackCount += 1;
    updatedArticles.push({
      ...article,
      imageId: '',
      image: '',
      imageType: 'illustration',
      imageFallback: '',
      imageAlt: '',
      imageCredit: '',
      imageLicense: '',
      imageSourceUrl: '',
      imageUnavailable: true,
      imageQualityFailureReason: 'Image quality check failed: no suitable article-specific visual available.',
      imageBatchId: batchId,
    });
  }

  library.updatedAt = nowIso;
  library.totalImages = library.images.length;

  return {
    articles: updatedArticles,
    stats: {
      totalProcessed: articles.length,
      reusedFromLibrary: reusedCount,
      generatedNewSvgs: generatedCount,
      genericFallbacks: 0,
      heldForMissingImage: fallbackCount,
    },
  };
}
