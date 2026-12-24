import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  buildDailySummary,
  buildOverviewSnapshot,
  formatWeeklyDigestMarkdown,
} from '@/core/analytics/rollups';
import {
  createDefaultConfigBundle,
  DEFAULT_CATEGORIES,
} from '@/core/defaults';
import { InMemoryStorageRepository } from '@/core/storage/repository';
import type { InterruptionEvent, UsageSession } from '@/core/types';
import { getLocalDateKey, getRecentDateKeys } from '@/core/utils/time';
import { parseConfigBundle } from '@/core/validation';

function makeSession(overrides: Partial<UsageSession>): UsageSession {
  return {
    id: overrides.id ?? 's-1',
    dateKey: overrides.dateKey ?? '2026-12-23',
    domain: overrides.domain ?? 'youtube.com',
    categoryId: overrides.categoryId ?? 'entertainment',
    modeId: overrides.modeId ?? 'normal',
    ruleId: overrides.ruleId ?? 'rule-youtube',
    subActivity: overrides.subActivity,
    precedingDomain: overrides.precedingDomain,
    startTime: overrides.startTime ?? 1000,
    endTime: overrides.endTime ?? 61000,
    lastCheckpointAt: overrides.lastCheckpointAt ?? 61000,
    activeDurationMs: overrides.activeDurationMs ?? 60_000,
    voiceDurationMs: overrides.voiceDurationMs,
    interruptionCount: overrides.interruptionCount ?? 0,
  };
}

function makeEvent(overrides: Partial<InterruptionEvent>): InterruptionEvent {
  return {
    id: overrides.id ?? 'e-1',
    dateKey: overrides.dateKey ?? '2026-12-23',
    sessionId: overrides.sessionId ?? 's-1',
    domain: overrides.domain ?? 'youtube.com',
    modeId: overrides.modeId ?? 'normal',
    timestamp: overrides.timestamp ?? 60_000,
    snoozeIndex: overrides.snoozeIndex ?? 0,
    styleShown: overrides.styleShown ?? 'floating',
    action: overrides.action ?? 'leave',
    intentTag: overrides.intentTag,
    sessionDurationMs: overrides.sessionDurationMs ?? 60_000,
  };
}

describe('daily rollups & overview snapshot', () => {
  it('aggregates polarity totals, domain breakdown, and live extra ms', () => {
    const summary = buildDailySummary(
      '2026-12-23',
      DEFAULT_CATEGORIES,
      [
        makeSession({
          id: 's-1',
          domain: 'github.com',
          categoryId: 'work',
          activeDurationMs: 120_000,
        }),
        makeSession({
          id: 's-2',
          domain: 'youtube.com',
          categoryId: 'entertainment',
          activeDurationMs: 60_000,
        }),
        makeSession({
          id: 's-3',
          domain: 'discord.com',
          categoryId: 'communication',
          activeDurationMs: 30_000,
        }),
      ],
      [
        makeEvent({ id: 'e-1', domain: 'youtube.com', action: 'leave' }),
        makeEvent({ id: 'e-2', domain: 'youtube.com', action: 'continue' }),
        makeEvent({ id: 'e-3', domain: 'discord.com', action: 'break' }),
      ],
      { domain: 'github.com', categoryId: 'work', ms: 30_000 }
    );

    expect(summary.totalActiveMs).toBe(240_000);
    expect(summary.productiveMs).toBe(150_000);
    expect(summary.distractingMs).toBe(60_000);
    expect(summary.neutralMs).toBe(30_000);
    expect(summary.interruptionsTotal).toBe(3);
    expect(summary.exitsCount).toBe(1);
    expect(summary.continuesCount).toBe(1);
    expect(summary.domainBreakdown['github.com']?.activeMs).toBe(150_000);
    expect(summary.domainBreakdown['youtube.com']?.interruptions).toBe(2);
    expect(summary.domainBreakdown['youtube.com']?.exits).toBe(1);
    expect(summary.domainBreakdown['discord.com']?.exits).toBe(1);
  });

  it('builds a 7-day zero-filled series with top domains and leave rate', () => {
    const now = new Date(2026, 11, 23, 14, 0, 0).getTime();
    const dateKeys = getRecentDateKeys(7, now);
    const todayKey = getLocalDateKey(now);
    const twoDaysAgo = dateKeys[4]!;

    const snapshot = buildOverviewSnapshot({
      dateKeys,
      todayKey,
      categories: DEFAULT_CATEGORIES,
      sessions: [
        makeSession({
          id: 's-today',
          dateKey: todayKey,
          domain: 'docs.rs',
          categoryId: 'educational',
          activeDurationMs: 180_000,
        }),
        makeSession({
          id: 's-old',
          dateKey: twoDaysAgo,
          domain: 'reddit.com',
          categoryId: 'social',
          activeDurationMs: 240_000,
        }),
      ],
      events: [
        makeEvent({
          id: 'e-old-1',
          dateKey: twoDaysAgo,
          domain: 'reddit.com',
          action: 'leave',
        }),
        makeEvent({
          id: 'e-old-2',
          dateKey: twoDaysAgo,
          domain: 'reddit.com',
          action: 'continue',
        }),
      ],
    });

    expect(snapshot.dailySeries).toHaveLength(7);
    expect(snapshot.dailySeries[0]?.totalActiveMs).toBe(0);
    expect(snapshot.todayTopDomains.map((d) => d.domain)).toEqual(['docs.rs']);
    expect(snapshot.weekTopDomains.map((d) => d.domain)).toEqual([
      'reddit.com',
      'docs.rs',
    ]);
    expect(snapshot.weekTotals.leaveRatePct).toBe(50);
    expect(snapshot.todayTotals.productiveSharePct).toBe(100);
  });

  it('persists daily rollups via repository without baking live extra into storage', async () => {
    const repo = new InMemoryStorageRepository();
    const now = new Date(2026, 11, 23, 12, 0, 0).getTime();
    const todayKey = getLocalDateKey(now);

    await repo.upsertUsageSession(
      makeSession({
        id: 's-1',
        dateKey: todayKey,
        domain: 'youtube.com',
        categoryId: 'entertainment',
        activeDurationMs: 100_000,
      })
    );

    const snapshot = await repo.getOverviewSnapshot(7, now, {
      domain: 'youtube.com',
      categoryId: 'entertainment',
      ms: 25_000,
    });

    expect(snapshot.todaySummary.totalActiveMs).toBe(125_000);

    const persisted = await repo.getDailySummaries([todayKey]);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.totalActiveMs).toBe(100_000);
  });
});

