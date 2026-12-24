import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOCUS_MODES,
  DEFAULT_MODE_OVERRIDES,
  DEFAULT_SETTINGS,
  DEFAULT_WEBSITE_RULES,
} from '@/core/defaults';
import {
  matchesDomain,
  matchesGlobPattern,
  normalizeDomainInput,
  parseTrackableUrl,
  resolveEffectiveRule,
  resolveScheduledModeId,
} from '@/core/rules/matcher';
import type { ScheduleRule, TempException, WebsiteRule } from '@/core/types';

const NOW = 1766400000000;

describe('parseTrackableUrl', () => {
  it('ignores non-http(s) and malformed URLs', () => {
    expect(parseTrackableUrl(undefined)).toBeNull();
    expect(parseTrackableUrl('')).toBeNull();
    expect(parseTrackableUrl('not-a-url')).toBeNull();
    expect(parseTrackableUrl('chrome://extensions')).toBeNull();
    expect(parseTrackableUrl('chrome-extension://abc/dashboard.html')).toBeNull();
    expect(parseTrackableUrl('about:blank')).toBeNull();
    expect(parseTrackableUrl('file:///etc/hosts')).toBeNull();
  });

  it('normalizes uppercase hostnames and strips leading www.', () => {
    const parsed = parseTrackableUrl(
      'https://WWW.YouTube.com/watch?v=dQw4w9WgXcQ'
    );
    expect(parsed).toEqual({
      hostname: 'youtube.com',
      pathname: '/watch',
      search: '?v=dQw4w9WgXcQ',
      pathnameAndSearch: '/watch?v=dQw4w9WgXcQ',
      fullUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
  });
});

describe('normalizeDomainInput', () => {
  it('extracts normalized hostname from URLs and bare domains', () => {
    expect(normalizeDomainInput('https://www.YouTube.com/watch?v=123')).toBe(
      'youtube.com'
    );
    expect(normalizeDomainInput('www.reddit.com')).toBe('reddit.com');
    expect(normalizeDomainInput('  X.COM/home  ')).toBe('x.com');
    expect(normalizeDomainInput('http://127.0.0.1:4123/test')).toBe(
      '127.0.0.1'
    );
  });
});

describe('matchesDomain & matchesGlobPattern', () => {
  it('distinguishes exact domain vs subdomain matches', () => {
    expect(matchesDomain('youtube.com', 'youtube.com')).toBe('exact');
    expect(matchesDomain('m.youtube.com', 'youtube.com')).toBe('subdomain');
    expect(matchesDomain('notyoutube.com', 'youtube.com')).toBeNull();
  });

  it('matches wildcard path globs safely without regex injection', () => {
    expect(matchesGlobPattern('/shorts/abc123', '/shorts/*')).toBe(true);
    expect(matchesGlobPattern('/watch?v=abc', '/shorts/*')).toBe(false);
    expect(matchesGlobPattern('/r/programming/hot', '/r/programming*')).toBe(
      true
    );
    expect(matchesGlobPattern('/watch?v=1.2', '/watch?v=1.2')).toBe(true);
    expect(matchesGlobPattern('/watchXv=1a2', '/watch?v=1.2')).toBe(false);
  });
});

describe('resolveEffectiveRule', () => {
  it('ranks URL pattern specificity above domain-wide rules', () => {
    const watch = resolveEffectiveRule({
      url: 'https://www.youtube.com/watch?v=abc',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: DEFAULT_MODE_OVERRIDES,
      exceptions: [],
      settings: DEFAULT_SETTINGS,
      now: NOW,
    });
    expect(watch?.rule?.id).toBe('rule-youtube');
    expect(watch?.effectiveIntervalSec).toBe(900);

    const shorts = resolveEffectiveRule({
      url: 'https://www.youtube.com/shorts/xyz789',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: DEFAULT_MODE_OVERRIDES,
      exceptions: [],
      settings: DEFAULT_SETTINGS,
      now: NOW,
    });
    expect(shorts?.rule?.id).toBe('rule-youtube-shorts');
    expect(shorts?.effectiveIntervalSec).toBe(180);
    expect(shorts?.matchedPattern).toBe('/shorts/*');
  });

  it('skips disabled rules', () => {
    const rules: WebsiteRule[] = DEFAULT_WEBSITE_RULES.map((r) =>
      r.id === 'rule-reddit' ? { ...r, enabled: false } : r
    );
    const resolved = resolveEffectiveRule({
      url: 'https://reddit.com/r/typescript',
      rules,
      modes: DEFAULT_FOCUS_MODES,
      overrides: [],
      exceptions: [],
      settings: DEFAULT_SETTINGS,
      now: NOW,
    });
    expect(resolved?.rule).toBeNull();
    expect(resolved?.shouldInterrupt).toBe(false);
    expect(resolved?.categoryId).toBe('neutral');
  });

  it('applies 3-state protection modes: Balanced 1x, Focus 0.5x, Free Time suppresses interruptions while keeping category', () => {
    // Balanced (normal, 1x) keeps YouTube at 900s
    const inBalanced = resolveEffectiveRule({
      url: 'https://youtube.com/watch?v=1',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: DEFAULT_MODE_OVERRIDES,
      exceptions: [],
      settings: { ...DEFAULT_SETTINGS, activeModeId: 'normal' },
      now: NOW,
    });
    expect(inBalanced?.effectiveIntervalSec).toBe(900);
    expect(inBalanced?.shouldInterrupt).toBe(true);

    // Focus mode (0.5x) halves YouTube from 900s to 450s
    const inFocus = resolveEffectiveRule({
      url: 'https://youtube.com/watch?v=1',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: DEFAULT_MODE_OVERRIDES,
      exceptions: [],
      settings: { ...DEFAULT_SETTINGS, activeModeId: 'focus' },
      now: NOW,
    });
    expect(inFocus?.effectiveIntervalSec).toBe(450);
    expect(inFocus?.shouldInterrupt).toBe(true);

    // Free Time disables interruptions while still preserving rule/category for passive timer
    const inFreeTime = resolveEffectiveRule({
      url: 'https://instagram.com',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: DEFAULT_MODE_OVERRIDES,
      exceptions: [],
      settings: { ...DEFAULT_SETTINGS, activeModeId: 'free_time' },
      now: NOW,
    });
    expect(inFreeTime?.rule?.id).toBe('rule-instagram');
    expect(inFreeTime?.shouldInterrupt).toBe(false);
    expect(inFreeTime?.effectiveIntervalSec).toBeNull();
    expect(inFreeTime?.categoryId).toBe('social');

    // Explicit mode overrides still work when supplied
    const withOverride = resolveEffectiveRule({
      url: 'https://youtube.com/watch?v=lecture',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: [
        {
          id: 'ovr-1',
          modeId: 'focus',
          ruleId: 'rule-youtube',
          intervalSec: 1200,
        },
      ],
      exceptions: [],
      settings: { ...DEFAULT_SETTINGS, activeModeId: 'focus' },
      now: NOW,
    });
    expect(withOverride?.effectiveIntervalSec).toBe(1200);
  });

  it('suppresses interruption for active TempException and stops suppressing once expired', () => {
    const exc: TempException = {
      id: 'exc-1',
      domain: 'youtube.com',
      reason: 'Lecture',
      createdAt: NOW - 60_000,
      expiresAt: NOW + 60_000,
    };

    const during = resolveEffectiveRule({
      url: 'https://youtube.com/watch?v=lecture',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: [],
      exceptions: [exc],
      settings: DEFAULT_SETTINGS,
      now: NOW,
    });
    expect(during?.rule?.id).toBe('rule-youtube');
    expect(during?.shouldInterrupt).toBe(false);
    expect(during?.suppressedByException?.id).toBe('exc-1');
    expect(during?.categoryId).toBe('entertainment');

    const after = resolveEffectiveRule({
      url: 'https://youtube.com/watch?v=lecture',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: [],
      exceptions: [exc],
      settings: DEFAULT_SETTINGS,
      now: NOW + 120_000,
    });
    expect(after?.shouldInterrupt).toBe(true);
    expect(after?.suppressedByException).toBeNull();
  });

  it('uses global default interval for unlisted domains when trackUnlistedSites is enabled', () => {
    const resolved = resolveEffectiveRule({
      url: 'https://news.ycombinator.com',
      rules: DEFAULT_WEBSITE_RULES,
      modes: DEFAULT_FOCUS_MODES,
      overrides: [],
      exceptions: [],
      settings: {
        ...DEFAULT_SETTINGS,
        trackUnlistedSites: true,
        globalDefaultIntervalSec: 600,
      },
      now: NOW,
    });
    expect(resolved?.rule).toBeNull();
    expect(resolved?.isUnlistedFallback).toBe(true);
    expect(resolved?.shouldInterrupt).toBe(true);
    expect(resolved?.effectiveIntervalSec).toBe(600);
  });
});

describe('resolveScheduledModeId', () => {
  const schedules: ScheduleRule[] = [
    {
      id: 's-morning',
      name: 'Morning Focus',
      modeId: 'focus',
      daysOfWeek: [1, 2, 3, 4, 5],
      startTime: '09:00',
      endTime: '13:00',
      enabled: true,
      priority: 1,
    },
    {
      id: 's-night',
      name: 'Late-Night Guard',
      modeId: 'focus',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startTime: '22:00',
      endTime: '02:00',
      enabled: true,
      priority: 1,
    },
    {
      id: 's-high',
      name: 'Exam Override',
      modeId: 'learning',
      daysOfWeek: [3],
      startTime: '10:00',
      endTime: '12:00',
      enabled: true,
      priority: 10,
    },
  ];

  it('matches daytime and overnight schedules and respects priority', () => {
    const wedMorning = new Date(2026, 11, 23, 9, 30, 0).getTime();
    expect(resolveScheduledModeId(schedules, DEFAULT_SETTINGS, wedMorning)).toBe(
      'focus'
    );

    const wedExam = new Date(2026, 11, 23, 10, 30, 0).getTime();
    expect(resolveScheduledModeId(schedules, DEFAULT_SETTINGS, wedExam)).toBe(
      'learning'
    );

    const lateNight = new Date(2026, 11, 23, 23, 15, 0).getTime();
    expect(resolveScheduledModeId(schedules, DEFAULT_SETTINGS, lateNight)).toBe(
      'focus'
    );
    const pastMidnight = new Date(2026, 11, 24, 1, 15, 0).getTime();
    expect(
      resolveScheduledModeId(schedules, DEFAULT_SETTINGS, pastMidnight)
    ).toBe('focus');

    const afternoon = new Date(2026, 11, 23, 15, 0, 0).getTime();
    expect(resolveScheduledModeId(schedules, DEFAULT_SETTINGS, afternoon)).toBeNull();
  });

  it('suppresses schedule switching when manualModeOverrideUntil is active', () => {
    const wedMorning = new Date(2026, 11, 23, 9, 30, 0).getTime();
    expect(
      resolveScheduledModeId(
        schedules,
        { ...DEFAULT_SETTINGS, manualModeOverrideUntil: wedMorning + 60_000 },
        wedMorning
      )
    ).toBeNull();
  });
});
