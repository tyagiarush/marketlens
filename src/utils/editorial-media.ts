import mediaRegistry from '../data/editorial-media.json';
import { getCategoryBySlug } from './categories';

export interface EditorialMediaAsset {
  path: string;
  fallbackPath: string;
  alt: string;
  credit: string;
  license: string;
  sourceUrl?: string;
}

const REGISTRY = mediaRegistry as Record<string, EditorialMediaAsset>;

export interface ResolvedMedia {
  image: string;
  imageFallback: string;
  imageAlt: string;
  imageCredit: string;
  imageLicense: string;
}

/**
 * Selects the most topic-relevant verified editorial image and category-specific SVG fallback
 * without scraping publisher feeds or guessing arbitrary stock images.
 */
export function resolveArticleMedia(input: {
  title: string;
  summary?: string;
  category: string;
  sourceId?: string;
  tags?: string[];
}): ResolvedMedia {
  const catMeta = getCategoryBySlug(input.category);
  const categorySvg = catMeta?.image || '/images/category-business.svg';
  const text = `${input.title || ''} ${input.summary || ''} ${(input.tags || []).join(' ')}`.toLowerCase();
  const sourceId = (input.sourceId || '').toLowerCase();

  const pick = (key: keyof typeof REGISTRY): ResolvedMedia => {
    const asset = REGISTRY[key];
    if (!asset) {
      return {
        image: categorySvg,
        imageFallback: categorySvg,
        imageAlt: catMeta?.imageAlt || 'MarketLens editorial financial illustration',
        imageCredit: 'MarketLens Editorial Illustration (Original SVG)',
        imageLicense: 'Original MarketLens Asset',
      };
    }
    return {
      image: asset.path,
      imageFallback: asset.fallbackPath || categorySvg,
      imageAlt: asset.alt,
      imageCredit: asset.credit,
      imageLicense: asset.license,
    };
  };

  // 1. Official institutional source cues first
  if (sourceId === 'rbi-press' || /\b(rbi|reserve bank of india)\b/.test(text)) {
    return /\b(rupee|inr|forex|fx|currency note|exchange rate)\b/.test(text)
      ? pick('indian-rupee')
      : pick('rbi-mumbai');
  }
  if (
    sourceId === 'fed-press' ||
    /\b(federal reserve|us fed|fed chair|fed rate|fomc|powell)\b/.test(text)
  ) {
    return pick('fed-eccles');
  }
  if (
    sourceId === 'ecb-press' ||
    /\b(ecb|european central bank|eurozone|lagarde|frankfurt)\b/.test(text)
  ) {
    return pick('ecb-frankfurt');
  }
  if (
    sourceId === 'boe-press' ||
    /\b(bank of england|uk monetary policy|threadneedle|bailey|uk financial)\b/.test(text)
  ) {
    return pick('boe-london');
  }
  if (sourceId === 'boc-press' || /\b(bank of canada|ottawa|macklem)\b/.test(text)) {
    return pick('bank-of-canada');
  }
  if (
    sourceId === 'sec-press' ||
    /\b(u\.?s\.?\s+sec|securities and exchange commission)\b/.test(text)
  ) {
    return /\b(charge|charges|charged|fraud|lawsuit|litigation|enforcement|penalty|sanction|court|settle)\b/.test(
      text
    )
      ? pick('legal-gavel')
      : pick('us-sec-dc');
  }
  if (sourceId === 'sebi-updates' || /\bsebi\b/.test(text)) {
    return /\b(scam|fraud|warning|enforcement|adjudication|penalty|court)\b/.test(text)
      ? pick('legal-gavel')
      : pick('sebi-bhavan');
  }
  if (/\b(treasury|internal revenue|irs|federal register|congress|senate|capitol)\b/.test(text)) {
    return /\b(tax|credit|act|bill|congress|statute|rule)\b/.test(text)
      ? pick('us-capitol')
      : pick('us-treasury');
  }
  if (/\b(nse|national stock exchange|nifty)\b/.test(text)) {
    return pick('nse-mumbai');
  }
  if (/\b(rupee|inr)\b/.test(text)) {
    return pick('indian-rupee');
  }

  // 2. Specific sector / topic visuals for card diversity
  if (
    /\b(solar|wind|power plant|renewable|energy|oil|crude|natural gas|opec|refinery|coal|electricity|grid|ev|battery)\b/.test(
      text
    )
  ) {
    return pick('energy-solar');
  }
  if (
    /\b(chip|semiconductor|nvidia|broadcom|silicon|wafer|foundry|microchip|hardware)\b/.test(text)
  ) {
    return pick('tech-semiconductor');
  }
  if (
    /\b(ai|artificial intelligence|data center|cloud|software|saas|tech|digital platform|cyber|infosys|tcs|wipro)\b/.test(
      text
    ) ||
    input.category === 'technology-stocks'
  ) {
    return pick('tech-datacenter');
  }
  if (
    /\b(factory|manufacturing|industrial|airline|aviation|aircraft|flight|spicejet|indigo|steel|cement|auto|automobile|infrastructure|railways|defence|homebuilder|construction|pharma)\b/.test(
      text
    )
  ) {
    return pick('manufacturing-plant');
  }
  if (
    /\b(export|import|trade|tariff|dollar|rupee|forex|currency|gold|silver|bullion|shipping|cargo|commodity|emerging-market)\b/.test(
      text
    )
  ) {
    return pick('trade-shipping');
  }
  if (
    input.category === 'cryptocurrency' ||
    /\b(bitcoin|crypto|cryptocurrency|blockchain|ethereum|vda|web3|stablecoin)\b/.test(text)
  ) {
    return pick('digital-assets');
  }
  if (
    input.category === 'ipo-news' ||
    /\b(ipo|drhp|listing|mainboard|sme issue|allotment)\b/.test(text)
  ) {
    return pick('bse-mumbai');
  }
  if (
    input.category === 'company-results' ||
    /\b(q1|q2|q3|q4|quarterly results|net profit|net loss|earnings|revenue|ebitda|fundraise|fundraising)\b/.test(
      text
    )
  ) {
    return pick('company-results');
  }
  if (
    input.category === 'mutual-funds-and-etfs' ||
    /\b(mutual fund|etf|sip|dividend|amfi|retirement|personal finance|bonus issue|stock split)\b/.test(
      text
    )
  ) {
    return pick('personal-finance');
  }
  if (
    input.category === 'banking-and-finance' ||
    /\b(bank|banks|banking|nbfc|credit|loan|lender|deposit|mortgage|treasury|axis|hdfc|icici|sbi|kotak)\b/.test(
      text
    )
  ) {
    return pick('banking-institution');
  }
  if (
    input.category === 'economy' ||
    /\b(gdp|inflation|cpi|wpi|gst|fiscal|budget|finance ministry|macroeconomy|unemployment|economic)\b/.test(
      text
    )
  ) {
    return pick('north-block-delhi');
  }
  if (
    input.category === 'global-stock-market' ||
    /\b(wall street|us market|nasdaq|nyse|s&p|europe|uk|china|japan|berkshire|buffett)\b/.test(text)
  ) {
    return pick('wall-street-nyse');
  }
  if (input.category === 'indian-stock-market') {
    return pick('bse-mumbai');
  }
  if (input.category === 'business-news') {
    return pick('business-bkc');
  }

  return {
    image: categorySvg,
    imageFallback: categorySvg,
    imageAlt: catMeta?.imageAlt || 'MarketLens editorial financial illustration',
    imageCredit: 'MarketLens Editorial Illustration (Original SVG)',
    imageLicense: 'Original MarketLens Asset',
  };
}
