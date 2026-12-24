import type {
  Category,
  DailySummary,
  DomainBreakdownEntry,
  InterruptionEvent,
  UsageSession,
} from '../types';
import { formatHumanDuration } from '../utils/time';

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

export type StrategyTipAction =
  | {
      type: 'tighten_rule';
      domain: string;
      newIntervalSec: number;
      label: string;
    }
  | {
      type: 'create_night_schedule';
      startHour: number;
      label: string;
    }
  | {
      type: 'switch_mode';
      modeId: string;
      label: string;
    };

export interface StrategyTip {
  id: string;
  tone: 'warning' | 'insight' | 'positive';
  title: string;
  detail: string;
  action?: StrategyTipAction;
}

export interface EscapeTriggerEntry {
  fromDomain: string;
  toDomain: string;
  count: number;
}

export interface WeekOverWeekDelta {
  prevDistractingMs: number;
  prevProductiveMs: number;
  distractingDeltaPct: number | null;
  leaveRateDeltaPts: number | null;
}

export interface OverviewTotals {
  totalActiveMs: number;
  totalVoiceMs: number;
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
  /** Distracting + communication time bucketed by local hour (0–23). */
  hourlyDriftMs: number[];
  /** Check-in intent tag counts across the 7-day window. */
  intentBreakdown: Record<string, number>;
  /** Local rule-tuning insights generated from actual 7-day behavior. */
  strategyTips: StrategyTip[];
  /** Week-over-week comparison against the prior equivalent window. */
  weekDelta: WeekOverWeekDelta;
  /** Top precedingDomain -> distracting domain transitions in the 7-day window. */
  escapeTriggers: EscapeTriggerEntry[];
  /** % of leave/break events not followed by a distracting session within 15m. */
  trueRecoveryRatePct: number;
  /** Longest contiguous non-distracting active streak in the 7-day window. */
  longestCleanStreakMs: number;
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
      voiceMs: 0,
      visitCount: 0,
      longestSessionMs: 0,
      interruptions: 0,
      exits: 0,
      subBreakdown: {},
    };
    summary.domainBreakdown[domain] = created;
    return created;
  };

  for (const session of sessions) {
    const dur = Math.max(0, session.activeDurationMs);
    const voiceDur = Math.max(0, session.voiceDurationMs ?? 0);

    if (dur > 0) {
      summary.totalActiveMs += dur;
      const polarity = polarityByCategory.get(session.categoryId) ?? 'neutral';
      if (polarity === 'productive') summary.productiveMs += dur;
      else if (polarity === 'distracting') summary.distractingMs += dur;
      else summary.neutralMs += dur;
    }

    const entry = ensureDomain(session.domain, session.categoryId);
    entry.activeMs += dur;
    entry.voiceMs = (entry.voiceMs ?? 0) + voiceDur;

    if (dur > 0) {
      entry.visitCount = (entry.visitCount ?? 0) + 1;
      entry.longestSessionMs = Math.max(entry.longestSessionMs ?? 0, dur);
    }

    const sub = entry.subBreakdown ?? {};
    if (session.subActivity === 'voice' && voiceDur > 0) {
      sub.voice = (sub.voice ?? 0) + voiceDur;
    } else if (dur > 0) {
      const subKey =
        session.subActivity ?? (session.domain === 'discord.com' ? 'text' : 'general');
      sub[subKey] = (sub[subKey] ?? 0) + dur;
    }
    entry.subBreakdown = sub;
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
    entry.longestSessionMs = Math.max(entry.longestSessionMs ?? 0, extraMs);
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
        existing.voiceMs = (existing.voiceMs ?? 0) + (entry.voiceMs ?? 0);
        existing.visitCount =
          (existing.visitCount ?? 0) + (entry.visitCount ?? 0);
        existing.longestSessionMs = Math.max(
          existing.longestSessionMs ?? 0,
          entry.longestSessionMs ?? 0
        );
        existing.interruptions += entry.interruptions;
        existing.exits += entry.exits;
        if (!existing.categoryId && entry.categoryId) {
          existing.categoryId = entry.categoryId;
        }
        const mergedSub: Record<string, number> = {
          ...(existing.subBreakdown ?? {}),
        };
        for (const [k, v] of Object.entries(entry.subBreakdown ?? {})) {
          mergedSub[k] = (mergedSub[k] ?? 0) + v;
        }
        existing.subBreakdown = mergedSub;
      } else {
        byDomain.set(entry.domain, {
          ...entry,
          subBreakdown: { ...(entry.subBreakdown ?? {}) },
        });
      }
    }
  }

  return Array.from(byDomain.values())
    .filter(
      (e) =>
        e.activeMs > 0 || (e.voiceMs ?? 0) > 0 || e.interruptions > 0
    )
    .sort(
      (a, b) =>
        b.activeMs + (b.voiceMs ?? 0) - (a.activeMs + (a.voiceMs ?? 0)) ||
        b.interruptions - a.interruptions
    )
    .slice(0, Math.max(1, limit));
}

