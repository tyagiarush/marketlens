const GLOBAL_SOURCE_IDS = new Set([
  'fed-press',
  'fed-speeches',
  'sec-press',
  'sec-speeches',
  'ecb-press',
  'boe-news',
  'federal-register-econ',
  'federal-register-treasury',
  'uk-fca-news',
  'au-rba-media',
  'ca-boc-press',
  'nasdaq-markets',
]);

const INDIA_SOURCE_IDS = new Set([
  'rbi-press',
  'rbi-notifications',
  'rbi-speeches',
  'sebi-updates',
  'nse-announcements',
  'pib-finance',
  'et-markets',
  'livemint-markets',
  'bs-markets',
]);

const CATEGORY_RULES = [
  {
    slug: 'ipo-news',
    patterns: [
      /\bipo\b/i,
      /\bdrhp\b/i,
      /\brhp\b/i,
      /\binitial\s+public\s+offerings?\b/i,
      /\bsme\s+ipo\b/i,
      /\boffer\s+for\s+sale\b/i,
      /\bpublic\s+issue\b/i,
      /\bred\s+herring\s+prospectus\b/i,
    ],
  },
  {
    slug: 'company-results',
    patterns: [
      /\bq[1-4]\b/i,
      /\bquarterly\s+results?\b/i,
      /\bnet\s+profit\b/i,
      /\bpat\b/i,
      /\bebitda\b/i,
      /\bearnings\b/i,
      /\bannual\s+report\b/i,
      /\bdividend\b/i,
      /\bfinancial\s+statements?\b/i,
      /\brevenue\s+(?:rises|falls|grows|declines)\b/i,
    ],
  },
  {
    slug: 'cryptocurrency',
    patterns: [
      /\bbitcoin\b/i,
      /\bethereum\b/i,
      /\bcrypto(?:currency)?\b/i,
      /\bvda\b/i,
      /\bblockchain\b/i,
      /\bstablecoin\b/i,
      /\bdigital\s+assets?\b/i,
      /\bonchain\b/i,
    ],
  },
  {
    slug: 'mutual-funds-and-etfs',
    patterns: [
      /\bmutual\s+funds?\b/i,
      /\bsip\b/i,
      /\bamfi\b/i,
      /\betfs?\b/i,
      /\bindex\s+funds?\b/i,
      /\binvestment\s+compan(?:y|ies)\b/i,
      /\basset\s+management\b/i,
      /\bincome\s+fund\b/i,
    ],
  },
  {
    slug: 'banking-and-finance',
    patterns: [
      /\brbi\b/i,
      /\breserve\s+bank(?:\s+of\s+india)?\b/i,
      /\brepo\s+rate\b/i,
      /\bnbfc(s)?\b/i,
      /\bhdfc\s+bank\b/i,
      /\bicici\s+bank\b/i,
      /\bsbi\b/i,
      /\baxis\s+bank\b/i,
      /\bkotak\b/i,
      /\bcredit\s+growth\b/i,
      /\bnpa(s)?\b/i,
      /\bbanking\b/i,
      /\bco-?operative\s+bank\b/i,
      /\bmonetary\s+penalty\b/i,
      /\bsupervis(?:ory|ion)\b/i,
      /\bbroker-?dealers?\b/i,
    ],
  },
  {
    slug: 'economy',
    patterns: [
      /\bgdp\b/i,
      /\binflation\b/i,
      /\bcpi\b/i,
      /\bwpi\b/i,
      /\bgst\b/i,
      /\bfiscal\s+deficit\b/i,
      /\btrade\s+deficit\b/i,
      /\brupee\b/i,
      /\bforex\b/i,
      /\bforeign\s+exchange\b/i,
      /\bunion\s+budget\b/i,
      /\bmonetary\s+policy\b/i,
      /\beconom(?:y|ic)\b/i,
      /\bministry\s+of\s+finance\b/i,
      /\btreasury\b/i,
    ],
  },
  {
    slug: 'technology-stocks',
    patterns: [
      /\btcs\b/i,
      /\binfosys\b/i,
      /\bwipro\b/i,
      /\bhcltech\b/i,
      /\btech\s+mahindra\b/i,
      /\bsemiconductors?\b/i,
      /\bsaas\b/i,
      /\bartificial\s+intelligence\b/i,
      /\bit\s+sector\b/i,
      /\bit\s+services\b/i,
      /\bcloud\s+infrastructure\b/i,
      /\btokenisation\b/i,
    ],
  },
  {
    slug: 'global-stock-market',
    patterns: [
      /\bfederal\s+reserve\b/i,
      /\bfomc\b/i,
      /\bus\s+treasury\b/i,
      /\bsecurities\s+and\s+exchange\s+commission\b/i,
      /\beuropean\s+central\s+bank\b/i,
      /\becb\b/i,
      /\bbank\s+of\s+england\b/i,
      /\bbank\s+of\s+japan\b/i,
      /\bbank\s+of\s+canada\b/i,
      /\breserve\s+bank\s+of\s+australia\b/i,
      /\bfinancial\s+conduct\s+authority\b/i,
      /\bfca\b/i,
      /\bwall\s+street\b/i,
      /\bglobal\s+markets?\b/i,
      /\bus\s+economy\b/i,
      /\beuro\s+area\b/i,
      /\bnasdaq\b/i,
      /\bnyse\b/i,
    ],
  },
  {
    slug: 'business-news',
    patterns: [
      /\bacquisition\b/i,
      /\bmerger\b/i,
      /\bcapex\b/i,
      /\bjoint\s+venture\b/i,
      /\breliance\b/i,
      /\btata\b/i,
      /\badani\b/i,
      /\bmahindra\b/i,
      /\bmanufacturing\b/i,
      /\bcorporate\s+governance\b/i,
      /\border\s+win\b/i,
      /\bboard\s+approves\b/i,
      /\bcharges?\s+\d+|\bcharges?\s+co-?founders\b/i,
      /\bexchange(?:\s*,\s*inc|\s+llc|\s+rules?)?\b/i,
      /\blisting\s+rules?\b/i,
      /\btraders?\b|\bentities\b|\bcorporat(?:e|ions)\b/i,
    ],
  },
  {
    slug: 'indian-stock-market',
    patterns: [
      /\bnse\b/i,
      /\bbse\b/i,
      /\bsebi\b/i,
      /\bdalal\s+street\b/i,
      /\bfii(s)?\b/i,
      /\bdii(s)?\b/i,
      /\bmumbai\b/i,
      /\bindia(?:n)?\b/i,
    ],
  },
];

