import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runFeedIngestion, writeJsonAtomic } from './fetch-feeds.mjs';
import { loadOrInitImageLibrary, cleanupOrphanedGeneratedImages, DEFAULT_LIBRARY_PATH } from '../media/library.mjs';
import { countMeaningfulBodyWords, MIN_ENRICHED_WORDS } from '../editorial/quality-gate.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const DEFAULT_TARGETS = {
  sourcesPath: path.join(__dirname, 'sources.json'),
  rawPath: path.join(ROOT_DIR, 'src', 'data', 'news-raw.json'),
  publishedPath: path.join(ROOT_DIR, 'src', 'data', 'published-news.json'),
  reviewPath: path.join(ROOT_DIR, 'src', 'data', 'review-queue.json'),
  statusPath: path.join(ROOT_DIR, 'src', 'data', 'feed-status.json'),
  healthPath: path.join(ROOT_DIR, 'src', 'data', 'feed-health.json'),
  libraryPath: DEFAULT_LIBRARY_PATH,
};

async function copyIfExists(src, dest, fallbackObj) {
  try {
    const content = await fs.readFile(src, 'utf8');
    await fs.writeFile(dest, content, 'utf8');
    return JSON.parse(content);
  } catch {
    const serialized = `${JSON.stringify(fallbackObj, null, 2)}\n`;
    await fs.writeFile(dest, serialized, 'utf8');
    return fallbackObj;
  }
}

/**
 * Atomic 5-stage publishing coordinator:
 * 1. Fetch into isolated temporary staging files
 * 2. Validate staged content & guard against empty/corrupt datasets
 * 3. Run verification checks before replacing live files
 * 4. Promote staged JSON atomically into target paths
 * 5. Preserve previous known-good files untouched if any step fails
 */
