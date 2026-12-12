import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectImageBuffer } from './fetch-remote.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const DEFAULT_PUBLIC_ROOT = path.join(ROOT_DIR, 'public');
export const DEFAULT_LIBRARY_PATH = path.join(ROOT_DIR, 'src', 'data', 'image-library.json');
export const EDITORIAL_MEDIA_PATH = path.join(ROOT_DIR, 'src', 'data', 'editorial-media.json');

export const MAX_LIBRARY_GENERATED_SVGS = 160;
export const MAX_USAGE_HISTORY_PER_IMAGE = 10;

const GENERIC_FALLBACK_IMAGE_PATTERN =
  /^\/images\/(?:category-[a-z0-9-]+\.svg|topic-[a-z0-9-]+\.svg|hero-editorial\.svg|og-default\.svg)$/i;

/**
 * Returns true if the path points to a generic category/topic/hero/OG fallback SVG
 * rather than an article-specific editorial visual or curated photograph.
 */
export function isGenericFallbackImagePath(webPath = '') {
  if (typeof webPath !== 'string') return true;
  return GENERIC_FALLBACK_IMAGE_PATTERN.test(webPath.trim());
}

/**
 * Detects legacy dark-blue placeholder SVGs (rectangles filled with #0B1F33/#091A2B/#0D233A/#081829
 * lacking the upgraded editorial-v2 illustration composition).
 */