const TAG_RULES = [
  { label: 'IPO', pattern: /\bipo\b|\bdrhp\b|\brhp\b|\binitial\s+public\s+offerings?\b/i },
  { label: 'RBI', pattern: /\brbi\b|\breserve\s+bank\b/i },
  { label: 'SEBI', pattern: /\bsebi\b/i },
  { label: 'NSE', pattern: /\bnse\b/i },
  { label: 'BSE', pattern: /\bbse\b/i },
  { label: 'Corporate Results', pattern: /\bq[1-4]\b|\bquarterly\s+results?\b|\bearnings\b|\bnet\s+profit\b/i },
  { label: 'Annual Report', pattern: /\bannual\s+report\b/i },
  { label: 'M&A', pattern: /\bmerger\b|\bacquisition\b|\bjoint\s+venture\b/i },
  { label: 'Corporate Governance', pattern: /\bcorporate\s+governance\b|\bboard\b|\blisting\s+rules?\b/i },
  { label: 'Banking', pattern: /\bbanking\b|\bnbfc(s)?\b|\brepo\s+rate\b|\bbroker-?dealers?\b/i },
  { label: 'Economy', pattern: /\beconomy\b|\bmacro\b|\bfiscal\b|\bmonetary\s+policy\b/i },
  { label: 'GDP', pattern: /\bgdp\b/i },
  { label: 'Inflation', pattern: /\binflation\b|\bcpi\b|\bwpi\b/i },
  { label: 'GST', pattern: /\bgst\b/i },
  { label: 'Mutual Funds', pattern: /\bmutual\s+funds?\b/i },
  { label: 'SIP', pattern: /\bsip\b/i },
  { label: 'ETF', pattern: /\betfs?\b/i },
  { label: 'Technology', pattern: /\bsemiconductors?\b|\bit\s+sector\b|\bsaas\b|\bartificial\s+intelligence\b|\btokenisation\b/i },
  { label: 'Federal Reserve', pattern: /\bfederal\s+reserve\b|\bfomc\b/i },
  { label: 'SEC', pattern: /\bsec\b|\bsecurities\s+and\s+exchange\s+commission\b/i },
  { label: 'ECB', pattern: /\becb\b|\beuropean\s+central\s+bank\b/i },
  { label: 'Bank of England', pattern: /\bbank\s+of\s+england\b|\bfca\b/i },
  { label: 'Cryptocurrency', pattern: /\bcrypto(?:currency)?\b|\bbitcoin\b|\bvda\b|\bonchain\b/i },
];