describe('validated config import', () => {
  it('accepts a valid default config bundle', () => {
    const bundle = createDefaultConfigBundle();
    const result = parseConfigBundle(JSON.stringify(bundle));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.rules.length).toBe(bundle.rules.length);
      expect(result.data.settings.activeModeId).toBe('normal');
    }
  });

  it('rejects malformed JSON', () => {
    const result = parseConfigBundle('{not valid json');
    expect(result.ok).toBe(false);
  });

  it('rejects unknown category references inside rules', () => {
    const bundle = createDefaultConfigBundle();
    const firstRule = bundle.rules[0]!;
    bundle.rules[0] = { ...firstRule, categoryId: 'nonexistent' };
    const result = parseConfigBundle(JSON.stringify(bundle));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('nonexistent');
    }
  });

  it('rejects activeModeId that is missing from modes', () => {
    const bundle = createDefaultConfigBundle();
    bundle.settings.activeModeId = 'missing-mode';
    const result = parseConfigBundle(JSON.stringify(bundle));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('missing-mode');
    }
  });

  it('rejects unsupported future schemaVersion', () => {
    const bundle = createDefaultConfigBundle();
    const future = { ...bundle, schemaVersion: 99 };
    const result = parseConfigBundle(JSON.stringify(future));
    expect(result.ok).toBe(false);
  });

  it('replaces config cleanly in repository', async () => {
    const repo = new InMemoryStorageRepository();
    const bundle = createDefaultConfigBundle();
    bundle.rules = bundle.rules.slice(0, 2);
    bundle.settings.breathingDelaySec = 5;

    await repo.replaceConfig(bundle);
    const updated = await repo.getConfig();
    expect(updated.rules).toHaveLength(2);
    expect(updated.settings.breathingDelaySec).toBe(5);
  });
});

