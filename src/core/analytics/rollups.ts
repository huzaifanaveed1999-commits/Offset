import type {
  Category,
  DailySummary,
  DomainBreakdownEntry,
  InterruptionEvent,
  UsageSession,
} from '../types';

export interface LiveExtraMs {
  domain: string;
  categoryId: string;
  ms: number;
}

export interface OutcomeCounts {
  exitsCount: number;
  continuesCount: number;
  breaksCount: number;
  intentionalCount: number;
  dismissedCount: number;
}

export interface OverviewTotals {
  totalActiveMs: number;
  productiveMs: number;
  distractingMs: number;
  neutralMs: number;
  interruptionsTotal: number;
  exitsCount: number;
  continuesCount: number;
  breaksCount: number;
  intentionalCount: number;
  dismissedCount: number;
  productiveSharePct: number;
  leaveRatePct: number;
}

export interface OverviewSnapshot {
  todayKey: string;
  dailySeries: DailySummary[];
  todaySummary: DailySummary;
  todayOutcomes: OutcomeCounts;
  weekOutcomes: OutcomeCounts;
  todayTopDomains: DomainBreakdownEntry[];
  weekTopDomains: DomainBreakdownEntry[];
  todayTotals: OverviewTotals;
  weekTotals: OverviewTotals;
}

export function createEmptyDailySummary(dateKey: string): DailySummary {
  return {
    dateKey,
    totalActiveMs: 0,
    productiveMs: 0,
    distractingMs: 0,
    neutralMs: 0,
    interruptionsTotal: 0,
    exitsCount: 0,
    continuesCount: 0,
    domainBreakdown: {},
  };
}

export function computeOutcomeCounts(
  events: InterruptionEvent[]
): OutcomeCounts {
  let exitsCount = 0;
  let continuesCount = 0;
  let breaksCount = 0;
  let intentionalCount = 0;
  let dismissedCount = 0;

  for (const ev of events) {
    if (ev.action === 'leave') exitsCount += 1;
    else if (ev.action === 'continue') continuesCount += 1;
    else if (ev.action === 'break') breaksCount += 1;
    else if (ev.action === 'intentional') intentionalCount += 1;
    else if (ev.action === 'dismissed_nav') dismissedCount += 1;
  }

  return {
    exitsCount,
    continuesCount,
    breaksCount,
    intentionalCount,
    dismissedCount,
  };
}

/**
 * Pure rollup builder that aggregates UsageSessions and InterruptionEvents
 * for a single calendar dateKey into a DailySummary.
 */
export function buildDailySummary(
  dateKey: string,
  categories: Category[],
  sessions: UsageSession[],
  events: InterruptionEvent[],
  liveExtra?: LiveExtraMs
): DailySummary {
  const polarityByCategory = new Map<string, Category['polarity']>();
  for (const cat of categories) {
    polarityByCategory.set(cat.id, cat.polarity);
  }

  const summary = createEmptyDailySummary(dateKey);

  const ensureDomain = (
    domain: string,
    categoryId: string
  ): DomainBreakdownEntry => {
    const existing = summary.domainBreakdown[domain];
    if (existing) {
      if (!existing.categoryId && categoryId) {
        existing.categoryId = categoryId;
      }
      return existing;
    }
    const created: DomainBreakdownEntry = {
      domain,
      categoryId,
      activeMs: 0,
      interruptions: 0,
      exits: 0,
    };
    summary.domainBreakdown[domain] = created;
    return created;
  };

  for (const session of sessions) {
    const dur = Math.max(0, session.activeDurationMs);
    summary.totalActiveMs += dur;
    const polarity = polarityByCategory.get(session.categoryId) ?? 'neutral';
    if (polarity === 'productive') summary.productiveMs += dur;
    else if (polarity === 'distracting') summary.distractingMs += dur;
    else summary.neutralMs += dur;

    const entry = ensureDomain(session.domain, session.categoryId);
    entry.activeMs += dur;
  }

  if (liveExtra && liveExtra.ms > 0) {
    const extraMs = Math.max(0, liveExtra.ms);
    summary.totalActiveMs += extraMs;
    const polarity = polarityByCategory.get(liveExtra.categoryId) ?? 'neutral';
    if (polarity === 'productive') summary.productiveMs += extraMs;
    else if (polarity === 'distracting') summary.distractingMs += extraMs;
    else summary.neutralMs += extraMs;

    const entry = ensureDomain(liveExtra.domain, liveExtra.categoryId);
    entry.activeMs += extraMs;
  }

  summary.interruptionsTotal = events.length;

  for (const ev of events) {
    if (ev.action === 'leave') summary.exitsCount += 1;
    else if (ev.action === 'continue') summary.continuesCount += 1;

    const entry = ensureDomain(ev.domain, '');
    entry.interruptions += 1;
    if (ev.action === 'leave' || ev.action === 'break') {
      entry.exits += 1;
    }
  }

  return summary;
}

