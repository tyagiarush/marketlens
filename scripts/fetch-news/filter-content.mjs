/**
 * Conservative, context-aware content & privacy filter for MarketLens.
 *
 * Blocks prohibited stock-price, index-value, chart, gainer/loser, screener,
 * price-target stories, unredacted taxpayer PAN identifiers, and private
 * residential address blocks while preserving legitimate corporate, IPO,
 * earnings, regulatory, banking, and macroeconomic journalism.
 */

export const PAN_IDENTIFIER_REGEX = /(?<![a-z0-9])[a-z]{5}\d{4}[a-z](?![a-z0-9])/i;
export const PAN_IDENTIFIER_GLOBAL_REGEX = /(?<![a-z0-9])[a-z]{5}\d{4}[a-z](?![a-z0-9])/gi;

const PERSONAL_WEBMAIL_REGEX =
  /\b[A-Z0-9._%+-]+@(?:gmail\.com|yahoo\.(?:com|co\.in|in)|hotmail\.com|outlook\.com|live\.com|rediffmail\.com|icloud\.com|proton\.me|protonmail\.com)\b/gi;

const CORPORATE_OFFICE_EXEMPT_REGEX =
  /\b(?:registered\s+office|corporate\s+office|head\s+office|branch\s+office|regional\s+office|principal\s+place\s+of\s+business)\b/i;

const RESIDENTIAL_ADDRESS_PATTERNS = [
  // SEBI / regulatory "Copy to: <Name> <House/Apartment/Road> <PIN>" blocks
  /\bcopy\s+to\s*:[^.!?\n]{0,220}?(?:\b(?:apartment|flat|bungalow|villa|chawl|society|chs|marg|road|street|lane|nagar|colony|sector|phase|floor|pin)\b[^.!?\n]{0,120}?\b[1-9]\d{5}\b|\b[1-9]\d{5}\b)/i,
  // Explicit residential declarations
  /\b(?:residing\s+at|resident\s+of|permanent\s+address|residential\s+address|r\/o)\b[^.!?\n]{0,180}?(?:\b[1-9]\d{5}\b|\b(?:apartment|flat|bungalow|villa|road|street|lane|nagar|colony|sector|floor)\b)/i,
  // Residential unit + 6-digit Indian PIN code (exempting corporate registered/head offices)
  /\b(?:flat\s+no\.?|house\s+no\.?|door\s+no\.?|plot\s+no\.?|bungalow|apartment|co-?op(?:erative)?\s+housing\s+society)\b[^.!?\n]{0,160}\b[1-9]\d{5}\b/i,
];

export function hasPanIdentifier(value = '') {
  return PAN_IDENTIFIER_REGEX.test(String(value || ''));
}

export function redactPanIdentifiers(text = '') {
  return String(text || '')
    .replace(/\(\s*PAN\s*:[^)]*\)/gi, '')
    .replace(/\bPAN\s*(?:No\.?|Number)?\s*[:\-–—]?\s*(?<![a-z0-9])[a-z]{5}\d{4}[a-z](?![a-z0-9])/gi, 'PAN [REDACTED]')
    .replace(PAN_IDENTIFIER_GLOBAL_REGEX, '[REDACTED]');
}

export function stripPersonalWebmailAddresses(text = '') {
  return String(text || '').replace(PERSONAL_WEBMAIL_REGEX, '');
}

export function hasPrivateResidentialAddress(text = '') {
  const input = String(text || '');
  if (!input.trim()) return false;
  for (const pattern of RESIDENTIAL_ADDRESS_PATTERNS) {
    const match = pattern.exec(input);
    if (!match) continue;
    const contextStart = Math.max(0, match.index - 140);
    const precedingContext = input.slice(contextStart, match.index);
    if (CORPORATE_OFFICE_EXEMPT_REGEX.test(precedingContext) || CORPORATE_OFFICE_EXEMPT_REGEX.test(match[0])) {
      continue;
    }
    return true;
  }
  return false;
}

