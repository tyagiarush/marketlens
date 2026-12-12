/**
 * Conservative, cache-backed robots.txt evaluator & per-host rate limiter.
 * Never bypasses 403/418/429 responses or access controls.
 */

export function parseRobotsTxt(rawText = '') {
  const lines = String(rawText || '').split(/\r?\n/);
  const blocks = [];
  let currentAgents = [];
  let currentRules = [];
  let seenDirectiveSinceAgent = false;

  const flush = () => {
    if (currentAgents.length > 0) {
      blocks.push({ agents: currentAgents, rules: currentRules });
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === 'user-agent') {
      if (seenDirectiveSinceAgent) {
        flush();
        currentAgents = [];
        currentRules = [];
        seenDirectiveSinceAgent = false;
      }
      currentAgents.push(value.toLowerCase());
    } else if (field === 'disallow' || field === 'allow') {
      seenDirectiveSinceAgent = true;
      currentRules.push({ type: field, pattern: value });
    }
  }
  flush();

  const matchingRules = [];
  for (const b of blocks) {
    if (b.agents.includes('marketlensresearchbot') || b.agents.includes('*')) {
      matchingRules.push(...b.rules);
    }
  }
  return matchingRules;
}

export function isPathAllowedByRules(pathname, rules = []) {
  if (!Array.isArray(rules) || rules.length === 0) return true;
  let bestMatch = null;

  for (const rule of rules) {
    const pattern = String(rule.pattern || '').trim();
    if (!pattern) {
      // Empty Disallow permits all; empty Allow does nothing
      continue;
    }
    // Simple prefix/wildcard match per robots.txt specification
    const cleanPattern = pattern.replace(/\*+$/, '');
    const anchorEnd = cleanPattern.endsWith('$');
    const prefix = anchorEnd ? cleanPattern.slice(0, -1) : cleanPattern;

    const matched = anchorEnd ? pathname === prefix : pathname.startsWith(prefix);
    if (!matched) continue;

    if (!bestMatch || prefix.length > bestMatch.len || (prefix.length === bestMatch.len && rule.type === 'allow')) {
      bestMatch = { type: rule.type, len: prefix.length };
    }
  }

  return bestMatch ? bestMatch.type !== 'disallow' : true;
}

export function createHostComplianceManager(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const userAgent = options.userAgent || 'MarketLensResearchBot/1.0 (+https://marketlens.in)';
  const timeoutMs = options.timeoutMs ?? 5000;
  const robotsCache = options.robotsCache || new Map();
  const lastRequestByHost = new Map();

  async function waitPoliteDelay(hostname, minDelayMs) {
    const delay = minDelayMs ?? 0;
    if (delay <= 0) return;
    const prev = lastRequestByHost.get(hostname) || 0;
    const elapsed = Date.now() - prev;
    if (elapsed < delay) {
      await new Promise((res) => setTimeout(res, delay - elapsed));
    }
    lastRequestByHost.set(hostname, Date.now());
  }

  async function checkRobots(urlString, minDelayMs = 350) {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return { allowed: false, reason: 'invalid_url', httpStatus: null };
    }

    const origin = parsed.origin;
    if (!robotsCache.has(origin)) {
      await waitPoliteDelay(parsed.hostname, minDelayMs);
      try {
        const res = await fetchImpl(`${origin}/robots.txt`, {
          headers: {
            'User-Agent': userAgent,
            Accept: 'text/plain,*/*;q=0.5',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 404) {
          robotsCache.set(origin, { permitted: true, rules: [], httpStatus: 404 });
        } else if (res.ok) {
          const text = await res.text();
          robotsCache.set(origin, {
            permitted: true,
            rules: parseRobotsTxt(text),
            httpStatus: res.status,
          });
        } else {
          // Conservative rule: 403, 418, 429, or 5xx blocks automated HTML scraping
          robotsCache.set(origin, {
            permitted: false,
            rules: [],
            httpStatus: res.status,
            reason: `robots_http_${res.status}`,
          });
        }
      } catch (err) {
        robotsCache.set(origin, {
          permitted: false,
          rules: [],
          httpStatus: null,
          reason: `robots_error_${err instanceof Error ? err.message : 'network'}`,
        });
      }
    }

    const cached = robotsCache.get(origin);
    if (!cached.permitted) {
      return {
        allowed: false,
        reason: cached.reason || 'robots_unreachable',
        httpStatus: cached.httpStatus,
      };
    }

    const pathAllowed = isPathAllowedByRules(parsed.pathname || '/', cached.rules);
    return {
      allowed: pathAllowed,
      reason: pathAllowed ? 'ok' : 'robots_disallowed',
      httpStatus: cached.httpStatus,
    };
  }

  return {
    checkRobots,
    waitPoliteDelay,
    robotsCache,
  };
}