function scoreCategoryMatches(text = '', options = {}) {
  const srcId = options.sourceId || '';
  const isIndiaSource =
    INDIA_SOURCE_IDS.has(srcId) || (!GLOBAL_SOURCE_IDS.has(srcId) && options.region === 'India');
  const isGlobalSource =
    !isIndiaSource && (GLOBAL_SOURCE_IDS.has(srcId) || options.region === 'Global');

  const isRepoAuction = /\b(repo|vrr|vrrr|treasury\s+bill|t-?bill|g-?sec|government\s+securit)\b/i.test(text);
  const scores = new Map();

  for (const rule of CATEGORY_RULES) {
    let score = 0;
    for (const pattern of rule.patterns) {
      if (pattern.test(text)) score += 1;
    }
    // Special guard: IPO allotment without repo/VRR confusion
    if (
      rule.slug === 'ipo-news' &&
      !isRepoAuction &&
      /\ballotment\b/i.test(text) &&
      /\b(ipo|shares?|public\s+issue|equit(?:y|ies)|subscription)\b/i.test(text)
    ) {
      score += 1;
    }
    // Guard: never assign Indian Markets to non-India stories unless India/SEBI/RBI/NSE/BSE is explicitly named
    if (
      rule.slug === 'indian-stock-market' &&
      isGlobalSource &&
      !/\b(india|sebi|rbi|nse|bse|rupee|mumbai|gift\s*city)\b/i.test(text)
    ) {
      score = 0;
    }
    // Guard: domestic Indian sources only qualify for Global Markets when explicit international bodies appear and never override SEBI/RBI primary Indian focus
    if (rule.slug === 'global-stock-market' && isIndiaSource) {
      if (['sebi-updates', 'rbi-press', 'rbi-notifications'].includes(options.sourceId || '')) {
        score = 0;
      } else if (score === 0 && options.defaultCategory !== 'global-stock-market') {
        score = 0;
      }
    }
    // Boost official global regulators into Global Markets cleanly
    if (rule.slug === 'global-stock-market' && isGlobalSource && score === 0) {
      score = 1;
    }
    if (score > 0) {
      scores.set(rule.slug, score);
    }
  }

  return scores;
}

export function categorizeStory(title = '', summary = '', fallbackCategory = 'indian-stock-market', options = {}) {
  const text = `${title} ${summary}`;
  const scores = scoreCategoryMatches(text, { ...options, defaultCategory: fallbackCategory });

  let bestSlug = fallbackCategory;
  let bestScore = 0;

  for (const rule of CATEGORY_RULES) {
    const score = scores.get(rule.slug) || 0;
    if (score > bestScore || (score > 0 && score === bestScore && rule.slug === fallbackCategory)) {
      bestScore = score;
      bestSlug = rule.slug;
    }
  }

  return bestSlug;
}