export function collectStringFieldEntries(value, prefix = '', out = []) {
  if (typeof value === 'string') {
    if (value) out.push({ fieldPath: prefix || 'value', value });
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectStringFieldEntries(value[i], `${prefix}[${i}]`, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      collectStringFieldEntries(child, nextPrefix, out);
    }
  }
  return out;
}

export function scanRecordForPii(record = {}) {
  const panFields = [];
  const addressFields = [];
  const entries = collectStringFieldEntries(record);

  for (const { fieldPath, value } of entries) {
    if (hasPanIdentifier(value)) {
      panFields.push(fieldPath);
    }
    if (hasPrivateResidentialAddress(value)) {
      addressFields.push(fieldPath);
    }
  }

  return { panFields, addressFields };
}

const PROHIBITED_RULES = [
  {
    id: 'gainers_losers',
    reason: 'gainers_or_losers_list',
    pattern: /\b(top|biggest|major|worst|concurrent|consecutive|daily|weekly)\s+(gainers|losers)\b|\bgainers\s*(?:and|&|\/)\s*losers\b|\bmarket\s+movers\b|\b\d+\s+stocks?\s+(?:gain|gained|fall|fell|rally|rallied|drop|dropped)\s+for\s+\d+\s+(?:days|sessions|weeks)\b/i,
  },
  {
    id: 'price_updates_and_targets',
    reason: 'stock_price_or_target',
    pattern: /\b(share\s+price(s)?|stock\s+price(s)?|target\s+price(s)?|price\s+target(s)?|price\s+forecast(s)?|price\s+prediction(s)?|price\s+alert(s)?|stock\s+screener(s)?|stock\s+recommendations?|intraday\s+(tip|tips|call|calls|levels?)|stop[-\s]?loss|(?:gold|silver)(?:\s*(?:,|and|&)\s*(?:gold|silver))?\s+(?:rate|rates|price|prices)\s+(?:today|live\s+updates?)|\brate\s+today\b)\b/i,
  },
  {
    id: 'fifty_two_week_or_records',
    reason: 'price_milestone',
    pattern: /\b(52[-\s]?week\s+(highs?|lows?)|all[-\s]?time\s+(highs?|lows?)|record\s+(closing\s+)?(highs?|lows?))\b/i,
  },
  {
    id: 'price_charts_and_technicals',
    reason: 'price_chart_or_technical',
    pattern: /\b(price\s+chart(s)?|stock\s+chart(s)?|technical\s+chart(s)?|candlestick\s+pattern(s)?|chart\s+of\s+the\s+day|rsi\s+divergence|macd\s+crossover|support\s+and\s+resistance\s+levels?|closed\s+above\s+vwap|\b(?:200|100|50)[-\s]?dma\b|white\s+marubozu|positive\s+breakout(?:\s*:|\s+these|\s+stocks?))\b/i,
  },
  {
    id: 'stocks_to_watch_today',
    reason: 'stock_tip_or_watchlist',
    pattern: /\b(?:stocks?\s+to\s+(?:buy|sell|avoid|watch)(?:\s+today|\s+in\s+\w+)?|recommends?\s+(?:[a-z0-9-]+\s+){0,3}stocks?|buzzing\s+stocks?(?:\s+today)?|stocks?\s+in\s+focus(?:\s+today)?|multibagger(?:\s+penny)?\s+stocks?|penny\s+stocks?|weekly\s+winners|deliver(?:ed)?\s+(?:double-digit\s+)?(?:up\s+to\s+\d+(?:\.\d+)?%\s+)?returns?)\b|\bup\s+to\s+\d+(?:\.\d+)?%\s+upside\b|\bsees\s+(?:up\s+to\s+\d+(?:\.\d+)?%\s+(?:upside|downside)|(?:upside|downside)\s+of\s+(?:up\s+to\s+)?\d+(?:\.\d+)?%|rising\s+up\s+to\s+\d+(?:\.\d+)?%)/i,
  },
  {
    id: 'index_level_or_point_movement',
    reason: 'index_value_or_point_movement',
    pattern: /\b(sensex|nifty(?:\s*50)?|bank\s*nifty|nasdaq|s&p\s*500|dow(?:\s*jones)?)\b[^.]{0,80}\b(points?|pts|prediction|closes?\s+at|opens?\s+at|trades?\s+at|ends?\s+at|seen\s+at|hits?\s+[\d,]+|crosses?\s+[\d,]+|reclaims?\s+[\d,]+|slips?\s+below\s+[\d,]+|rises?\s+\d|falls?\s+\d|jumps?\s+\d|drops?\s+\d|surges?\s+\d|tumbles?\s+\d|gains?\s+\d|sheds?\s+\d|%\s*(up|down|higher|lower))\b/i,
  },
  {
    id: 'index_direction_wrap',
    reason: 'index_direction_wrap',
    pattern: /\b(sensex|nifty(?:\s*50)?|bank\s*nifty|nasdaq|s&p\s*500|dow(?:\s*jones)?)\s+(up|down|higher|lower|flat|rises|falls|jumps|drops|surges|tumbles|slips|gains|climbs|advances|declines|opens|closes|ends)\b/i,
  },
  {
    id: 'share_percentage_tick',
    reason: 'share_price_movement',
    pattern: /\b(shares?|stock)\s+(?:of\s+[^.]{1,45}?\s+)?(?:are\s+)?(?:rise|rises|rose|rising|fall|falls|fell|falling|jump|jumps|jumped|jumping|drop|drops|dropped|surge|surges|surged|surging|tumble|tumbles|tumbled|rally|rallies|rallied|rallying|crash|crashes|crashed|slip|slips|slipped|soar|soars|soared|soaring|sink|sinks|slide|slides)\s+(?:(?:(?:by|up\s+to)\s+)?\d+(?:\.\d+)?%|amid\b)/i,
  },
  {
    id: 'non_financial_ttb_viticultural',
    reason: 'non_financial_regulatory_notice',
    pattern: /\b(?:viticultural\s+area|american\s+viticultural\s+areas?|alcohol\s+and\s+tobacco\s+tax\s+and\s+trade\s+bureau)\b/i,
  },
];