describe('Phase 3 behavioral analytics & Discord voice rollups', () => {
  it('separates Discord voice duration from active text browsing without double-counting', () => {
    const now = new Date(2026, 11, 23, 21, 15, 0).getTime();
    const todayKey = getLocalDateKey(now);
    const dateKeys = getRecentDateKeys(7, now);

    const snapshot = buildOverviewSnapshot({
      dateKeys,
      todayKey,
      categories: DEFAULT_CATEGORIES,
      sessions: [
        makeSession({
          id: 'dc-text',
          dateKey: todayKey,
          domain: 'discord.com',
          categoryId: 'communication',
          activeDurationMs: 20 * 60_000,
          startTime: now - 20 * 60_000,
        }),
        makeSession({
          id: 'dc-voice',
          dateKey: todayKey,
          domain: 'discord.com',
          categoryId: 'communication',
          subActivity: 'voice',
          activeDurationMs: 0,
          voiceDurationMs: 45 * 60_000,
          startTime: now - 45 * 60_000,
        }),
        makeSession({
          id: 'yt-shorts',
          dateKey: todayKey,
          domain: 'youtube.com',
          categoryId: 'entertainment',
          subActivity: '/shorts/*',
          activeDurationMs: 15 * 60_000,
          startTime: now,
        }),
      ],
      events: [
        makeEvent({
          id: 'ev-1',
          dateKey: todayKey,
          domain: 'youtube.com',
          action: 'continue',
          intentTag: 'Taking a break',
        }),
        makeEvent({
          id: 'ev-2',
          dateKey: todayKey,
          domain: 'youtube.com',
          action: 'continue',
        }),
        makeEvent({
          id: 'ev-3',
          dateKey: todayKey,
          domain: 'youtube.com',
          action: 'continue',
        }),
      ],
    });

    const discord = snapshot.weekTopDomains.find((d) => d.domain === 'discord.com');
    expect(discord?.activeMs).toBe(20 * 60_000);
    expect(discord?.voiceMs).toBe(45 * 60_000);
    expect(discord?.subBreakdown?.voice).toBe(45 * 60_000);
    expect(discord?.subBreakdown?.text).toBe(20 * 60_000);
    expect(snapshot.weekTotals.totalActiveMs).toBe(35 * 60_000);
    expect(snapshot.weekTotals.totalVoiceMs).toBe(45 * 60_000);

    expect(snapshot.hourlyDriftMs[21]).toBe(15 * 60_000);
    expect(snapshot.intentBreakdown['Taking a break']).toBe(1);
    expect(snapshot.intentBreakdown.Untagged).toBe(2);

    const tipIds = snapshot.strategyTips.map((t) => t.id);
    expect(tipIds).toContain('tip-snooze');
    expect(tipIds).toContain('tip-shorts');
    expect(tipIds).toContain('tip-discord-voice');
    expect(tipIds).toContain('tip-peak-hour');

    const md = formatWeeklyDigestMarkdown(snapshot);
    expect(md).toContain('# Offset Weekly Digest');
    expect(md).toContain('45 min voice');
    expect(md).toContain('## Strategy Tips');

    // Check actionable tip actions
    const snoozeTip = snapshot.strategyTips.find((t) => t.id === 'tip-snooze');
    expect(snoozeTip?.action?.type).toBe('tighten_rule');
    const peakTip = snapshot.strategyTips.find((t) => t.id === 'tip-peak-hour');
    expect(peakTip?.action?.type).toBe('create_night_schedule');
  });

  it('computes week-over-week distracting delta against previous 7 days', () => {
    const now = new Date(2026, 11, 23, 12, 0, 0).getTime();
    const allKeys = getRecentDateKeys(14, now);
    const prevKeys = allKeys.slice(0, 7);
    const currKeys = allKeys.slice(7);

    const snapshot = buildOverviewSnapshot({
      dateKeys: currKeys,
      previousDateKeys: prevKeys,
      todayKey: getLocalDateKey(now),
      categories: DEFAULT_CATEGORIES,
      sessions: [
        makeSession({
          id: 'prev-1',
          dateKey: prevKeys[2]!,
          domain: 'youtube.com',
          categoryId: 'entertainment',
          activeDurationMs: 100_000,
        }),
        makeSession({
          id: 'curr-1',
          dateKey: currKeys[4]!,
          domain: 'youtube.com',
          categoryId: 'entertainment',
          activeDurationMs: 75_000,
        }),
      ],
      events: [],
    });

    expect(snapshot.weekDelta.prevDistractingMs).toBe(100_000);
    expect(snapshot.weekDelta.distractingDeltaPct).toBe(-25);
  });

  it('computes escapeTriggers, trueRecoveryRatePct, and longestCleanStreakMs', () => {
    const now = new Date(2026, 11, 23, 14, 0, 0).getTime();
    const todayKey = getLocalDateKey(now);
    const dateKeys = getRecentDateKeys(7, now);

    const snapshot = buildOverviewSnapshot({
      dateKeys,
      todayKey,
      categories: DEFAULT_CATEGORIES,
      sessions: [
        makeSession({
          id: 'w-1',
          dateKey: todayKey,
          domain: 'github.com',
          categoryId: 'work',
          activeDurationMs: 25 * 60_000,
          startTime: now - 60 * 60_000,
        }),
        makeSession({
          id: 'd-1',
          dateKey: todayKey,
          domain: 'instagram.com',
          categoryId: 'social',
          precedingDomain: 'github.com',
          activeDurationMs: 5 * 60_000,
          startTime: now - 35 * 60_000,
        }),
        // Relapse within 5m of ev-1
        makeSession({
          id: 'd-2',
          dateKey: todayKey,
          domain: 'reddit.com',
          categoryId: 'social',
          precedingDomain: 'github.com',
          activeDurationMs: 3 * 60_000,
          startTime: now - 28 * 60_000,
        }),
        makeSession({
          id: 'w-2',
          dateKey: todayKey,
          domain: 'tryhackme.com',
          categoryId: 'work',
          activeDurationMs: 40 * 60_000,
          startTime: now - 20 * 60_000,
        }),
      ],
      events: [
        // Relapsed (d-2 starts 2m after leave)
        makeEvent({
          id: 'ev-1',
          dateKey: todayKey,
          domain: 'instagram.com',
          action: 'leave',
          timestamp: now - 30 * 60_000,
        }),
        // True recovery (no distracting session within 15m)
        makeEvent({
          id: 'ev-2',
          dateKey: todayKey,
          domain: 'reddit.com',
          action: 'break',
          timestamp: now - 25 * 60_000,
        }),
      ],
    });

    expect(snapshot.longestCleanStreakMs).toBe(40 * 60_000);
    expect(snapshot.trueRecoveryRatePct).toBe(50);
    expect(snapshot.escapeTriggers).toHaveLength(2);
    expect(snapshot.escapeTriggers[0]?.fromDomain).toBe('github.com');
  });
});
