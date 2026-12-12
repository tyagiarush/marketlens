import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DISCLOSURES_PATH = path.join(ROOT_DIR, 'src', 'data', 'company-disclosures.json');

async function main() {
  const args = process.argv.slice(2);
  const raw = await fs.readFile(DISCLOSURES_PATH, 'utf8');
  const data = JSON.parse(raw);
  const items = Array.isArray(data.items) ? data.items : [];

  if (args.includes('--list')) {
    const pending = items.filter((i) => i.editorialVerificationStatus === 'pending_review');
    if (pending.length === 0) {
      console.log('No pending official disclosures.');
      return;
    }
    for (const item of pending) {
      console.log(`- [${item.id}] ${item.companyName} | ${item.announcementTitle}`);
      console.log(`  Source: ${item.officialSourceName} | Filing: ${item.filingDate}`);
      console.log(`  URL: ${item.originalDocumentUrl}\n`);
    }
    return;
  }

  const verifyIdx = args.indexOf('--verify');
  if (verifyIdx !== -1 && args[verifyIdx + 1]) {
    const target = items.find((i) => i.id === args[verifyIdx + 1]);
    if (!target) {
      console.error('Disclosure ID not found.');
      process.exit(1);
    }
    target.editorialVerificationStatus = 'verified';
    data.updatedAt = new Date().toISOString();
    await fs.writeFile(DISCLOSURES_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`Verified disclosure ${target.id}.`);
    return;
  }

  const rejectIdx = args.indexOf('--reject');
  if (rejectIdx !== -1 && args[rejectIdx + 1]) {
    const target = items.find((i) => i.id === args[rejectIdx + 1]);
    if (!target) {
      console.error('Disclosure ID not found.');
      process.exit(1);
    }
    target.editorialVerificationStatus = 'rejected';
    data.updatedAt = new Date().toISOString();
    await fs.writeFile(DISCLOSURES_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`Rejected disclosure ${target.id}.`);
    return;
  }

  if (args.includes('--add')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const companyName = (await rl.question('Company / Institution Name: ')).trim();
      const announcementTitle = (await rl.question('Announcement Title: ')).trim();
      const filingDate = (await rl.question('Filing Date (YYYY-MM-DD): ')).trim();
      const reportingPeriod = (await rl.question('Reporting Period (e.g. Q2 FY27, or leave blank): ')).trim() || null;
      const officialSourceName = (await rl.question('Official Source Name (e.g. BSE Corporate Announcements): ')).trim();
      const originalDocumentUrl = (await rl.question('Original Official Document URL: ')).trim();
      const shortFactualDescription = (await rl.question('Short factual summary (1-2 sentences): ')).trim();

      const id = crypto.createHash('sha1').update(`${originalDocumentUrl}|${announcementTitle}`).digest('hex').slice(0, 12);
      items.unshift({
        id,
        companyName,
        announcementTitle,
        filingDate: new Date(filingDate || Date.now()).toISOString(),
        reportingPeriod,
        officialSourceName,
        originalDocumentUrl,
        shortFactualDescription,
        financialFigures: null,
        editorialVerificationStatus: 'verified',
      });

      data.updatedAt = new Date().toISOString();
      data.items = items;
      await fs.writeFile(DISCLOSURES_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
      console.log(`Added verified disclosure [${id}] for ${companyName}.`);
    } finally {
      rl.close();
    }
    return;
  }

  console.log('Usage: npm run review:disclosures -- [--list | --verify <id> | --reject <id> | --add]');
}

main().catch((err) => {
  console.error('Disclosure review failed:', err);
  process.exit(1);
});
