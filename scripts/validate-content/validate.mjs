import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterStoryContent, scanRecordForPii } from '../fetch-news/filter-content.mjs';
import {
  countMeaningfulBodyWords,
  countWords,
  detectRepetition,
  MAX_ENRICHED_WORDS,
  MIN_ENRICHED_WORDS,
  MIN_PRIMARY_FACTS_FOR_ENRICHED,
  MIN_PRIMARY_WORDS_FOR_ENRICHED,
  validateKeyTakeaways,
} from '../editorial/quality-gate.mjs';
import { validateHttpUrl } from '../fetch-news/fetch-feeds.mjs';
import { canonicalizeUrl } from '../fetch-news/dedupe.mjs';
import {
  DEFAULT_LIBRARY_PATH,
  DEFAULT_PUBLIC_ROOT,
  isGenericFallbackImagePath,
  loadOrInitImageLibrary,
  verifyImageAssetOnDisk,
} from '../media/library.mjs';
import { isCompatibleImageForArticle } from '../media/select-image.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const VALID_CATEGORIES = new Set([
  'indian-stock-market',
  'global-stock-market',
  'ipo-news',
  'company-results',
  'banking-and-finance',
  'business-news',
  'economy',
  'technology-stocks',
  'mutual-funds-and-etfs',
  'cryptocurrency',
]);

const PROHIBITED_MARKET_PRICE_PATHS = [
  'scripts/market-data',
  'src/data/market-snapshot.json',
  'src/data/market-data-sources.json',
  'src/components/MarketOverview.astro',
  'src/components/MarketAttribution.astro',
];

const ALLOWED_IMAGE_LICENSE_PATTERN =
  /^(Public domain|CC0|CC BY(?:-SA)?\s+(?:2\.0|2\.5|3\.0|4\.0)|Original MarketLens Asset)$/i;

const SECRET_PATTERNS = [
  { name: 'private_key', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'github_token', regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z\-_]{30,}\b/ },
  { name: 'aws_access_key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'api_secret_sk', regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9\-_]{24,}\b/ },
];

export function detectExposedSecrets(text = '') {
  const matches = [];
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(String(text || ''))) {
      matches.push(rule.name);
    }
  }
  return matches;
}

export async function validateMediaRegistry(media, options = {}) {
  const errors = [];
  if (!media || typeof media !== 'object' || Array.isArray(media)) {
    return ['editorial-media.json: root must be a key-value map'];
  }
  const checkDisk = options.checkDiskFiles !== false;

  for (const [key, asset] of Object.entries(media)) {
    if (!asset?.path || !asset?.fallbackPath || !asset?.alt || !asset?.credit || !asset?.license) {
      errors.push(`editorial-media.json (${key}): missing required attribution or fallback fields`);
      continue;
    }
    if (!String(asset.path).startsWith('/images/') || String(asset.path).includes('..')) {
      errors.push(`editorial-media.json (${key}): unapproved external or unsafe image path "${asset.path}"`);
    }
    if (!ALLOWED_IMAGE_LICENSE_PATTERN.test(String(asset.license).trim())) {
      errors.push(`editorial-media.json (${key}): unapproved or invalid image license "${asset.license}"`);
    }
    if (/CC BY/i.test(asset.license) && !validateHttpUrl(asset.sourceUrl)) {
      errors.push(`editorial-media.json (${key}): Creative Commons BY image missing valid sourceUrl`);
    }
    if (checkDisk) {
      const mainRes = await verifyImageAssetOnDisk(asset.path, DEFAULT_PUBLIC_ROOT);
      if (!mainRes.ok) {
        errors.push(`editorial-media.json (${key}): invalid or missing image file public${asset.path} (${mainRes.reason})`);
      }
      const fbRes = await verifyImageAssetOnDisk(asset.fallbackPath, DEFAULT_PUBLIC_ROOT);
      if (!fbRes.ok) {
        errors.push(`editorial-media.json (${key}): invalid or missing fallback SVG public${asset.fallbackPath} (${fbRes.reason})`);
      }
    }
  }
  return errors;
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).replace(/\\"/g, '"');
    }
    data[key] = val;
  }
  return data;
}

