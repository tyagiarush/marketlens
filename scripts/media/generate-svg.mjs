import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const PUBLIC_ARTICLES_DIR = path.join(ROOT_DIR, 'public', 'images', 'articles');

export const ALLOWED_ARTICLE_MEDIA_DIRS = {
  banking: 'banking',
  'banking-and-finance': 'banking',
  regulation: 'regulation',
  'indian-stock-market': 'regulation',
  sebi: 'regulation',
  rbi: 'banking',
  ipo: 'ipo',
  'ipo-news': 'ipo',
  mergers: 'mergers',
  earnings: 'earnings',
  'company-results': 'earnings',
  economy: 'economy',
  'global-stock-market': 'economy',
  business: 'business',
  'business-news': 'business',
  'mutual-funds-and-etfs': 'business',
  cryptocurrency: 'regulation',
  infrastructure: 'infrastructure',
  'technology-stocks': 'infrastructure',
};

// High-contrast light editorial paper palettes with navy masthead & rich accent tones
// (never blank dark-blue generic rectangles).
const EDITORIAL_PALETTES = [
  { canvas: '#F8FAFC', card: '#FFFFFF', header: '#0B1F33', tint: '#EFF6FF', accent: '#1D4ED8', secondary: '#16A34A', border: '#CBD5E1', ink: '#0F172A', muted: '#475569' },
  { canvas: '#F0FDF4', card: '#FFFFFF', header: '#0F2942', tint: '#ECFDF5', accent: '#15803D', secondary: '#2563EB', border: '#BBF7D0', ink: '#0F172A', muted: '#334155' },
  { canvas: '#F8FAFC', card: '#FFFFFF', header: '#1E293B', tint: '#FEF3C7', accent: '#B45309', secondary: '#1D4ED8', border: '#E2E8F0', ink: '#0F172A', muted: '#475569' },
  { canvas: '#F5F3FF', card: '#FFFFFF', header: '#0B1F33', tint: '#EDE9FE', accent: '#4338CA', secondary: '#0D9488', border: '#DDD6FE', ink: '#0F172A', muted: '#475569' },
  { canvas: '#F0F9FF', card: '#FFFFFF', header: '#0C2D48', tint: '#E0F2FE', accent: '#0369A1', secondary: '#16A34A', border: '#BAE6FD', ink: '#0F172A', muted: '#334155' },
];

const MOTIF_CONFIG = {
  banking: { label: 'BANKING & MONETARY POLICY', motif: 'central_bank' },
  regulation: { label: 'CAPITAL MARKETS REGULATION', motif: 'enforcement_gavel' },
  ipo: { label: 'PRIMARY MARKETS & IPO FILING', motif: 'prospectus_listing' },
  mergers: { label: 'CORPORATE GOVERNANCE & M&A', motif: 'corporate_alliance' },
  earnings: { label: 'CORPORATE FINANCIAL DISCLOSURES', motif: 'audit_ledger' },
  economy: { label: 'MACROECONOMY & PUBLIC FINANCE', motif: 'treasury_scales' },
  business: { label: 'EXCHANGE & INDUSTRY OVERSIGHT', motif: 'exchange_pillars' },
  infrastructure: { label: 'DIGITAL SYSTEMS & INFRASTRUCTURE', motif: 'tech_lattice' },
};

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function selectSpecificSubjectScene(safeFolder, topicTitle = '', keywords = []) {
  const txt = `${topicTitle} ${keywords.join(' ')}`.toLowerCase();
  if (/\b(charge|charges|fraud|scam|enforcement|adjudication|penalty|court|appeal|show cause|attachment|settle)\b/i.test(txt)) {
    return { motif: 'enforcement_gavel', kicker: 'REGULATORY ENFORCEMENT & COMPLIANCE' };
  }
  if (/\b(ipo|drhp|rhp|prospectus|public issue|listing)\b/i.test(txt)) {
    return { motif: 'prospectus_listing', kicker: 'PUBLIC OFFERING & DISCLOSURE' };
  }
  if (/\b(treasury|tax|fiscal|internal revenue|section 414a|scholarship|debt|bond|gilts|sanction)\b/i.test(txt)) {
    return { motif: 'treasury_scales', kicker: 'FISCAL POLICY & TREASURY RULE' };
  }
  if (/\b(onchain|crypto|tokenis|blockchain|digital euro|digital|ai|software|cyber|cloud|semiconductor)\b/i.test(txt)) {
    return { motif: 'tech_lattice', kicker: 'DIGITAL MARKETS & INFRASTRUCTURE' };
  }
  if (/\b(nasdaq|nyse|cboe|miax|clearing|depository|self-regulatory|exchange|reit|invit)\b/i.test(txt)) {
    return { motif: 'exchange_pillars', kicker: 'EXCHANGE STRUCTURE & FILING' };
  }
  if (/\b(rbi|reserve bank|federal reserve|ecb|bank of england|bank of canada|monetary policy|co-?operative bank|liquidity)\b/i.test(txt)) {
    return { motif: 'central_bank', kicker: 'CENTRAL BANK & SUPERVISION BRIEF' };
  }
  const fallback = MOTIF_CONFIG[safeFolder] || MOTIF_CONFIG.business;
  return { motif: fallback.motif, kicker: fallback.label };
}

