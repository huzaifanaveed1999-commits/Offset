import type {
  FocusMode,
  ModeRuleOverride,
  ResolvedRule,
  ScheduleRule,
  TempException,
  UserSettings,
  WebsiteRule,
} from '../types';

export interface ParsedTrackableUrl {
  hostname: string;
  pathname: string;
  search: string;
  pathnameAndSearch: string;
  fullUrl: string;
}

/**
 * Parses an HTTP/HTTPS URL into normalized trackable parts.
 * Returns null for internal browser URLs (chrome://, about:, file:, etc.).
 */
export function parseTrackableUrl(
  rawUrl: string | undefined
): ParsedTrackableUrl | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (!hostname) return null;
  return {
    hostname,
    pathname: parsed.pathname,
    search: parsed.search,
    pathnameAndSearch: `${parsed.pathname}${parsed.search}`,
    fullUrl: parsed.href,
  };
}

/**
 * Normalizes user-supplied domain or URL input into a bare lowercase hostname
 * without a leading `www.`.
 */
export function normalizeDomainInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '');
  }
}

/**
 * Converts a simple wildcard pattern (supporting `*`) into a safe anchored RegExp
 * and tests it against a URL pathname + search string.
 */
export function matchesGlobPattern(
  pathnameAndSearch: string,
  pattern: string
): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return true;
  const normalizedPattern = (
    trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  ).replace(/\*+/g, '*');
  const escaped = normalizedPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '.*');
  const regex = new RegExp(`^${regexBody}$`, 'i');
  return regex.test(pathnameAndSearch);
}

/**
 * Checks whether a normalized hostname matches a rule domain.
 */
export function matchesDomain(
  hostname: string,
  ruleDomain: string
): 'exact' | 'subdomain' | null {
  const h = hostname.toLowerCase().replace(/^www\./, '');
  const d = ruleDomain.toLowerCase().replace(/^www\./, '');
  if (!h || !d) return null;
  if (h === d) return 'exact';
  if (h.endsWith(`.${d}`)) return 'subdomain';
  return null;
}

export function findActiveException(
  hostname: string,
  pathnameAndSearch: string,
  exceptions: TempException[],
  now: number
): TempException | null {
  let best: TempException | null = null;
  for (const exc of exceptions) {
    if (exc.expiresAt <= now) continue;
    const domainMatch = matchesDomain(hostname, exc.domain);
    if (!domainMatch) continue;
    if (exc.urlPattern && !matchesGlobPattern(pathnameAndSearch, exc.urlPattern)) {
      continue;
    }
    if (!best || exc.expiresAt > best.expiresAt) {
      best = exc;
    }
  }
  return best;
}

export interface ResolveRuleParams {
  url: string;
  rules: WebsiteRule[];
  modes: FocusMode[];
  overrides: ModeRuleOverride[];
  exceptions: TempException[];
  settings: UserSettings;
  now: number;
}

/**
 * Resolves the effective rule, interruption interval, style, and exception state
 * for a given URL using specificity ranking:
 * 1. Exact domain + URL pattern (400 + pattern length)
 * 2. Subdomain + URL pattern (300 + pattern length)
 * 3. Exact domain without pattern (200)
 * 4. Subdomain without pattern (100)
 *
 * Returns null only when the URL is not trackable (non-HTTP/HTTPS).
 * For trackable URLs without a matching rule, returns a passive record (or
 * global default interruption rule if `settings.trackUnlistedSites` is enabled).
 */