export function isDarkBlueGenericSvgMarkup(svgText = '') {
  if (typeof svgText !== 'string' || !svgText.trim()) return false;
  if (/data-marketlens-style=["']editorial-v2["']/i.test(svgText)) return false;
  return /(?:stop-color|fill)=["']#(?:0B1F33|091A2B|0D233A|081829)["']/i.test(svgText);
}

const PHOTO_ENRICHMENTS = {
  'rbi-mumbai': {
    category: 'banking',
    siteCategories: ['banking-and-finance', 'economy', 'indian-stock-market'],
    region: 'India',
    exclusiveInstitution: 'rbi',
    keywords: ['rbi', 'reserve bank of india', 'central bank', 'monetary policy', 'repo', 'liquidity', 'ltb', 'banking', 'credit'],
  },
  'fed-eccles': {
    category: 'economy',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'economy'],
    region: 'Global',
    exclusiveInstitution: 'fed',
    keywords: ['federal reserve', 'fed', 'fomc', 'central bank', 'interest rate', 'inflation', 'us dollar', 'monetary policy', 'wall street'],
  },
  'bse-mumbai': {
    category: 'ipo',
    siteCategories: ['indian-stock-market', 'ipo-news', 'company-results'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['bse', 'nse', 'sebi', 'ipo', 'drhp', 'listing', 'exchange', 'dalal street', 'equity', 'fii', 'indian market'],
  },
  'wall-street-nyse': {
    category: 'economy',
    siteCategories: ['global-stock-market', 'business-news', 'technology-stocks'],
    region: 'Global',
    exclusiveInstitution: null,
    keywords: ['wall street', 'nyse', 'nasdaq', 'us market', 'global market', '23-hour trading', 'asian equities', 'global investors', 'investor', 'fund'],
  },
  'banking-institution': {
    category: 'banking',
    siteCategories: ['banking-and-finance', 'business-news'],
    region: 'Neutral',
    exclusiveInstitution: null,
    keywords: ['bank', 'banks', 'banking', 'nbfc', 'sbi', 'hdfc', 'icici', 'axis', 'credit', 'loan', 'deposit', 'bond', 'financial'],
  },
  'north-block-delhi': {
    category: 'economy',
    siteCategories: ['economy', 'indian-stock-market'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['economy', 'gdp', 'inflation', 'cpi', 'gst', 'fiscal', 'budget', 'government', 'treasury', 'ministry of finance', 'rupee'],
  },
  'business-bkc': {
    category: 'business',
    siteCategories: ['business-news', 'indian-stock-market', 'mergers'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['corporate', 'company', 'business', 'mumbai', 'bkc', 'real estate', 'housing', 'expansion', 'office'],
  },
  'tech-semiconductor': {
    category: 'infrastructure',
    siteCategories: ['technology-stocks', 'global-stock-market'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['chip', 'semiconductor', 'silicon', 'nvidia', 'broadcom', 'foundry', 'hardware', 'microchip'],
  },
  'tech-datacenter': {
    category: 'infrastructure',
    siteCategories: ['technology-stocks', 'business-news'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['ai', 'artificial intelligence', 'data center', 'cloud', 'software', 'cyberattack', 'it sector', 'digital', 'saas'],
  },
  'energy-solar': {
    category: 'infrastructure',
    siteCategories: ['business-news', 'economy', 'indian-stock-market'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['solar', 'renewable', 'energy', 'oil', 'crude', 'natural gas', 'power', 'ireda', 'electricity', 'opec', 'battery'],
  },
  'trade-shipping': {
    category: 'economy',
    siteCategories: ['economy', 'global-stock-market', 'business-news'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['trade', 'export', 'import', 'tariff', 'fta', 'shipping', 'cargo', 'freight', 'supply chain', 'customs', 'port'],
  },
  'manufacturing-plant': {
    category: 'infrastructure',
    siteCategories: ['business-news', 'indian-stock-market', 'company-results'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['manufacturing', 'factory', 'industrial', 'airline', 'aviation', 'cement', 'steel', 'auto', 'appliance', 'homebuilder', 'construction'],
  },
  'sebi-regulation': {
    category: 'regulation',
    siteCategories: ['indian-stock-market', 'ipo-news'],
    region: 'India',
    exclusiveInstitution: 'sebi',
    keywords: ['sebi', 'circular', 'regulation', 'enforcement', 'recovery', 'disclosure', 'cas', 'compliance', 'governance'],
  },
  'ipo-filings': {
    category: 'ipo',
    siteCategories: ['ipo-news', 'indian-stock-market'],
    region: 'Neutral',
    exclusiveInstitution: null,
    keywords: ['ipo', 'drhp', 'listing', 'public issue', 'allotment', 'sme'],
  },
  'company-results': {
    category: 'earnings',
    siteCategories: ['company-results', 'business-news'],
    region: 'Neutral',
    exclusiveInstitution: null,
    keywords: ['q1', 'q2', 'q3', 'q4', 'results', 'earnings', 'net profit', 'net loss', 'revenue', 'fundraise', 'dividend'],
  },
  'personal-finance': {
    category: 'business',
    siteCategories: ['mutual-funds-and-etfs', 'indian-stock-market'],
    region: 'Neutral',
    exclusiveInstitution: null,
    keywords: ['mutual fund', 'etf', 'sip', 'dividend', 'amfi', 'household', 'retail', 'savings'],
  },
  'digital-assets': {
    category: 'regulation',
    siteCategories: ['cryptocurrency', 'global-stock-market'],
    region: 'Neutral',
    exclusiveInstitution: null,
    keywords: ['bitcoin', 'crypto', 'cryptocurrency', 'blockchain', 'tokenised', 'vda', 'digital asset', 'ethereum'],
  },
  'ecb-frankfurt': {
    category: 'economy',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'economy'],
    region: 'Global',
    exclusiveInstitution: 'ecb',
    keywords: ['ecb', 'european central bank', 'eurozone', 'euro', 'frankfurt', 'lagarde', 'interest rate', 'monetary policy'],
  },
  'ecb-tower': {
    category: 'banking',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'economy'],
    region: 'Global',
    exclusiveInstitution: 'ecb',
    keywords: ['ecb', 'european central bank', 'eurozone', 'bank supervision', 'euro', 'frankfurt', 'monetary policy'],
  },
  'boe-london': {
    category: 'banking',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'economy'],
    region: 'Global',
    exclusiveInstitution: 'boe',
    keywords: ['bank of england', 'boe', 'mpc', 'uk', 'sterling', 'london', 'bailey', 'uk monetary policy', 'bank rate'],
  },
  'canary-wharf': {
    category: 'business',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'business-news'],
    region: 'Global',
    exclusiveInstitution: null,
    keywords: ['london', 'uk', 'europe', 'financial', 'banking', 'fund', 'asset manager', 'capital market', 'exchange'],
  },
  'us-treasury': {
    category: 'economy',
    siteCategories: ['global-stock-market', 'economy', 'banking-and-finance'],
    region: 'Global',
    exclusiveInstitution: null,
    keywords: ['treasury', 'irs', 'internal revenue', 'tax', 'tax credit', 'fiscal', 'bond', 'yield', 'us government', 'federal register'],
  },
  'us-capitol': {
    category: 'regulation',
    siteCategories: ['global-stock-market', 'economy', 'business-news'],
    region: 'Global',
    exclusiveInstitution: null,
    keywords: ['congress', 'senate', 'federal register', 'rule', 'legislation', 'tax', 'irs', 'scholarship', 'sec', 'regulatory'],
  },
  'us-sec-dc': {
    category: 'regulation',
    siteCategories: ['global-stock-market', 'business-news', 'banking-and-finance'],
    region: 'Global',
    exclusiveInstitution: 'sec',
    keywords: ['sec', 'securities and exchange commission', 'nyse', 'nasdaq', 'self-regulatory', 'advisory', 'fund', 'filer', 'edgar', 'etf'],
  },
  'legal-gavel': {
    category: 'regulation',
    siteCategories: ['global-stock-market', 'indian-stock-market', 'business-news'],
    region: 'Neutral',
    exclusiveInstitution: null,
    strictKeywordMatch: true,
    keywords: ['charge', 'charges', 'charged', 'fraud', 'scam', 'enforcement', 'lawsuit', 'court', 'penalty', 'sanction', 'litigation', 'insider trading', 'recovery', 'settle'],
  },
  'sebi-bhavan': {
    category: 'regulation',
    siteCategories: ['indian-stock-market', 'ipo-news', 'banking-and-finance'],
    region: 'India',
    exclusiveInstitution: 'sebi',
    keywords: ['sebi', 'securities and exchange board of india', 'circular', 'awareness', 'disclosure', 'investor', 'compliance', 'market regulator'],
  },
  'nse-mumbai': {
    category: 'ipo',
    siteCategories: ['indian-stock-market', 'ipo-news', 'company-results'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['nse', 'nifty', 'bse', 'sensex', 'indian market', 'equity', 'derivatives', 'trading', 'exchange', 'fii', 'ipo'],
  },
  'bank-of-canada': {
    category: 'banking',
    siteCategories: ['global-stock-market', 'banking-and-finance', 'economy'],
    region: 'Global',
    exclusiveInstitution: 'boc',
    keywords: ['bank of canada', 'boc', 'canada', 'ottawa', 'macklem', 'policy interest rate', 'monetary policy'],
  },
  'indian-rupee': {
    category: 'economy',
    siteCategories: ['economy', 'banking-and-finance', 'indian-stock-market'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['rupee', 'inr', 'rbi', 'reserve bank of india', 'currency', 'forex', 'exchange rate', 'inflation', 'gdp', 'liquidity'],
  },
};

const EXTRA_TOPIC_SEEDS = [
  {
    id: 'img-topic-rbi-seal',
    filename: '/images/topic-rbi.svg',
    fallbackFilename: '/images/topic-rbi.svg',
    category: 'banking',
    siteCategories: ['banking-and-finance', 'economy'],
    region: 'India',
    exclusiveInstitution: 'rbi',
    keywords: ['rbi', 'central bank', 'monetary policy', 'cooperative bank', 'supervision', 'directions'],
    description: 'Original MarketLens architectural dome illustration for central banking and monetary policy',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-banking',
    filename: '/images/category-banking.svg',
    fallbackFilename: '/images/category-banking.svg',
    category: 'banking',
    siteCategories: ['banking-and-finance'],
    keywords: ['banking', 'lender', 'credit', 'treasury', 'bond', 'deposit', 'nbfc'],
    description: 'Original MarketLens colonnade illustration for banking and credit sector developments',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-indian-markets',
    filename: '/images/category-indian-markets.svg',
    fallbackFilename: '/images/category-indian-markets.svg',
    category: 'regulation',
    siteCategories: ['indian-stock-market'],
    region: 'India',
    exclusiveInstitution: null,
    keywords: ['india', 'exchange', 'sebi', 'capital market', 'closing auction', 'derivatives', 'clearing'],
    description: 'Original MarketLens exchange facade illustration for Indian capital market news',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-global-markets',
    filename: '/images/category-global-markets.svg',
    fallbackFilename: '/images/category-global-markets.svg',
    category: 'economy',
    siteCategories: ['global-stock-market', 'economy'],
    keywords: ['global', 'international', 'trade', 'dollar', 'asian', 'european', 'uk', 'japan', 'china'],
    description: 'Original MarketLens global trade network illustration for international business news',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-economy',
    filename: '/images/category-economy.svg',
    fallbackFilename: '/images/category-economy.svg',
    category: 'economy',
    siteCategories: ['economy', 'banking-and-finance'],
    keywords: ['macroeconomy', 'fiscal', 'inflation', 'gdp', 'bond', 'yield', 'policy', 'rupee'],
    description: 'Original MarketLens fiscal equilibrium illustration for macroeconomic updates',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-business',
    filename: '/images/category-business.svg',
    fallbackFilename: '/images/category-business.svg',
    category: 'business',
    siteCategories: ['business-news', 'indian-stock-market'],
    keywords: ['corporate', 'company', 'business', 'sector', 'revenue', 'leadership', 'mergers'],
    description: 'Original MarketLens corporate district skyline illustration for business news',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-cat-tech',
    filename: '/images/category-tech.svg',
    fallbackFilename: '/images/category-tech.svg',
    category: 'infrastructure',
    siteCategories: ['technology-stocks', 'global-stock-market'],
    keywords: ['technology', 'ai', 'semiconductor', 'chip', 'software', 'cloud', 'digital'],
    description: 'Original MarketLens microchip circuit illustration for technology sector coverage',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-topic-energy',
    filename: '/images/topic-energy.svg',
    fallbackFilename: '/images/topic-energy.svg',
    category: 'infrastructure',
    siteCategories: ['business-news', 'economy'],
    keywords: ['energy', 'solar', 'wind', 'renewable', 'oil', 'gas', 'power'],
    description: 'Original MarketLens renewable power grid illustration for energy and infrastructure stories',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
  {
    id: 'img-topic-manufacturing',
    filename: '/images/topic-manufacturing.svg',
    fallbackFilename: '/images/topic-manufacturing.svg',
    category: 'infrastructure',
    siteCategories: ['business-news', 'indian-stock-market'],
    keywords: ['manufacturing', 'industrial', 'factory', 'plant', 'aviation', 'airline', 'steel'],
    description: 'Original MarketLens industrial plant illustration for manufacturing and production updates',
    source: 'MarketLens Original',
    generationMethod: 'local_svg_asset',
    license: 'Original MarketLens Asset',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
  },
];

export async function createSeedLibraryFromMediaRegistry(
  mediaPath = EDITORIAL_MEDIA_PATH,
  now = new Date('2026-12-06T00:00:00.000Z')
) {
  const raw = JSON.parse(await fs.readFile(mediaPath, 'utf8'));
  const images = [];
  const seenFilenames = new Set();

  for (const [key, asset] of Object.entries(raw)) {
    const meta = PHOTO_ENRICHMENTS[key] || {
      category: 'business',
      siteCategories: ['business-news'],
      region: asset.region || 'Neutral',
      exclusiveInstitution: null,
      keywords: [key],
    };
    seenFilenames.add(asset.path);
    const inferredType =
      asset.imageType ||
      (String(asset.path || '').toLowerCase().endsWith('.svg') ? 'illustration' : 'photograph');
    images.push({
      id: `img-${key}`,
      filename: asset.path,
      fallbackFilename: asset.fallbackPath,
      category: meta.category,
      siteCategories: meta.siteCategories,
      region: meta.region || asset.region || 'Neutral',
      exclusiveInstitution: meta.exclusiveInstitution || null,
      strictKeywordMatch: Boolean(meta.strictKeywordMatch),
      imageType: inferredType,
      width: asset.width || 800,
      height: asset.height || 450,
      keywords: meta.keywords,
      description: asset.alt,
      source: /Wikimedia/i.test(asset.credit) ? 'Wikimedia Commons' : 'MarketLens Original',
      generationMethod: asset.sourceUrl ? 'curated_open_license' : 'local_svg_asset',
      license: asset.license,
      licenseUrl: asset.licenseUrl || '',
      attribution: asset.credit,
      sourceUrl: asset.sourceUrl || '',
      verificationStatus: asset.verificationStatus || 'verified',
      retrievedAt: asset.retrievedAt || now.toISOString(),
      createdAt: now.toISOString(),
      lastUsedAt: null,
      usageCount: 0,
      usedInArticles: [],
    });
  }

  for (const seed of EXTRA_TOPIC_SEEDS) {
    if (seenFilenames.has(seed.filename)) continue;
    seenFilenames.add(seed.filename);
    images.push({
      ...seed,
      imageType: seed.imageType || 'illustration',
      region: seed.region || 'Neutral',
      exclusiveInstitution: seed.exclusiveInstitution || null,
      strictKeywordMatch: Boolean(seed.strictKeywordMatch),
      width: seed.width || 800,
      height: seed.height || 450,
      licenseUrl: seed.licenseUrl || '',
      verificationStatus: 'verified',
      createdAt: now.toISOString(),
      lastUsedAt: null,
      usageCount: 0,
      usedInArticles: [],
    });
  }

  return {
    schemaVersion: '1.0',
    updatedAt: now.toISOString(),
    totalImages: images.length,
    images,
  };
}

export async function loadOrInitImageLibrary(libraryPath = DEFAULT_LIBRARY_PATH, now = new Date()) {
  const seedLib = await createSeedLibraryFromMediaRegistry(EDITORIAL_MEDIA_PATH, now);
  try {
    const raw = JSON.parse(await fs.readFile(libraryPath, 'utf8'));
    if (Array.isArray(raw?.images) && raw.images.length > 0) {
      const seedById = new Map(seedLib.images.map((item) => [item.id, item]));
      const existingIds = new Set();
      const merged = raw.images.map((existing) => {
        existingIds.add(existing.id);
        const seed = seedById.get(existing.id);
        if (seed) {
          return {
            ...existing,
            filename: seed.filename,
            fallbackFilename: seed.fallbackFilename,
            category: seed.category,
            siteCategories: seed.siteCategories,
            region: seed.region,
            exclusiveInstitution: seed.exclusiveInstitution,
            strictKeywordMatch: seed.strictKeywordMatch,
            imageType: seed.imageType,
            width: seed.width,
            height: seed.height,
            keywords: seed.keywords,
            description: seed.description,
            source: seed.source,
            generationMethod: seed.generationMethod,
            license: seed.license,
            licenseUrl: seed.licenseUrl,
            attribution: seed.attribution,
            sourceUrl: seed.sourceUrl,
            verificationStatus: seed.verificationStatus,
          };
        }
        // Sanitize legacy generated SVG descriptions/keywords so reused SVGs never inherit stale institution acronyms
        const cleanKeywords = Array.isArray(existing.keywords)
          ? existing.keywords.filter((k) => !/^(rbi|sebi|fed|fomc|ecb|boe|boc|sec|nse|bse)$/i.test(String(k)))
          : [];
        return {
          ...existing,
          imageType: existing.imageType || (String(existing.filename || '').endsWith('.svg') ? 'illustration' : 'photograph'),
          region:
            existing.generationMethod === 'local_svg_generator'
              ? 'Neutral'
              : existing.region || 'Neutral',
          exclusiveInstitution: existing.exclusiveInstitution || null,
          keywords: cleanKeywords.length > 0 ? cleanKeywords : [existing.category || 'business'],
          description:
            existing.generationMethod === 'local_svg_generator'
              ? `Original MarketLens editorial illustration depicting ${existing.category || 'financial'} analysis`
              : existing.description,
          verificationStatus: existing.verificationStatus || 'verified',
        };
      });

      for (const seed of seedLib.images) {
        if (!existingIds.has(seed.id)) {
          merged.push(seed);
        }
      }

      return {
        ...raw,
        totalImages: merged.length,
        images: merged,
      };
    }
  } catch {}
  return seedLib;
}

/**
 * Verifies that an assigned local image path exists inside an allowed public root,
 * has non-trivial bytes, passes binary signature/HTML rejection & raster dimension checks.
 */
export async function verifyImageAssetOnDisk(webPath = '', publicRootOrRoots = DEFAULT_PUBLIC_ROOT) {
  if (typeof webPath !== 'string') {
    return { ok: false, reason: 'invalid_image_type' };
  }
  const normalized = webPath.trim();
  if (!normalized || !normalized.startsWith('/images/') || normalized.includes('..') || normalized.includes('\\')) {
    return { ok: false, reason: 'invalid_image_path' };
  }

  const roots = (Array.isArray(publicRootOrRoots) ? publicRootOrRoots : [publicRootOrRoots]).filter(Boolean);
  const relPath = normalized.replace(/^\/+/, '');
  const ext = path.extname(relPath).toLowerCase();

  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    const candidate = path.resolve(resolvedRoot, relPath);
    if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
      continue;
    }
    let buf;
    try {
      buf = await fs.readFile(candidate);
    } catch {
      continue;
    }
    const inspected = inspectImageBuffer(buf, ext);
    if (!inspected.ok) {
      return inspected;
    }
    const isDarkBlueGeneric =
      inspected.format === 'svg' ? isDarkBlueGenericSvgMarkup(buf.toString('utf8')) : false;
    return {
      ok: true,
      path: candidate,
      size: inspected.size,
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      isDarkBlueGeneric,
    };
  }

  return { ok: false, reason: 'missing_image_file' };
}

/**
 * Cleans orphaned generated SVGs ONLY when generated SVGs exceed MAX_LIBRARY_GENERATED_SVGS,
 * verifying first that zero retained articles reference the image. Never deletes curated assets.
 */
export async function cleanupOrphanedGeneratedImages({
  library,
  publishedItems = [],
  publicRoot = path.join(ROOT_DIR, 'public'),
  deleteFiles = true,
  maxGenerated = MAX_LIBRARY_GENERATED_SVGS,
}) {
  const referencedFilenames = new Set(publishedItems.map((i) => i.image).filter(Boolean));
  const referencedIds = new Set(publishedItems.map((i) => i.imageId).filter(Boolean));

  const generated = library.images.filter((img) => img.generationMethod === 'local_svg_generator');
  if (generated.length <= maxGenerated) {
    return { removedIds: [], removedCount: 0 };
  }

  const removable = generated
    .filter((img) => !referencedFilenames.has(img.filename) && !referencedIds.has(img.id))
    .sort((a, b) => new Date(a.lastUsedAt || a.createdAt).getTime() - new Date(b.lastUsedAt || b.createdAt).getTime());

  const excessCount = generated.length - maxGenerated;
  const toRemove = removable.slice(0, excessCount);
  const removedIdSet = new Set(toRemove.map((r) => r.id));

  if (deleteFiles) {
    for (const img of toRemove) {
      const diskPath = path.join(publicRoot, img.filename.replace(/^\//, ''));
      await fs.unlink(diskPath).catch(() => {});
    }
  }

  if (removedIdSet.size > 0) {
    library.images = library.images.filter((img) => !removedIdSet.has(img.id));
    library.totalImages = library.images.length;
  }

  return { removedIds: [...removedIdSet], removedCount: removedIdSet.size };
}