/**
 * Classifies an article into one primary category plus relevant, genuinely matching
 * secondary categories (never unrelated padding). Used to build canonical `categories`.
 */
export function classifyStoryCategories({
  title = '',
  summary = '',
  bodyText = '',
  sourceName = '',
  sourceId = '',
  region = '',
  defaultCategory = 'indian-stock-market',
} = {}) {
  const combinedHeadline = `${title} ${summary}`;
  const bodySample = String(bodyText || '').slice(0, 1200);
  const fullText = `${combinedHeadline} ${bodySample} ${sourceName}`;

  const primaryCategory = categorizeStory(title, summary, defaultCategory, {
    region,
    sourceId,
    defaultCategory,
  });

  const secondary = new Set([primaryCategory]);
  const fullScores = scoreCategoryMatches(fullText, { region, sourceId, defaultCategory });

  const isIndia = INDIA_SOURCE_IDS.has(sourceId) || (!GLOBAL_SOURCE_IDS.has(sourceId) && region === 'India');
  const isGlobal = !isIndia && (GLOBAL_SOURCE_IDS.has(sourceId) || region === 'Global');

  // Genuine regional market relevance
  if (isGlobal) {
    secondary.add('global-stock-market');
  }
  if (isIndia && ['sebi-updates', 'rbi-press', 'rbi-notifications', 'rbi-speeches', 'nse-announcements'].includes(sourceId)) {
    secondary.add('indian-stock-market');
  }

  // Add strongly matching secondary domains (require >=2 signals or unambiguous primary domain signals)
  for (const [slug, score] of fullScores.entries()) {
    if (slug === primaryCategory) continue;
    if (score >= 2) {
      secondary.add(slug);
    } else if (slug === 'economy' && /\b(monetary\s+policy|inflation|gdp|foreign\s+exchange|central\s+bank|interview)\b/i.test(combinedHeadline)) {
      secondary.add('economy');
    } else if (slug === 'business-news' && /\b(charges|enforcement|exchange|broker-?dealer|listing\s+rules|governance|acquisition|merger|company|corporate|whatsapp|csr)\b/i.test(combinedHeadline)) {
      secondary.add('business-news');
    } else if (slug === 'ipo-news' && /\b(ipo|drhp|rhp|initial\s+public\s+offerings?|public\s+issue)\b/i.test(combinedHeadline)) {
      secondary.add('ipo-news');
    } else if (slug === 'banking-and-finance' && ['rbi-press', 'rbi-notifications', 'boe-news', 'fed-press'].includes(sourceId)) {
      secondary.add('banking-and-finance');
    } else if (slug === 'company-results' && /\b(earnings|quarterly\s+results|annual\s+report|financial\s+statements?)\b/i.test(combinedHeadline)) {
      secondary.add('company-results');
    }
  }

  // SEC enforcement / company filings / corporate governance announcements genuinely belong in Business
  if (
    /\b(sec\s+charges|co-?founders|cfo|fraud|scam|corporate|self-regulatory organizations|exchange|broker-?dealer|issuer)\b/i.test(
      `${title} ${summary}`
    )
  ) {
    secondary.add('business-news');
  }

  const ordered = [primaryCategory, ...[...secondary].filter((s) => s !== primaryCategory)].slice(0, 4);

  return {
    primaryCategory,
    secondaryCategories: ordered.slice(1),
    categories: ordered,
  };
}

export function extractTags(title = '', summary = '') {
  const text = `${title} ${summary}`;
  const matched = [];
  for (const tag of TAG_RULES) {
    if (tag.pattern.test(text)) {
      matched.push(tag.label);
    }
  }
  return matched.slice(0, 6);
}