export function filterStoryContent(input = {}) {
  const cleanTitle = String(input?.title || '').trim();
  const cleanSummary = String(input?.summary || '').trim();

  if (cleanTitle.length < 10) {
    return {
      allowed: false,
      reason: 'title_too_short',
      matchedRule: 'min_title_length',
    };
  }

  const pii = scanRecordForPii(input);
  if (pii.panFields.length > 0) {
    return {
      allowed: false,
      reason: 'personal_identifier_pan',
      matchedRule: 'pan_identifier',
      matchedFields: pii.panFields,
    };
  }
  if (pii.addressFields.length > 0) {
    return {
      allowed: false,
      reason: 'private_residential_address',
      matchedRule: 'private_residential_address',
      matchedFields: pii.addressFields,
    };
  }

  const extraTextParts = [];
  if (Array.isArray(input?.detailedSummary)) {
    extraTextParts.push(...input.detailedSummary);
  }
  if (Array.isArray(input?.articleSections)) {
    for (const sec of input.articleSections) {
      if (Array.isArray(sec?.paragraphs)) extraTextParts.push(...sec.paragraphs);
    }
  }
  const combined = `${cleanTitle}. ${[cleanSummary, ...extraTextParts].filter(Boolean).join(' ')}`;

  for (const rule of PROHIBITED_RULES) {
    if (rule.pattern.test(combined)) {
      return {
        allowed: false,
        reason: rule.reason,
        matchedRule: rule.id,
      };
    }
  }

  return {
    allowed: true,
    reason: null,
    matchedRule: null,
  };
}
