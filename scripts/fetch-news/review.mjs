import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const QUEUE_PATH = path.join(ROOT_DIR, 'src', 'data', 'review-queue.json');
const ARTICLES_DIR = path.join(ROOT_DIR, 'src', 'content', 'articles');

const CATEGORY_IMAGE_MAP = {
  'indian-stock-market': ['/images/category-indian-markets.svg', 'Minimalist chart graphic representing Indian stock market indices'],
  'global-stock-market': ['/images/category-global-markets.svg', 'Minimalist globe and trendline graphic for global stock markets'],
  'ipo-news': ['/images/category-ipo.svg', 'Minimalist architectural illustration representing initial public offerings'],
  'company-results': ['/images/category-results.svg', 'Minimalist bar chart illustration representing quarterly financial results'],
  'banking-and-finance': ['/images/category-banking.svg', 'Minimalist pillar and ledger motif representing banking and finance'],
  'business-news': ['/images/category-business.svg', 'Minimalist geometric skyline illustration representing corporate business news'],
  'economy': ['/images/category-economy.svg', 'Minimalist balance and curve graphic representing macroeconomic indicators'],
  'technology-stocks': ['/images/category-tech.svg', 'Minimalist circuit and chart motif representing technology stocks'],
  'mutual-funds-and-etfs': ['/images/category-funds.svg', 'Minimalist layered portfolio graphic representing mutual funds and ETFs'],
  'cryptocurrency': ['/images/category-crypto.svg', 'Minimalist cryptographic node illustration representing digital asset news'],
};

function slugify(text) {
  const datePart = new Date().toISOString().slice(0, 10);
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 65);
  return `${datePart}-${base || 'market-update'}`;
}

function escapeYaml(str) {
  return String(str || '').replace(/"/g, '\\"');
}

function buildArticleMarkdown(item, customExplanation = '') {
  const [image, imageAlt] = CATEGORY_IMAGE_MAP[item.category] || CATEGORY_IMAGE_MAP['indian-stock-market'];
  const summaryText =
    item.summary && item.summary.length >= 30
      ? item.summary
      : `Editorial briefing on ${item.title}, with context for Indian retail investors.`;

  const bodyExplanation =
    customExplanation.trim() ||
    `## What Happened\n\n${summaryText}\n\n## Why It Matters for Indian Investors\n\n*Add your original plain-language explanation here before publishing. Explain what triggered this development, which sectors or indices may be affected, and what retail investors should keep in mind.*\n\n## Source & Further Reading\n\nFor official figures and primary details, refer to [${item.sourceName}](${item.sourceUrl}).`;

  return `---
title: "${escapeYaml(item.title)}"
description: "${escapeYaml(summaryText)}"
category: "${item.category}"
publishedAt: "${item.publishedAt || new Date().toISOString()}"
author: "MarketLens Editorial Desk"
sourceName: "${escapeYaml(item.sourceName)}"
sourceUrl: "${item.sourceUrl}"
image: "${image}"
imageAlt: "${imageAlt}"
imageCredit: "MarketLens Editorial Illustration (Original SVG)"
imageLicense: "Original MarketLens Asset"
tags: ${JSON.stringify(item.tags || [])}
companies: []
breaking: false
featured: false
editorPick: false
isSample: false
---

${bodyExplanation}
`;
}

async function promoteItem(item, explanation = '') {
  await fs.mkdir(ARTICLES_DIR, { recursive: true });
  const slug = slugify(item.title);
  const outPath = path.join(ARTICLES_DIR, `${slug}.md`);
  await fs.writeFile(outPath, buildArticleMarkdown(item, explanation), 'utf8');
  item.status = 'approved';
  item.approvedSlug = slug;
  item.reviewedAt = new Date().toISOString();
  return outPath;
}

async function main() {
  const args = process.argv.slice(2);
  const queueRaw = await fs.readFile(QUEUE_PATH, 'utf8');
  const queue = JSON.parse(queueRaw);
  const pending = (queue.items || []).filter((i) => i.status === 'pending');

  if (args.includes('--list')) {
    if (pending.length === 0) {
      console.log('Review queue is empty. Run `npm run fetch:news` to fetch new items.');
      return;
    }
    console.log(`\nPending stories (${pending.length}):\n`);
    for (const item of pending) {
      console.log(`- [${item.id}] (${item.category}) ${item.title}`);
      console.log(`  Source: ${item.sourceName} | Date: ${item.publishedAt}`);
      console.log(`  URL: ${item.sourceUrl}\n`);
    }
    return;
  }

  const approveIdx = args.indexOf('--approve');
  if (approveIdx !== -1 && args[approveIdx + 1]) {
    const targetId = args[approveIdx + 1];
    const item = (queue.items || []).find((i) => i.id === targetId);
    if (!item) {
      console.error(`Story ID "${targetId}" not found in review queue.`);
      process.exit(1);
    }
    const createdPath = await promoteItem(item);
    queue.updatedAt = new Date().toISOString();
    await fs.writeFile(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n');
    console.log(`Approved and scaffolded article: ${createdPath}`);
    return;
  }

  const rejectIdx = args.indexOf('--reject');
  if (rejectIdx !== -1 && args[rejectIdx + 1]) {
    const targetId = args[rejectIdx + 1];
    const item = (queue.items || []).find((i) => i.id === targetId);
    if (!item) {
      console.error(`Story ID "${targetId}" not found in review queue.`);
      process.exit(1);
    }
    item.status = 'rejected';
    item.reviewedAt = new Date().toISOString();
    queue.updatedAt = new Date().toISOString();
    await fs.writeFile(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n');
    console.log(`Marked story ${targetId} as rejected.`);
    return;
  }

  if (pending.length === 0) {
    console.log('No pending stories to review. Run `npm run fetch:news` first.');
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const item of pending) {
      console.log('\n----------------------------------------');
      console.log(`ID:       ${item.id}`);
      console.log(`Category: ${item.category}`);
      console.log(`Source:   ${item.sourceName}`);
      console.log(`Title:    ${item.title}`);
      console.log(`Summary:  ${item.summary || '(none)'}`);
      console.log(`URL:      ${item.sourceUrl}`);

      const choice = (await rl.question('\nAction? [a]pprove / [r]eject / [s]kip / [q]uit: ')).trim().toLowerCase();
      if (choice === 'q') break;
      if (choice === 'r') {
        item.status = 'rejected';
        item.reviewedAt = new Date().toISOString();
        console.log('Rejected.');
      } else if (choice === 'a') {
        const note = await rl.question('Optional one-paragraph original explanation (Enter to fill in Markdown later): ');
        const filePath = await promoteItem(item, note);
        console.log(`Created draft article at: ${filePath}`);
      } else {
        console.log('Skipped.');
      }
    }
  } finally {
    rl.close();
  }

  queue.updatedAt = new Date().toISOString();
  await fs.writeFile(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n');
  console.log('\nReview queue saved.');
}

main().catch((err) => {
  console.error('Review CLI failed:', err);
  process.exit(1);
});
