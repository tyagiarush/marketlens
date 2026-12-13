export interface CategoryDef {
  slug: string;
  name: string;
  shortName: string;
  seoTitle?: string;
  description: string;
  image: string;
  imageAlt: string;
  filterCategory?: string;
  filterCategories?: string[];
  filterTag?: string;
  isAlias?: boolean;
}

export const CATEGORIES: CategoryDef[] = [
  {
    slug: 'indian-stock-market',
    name: 'Indian Markets',
    shortName: 'Indian Markets',
    seoTitle: 'Indian Stock Market News — NSE, BSE, SEBI & Nifty 50 Context',
    description:
      'Latest Indian stock market news, NSE and BSE market updates, Nifty 50 and Sensex context, SEBI circulars, RBI policy, and institutional disclosures.',
    image: '/images/category-indian-markets.svg',
    imageAlt: 'Editorial illustration representing Indian financial markets',
  },
  {
    slug: 'global-stock-market',
    name: 'Global Markets',
    shortName: 'Global Markets',
    seoTitle: 'Global Stock Market News — Federal Reserve, US SEC, ECB & BoE Updates',
    description:
      'Global stock market news, Federal Reserve, US SEC, European Central Bank, and Bank of England policy announcements affecting international markets.',
    image: '/images/category-global-markets.svg',
    imageAlt: 'Editorial global trade and business network illustration',
  },
  {
    slug: 'ipo-news',
    name: 'IPO News',
    shortName: 'IPO',
    seoTitle: 'IPO News India — Mainboard & SME IPO Updates, DRHP Filings & SEBI Approvals',
    description:
      'Indian IPO updates covering mainboard and SME public issues, SEBI DRHP filings, allotment basics, and corporate listing announcements.',
    image: '/images/category-ipo.svg',
    imageAlt: 'Minimalist architectural illustration representing initial public offerings',
  },
  {
    slug: 'company-results',
    name: 'Corporate Results',
    shortName: 'Corporate Results',
    seoTitle: 'Company Financial News & Corporate Results India — Quarterly Filings',
    description:
      'Quarterly financial results commentary, revenue and margin analysis, annual reports, and official corporate disclosures from listed companies.',
    image: '/images/category-results.svg',
    imageAlt: 'Editorial corporate results ledger and filing compliance illustration',
  },
  {
    slug: 'banking-and-finance',
    name: 'Banking & Finance',
    shortName: 'Banking',
    seoTitle: 'Banking & Finance News India — RBI Policy, Banks & NBFC Regulations',
    description:
      'Coverage of Indian banks, NBFCs, Reserve Bank of India (RBI) monetary policy, regulatory directions, credit trends, and financial sector updates.',
    image: '/images/category-banking.svg',
    imageAlt: 'Minimalist pillar and ledger motif representing banking and finance',
  },
  {
    slug: 'business-news',
    name: 'Business',
    shortName: 'Business',
    seoTitle: 'Indian Business & Corporate News — Exchange Filings, M&A & Governance',
    description:
      'Company financial news, corporate strategy, mergers and acquisitions, exchange governance, enforcement actions, and listed company operations.',
    image: '/images/category-business.svg',
    imageAlt: 'Minimalist geometric skyline illustration representing corporate business news',
  },
  {
    slug: 'economy',
    name: 'Economy',
    shortName: 'Economy',
    seoTitle: 'Indian & Global Economy News — GDP, CPI Inflation, RBI Policy & Fiscal Updates',
    description:
      'India GDP growth, CPI inflation, GST collections, trade balance, government releases, and global macroeconomic policy updates explained clearly.',
    image: '/images/category-economy.svg',
    imageAlt: 'Editorial macroeconomic policy scales and fiscal balance illustration',
  },
  {
    slug: 'technology-stocks',
    name: 'Technology & IT Sector',
    shortName: 'Technology',
    seoTitle: 'Technology & Indian IT Sector News — Enterprise Tech, AI & Digital Policy',
    description:
      'Indian IT services exporters, enterprise technology, SaaS, semiconductors, cybersecurity, and digital financial infrastructure news.',
    image: '/images/category-tech.svg',
    imageAlt: 'Minimalist circuit and chip motif representing technology sector news',
  },
  {
    slug: 'mutual-funds-and-etfs',
    name: 'Personal Finance, Mutual Funds & ETFs',
    shortName: 'Personal Finance',
    seoTitle: 'Mutual Funds, ETFs & Personal Finance Guides India',
    description:
      'SIP trends, index funds, ETFs, AMFI disclosures, expense ratios, and investor education for long-term retail investing in India.',
    image: '/images/category-funds.svg',
    imageAlt: 'Minimalist layered portfolio graphic representing mutual funds and personal finance',
  },
  {
    slug: 'cryptocurrency',
    name: 'Digital Assets & Regulation',
    shortName: 'Digital Assets',
    seoTitle: 'Digital Assets & VDA Regulatory News India',
    description:
      'Virtual digital asset regulation, taxation rules in India, and institutional blockchain policy developments reported factually.',
    image: '/images/category-crypto.svg',
    imageAlt: 'Minimalist cryptographic node illustration representing digital asset news',
  },
];