function buildArticleSubjectLines(topicTitle = '', sourceName = '') {
  const cleanTitle = String(topicTitle || 'Official Financial Disclosure')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '')
    .replace(/\(\s*PAN\s*:[^)]*\)/gi, '')
    .replace(/\bstock\s+market\b/gi, 'Exchange')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleanTitle.split(/\s+/).filter(Boolean);
  let line1 = '';
  let line2 = '';
  for (const w of words) {
    if ((line1 + ' ' + w).trim().length <= 34) {
      line1 = (line1 + ' ' + w).trim();
    } else if ((line2 + ' ' + w).trim().length <= 34) {
      line2 = (line2 + ' ' + w).trim();
    } else {
      break;
    }
  }
  const cleanSource = String(sourceName || 'Official Regulatory Briefing').slice(0, 38).trim();
  return { line1: line1 || 'Financial Regulation Briefing', line2, cleanSource };
}

function renderSceneArtwork(motif, p, shift) {
  switch (motif) {
    case 'enforcement_gavel':
      return `
  <circle cx="${175 + shift}" cy="242" r="92" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <rect x="${120 + shift}" y="278" width="110" height="20" rx="5" fill="${p.header}"/>
  <rect x="${135 + shift}" y="264" width="80" height="14" rx="3" fill="${p.accent}"/>
  <g transform="rotate(-24 ${175 + shift} 214)">
    <rect x="${135 + shift}" y="190" width="66" height="30" rx="6" fill="${p.header}" stroke="${p.accent}" stroke-width="2"/>
    <rect x="${165 + shift}" y="220" width="12" height="58" rx="4" fill="${p.secondary}"/>
  </g>
  <line x1="${106 + shift}" y1="316" x2="${244 + shift}" y2="316" stroke="${p.accent}" stroke-width="3" stroke-linecap="round"/>`;

    case 'central_bank':
      return `
  <rect x="${92 + shift}" y="156" width="166" height="170" rx="12" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <path d="M${110 + shift} 206L${175 + shift} 166L${240 + shift} 206H${110 + shift}Z" fill="${p.header}"/>
  <rect x="${120 + shift}" y="210" width="18" height="82" rx="2" fill="${p.accent}"/>
  <rect x="${148 + shift}" y="210" width="18" height="82" rx="2" fill="${p.header}"/>
  <rect x="${176 + shift}" y="210" width="18" height="82" rx="2" fill="${p.secondary}"/>
  <rect x="${204 + shift}" y="210" width="18" height="82" rx="2" fill="${p.accent}"/>
  <rect x="${108 + shift}" y="294" width="134" height="14" rx="3" fill="${p.header}"/>`;

    case 'treasury_scales':
      return `
  <circle cx="${175 + shift}" cy="240" r="92" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <rect x="${169 + shift}" y="172" width="12" height="122" rx="4" fill="${p.header}"/>
  <rect x="${132 + shift}" y="292" width="86" height="14" rx="4" fill="${p.header}"/>
  <line x1="${116 + shift}" y1="196" x2="${234 + shift}" y2="196" stroke="${p.accent}" stroke-width="5" stroke-linecap="round"/>
  <path d="M${116 + shift} 196L${100 + shift} 244H${132 + shift}L${116 + shift} 196Z" fill="${p.secondary}" fill-opacity="0.25" stroke="${p.secondary}" stroke-width="2"/>
  <path d="M${234 + shift} 196L${218 + shift} 244H${250 + shift}L${234 + shift} 196Z" fill="${p.accent}" fill-opacity="0.25" stroke="${p.accent}" stroke-width="2"/>
  <circle cx="${175 + shift}" cy="196" r="9" fill="${p.secondary}"/>`;

    case 'prospectus_listing':
      return `
  <rect x="${96 + shift}" y="152" width="158" height="178" rx="10" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <rect x="${118 + shift}" y="174" width="114" height="134" rx="6" fill="${p.card}" stroke="${p.accent}" stroke-width="2"/>
  <rect x="${134 + shift}" y="194" width="70" height="10" rx="3" fill="${p.header}"/>
  <rect x="${134 + shift}" y="216" width="82" height="7" rx="2" fill="${p.border}"/>
  <rect x="${134 + shift}" y="232" width="66" height="7" rx="2" fill="${p.border}"/>
  <rect x="${134 + shift}" y="254" width="82" height="28" rx="5" fill="${p.secondary}"/>
  <path d="M${164 + shift} 268L${172 + shift} 275L${187 + shift} 260" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;

    case 'tech_lattice':
      return `
  <rect x="${92 + shift}" y="156" width="166" height="170" rx="14" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <rect x="${134 + shift}" y="198" width="82" height="82" rx="10" fill="${p.header}" stroke="${p.accent}" stroke-width="2.5"/>
  <circle cx="${175 + shift}" cy="239" r="20" fill="${p.secondary}"/>
  <g stroke="${p.accent}" stroke-width="3.5" stroke-linecap="round">
    <line x1="${108 + shift}" y1="218" x2="${134 + shift}" y2="218"/>
    <line x1="${108 + shift}" y1="260" x2="${134 + shift}" y2="260"/>
    <line x1="${216 + shift}" y1="218" x2="${242 + shift}" y2="218"/>
    <line x1="${216 + shift}" y1="260" x2="${242 + shift}" y2="260"/>
  </g>`;

    case 'corporate_alliance':
      return `
  <rect x="${94 + shift}" y="160" width="74" height="158" rx="6" fill="${p.header}"/>
  <rect x="${184 + shift}" y="182" width="74" height="136" rx="6" fill="${p.accent}"/>
  <path d="M${130 + shift} 214H${220 + shift}" stroke="${p.secondary}" stroke-width="6" stroke-linecap="round"/>
  <circle cx="${130 + shift}" cy="214" r="10" fill="#FFFFFF" stroke="${p.secondary}" stroke-width="3"/>
  <circle cx="${220 + shift}" cy="214" r="10" fill="#FFFFFF" stroke="${p.secondary}" stroke-width="3"/>`;

    case 'exchange_pillars':
    default:
      return `
  <rect x="${92 + shift}" y="154" width="166" height="172" rx="12" fill="${p.tint}" stroke="${p.border}" stroke-width="2"/>
  <rect x="${114 + shift}" y="206" width="26" height="90" rx="4" fill="${p.header}"/>
  <rect x="${152 + shift}" y="184" width="26" height="112" rx="4" fill="${p.accent}"/>
  <rect x="${190 + shift}" y="220" width="26" height="76" rx="4" fill="${p.secondary}"/>
  <rect x="${108 + shift}" y="302" width="134" height="10" rx="3" fill="${p.header}"/>
  <circle cx="${220 + shift}" cy="184" r="16" fill="${p.secondary}" fill-opacity="0.2" stroke="${p.secondary}" stroke-width="2.5"/>`;
  }
}

/**
 * Generates an original, subject-specific, chart-free 800x450 light-editorial SVG illustration
 * under public/images/articles/<folder>/ using article title, source, and subject context.
 */
export async function generateArticleSvg({
  folder = 'business',
  keywords = [],
  topicTitle = '',
  sourceName = '',
  variantIndex = 1,
  outputRootDir = PUBLIC_ARTICLES_DIR,
  now = new Date(),
}) {
  const safeFolder = ALLOWED_ARTICLE_MEDIA_DIRS[folder] || 'business';
  const cfg = MOTIF_CONFIG[safeFolder] || MOTIF_CONFIG.business;
  const p = EDITORIAL_PALETTES[variantIndex % EDITORIAL_PALETTES.length];
  const shift = (variantIndex % 3) * 6 - 6;
  const { motif, kicker } = selectSpecificSubjectScene(safeFolder, topicTitle, keywords);
  const { line1, line2, cleanSource } = buildArticleSubjectLines(topicTitle, sourceName);

  const genericPills = keywords
    .filter((k) => k && !/^(rbi|sebi|fed|fomc|ecb|boe|boc|sec|nse|bse)$/i.test(k))
    .slice(0, 3)
    .map((k) => String(k).replace(/\bstock\s+market\b/gi, 'Exchange').toUpperCase());
  const topicTagText = genericPills.length > 0 ? genericPills.join(' · ') : cfg.label;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450" fill="none" data-marketlens-style="editorial-v2">
  <rect width="800" height="450" fill="${p.canvas}"/>
  <rect width="800" height="74" fill="${p.header}"/>
  <rect x="40" y="22" width="8" height="30" rx="3" fill="${p.secondary}"/>
  <text x="60" y="42" font-family="Inter, Arial, sans-serif" font-size="14" font-weight="700" fill="#FFFFFF" letter-spacing="1.2">${escapeXml(kicker.slice(0, 52))}</text>
  <text x="760" y="42" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="12" font-weight="600" fill="#93C5FD">ORIGINAL EDITORIAL ILLUSTRATION</text>
  <rect x="40" y="96" width="720" height="314" rx="14" fill="${p.card}" stroke="${p.border}" stroke-width="2"/>
  ${renderSceneArtwork(motif, p, shift)}
  <line x1="286" y1="130" x2="286" y2="376" stroke="${p.border}" stroke-width="1.5"/>
  <rect x="314" y="132" width="16" height="4" rx="2" fill="${p.secondary}"/>
  <text x="338" y="138" font-family="Inter, Arial, sans-serif" font-size="12" font-weight="700" fill="${p.accent}" letter-spacing="0.8">${escapeXml(cleanSource.toUpperCase())}</text>
  <text x="314" y="196" font-family="Inter, Arial, sans-serif" font-size="23" font-weight="700" fill="${p.ink}">${escapeXml(line1)}</text>
  ${line2 ? `<text x="314" y="228" font-family="Inter, Arial, sans-serif" font-size="23" font-weight="700" fill="${p.ink}">${escapeXml(line2)}</text>` : ''}
  <rect x="314" y="260" width="412" height="58" rx="8" fill="${p.tint}" stroke="${p.border}" stroke-width="1.2"/>
  <text x="332" y="285" font-family="Inter, Arial, sans-serif" font-size="12" font-weight="700" fill="${p.muted}">VERIFIED SUBJECT FOCUS</text>
  <text x="332" y="305" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="600" fill="${p.accent}">${escapeXml(topicTagText.slice(0, 48))}</text>
  <rect x="314" y="338" width="170" height="28" rx="14" fill="${p.header}"/>
  <text x="399" y="356" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="700" fill="#FFFFFF">MARKETLENS BRIEF</text>
  <text x="726" y="356" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="500" fill="${p.muted}">Source-Verified Editorial Graphic</text>
</svg>
`;

  const hash = crypto
    .createHash('sha1')
    .update(`v2|${safeFolder}|${keywords.join(',')}|${variantIndex}|${topicTitle}|${sourceName}`)
    .digest('hex')
    .slice(0, 8);
  const fileName = `${safeFolder}-editorial-v2-${String(variantIndex).padStart(2, '0')}-${hash}.svg`;
  const targetDir = path.join(outputRootDir, safeFolder);
  await fs.mkdir(targetDir, { recursive: true });
  const diskPath = path.join(targetDir, fileName);
  await fs.writeFile(diskPath, svg, 'utf8');

  const webPath = `/images/articles/${safeFolder}/${fileName}`;
  const cleanKeywords = keywords
    .map((k) => k.toLowerCase())
    .filter((k) => k && !/^(rbi|sebi|fed|fomc|ecb|boe|boc|sec|nse|bse)$/.test(k));
  return {
    id: `img-gen-${safeFolder}-${hash}`,
    filename: webPath,
    fallbackFilename: `/images/category-${safeFolder === 'regulation' ? 'indian-markets' : safeFolder === 'earnings' ? 'results' : safeFolder === 'infrastructure' ? 'tech' : safeFolder === 'mergers' ? 'business' : safeFolder}.svg`,
    category: safeFolder,
    imageType: 'illustration',
    svgStyle: 'editorial-v2',
    region: 'Neutral',
    width: 800,
    height: 450,
    keywords: [...new Set([safeFolder, ...cleanKeywords])],
    description: `Original MarketLens editorial illustration depicting ${kicker.toLowerCase()}`,
    source: 'MarketLens Generator',
    generationMethod: 'local_svg_generator',
    license: 'Original MarketLens Asset',
    licenseUrl: '',
    attribution: 'MarketLens Editorial Illustration (Original SVG)',
    sourceUrl: '',
    verificationStatus: 'verified',
    createdAt: now.toISOString(),
    lastUsedAt: null,
    usageCount: 0,
    usedInArticles: [],
  };
}