export async function runAtomicPublish(options = {}) {
  const sourcesPath = options.sourcesPath || DEFAULT_TARGETS.sourcesPath;
  const rawPath = options.rawPath || DEFAULT_TARGETS.rawPath;
  const publishedPath = options.publishedPath || DEFAULT_TARGETS.publishedPath;
  const statusPath = options.statusPath || DEFAULT_TARGETS.statusPath;
  const isCustomTarget = path.resolve(publishedPath) !== path.resolve(DEFAULT_TARGETS.publishedPath);
  const reviewPath =
    options.reviewPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'review-queue.json')
      : DEFAULT_TARGETS.reviewPath);
  const healthPath =
    options.healthPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'feed-health.json')
      : DEFAULT_TARGETS.healthPath);
  const libraryPath =
    options.libraryPath ||
    (isCustomTarget
      ? path.join(path.dirname(publishedPath), 'image-library.json')
      : DEFAULT_TARGETS.libraryPath);

  const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-atomic-stage-'));
  const stagedRawPath = path.join(stageDir, 'news-raw.json');
  const stagedPublishedPath = path.join(stageDir, 'published-news.json');
  const stagedReviewPath = path.join(stageDir, 'review-queue.json');
  const stagedStatusPath = path.join(stageDir, 'feed-status.json');
  const stagedHealthPath = path.join(stageDir, 'feed-health.json');
  const stagedLibraryPath = path.join(stageDir, 'image-library.json');

  try {
    // Seed staging files from current known-good dataset
    const prevPublished = await copyIfExists(publishedPath, stagedPublishedPath, {
      schemaVersion: '1.0',
      updatedAt: null,
      maxItems: 200,
      totalItems: 0,
      items: [],
    });
    await copyIfExists(rawPath, stagedRawPath, { generatedAt: null, totalItems: 0, items: [] });
    await copyIfExists(reviewPath, stagedReviewPath, { schemaVersion: '1.0', updatedAt: null, totalItems: 0, items: [] });
    await copyIfExists(statusPath, stagedStatusPath, { lastRunAt: null, feeds: [] });
    await copyIfExists(healthPath, stagedHealthPath, { lastAttemptedAt: null, lastSuccessfulRunAt: null, warnings: [], feeds: [] });
    const seededLib = await loadOrInitImageLibrary(libraryPath);
    await fs.writeFile(stagedLibraryPath, `${JSON.stringify(seededLib, null, 2)}\n`, 'utf8');

    // Step 1: Fetch into staged temporary files only
    const ingestion = await runFeedIngestion({
      ...options,
      sourcesPath,
      rawPath: stagedRawPath,
      publishedPath: stagedPublishedPath,
      reviewPath: stagedReviewPath,
      statusPath: stagedStatusPath,
      healthPath: stagedHealthPath,
      libraryPath: stagedLibraryPath,
      imageOutputRoot: options.imageOutputRoot || (isCustomTarget ? path.join(stageDir, 'public', 'images', 'articles') : path.join(ROOT_DIR, 'public', 'images', 'articles')),
      writeFiles: true,
    });

    const prevItems = Array.isArray(prevPublished.items) ? prevPublished.items : [];
    const prevCount = prevItems.length;
    const prevEnrichedCount = prevItems.filter(
      (x) => x.editorialStatus === 'enriched' && countMeaningfulBodyWords(x.articleSections) >= MIN_ENRICHED_WORDS
    ).length;
    const stagedCount = Array.isArray(ingestion.publishedOut?.items)
      ? ingestion.publishedOut.items.length
      : 0;
    const okFeedCount = Array.isArray(ingestion.statusOut?.feeds)
      ? ingestion.statusOut.feeds.filter((f) => f.status === 'ok').length
      : 0;

    if (stagedCount === 0 && (prevEnrichedCount > 0 || (prevCount > 0 && okFeedCount === 0))) {
      throw new Error('Atomic publish aborted: staged published dataset became empty.');
    }

    // Step 2: Validate staged content
    const validatorFn =
      options.validateFn ||
      (async () => {
        const validateScript = path.join(ROOT_DIR, 'scripts', 'validate-content', 'validate.mjs');
        await execFileAsync(process.execPath, [validateScript], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            MARKETLENS_PUBLISHED_NEWS_PATH: stagedPublishedPath,
            MARKETLENS_REVIEW_QUEUE_PATH: stagedReviewPath,
            MARKETLENS_RAW_PATH: stagedRawPath,
            MARKETLENS_STATUS_PATH: stagedStatusPath,
            MARKETLENS_FEED_HEALTH_PATH: stagedHealthPath,
            MARKETLENS_IMAGE_LIBRARY_PATH: stagedLibraryPath,
          },
        });
      });

    await validatorFn({
      stagedPublishedPath,
      stagedRawPath,
      stagedStatusPath,
      ingestion,
    });

    // Step 3: Run optional verification tests before promoting staged changes
    if (typeof options.verifyFn === 'function') {
      await options.verifyFn({
        stagedPublishedPath,
        stagedRawPath,
        stagedStatusPath,
        ingestion,
      });
    } else if (options.runTests === true) {
      await execFileAsync(
        process.execPath,
        [
          '--test',
          'tests/pipeline.test.mjs',
          'tests/editorial-pipeline.test.mjs',
          'tests/no-market-prices.test.mjs',
        ],
        { cwd: ROOT_DIR }
      );
    }

    // Step 4: Atomically promote validated changes to live destination files
    let promotedPublished = false;
    if (ingestion.rawChanged) {
      await writeJsonAtomic(rawPath, ingestion.rawOut);
    }
    if (ingestion.publishedChanged) {
      await writeJsonAtomic(publishedPath, ingestion.publishedOut);
      promotedPublished = true;
    }
    if (ingestion.reviewChanged && ingestion.reviewOut) {
      await writeJsonAtomic(reviewPath, ingestion.reviewOut);
    }
    if (ingestion.statusChanged) {
      await writeJsonAtomic(statusPath, ingestion.statusOut);
    }
    if (ingestion.healthChanged && ingestion.healthOut) {
      await writeJsonAtomic(healthPath, ingestion.healthOut);
    }
    if (ingestion.libraryChanged && ingestion.libraryOut) {
      await writeJsonAtomic(libraryPath, ingestion.libraryOut);
    }

    // Perform physical orphan cleanup ONLY after atomic promotion passes
    if (!isCustomTarget && ingestion.libraryOut && ingestion.publishedOut?.items) {
      await cleanupOrphanedGeneratedImages({
        library: ingestion.libraryOut,
        publishedItems: ingestion.publishedOut.items,
        publicRoot: path.join(ROOT_DIR, 'public'),
        deleteFiles: options.cleanupOrphanImages !== false,
      });
    }

    return {
      ok: true,
      promotedPublished,
      ...ingestion,
    };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  runAtomicPublish().catch((err) => {
    console.error('Atomic publish aborted (previous published dataset preserved):', err);
    process.exit(1);
  });
}