export function resolveEffectiveRule(
  params: ResolveRuleParams
): ResolvedRule | null {
  const parsed = parseTrackableUrl(params.url);
  if (!parsed) return null;

  const activeMode =
    params.modes.find((m) => m.id === params.settings.activeModeId) ??
    params.modes.find((m) => m.isDefault) ?? {
      id: 'normal',
      name: 'Normal',
      description: '',
      color: '#6BA882',
      globalIntervalMultiplier: 1.0,
      isDefault: true,
      isSystem: true,
    };

  let matchedRule: WebsiteRule | null = null;
  let bestScore = -1;

  for (const rule of params.rules) {
    if (!rule.enabled) continue;
    const domainMatch = matchesDomain(parsed.hostname, rule.domain);
    if (!domainMatch) continue;

    const pattern = rule.urlPattern?.trim();
    if (pattern) {
      if (!matchesGlobPattern(parsed.pathnameAndSearch, pattern)) continue;
      const base = domainMatch === 'exact' ? 400 : 300;
      const score = base + pattern.length;
      if (score > bestScore) {
        bestScore = score;
        matchedRule = rule;
      }
    } else {
      const score = domainMatch === 'exact' ? 200 : 100;
      if (score > bestScore) {
        bestScore = score;
        matchedRule = rule;
      }
    }
  }

  const activeException = findActiveException(
    parsed.hostname,
    parsed.pathnameAndSearch,
    params.exceptions,
    params.now
  );

  const isFreeTime = activeMode.id === 'free_time';

  if (!matchedRule) {
    if (params.settings.trackUnlistedSites && !isFreeTime) {
      const fallbackInterval = Math.max(
        5,
        Math.round(
          params.settings.globalDefaultIntervalSec *
            activeMode.globalIntervalMultiplier
        )
      );
      return {
        rule: null,
        effectiveIntervalSec: fallbackInterval,
        effectiveSnoozeDurationSec: params.settings.defaultSnoozeDurationSec,
        effectiveMaxSnoozes: params.settings.defaultMaxSnoozes,
        effectiveStyle: 'ladder',
        categoryId: 'neutral',
        shouldInterrupt: activeException === null,
        suppressedByException: activeException,
        matchedPattern: null,
        isUnlistedFallback: true,
      };
    }

    return {
      rule: null,
      effectiveIntervalSec: null,
      effectiveSnoozeDurationSec: params.settings.defaultSnoozeDurationSec,
      effectiveMaxSnoozes: params.settings.defaultMaxSnoozes,
      effectiveStyle: 'ladder',
      categoryId: 'neutral',
      shouldInterrupt: false,
      suppressedByException: activeException,
      matchedPattern: null,
      isUnlistedFallback: false,
    };
  }

  const override = params.overrides.find(
    (o) => o.modeId === activeMode.id && o.ruleId === matchedRule!.id
  );

  const overrideEnabled = override?.enabled ?? true;
  const effectiveIntervalSec =
    override?.intervalSec !== undefined
      ? Math.max(5, override.intervalSec)
      : Math.max(
          5,
          Math.round(
            matchedRule.intervalSec * activeMode.globalIntervalMultiplier
          )
        );
  const effectiveStyle =
    override?.interruptionStyle ?? matchedRule.interruptionStyle;

  return {
    rule: matchedRule,
    effectiveIntervalSec: isFreeTime ? null : effectiveIntervalSec,
    effectiveSnoozeDurationSec: matchedRule.snoozeDurationSec,
    effectiveMaxSnoozes: matchedRule.maxSnoozes,
    effectiveStyle,
    categoryId: matchedRule.categoryId,
    shouldInterrupt: !isFreeTime && overrideEnabled && activeException === null,
    suppressedByException: activeException,
    matchedPattern: matchedRule.urlPattern ?? null,
    isUnlistedFallback: false,
  };
}

/**
 * Evaluates active schedule rules for the given local timestamp.
 * Respects `settings.manualModeOverrideUntil` when active.
 */
export function resolveScheduledModeId(
  schedules: ScheduleRule[],
  settings: UserSettings,
  nowMs: number
): string | null {
  if (
    settings.manualModeOverrideUntil !== null &&
    settings.manualModeOverrideUntil > nowMs
  ) {
    return null;
  }
  if (!schedules.length) return null;

  const d = new Date(nowMs);
  const day = d.getDay();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`;

  const matches = schedules.filter((s) => {
    if (!s.enabled || !s.daysOfWeek.includes(day)) return false;
    if (s.startTime <= s.endTime) {
      return hhmm >= s.startTime && hhmm < s.endTime;
    }
    // Overnight range (e.g. 22:00 -> 02:00)
    return hhmm >= s.startTime || hhmm < s.endTime;
  });

  if (matches.length === 0) return null;
  matches.sort((a, b) => b.priority - a.priority);
  return matches[0]?.modeId ?? null;
}