function buildTotals(
  summaries: DailySummary[],
  outcomes: OutcomeCounts
): OverviewTotals {
  let totalActiveMs = 0;
  let totalVoiceMs = 0;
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
    for (const entry of Object.values(s.domainBreakdown)) {
      totalVoiceMs += entry.voiceMs ?? 0;
    }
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
    totalVoiceMs,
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

function computeHourlyDriftMs(
  categories: Category[],
  sessions: UsageSession[],
  dateKeySet: Set<string>
): number[] {
  const buckets = new Array<number>(24).fill(0);
  const polarityByCategory = new Map(categories.map((c) => [c.id, c.polarity]));

  for (const s of sessions) {
    if (!dateKeySet.has(s.dateKey)) continue;
    if (s.activeDurationMs <= 0) continue;
    const polarity = polarityByCategory.get(s.categoryId) ?? 'neutral';
    if (polarity !== 'distracting') continue;
    const hour = new Date(s.startTime).getHours();
    if (hour >= 0 && hour < 24) {
      buckets[hour] = (buckets[hour] ?? 0) + s.activeDurationMs;
    }
  }
  return buckets;
}

function computeIntentBreakdown(
  events: InterruptionEvent[],
  dateKeySet: Set<string>
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const ev of events) {
    if (!dateKeySet.has(ev.dateKey)) continue;
    const key = ev.intentTag?.trim() || 'Untagged';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function generateStrategyTips(params: {
  weekTopDomains: DomainBreakdownEntry[];
  weekTotals: OverviewTotals;
  hourlyDriftMs: number[];
}): StrategyTip[] {
  const { weekTopDomains, weekTotals, hourlyDriftMs } = params;
  const tips: StrategyTip[] = [];

  // 1. High snooze rate tip
  const highSnooze = weekTopDomains.find(
    (d) => d.interruptions >= 3 && d.exits / d.interruptions <= 0.35
  );
  if (highSnooze) {
    const snoozePct = Math.round(
      ((highSnooze.interruptions - highSnooze.exits) / highSnooze.interruptions) *
        100
    );
    tips.push({
      id: 'tip-snooze',
      tone: 'warning',
      title: `Tighten ${highSnooze.domain}`,
      detail: `You continued past ${snoozePct}% of check-ins on ${highSnooze.domain} (${highSnooze.interruptions} total). Lowering the initial interval or reducing max snoozes helps break autopilot.`,
      action: {
        type: 'tighten_rule',
        domain: highSnooze.domain,
        newIntervalSec: 180,
        label: 'Set 3m check-in',
      },
    });
  }

  // 2. YouTube Shorts share tip
  const yt = weekTopDomains.find((d) => d.domain === 'youtube.com');
  const shortsMs = yt?.subBreakdown?.['/shorts/*'] ?? 0;
  if (yt && shortsMs >= 10 * 60_000) {
    tips.push({
      id: 'tip-shorts',
      tone: 'warning',
      title: `${formatHumanDuration(shortsMs)} on YouTube Shorts`,
      detail:
        'Shorts create rapid dopamine loops. Consider keeping YouTube Watch at 15–45m in Learning mode while capping /shorts/* at 2–3m.',
    });
  }

  // 3. Discord voice vs text insight
  const discord = weekTopDomains.find((d) => d.domain === 'discord.com');
  const voiceMs = discord?.voiceMs ?? 0;
  if (discord && voiceMs >= 15 * 60_000) {
    tips.push({
      id: 'tip-discord-voice',
      tone: 'insight',
      title: `Discord split: ${formatHumanDuration(voiceMs)} in Voice`,
      detail: `Active browsing was ${formatHumanDuration(discord.activeMs)} alongside ${formatHumanDuration(voiceMs)} in voice calls. Decide whether those calls were planned social time or study drift.`,
    });
  }

  // 4. Peak drift hour tip
  let peakHour = -1;
  let peakMs = 0;
  hourlyDriftMs.forEach((ms, hr) => {
    if (ms > peakMs) {
      peakMs = ms;
      peakHour = hr;
    }
  });
  if (peakHour >= 0 && peakMs >= 10 * 60_000) {
    const startLabel = `${String(peakHour).padStart(2, '0')}:00`;
    const endLabel = `${String((peakHour + 1) % 24).padStart(2, '0')}:00`;
    tips.push({
      id: 'tip-peak-hour',
      tone: 'insight',
      title: `Peak distraction window: ${startLabel}–${endLabel}`,
      detail: `${formatHumanDuration(peakMs)} of distracting time started in this hour. Try switching to Focus Mode right before ${startLabel}.`,
      action: {
        type: 'create_night_schedule',
        startHour: peakHour,
        label: `Auto-Focus at ${startLabel}`,
      },
    });
  }

  // 5. Fragmentation tip
  const fragmented = weekTopDomains.find(
    (d) => (d.visitCount ?? 0) >= 8 && d.activeMs / (d.visitCount ?? 1) < 3 * 60_000
  );
  if (fragmented) {
    tips.push({
      id: 'tip-fragmented',
      tone: 'insight',
      title: `Frequent quick-checks on ${fragmented.domain}`,
      detail: `${fragmented.visitCount} short visits this week. Quick peeks fragment deep focus even when total minutes look low.`,
      action: {
        type: 'switch_mode',
        modeId: 'focus',
        label: 'Switch to Focus Mode',
      },
    });
  }

  // 6. Positive reinforcement
  if (weekTotals.interruptionsTotal >= 3 && weekTotals.leaveRatePct >= 50) {
    tips.push({
      id: 'tip-win',
      tone: 'positive',
      title: `Strong exit habit (${weekTotals.leaveRatePct}%)`,
      detail: `You chose Leave or Break on ${weekTotals.exitsCount + weekTotals.breaksCount} of ${weekTotals.interruptionsTotal} check-ins over the last 7 days.`,
    });
  }

  return tips.slice(0, 4);
}

export function buildOverviewSnapshot(params: {
  dateKeys: string[];
  previousDateKeys?: string[];
  todayKey: string;
  categories: Category[];
  sessions: UsageSession[];
  events: InterruptionEvent[];
  liveExtra?: LiveExtraMs;
}): OverviewSnapshot {
  const {
    dateKeys,
    previousDateKeys = [],
    todayKey,
    categories,
    sessions,
    events,
    liveExtra,
  } = params;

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

  const dateKeySet = new Set(dateKeys);
  const todayOutcomes = computeOutcomeCounts(eventsByDate.get(todayKey) ?? []);
  const weekEvents = events.filter((ev) => dateKeySet.has(ev.dateKey));
  const weekOutcomes = computeOutcomeCounts(weekEvents);
  const weekTopDomains = aggregateTopDomains(dailySeries, 10);
  const weekTotals = buildTotals(dailySeries, weekOutcomes);
  const hourlyDriftMs = computeHourlyDriftMs(categories, sessions, dateKeySet);
  const intentBreakdown = computeIntentBreakdown(events, dateKeySet);
  const strategyTips = generateStrategyTips({
    weekTopDomains,
    weekTotals,
    hourlyDriftMs,
  });

  const prevSeries = previousDateKeys.map((key) =>
    buildDailySummary(
      key,
      categories,
      sessionsByDate.get(key) ?? [],
      eventsByDate.get(key) ?? []
    )
  );
  const prevKeySet = new Set(previousDateKeys);
  const prevOutcomes = computeOutcomeCounts(
    events.filter((ev) => prevKeySet.has(ev.dateKey))
  );
  const prevTotals = buildTotals(prevSeries, prevOutcomes);

  const distractingDeltaPct =
    prevTotals.distractingMs > 0
      ? Math.round(
          ((weekTotals.distractingMs - prevTotals.distractingMs) /
            prevTotals.distractingMs) *
            100
        )
      : null;
  const leaveRateDeltaPts =
    prevTotals.interruptionsTotal > 0 && weekTotals.interruptionsTotal > 0
      ? weekTotals.leaveRatePct - prevTotals.leaveRatePct
      : null;

  const weekDelta: WeekOverWeekDelta = {
    prevDistractingMs: prevTotals.distractingMs,
    prevProductiveMs: prevTotals.productiveMs,
    distractingDeltaPct,
    leaveRateDeltaPts,
  };

  // Compute escape triggers (precedingDomain -> distracting domain), true
  // recovery rate, and longest clean streak across the active 7-day window.
  const polarityByCategory = new Map(categories.map((c) => [c.id, c.polarity]));
  const weekSessions = sessions
    .filter((s) => dateKeySet.has(s.dateKey) && s.activeDurationMs > 0)
    .sort((a, b) => a.startTime - b.startTime);

  const triggerCounts = new Map<string, EscapeTriggerEntry>();
  let longestCleanStreakMs = 0;
  let currentCleanStreakMs = 0;
  const distractingStartTimes: number[] = [];

  for (const s of weekSessions) {
    const polarity = polarityByCategory.get(s.categoryId) ?? 'neutral';
    if (polarity === 'distracting') {
      distractingStartTimes.push(s.startTime);
      currentCleanStreakMs = 0;
      if (s.precedingDomain && s.precedingDomain !== s.domain) {
        const key = `${s.precedingDomain}→${s.domain}`;
        const prev = triggerCounts.get(key);
        if (prev) prev.count += 1;
        else
          triggerCounts.set(key, {
            fromDomain: s.precedingDomain,
            toDomain: s.domain,
            count: 1,
          });
      }
    } else {
      currentCleanStreakMs += s.activeDurationMs;
      if (currentCleanStreakMs > longestCleanStreakMs) {
        longestCleanStreakMs = currentCleanStreakMs;
      }
    }
  }

  const escapeTriggers = Array.from(triggerCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const recoveryEvents = weekEvents.filter(
    (ev) => ev.action === 'leave' || ev.action === 'break'
  );
  let trueRecoveries = 0;
  const RELAPSE_WINDOW_MS = 15 * 60_000;
  for (const ev of recoveryEvents) {
    const relapsed = distractingStartTimes.some(
      (t) => t > ev.timestamp && t <= ev.timestamp + RELAPSE_WINDOW_MS
    );
    if (!relapsed) trueRecoveries += 1;
  }
  const trueRecoveryRatePct =
    recoveryEvents.length > 0
      ? Math.round((trueRecoveries / recoveryEvents.length) * 100)
      : 0;

  return {
    todayKey,
    dailySeries,
    todaySummary,
    todayOutcomes,
    weekOutcomes,
    todayTopDomains: aggregateTopDomains([todaySummary], 10),
    weekTopDomains,
    todayTotals: buildTotals([todaySummary], todayOutcomes),
    weekTotals,
    hourlyDriftMs,
    intentBreakdown,
    strategyTips,
    weekDelta,
    escapeTriggers,
    trueRecoveryRatePct,
    longestCleanStreakMs,
  };
}

/**
 * Generates a clean Obsidian-ready Markdown weekly digest from an OverviewSnapshot.
 */
export function formatWeeklyDigestMarkdown(snapshot: OverviewSnapshot): string {
  const { weekTotals, weekTopDomains, strategyTips, todayKey } = snapshot;
  const lines: string[] = [
    `# Offset Weekly Digest (ending ${todayKey})`,
    '',
    `- **Active time (7d):** ${formatHumanDuration(weekTotals.totalActiveMs)}`,
    `- **Productive share:** ${weekTotals.productiveSharePct}% (${formatHumanDuration(weekTotals.productiveMs)})`,
    `- **Distracting time:** ${formatHumanDuration(weekTotals.distractingMs)}`,
    `- **Discord voice time:** ${formatHumanDuration(weekTotals.totalVoiceMs)}`,
    `- **Check-ins:** ${weekTotals.interruptionsTotal} (${weekTotals.leaveRatePct}% leave/break rate)`,
    '',
    '## Top Websites',
  ];

  for (const d of weekTopDomains) {
    const voicePart =
      (d.voiceMs ?? 0) > 0 ? ` + ${formatHumanDuration(d.voiceMs!)} voice` : '';
    const visitsPart =
      (d.visitCount ?? 0) > 0 ? ` · ${d.visitCount} visits` : '';
    lines.push(
      `- **${d.domain}** — ${formatHumanDuration(d.activeMs)}${voicePart}${visitsPart}`
    );
  }

  if (strategyTips.length > 0) {
    lines.push('', '## Strategy Tips');
    for (const tip of strategyTips) {
      lines.push(`- **${tip.title}:** ${tip.detail}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