export function aggregateTopDomains(
  summaries: DailySummary[],
  limit = 10
): DomainBreakdownEntry[] {
  const byDomain = new Map<string, DomainBreakdownEntry>();

  for (const summary of summaries) {
    for (const entry of Object.values(summary.domainBreakdown)) {
      const existing = byDomain.get(entry.domain);
      if (existing) {
        existing.activeMs += entry.activeMs;
        existing.interruptions += entry.interruptions;
        existing.exits += entry.exits;
        if (!existing.categoryId && entry.categoryId) {
          existing.categoryId = entry.categoryId;
        }
      } else {
        byDomain.set(entry.domain, { ...entry });
      }
    }
  }

  return Array.from(byDomain.values())
    .filter((e) => e.activeMs > 0 || e.interruptions > 0)
    .sort((a, b) => b.activeMs - a.activeMs || b.interruptions - a.interruptions)
    .slice(0, Math.max(1, limit));
}

function buildTotals(
  summaries: DailySummary[],
  outcomes: OutcomeCounts
): OverviewTotals {
  let totalActiveMs = 0;
  let productiveMs = 0;
  let distractingMs = 0;
  let neutralMs = 0;
  let interruptionsTotal = 0;

  for (const s of summaries) {
    totalActiveMs += s.totalActiveMs;
    productiveMs += s.productiveMs;
    distractingMs += s.distractingMs;
    neutralMs += s.neutralMs;
    interruptionsTotal += s.interruptionsTotal;
  }

  const productiveSharePct =
    totalActiveMs > 0 ? Math.round((productiveMs / totalActiveMs) * 100) : 0;

  const mindfulExits = outcomes.exitsCount + outcomes.breaksCount;
  const leaveRatePct =
    interruptionsTotal > 0
      ? Math.round((mindfulExits / interruptionsTotal) * 100)
      : 0;

  return {
    totalActiveMs,
    productiveMs,
    distractingMs,
    neutralMs,
    interruptionsTotal,
    exitsCount: outcomes.exitsCount,
    continuesCount: outcomes.continuesCount,
    breaksCount: outcomes.breaksCount,
    intentionalCount: outcomes.intentionalCount,
    dismissedCount: outcomes.dismissedCount,
    productiveSharePct,
    leaveRatePct,
  };
}

export function buildOverviewSnapshot(params: {
  dateKeys: string[];
  todayKey: string;
  categories: Category[];
  sessions: UsageSession[];
  events: InterruptionEvent[];
  liveExtra?: LiveExtraMs;
}): OverviewSnapshot {
  const { dateKeys, todayKey, categories, sessions, events, liveExtra } = params;

  const sessionsByDate = new Map<string, UsageSession[]>();
  for (const s of sessions) {
    const bucket = sessionsByDate.get(s.dateKey);
    if (bucket) bucket.push(s);
    else sessionsByDate.set(s.dateKey, [s]);
  }

  const eventsByDate = new Map<string, InterruptionEvent[]>();
  for (const ev of events) {
    const bucket = eventsByDate.get(ev.dateKey);
    if (bucket) bucket.push(ev);
    else eventsByDate.set(ev.dateKey, [ev]);
  }

  const dailySeries = dateKeys.map((key) =>
    buildDailySummary(
      key,
      categories,
      sessionsByDate.get(key) ?? [],
      eventsByDate.get(key) ?? [],
      key === todayKey ? liveExtra : undefined
    )
  );

  const todaySummary =
    dailySeries.find((s) => s.dateKey === todayKey) ??
    buildDailySummary(
      todayKey,
      categories,
      sessionsByDate.get(todayKey) ?? [],
      eventsByDate.get(todayKey) ?? [],
      liveExtra
    );

  const todayOutcomes = computeOutcomeCounts(eventsByDate.get(todayKey) ?? []);
  const dateKeySet = new Set(dateKeys);
  const weekEvents = events.filter((ev) => dateKeySet.has(ev.dateKey));
  const weekOutcomes = computeOutcomeCounts(weekEvents);

  return {
    todayKey,
    dailySeries,
    todaySummary,
    todayOutcomes,
    weekOutcomes,
    todayTopDomains: aggregateTopDomains([todaySummary], 10),
    weekTopDomains: aggregateTopDomains(dailySeries, 10),
    todayTotals: buildTotals([todaySummary], todayOutcomes),
    weekTotals: buildTotals(dailySeries, weekOutcomes),
  };
}