export const TOPIC_CATEGORY_ALIASES: CategoryDef[] = [
  {
    slug: 'indian-markets',
    name: 'Indian Markets',
    shortName: 'Indian Markets',
    description: 'RBI monetary updates, SEBI circulars, NSE/BSE oversight, and Indian market developments.',
    image: '/images/category-indian-markets.svg',
    imageAlt: 'Editorial illustration representing Indian financial markets',
    filterCategory: 'indian-stock-market',
    isAlias: true,
  },
  {
    slug: 'global-markets',
    name: 'Global Markets',
    shortName: 'Global Markets',
    description: 'International central banks, US SEC, Federal Reserve, ECB, Bank of England, and global market developments.',
    image: '/images/category-global-markets.svg',
    imageAlt: 'Editorial global trade and business network illustration',
    filterCategory: 'global-stock-market',
    isAlias: true,
  },
  {
    slug: 'business',
    name: 'Business',
    shortName: 'Business',
    description: 'Corporate strategy, mergers and acquisitions, enforcement, and industrial expansion updates.',
    image: '/images/category-business.svg',
    imageAlt: 'Minimalist geometric skyline illustration representing corporate business news',
    filterCategory: 'business-news',
    isAlias: true,
  },
  {
    slug: 'banking',
    name: 'Banking',
    shortName: 'Banking',
    description: 'Indian banks, NBFCs, credit growth, and Reserve Bank of India policy coverage.',
    image: '/images/category-banking.svg',
    imageAlt: 'Minimalist pillar and ledger motif representing banking and finance',
    filterCategory: 'banking-and-finance',
    isAlias: true,
  },
  {
    slug: 'companies',
    name: 'Companies',
    shortName: 'Companies',
    seoTitle: 'Company Financial News & Corporate Developments India',
    description: 'Company financial news, corporate governance, M&A, enforcement actions, and quarterly business performance.',
    image: '/images/category-business.svg',
    imageAlt: 'Minimalist geometric skyline illustration representing corporate news',
    filterCategories: ['business-news', 'company-results'],
    isAlias: true,
  },
  {
    slug: 'corporate-results',
    name: 'Corporate Results',
    shortName: 'Corporate Results',
    description: 'Quarterly financial results, annual reports, and earnings commentary.',
    image: '/images/category-results.svg',
    imageAlt: 'Editorial corporate results ledger and filing compliance illustration',
    filterCategory: 'company-results',
    isAlias: true,
  },
  {
    slug: 'ipo',
    name: 'IPO',
    shortName: 'IPO',
    description: 'DRHP filings, SEBI IPO approvals, and primary-market business developments.',
    image: '/images/category-ipo.svg',
    imageAlt: 'Minimalist architectural illustration representing initial public offerings',
    filterCategory: 'ipo-news',
    isAlias: true,
  },
  {
    slug: 'rbi',
    name: 'RBI Updates',
    shortName: 'RBI',
    seoTitle: 'RBI News & Monetary Policy Updates — Circulars, Repo Rate & Banking Rules',
    description: 'Official Reserve Bank of India monetary policy statements, circulars, and banking regulations.',
    image: '/images/topic-rbi.svg',
    imageAlt: 'Original illustration representing Reserve Bank of India monetary policy announcements',
    filterTag: 'RBI',
    isAlias: true,
  },
  {
    slug: 'sebi',
    name: 'SEBI Updates',
    shortName: 'SEBI',
    seoTitle: 'SEBI Updates — Circulars, IPO Approvals & Market Regulation Orders',
    description: 'Official Securities and Exchange Board of India circulars, governance norms, and IPO regulations.',
    image: '/images/topic-sebi.svg',
    imageAlt: 'Original illustration representing SEBI regulatory updates',
    filterTag: 'SEBI',
    isAlias: true,
  },
  {
    slug: 'personal-finance',
    name: 'Personal Finance',
    shortName: 'Personal Finance',
    description: 'Mutual funds, SIPs, ETFs, and long-term household financial education.',
    image: '/images/category-funds.svg',
    imageAlt: 'Minimalist layered portfolio graphic representing personal finance',
    filterCategory: 'mutual-funds-and-etfs',
    isAlias: true,
  },
  {
    slug: 'global-business',
    name: 'Global Business',
    shortName: 'Global Business',
    description: 'International corporate developments, central bank updates, and global macroeconomic news.',
    image: '/images/category-global-markets.svg',
    imageAlt: 'Editorial global trade and business network illustration',
    filterCategory: 'global-stock-market',
    isAlias: true,
  },
];

export const ALL_CATEGORY_ROUTES: CategoryDef[] = [...CATEGORIES, ...TOPIC_CATEGORY_ALIASES];

export const CATEGORY_MAP = new Map(ALL_CATEGORY_ROUTES.map((c) => [c.slug, c]));

export function getCategoryBySlug(slug: string): CategoryDef | undefined {
  return CATEGORY_MAP.get(slug);
}