async function pathExists(relPath) {
  try {
    await fs.access(path.join(ROOT_DIR, relPath));
    return true;
  } catch {
    return false;
  }
}

async function fileExistsInPublic(relPath) {
  return pathExists(path.join('public', relPath.replace(/^\//, '')));
}

async function validateMarkdownCollection(dir, requiredFields, checkCategory = false) {
  const errors = [];
  const entries = await fs.readdir(dir);
  const mdFiles = entries.filter((f) => f.endsWith('.md'));

  for (const file of mdFiles) {
    const fullPath = path.join(dir, file);
    const content = await fs.readFile(fullPath, 'utf8');
    const fm = parseFrontmatter(content);
    if (!fm) {
      errors.push(`${file}: Missing YAML frontmatter`);
      continue;
    }

    for (const field of requiredFields) {
      if (!fm[field]) {
        errors.push(`${file}: Missing required frontmatter field "${field}"`);
      }
    }

    if (checkCategory && fm.category && !VALID_CATEGORIES.has(fm.category)) {
      errors.push(`${file}: Invalid category "${fm.category}"`);
    }

    if (fm.publishedAt && Number.isNaN(new Date(fm.publishedAt).getTime())) {
      errors.push(`${file}: Invalid publishedAt timestamp "${fm.publishedAt}"`);
    }

    if (fm.sourceUrl && !/^https?:\/\//.test(fm.sourceUrl)) {
      errors.push(`${file}: Invalid sourceUrl "${fm.sourceUrl}"`);
    }

    if (fm.image && fm.image.startsWith('/')) {
      const imgCheck = await verifyImageAssetOnDisk(fm.image, DEFAULT_PUBLIC_ROOT);
      if (!imgCheck.ok) {
        errors.push(`${file}: Referenced local image invalid or missing in public/: "${fm.image}" (${imgCheck.reason})`);
      }
    }
  }

  return { count: mdFiles.length, errors };
}

function validateDatasetPrivacyAndPii(datasetLabel, datasetObj) {
  const errors = [];
  if (!datasetObj || !Array.isArray(datasetObj.items)) {
    return [`${datasetLabel}: items must be an array`];
  }

  for (let i = 0; i < datasetObj.items.length; i += 1) {
    const item = datasetObj.items[i];
    const recordId = item?.id || item?.slug || `index-${i}`;
    const { panFields, addressFields } = scanRecordForPii(item);

    for (const fieldPath of panFields) {
      errors.push(
        `${datasetLabel} (${recordId}): unredacted PAN identifier pattern detected in field "${fieldPath}"`
      );
    }
    for (const fieldPath of addressFields) {
      errors.push(
        `${datasetLabel} (${recordId}): private residential address pattern detected in field "${fieldPath}"`
      );
    }
  }

  return errors;
}

export async function validateJsonFiles() {
  const errors = [];
  const requiredFiles = [
    'src/data/company-disclosures.json',
    'src/data/monetization.config.json',
    'src/data/published-news.json',
    'src/data/review-queue.json',
    'src/data/news-raw.json',
    'src/data/feed-status.json',
    'src/data/feed-health.json',
  ];

  const customPaths = {
    'src/data/published-news.json': process.env.MARKETLENS_PUBLISHED_NEWS_PATH,
    'src/data/review-queue.json': process.env.MARKETLENS_REVIEW_QUEUE_PATH,
    'src/data/news-raw.json': process.env.MARKETLENS_RAW_PATH,
    'src/data/feed-status.json': process.env.MARKETLENS_STATUS_PATH,
    'src/data/feed-health.json': process.env.MARKETLENS_FEED_HEALTH_PATH,
  };

  const parsedMap = {};
  for (const rel of requiredFiles) {
    try {
      const targetPath = customPaths[rel] ? path.resolve(customPaths[rel]) : path.join(ROOT_DIR, rel);
      const raw = await fs.readFile(targetPath, 'utf8');
      const secretHits = detectExposedSecrets(raw);
      if (secretHits.length > 0) {
        errors.push(`${rel}: potential credential or secret pattern detected (${secretHits.join(', ')})`);
      }
      parsedMap[rel] = JSON.parse(raw);
    } catch (err) {
      errors.push(`${rel}: Invalid or missing JSON (${err.message})`);
    }
  }

  // Validate published-news.json items
  let publishedNewsCount = 0;
  const imageLibrary = await loadOrInitImageLibrary(
    process.env.MARKETLENS_IMAGE_LIBRARY_PATH || DEFAULT_LIBRARY_PATH
  ).catch(() => ({ images: [] }));
  const libById = new Map((imageLibrary.images || []).map((i) => [i.id, i]));
  const libByFile = new Map((imageLibrary.images || []).map((i) => [i.filename, i]));
  const published = parsedMap['src/data/published-news.json'];
  if (published) {
    if (!Array.isArray(published.items)) {
      errors.push('src/data/published-news.json: items must be an array');
    } else {
      publishedNewsCount = published.items.length;
      const seenTakeawaySignatures = new Set();
      for (const item of published.items) {
        if (!item.id || !item.slug || !item.title) {
          errors.push('src/data/published-news.json: item missing id, slug, or title');
          continue;
        }
        if (!VALID_CATEGORIES.has(item.category)) {
          errors.push(`published-news.json (${item.id}): invalid category "${item.category}"`);
        }
        if (item.categories !== undefined) {
          if (!Array.isArray(item.categories) || item.categories.length === 0) {
            errors.push(`published-news.json (${item.id}): categories must be a non-empty array when provided`);
          } else {
            const seenCats = new Set();
            for (const c of item.categories) {
              if (!VALID_CATEGORIES.has(c)) {
                errors.push(`published-news.json (${item.id}): invalid secondary category "${c}"`);
              }
              if (seenCats.has(c)) {
                errors.push(`published-news.json (${item.id}): duplicate category "${c}" in categories`);
              }
              seenCats.add(c);
            }
            if (VALID_CATEGORIES.has(item.category) && !seenCats.has(item.category)) {
              errors.push(`published-news.json (${item.id}): categories array must contain primary category "${item.category}"`);
            }
          }
        }
        if (!validateHttpUrl(item.sourceUrl)) {
          errors.push(`published-news.json (${item.id}): invalid or unsafe sourceUrl`);
        }
        if (!item.publishedAt || Number.isNaN(new Date(item.publishedAt).getTime())) {
          errors.push(`published-news.json (${item.id}): invalid publishedAt`);
        }
        const detailedText = Array.isArray(item.detailedSummary)
          ? item.detailedSummary.join(' ')
          : '';
        if (item.detailedSummary !== undefined) {
          if (
            !Array.isArray(item.detailedSummary) ||
            item.detailedSummary.some(
              (p) => typeof p !== 'string' || !p.trim() || p.includes('<') || p.includes('>')
            )
          ) {
            errors.push(
              `published-news.json (${item.id}): detailedSummary must be an array of plain non-empty paragraphs`
            );
          }
        }
        const sectionParagraphs = Array.isArray(item.articleSections)
          ? item.articleSections.flatMap((s) => (Array.isArray(s?.paragraphs) ? s.paragraphs : []))
          : [];
        const bodyWordCount = countMeaningfulBodyWords(item.articleSections);
        if (item.editorialStatus !== 'enriched') {
          errors.push(
            `published-news.json (${item.id}): editorialStatus must be "enriched" (found "${item.editorialStatus || 'missing'}")`
          );
        }
        if (sectionParagraphs.length === 0 || bodyWordCount < MIN_ENRICHED_WORDS) {
          errors.push(
            `published-news.json (${item.id}): article body has ${bodyWordCount} meaningful words (minimum ${MIN_ENRICHED_WORDS})`
          );
        } else if (bodyWordCount > MAX_ENRICHED_WORDS) {
          errors.push(
            `published-news.json (${item.id}): article body has ${bodyWordCount} meaningful words (maximum ${MAX_ENRICHED_WORDS})`
          );
        }
        if (typeof item.primaryWordCount === 'number' && item.primaryWordCount < MIN_PRIMARY_WORDS_FOR_ENRICHED) {
          errors.push(
            `published-news.json (${item.id}): primaryWordCount ${item.primaryWordCount} is below minimum ${MIN_PRIMARY_WORDS_FOR_ENRICHED}`
          );
        }
        if (typeof item.primaryFactCount === 'number' && item.primaryFactCount < MIN_PRIMARY_FACTS_FOR_ENRICHED) {
          errors.push(
            `published-news.json (${item.id}): primaryFactCount ${item.primaryFactCount} is below minimum ${MIN_PRIMARY_FACTS_FOR_ENRICHED}`
          );
        }
        const takeawaysRes = validateKeyTakeaways(item.keyTakeaways, {
          title: item.title,
          bodyText: sectionParagraphs.join(' '),
          introParagraph: item.articleSections?.[0]?.paragraphs?.[0] || '',
          seenSignatures: seenTakeawaySignatures,
        });
        if (!takeawaysRes.valid) {
          errors.push(
            `published-news.json (${item.id}): keyTakeaways validation failed (${takeawaysRes.errors.join(', ')})`
          );
        }
        const rep = detectRepetition(sectionParagraphs);
        if (rep.repeated) {
          errors.push(`published-news.json (${item.id}): repetition detected (${rep.reason})`);
        }
        if (Array.isArray(item.supportingSources)) {
          for (const src of item.supportingSources) {
            if (!src || !validateHttpUrl(src.url) || !src.sourceName) {
              errors.push(`published-news.json (${item.id}): invalid supportingSources entry`);
            }
          }
        }
        const check = filterStoryContent({
          title: item.title,
          summary: [item.summary || '', detailedText, ...sectionParagraphs].filter(Boolean).join(' '),
        });
        if (!check.allowed) {
          errors.push(`published-news.json (${item.id}): prohibited content (${check.reason})`);
        }
        if (!item.image || typeof item.image !== 'string' || !item.image.startsWith('/images/')) {
          errors.push(`published-news.json (${item.id}): missing mandatory local /images/ path`);
        } else if (isGenericFallbackImagePath(item.image)) {
          errors.push(`published-news.json (${item.id}): generic dark-blue fallback SVG "${item.image}" cannot be published as an article visual`);
        } else {
          const imgCheck = await verifyImageAssetOnDisk(item.image, DEFAULT_PUBLIC_ROOT);
          if (!imgCheck.ok) {
            errors.push(`published-news.json (${item.id}): invalid or missing image file public${item.image} (${imgCheck.reason})`);
          } else if (imgCheck.isDarkBlueGeneric) {
            errors.push(`published-news.json (${item.id}): legacy generic dark-blue placeholder SVG "${item.image}" must be replaced with a subject-specific visual`);
          }
          if (item.imageFallback) {
            const fbCheck = await verifyImageAssetOnDisk(item.imageFallback, DEFAULT_PUBLIC_ROOT);
            if (!fbCheck.ok) {
              errors.push(`published-news.json (${item.id}): invalid or missing imageFallback public${item.imageFallback} (${fbCheck.reason})`);
            }
          }
        }
        if (!item.imageAlt || !item.imageCredit || !item.imageLicense) {
          errors.push(`published-news.json (${item.id}): assigned image missing alt, credit, or license metadata`);
        } else if (!ALLOWED_IMAGE_LICENSE_PATTERN.test(String(item.imageLicense).trim())) {
          errors.push(`published-news.json (${item.id}): unapproved article image license "${item.imageLicense}"`);
        } else if (/\bcovering\s+(rbi|sebi|fed|fomc|ai|ecb|boe)\b/i.test(String(item.imageAlt))) {
          errors.push(`published-news.json (${item.id}): stale unrelated alt description "${item.imageAlt}"`);
        }
        const matchedLibEntry = item.imageId ? libById.get(item.imageId) : libByFile.get(item.image);
        if (item.imageId && (!matchedLibEntry || matchedLibEntry.filename !== item.image)) {
          errors.push(`published-news.json (${item.id}): invalid or mismatched imageId "${item.imageId}" for image "${item.image}"`);
        }
        if (/CC BY/i.test(String(item.imageLicense || '')) && !validateHttpUrl(item.imageSourceUrl || matchedLibEntry?.sourceUrl || '')) {
          errors.push(`published-news.json (${item.id}): CC BY photograph missing source attribution URL`);
        }
        if (matchedLibEntry && !isCompatibleImageForArticle(matchedLibEntry, item)) {
          errors.push(`published-news.json (${item.id}): incompatible cross-region or institution image "${item.image}"`);
        }
      }

      if (errors.length === 0 && !Array.isArray(parsedMap['src/data/feed-health.json']?.feeds)) {
        errors.push('src/data/feed-health.json: feeds must be an array');
      }
      // Verify strict batch image uniqueness (both filename and imageId) within every imageBatchId
      const seenByBatch = new Map();
      for (const item of published.items) {
        if (!item.imageBatchId || !item.image) continue;
        if (!seenByBatch.has(item.imageBatchId)) {
          seenByBatch.set(item.imageBatchId, { images: new Set(), ids: new Set() });
        }
        const batchState = seenByBatch.get(item.imageBatchId);
        if (batchState.images.has(item.image)) {
          errors.push(`published-news.json (${item.id}): duplicate image "${item.image}" within batch ${item.imageBatchId}`);
        }
        if (item.imageId && batchState.ids.has(item.imageId)) {
          errors.push(`published-news.json (${item.id}): duplicate imageId "${item.imageId}" within batch ${item.imageBatchId}`);
        }
        batchState.images.add(item.image);
        if (item.imageId) batchState.ids.add(item.imageId);
      }
    }
  }

  // Enforce case-insensitive PAN & private residential address checks across all three news datasets
  for (const [rel, label] of [
    ['src/data/published-news.json', 'published-news.json'],
    ['src/data/news-raw.json', 'news-raw.json'],
    ['src/data/review-queue.json', 'review-queue.json'],
  ]) {
    if (parsedMap[rel]) {
      errors.push(...validateDatasetPrivacyAndPii(label, parsedMap[rel]));
    }
  }

  // Validate source registries and ensure zero duplicate feed URLs
  try {
    const newsSources = JSON.parse(
      await fs.readFile(path.join(ROOT_DIR, 'scripts', 'fetch-news', 'sources.json'), 'utf8')
    );
    const discSources = JSON.parse(
      await fs.readFile(path.join(ROOT_DIR, 'scripts', 'disclosures', 'disclosure-sources.json'), 'utf8')
    );
    const seenUrls = new Set();
    for (const s of newsSources) {
      if (!validateHttpUrl(s.url)) {
        errors.push(`sources.json (${s.id}): invalid or non-HTTP(S) url "${s.url}"`);
      } else {
        const canon = canonicalizeUrl(s.url);
        if (seenUrls.has(canon)) errors.push(`Duplicate RSS source URL in sources.json: ${s.url}`);
        seenUrls.add(canon);
      }
    }
    for (const d of discSources) {
      if (d.url) {
        if (!validateHttpUrl(d.url)) {
          errors.push(`disclosure-sources.json (${d.id}): invalid url "${d.url}"`);
        } else if (seenUrls.has(canonicalizeUrl(d.url))) {
          errors.push(`Duplicate feed URL between sources.json and disclosure-sources.json: ${d.url}`);
        }
      }
    }
  } catch (err) {
    errors.push(`Source registry validation error: ${err.message}`);
  }

  try {
    const mediaRaw = await fs.readFile(path.join(ROOT_DIR, 'src', 'data', 'editorial-media.json'), 'utf8');
    const media = JSON.parse(mediaRaw);
    errors.push(...(await validateMediaRegistry(media, { checkDiskFiles: true })));
  } catch (err) {
    errors.push(`editorial-media.json validation error: ${err.message}`);
  }

  const libTarget = process.env.MARKETLENS_IMAGE_LIBRARY_PATH
    ? path.resolve(process.env.MARKETLENS_IMAGE_LIBRARY_PATH)
    : path.join(ROOT_DIR, 'src', 'data', 'image-library.json');
  try {
    const libRaw = await fs.readFile(libTarget, 'utf8');
    const secretHits = detectExposedSecrets(libRaw);
    if (secretHits.length > 0) {
      errors.push(`image-library.json: secret pattern detected (${secretHits.join(', ')})`);
    }
    const lib = JSON.parse(libRaw);
    if (!Array.isArray(lib?.images)) {
      errors.push('image-library.json: images must be an array');
    } else {
      const seenLibIds = new Set();
      const libAsMap = {};
      for (const img of lib.images) {
        if (!img?.id) {
          errors.push('image-library.json: entry missing id');
          continue;
        }
        if (seenLibIds.has(img.id)) {
          errors.push(`image-library.json: duplicate id ${img.id}`);
        }
        seenLibIds.add(img.id);
        libAsMap[img.id] = {
          path: img.filename,
          fallbackPath: img.fallbackFilename || img.filename,
          alt: img.description,
          credit: img.attribution,
          license: img.license,
          sourceUrl: img.sourceUrl,
        };
      }
      errors.push(...(await validateMediaRegistry(libAsMap, { checkDiskFiles: true })));
    }
  } catch (err) {
    errors.push(`image-library.json validation error: ${err.message}`);
  }

  return { errors, publishedNewsCount };
}

async function validateNoStockPriceFunctionality() {
  const errors = [];

  for (const rel of PROHIBITED_MARKET_PRICE_PATHS) {
    if (await pathExists(rel)) {
      errors.push(`Prohibited market-price path reintroduced: ${rel}`);
    }
  }

  const pkgRaw = await fs.readFile(path.join(ROOT_DIR, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw);
  if (pkg?.scripts?.['fetch:markets'] || JSON.stringify(pkg?.scripts || {}).includes('fetch-markets')) {
    errors.push('Prohibited market-data script reference found in package.json');
  }

  const dirsToScan = ['src', 'scripts', '.github'];
  const forbiddenPattern = /(query1\.finance\.yahoo|yahoo\s*finance|market-snapshot|market-data-sources|MarketOverview|MarketAttribution|fetch-markets|fetch:markets)/i;

  async function scanDir(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await scanDir(full);
      } else if (/\.(astro|mjs|ts|js|json|yml|yaml)$/i.test(entry.name)) {
        if (path.resolve(full) === fileURLToPath(import.meta.url)) continue;
        const text = await fs.readFile(full, 'utf8');
        if (forbiddenPattern.test(text)) {
          errors.push(`Prohibited market-price reference in ${path.relative(ROOT_DIR, full)}`);
        }
      }
    }
  }

  for (const dir of dirsToScan) {
    await scanDir(path.join(ROOT_DIR, dir));
  }

  return errors;
}

async function main() {
  const articlesRes = await validateMarkdownCollection(
    path.join(ROOT_DIR, 'src', 'content', 'articles'),
    ['title', 'description', 'category', 'publishedAt', 'sourceName', 'sourceUrl', 'imageAlt'],
    true
  );

  const learnRes = await validateMarkdownCollection(
    path.join(ROOT_DIR, 'src', 'content', 'learn'),
    ['title', 'description', 'topic', 'publishedAt', 'imageAlt'],
    false
  );

  const jsonRes = await validateJsonFiles();
  const policyErrors = await validateNoStockPriceFunctionality();
  const allErrors = [...articlesRes.errors, ...learnRes.errors, ...jsonRes.errors, ...policyErrors];

  if (allErrors.length > 0) {
    console.error('Content validation failed:\n' + allErrors.map((e) => `  - ${e}`).join('\n'));
    process.exit(1);
  }

  console.log(
    `Validation passed: ${jsonRes.publishedNewsCount} published-news items, ${articlesRes.count} Markdown article templates, ${learnRes.count} learn guides, all JSON data files valid, and zero stock-price features present.`
  );
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((err) => {
    console.error('Validation error:', err);
    process.exit(1);
  });
}
