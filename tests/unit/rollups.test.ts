import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  buildDailySummary,
  buildOverviewSnapshot,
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
    startTime: overrides.startTime ?? 1000,
    endTime: overrides.endTime ?? 61000,
    lastCheckpointAt: overrides.lastCheckpointAt ?? 61000,
    activeDurationMs: overrides.activeDurationMs ?? 60_000,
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
