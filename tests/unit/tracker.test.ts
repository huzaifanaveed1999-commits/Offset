import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { InMemoryStorageRepository } from '@/core/storage/repository';
import {
  TrackerEngine,
  type ActiveTabSnapshot,
  type TrackerDeps,
} from '@/core/tracker/engine';
import type { ShowInterruptionPayload } from '@/core/types';
import { getLocalDateKey } from '@/core/utils/time';

function createHarness(initialNow = 1766400000000) {
  let now = initialNow;
  let scheduledInterruptAt: number | null = null;
  let activeTab: ActiveTabSnapshot | null = null;
  let idleState: 'active' | 'idle' | 'locked' = 'active';
  let seq = 0;

  const shownInterruptions: Array<{
    tabId: number;
    payload: ShowInterruptionPayload;
  }> = [];
  const closedInterruptions: Array<{ tabId: number; id: string }> = [];
  const leftTabs: Array<{ tabId: number; domain: string }> = [];
  const breakTabs: Array<{ tabId: number; domain: string; durationSec: number }> =
    [];
  const fallbackNotifs: ShowInterruptionPayload[] = [];

  const storage = new InMemoryStorageRepository();

  const makeDeps = (): TrackerDeps => ({
    storage,
    clock: { now: () => now },
    idGenerator: () => `id-${++seq}`,
    alarms: {
      async scheduleInterrupt(whenMs: number) {
        scheduledInterruptAt = whenMs;
      },
      async clearInterrupt() {
        scheduledInterruptAt = null;
      },
    },
    notifier: {
      async showInterruption(tabId, payload) {
        shownInterruptions.push({ tabId, payload });
        return true;
      },
      async closeInterruption(tabId, interruptionId) {
        closedInterruptions.push({ tabId, id: interruptionId });
      },
      async showFallbackNotification(payload) {
        fallbackNotifs.push(payload);
      },
      async leaveTab(tabId, domain) {
        leftTabs.push({ tabId, domain });
      },
      async openBreakPage(tabId, domain, durationSec) {
        breakTabs.push({ tabId, domain, durationSec });
      },
    },
    tabInspector: {
      async getActiveFocusedTab() {
        return activeTab;
      },
      async getIdleState() {
        return idleState;
      },
    },
  });

  const engine = new TrackerEngine(makeDeps());

  return {
    storage,
    engine,
    recreateEngine: () => new TrackerEngine(makeDeps()),
    advance: (ms: number) => {
      now += ms;
    },
    getNow: () => now,
    getScheduledAt: () => scheduledInterruptAt,
    setActiveTab: (tab: ActiveTabSnapshot | null) => {
      activeTab = tab;
    },
    setIdleState: (s: 'active' | 'idle' | 'locked') => {
      idleState = s;
    },
    shownInterruptions,
    closedInterruptions,
    leftTabs,
    breakTabs,
    fallbackNotifs,
  };
}

describe('TrackerEngine', () => {
  it('tracks active time accurately across tab switches and persists UsageSession', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=1' };
    h.setActiveTab(ytTab);

    await h.engine.syncActiveTab({ ...ytTab, focused: true });
    expect(h.getScheduledAt()).toBe(h.getNow() + 900_000);

    // Spend 40 seconds on YouTube, then switch to Reddit
    h.advance(40_000);
    const redditTab = { tabId: 2, windowId: 10, url: 'https://reddit.com/r/programming' };
    h.setActiveTab(redditTab);
    await h.engine.syncActiveTab({ ...redditTab, focused: true });

    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    const ytSession = sessions.find((s) => s.domain === 'youtube.com');
    expect(ytSession?.activeDurationMs).toBe(40_000);
    expect(ytSession?.endTime).not.toBeNull();
    expect(h.getScheduledAt()).toBe(h.getNow() + 300_000);
  });

  it('pauses counting and clears alarm on window blur', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://instagram.com' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    h.advance(20_000);
    await h.engine.onWindowFocusChanged(false);
    expect(h.getScheduledAt()).toBeNull();

    // Advance 5 minutes while Chrome is unfocused — should NOT accumulate time.
    h.advance(300_000);
    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    expect(sessions[0]?.activeDurationMs).toBe(20_000);
  });

  it('subtracts idleThresholdSec when Chrome transitions to idle', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://reddit.com' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    // User active for 30s, then idle for 60s (idleThresholdSec = 60) -> total 90s elapsed
    h.advance(90_000);
    await h.engine.onIdleStateChanged('idle');

    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    expect(sessions[0]?.activeDurationMs).toBe(30_000);
    expect(h.getScheduledAt()).toBeNull();
  });

  it('clamps huge laptop-sleep deltas to zero and closes stale session', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://youtube.com/watch?v=1' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    const startTime = h.getNow();
    h.advance(30_000);
    await h.engine.onHeartbeat();

    // Simulate laptop sleeping for 3 hours
    h.advance(3 * 60 * 60 * 1000);
    await h.engine.onHeartbeat();

    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(startTime)
    );
    expect(sessions[0]?.activeDurationMs).toBe(30_000);
    expect(sessions[0]?.endTime).toBe(startTime + 30_000);
  });

  it('survives simulated MV3 service worker termination and restart', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://reddit.com' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    h.advance(120_000);
    await h.engine.onHeartbeat();

    // Kill service worker completely — instantiate brand new TrackerEngine
    const restartedEngine = h.recreateEngine();
    h.advance(180_000); // total 300s = 5 min Reddit limit
    await restartedEngine.onInterruptAlarm();

    expect(h.shownInterruptions).toHaveLength(1);
    expect(h.shownInterruptions[0]?.payload.domain).toBe('reddit.com');
    expect(h.shownInterruptions[0]?.payload.elapsedMs).toBe(300_000);
    expect(h.shownInterruptions[0]?.payload.stage).toBe('modal');
  });

  it('deduplicates repeated interrupt alarms while an overlay is open', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://instagram.com' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    h.advance(300_000);
    await h.engine.onInterruptAlarm();
    await h.engine.onInterruptAlarm();

    expect(h.shownInterruptions).toHaveLength(1);
  });

  it('escalates through Floating -> Modal -> Veil across snoozes and records actions', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://instagram.com' }; // maxSnoozes = 2, snooze = 180s
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    // Trigger 1: Modal (screen-blocking check-in)
    h.advance(300_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions[0]?.payload.stage).toBe('modal');

    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'continue',
    });

    // Trigger 2: Modal
    h.advance(180_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions[1]?.payload.stage).toBe('modal');

    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[1]!.payload.interruptionId,
      action: 'continue',
      intentTag: 'Quick lookup',
    });

    // Trigger 3: Veil (snooze limit reached: snoozeCount === maxSnoozes === 2)
    h.advance(180_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions[2]?.payload.stage).toBe('veil');

    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[2]!.payload.interruptionId,
      action: 'leave',
    });

    expect(h.leftTabs).toEqual([{ tabId: 1, domain: 'instagram.com' }]);

    const events = await h.storage.getInterruptionEventsByDate(
      getLocalDateKey(h.getNow())
    );
    expect(events.map((e) => e.action)).toEqual(['continue', 'continue', 'leave']);
  });

  it('handles break and intentional actions cleanly', async () => {
    const h = createHarness();
    const tab = { tabId: 5, windowId: 10, url: 'https://x.com/home' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    h.advance(300_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'intentional',
      customDurationSec: 1800,
    });
    expect(h.getScheduledAt()).toBeNull();

    // Advance 10 minutes — still within 30m exception, so no interrupt fires
    h.advance(600_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(1);

    // Switch to TikTok and take a 5-min break
    const tt = { tabId: 6, windowId: 10, url: 'https://tiktok.com' };
    h.setActiveTab(tt);
    await h.engine.syncActiveTab({ ...tt, focused: true });
    h.advance(300_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[1]!.payload.interruptionId,
      action: 'break',
      customDurationSec: 300,
    });
    expect(h.breakTabs).toEqual([
      { tabId: 6, domain: 'tiktok.com', durationSec: 300 },
    ]);
  });

  it('switches rules immediately on YouTube SPA navigation Watch -> Shorts', async () => {
    const h = createHarness();
    const watchTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=lecture' };
    h.setActiveTab(watchTab);
    await h.engine.syncActiveTab({ ...watchTab, focused: true });
    expect(h.getScheduledAt()).toBe(h.getNow() + 900_000);

    h.advance(60_000);
    const shortsTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/shorts/abc123' };
    h.setActiveTab(shortsTab);
    await h.engine.syncActiveTab({ ...shortsTab, focused: true });
    // Shorts interval is 180s (3 min)
    expect(h.getScheduledAt()).toBe(h.getNow() + 180_000);
  });

  it('closes orphaned sessions on browser startup', async () => {
    const h = createHarness();
    await h.storage.upsertUsageSession({
      id: 'orphan-1',
      dateKey: getLocalDateKey(h.getNow()),
      domain: 'reddit.com',
      categoryId: 'social',
      modeId: 'normal',
      ruleId: 'rule-reddit',
      startTime: h.getNow() - 120_000,
      endTime: null,
      lastCheckpointAt: h.getNow() - 60_000,
      activeDurationMs: 60_000,
      interruptionCount: 0,
    });

    await h.engine.onBrowserStartup();
    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    expect(sessions[0]?.endTime).toBe(h.getNow() - 60_000);
  });

  it('clamps and suppresses stale interruption when onInterruptAlarm wakes hours late after sleep', async () => {
    const h = createHarness();
    const tab = { tabId: 1, windowId: 10, url: 'https://reddit.com' };
    h.setActiveTab(tab);
    await h.engine.syncActiveTab({ ...tab, focused: true });

    const startTime = h.getNow();
    h.advance(3 * 60 * 60 * 1000);
    await h.engine.onInterruptAlarm();

    expect(h.shownInterruptions).toHaveLength(0);
    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(startTime)
    );
    expect(sessions[0]?.activeDurationMs).toBe(0);
    expect(sessions[0]?.endTime).toBe(startTime);
  });

  it('preserves cumulative time across tab switches so returning to YouTube does not reset the timer', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=abc' };
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    // Spend 5 minutes on YouTube (15m limit)
    h.advance(5 * 60_000);
    const discordTab = { tabId: 2, windowId: 10, url: 'https://discord.com/channels/@me' };
    h.setActiveTab(discordTab);
    await h.engine.syncActiveTab({ ...discordTab, focused: true });

    // Spend 20s on Discord, then return to YouTube
    h.advance(20_000);
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    // Should only have 10 minutes left, NOT 15 minutes!
    expect(h.getScheduledAt()).toBe(h.getNow() + 10 * 60_000);

    h.advance(10 * 60_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(1);
    expect(h.shownInterruptions[0]?.payload.domain).toBe('youtube.com');
    expect(h.shownInterruptions[0]?.payload.elapsedMs).toBe(15 * 60_000);
    expect(h.shownInterruptions[0]?.payload.stage).toBe('modal');
  });

  it('preserves snooze count and remaining snooze window across tab switches', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=xyz' };
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    h.advance(15 * 60_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'continue',
    });

    // Switch away after 1m of the 5m snooze, then return
    h.advance(60_000);
    const docsTab = { tabId: 3, windowId: 10, url: 'https://example.com' };
    h.setActiveTab(docsTab);
    await h.engine.syncActiveTab({ ...docsTab, focused: true });

    h.advance(10_000);
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    // 4 minutes left on the snooze
    expect(h.getScheduledAt()).toBe(h.getNow() + 4 * 60_000);

    h.advance(4 * 60_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(2);
    expect(h.shownInterruptions[1]?.payload.stage).toBe('modal');
  });

  it('keeps tracking and fires interruption during idle on audible YouTube tabs, but pauses when locked', async () => {
    const h = createHarness();
    const ytTab = {
      tabId: 1,
      windowId: 10,
      url: 'https://www.youtube.com/watch?v=longvideo',
      audible: true,
    };
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    // Chrome reports idle after 60s of no mouse/keyboard movement while watching video
    h.setIdleState('idle');
    h.advance(60_000);
    await h.engine.onIdleStateChanged('idle');

    // Should still be scheduled (NOT paused/reset)
    expect(h.getScheduledAt()).not.toBeNull();

    // Advance remaining 14 minutes — alarm fires even though idleState is 'idle'
    h.advance(14 * 60_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(1);
    expect(h.shownInterruptions[0]?.payload.domain).toBe('youtube.com');

    // OS lock screen must still pause even if tab is audible
    h.setIdleState('locked');
    await h.engine.onIdleStateChanged('locked');
    expect(h.getScheduledAt()).toBeNull();
  });

  it('preserves accumulated timer across pauseMonitoring and immediate resumeMonitoring', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=1' };
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    // Spend 10 minutes on YouTube, pause, then immediately resume
    h.advance(10 * 60_000);
    await h.engine.pauseMonitoring(15 * 60_000);
    expect(h.getScheduledAt()).toBeNull();

    await h.engine.resumeMonitoring();
    // Should only have 5 minutes left, NOT 15!
    expect(h.getScheduledAt()).toBe(h.getNow() + 5 * 60_000);
  });

  it('enforces 3-minute re-entry cooldown and preserves snoozeCount after Leave', async () => {
    const h = createHarness();
    const igTab = { tabId: 1, windowId: 10, url: 'https://instagram.com' }; // maxSnoozes = 2
    h.setActiveTab(igTab);
    await h.engine.syncActiveTab({ ...igTab, focused: true });

    // Reach Stage 2 (snoozeCount = 1)
    h.advance(300_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'continue',
    });
    h.advance(180_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions[1]?.payload.stage).toBe('modal');

    // Click Leave, then immediately reopen Instagram 10 seconds later
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[1]!.payload.interruptionId,
      action: 'leave',
    });
    h.advance(10_000);
    await h.engine.syncActiveTab({ ...igTab, focused: true });

    // Should trigger 15s re-entry check-in at Modal (NOT a fresh 5m Floating widget)
    expect(h.getScheduledAt()).toBe(h.getNow() + 15_000);
    h.advance(15_000);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions[2]?.payload.stage).toBe('modal');
  });

  it('scopes intentional override on YouTube watch page so /shorts/* stays guarded', async () => {
    const h = createHarness();
    const watchTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=lecture' };
    h.setActiveTab(watchTab);
    await h.engine.syncActiveTab({ ...watchTab, focused: true });

    h.advance(15 * 60_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'intentional',
      customDurationSec: 1800,
    });

    const cfg = await h.storage.getConfig();
    expect(cfg.tempExceptions[0]?.urlPattern).toBe('/watch*');

    // Navigating to /shorts/ must NOT be whitelisted
    const shortsTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/shorts/xyz' };
    h.setActiveTab(shortsTab);
    await h.engine.syncActiveTab({ ...shortsTab, focused: true });
    expect(h.getScheduledAt()).toBe(h.getNow() + 180_000);
  });

  it('clears activeInterruptionId and reschedules retry if showInterruption fails', async () => {
    const storage = new InMemoryStorageRepository();
    let now = 1766400000000;
    let scheduledAt: number | null = null;
    let fallbackCount = 0;
    let renderCalls = 0;
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.reddit.com' };

    const engine = new TrackerEngine({
      storage,
      clock: { now: () => now },
      alarms: {
        async scheduleInterrupt(whenMs) {
          scheduledAt = whenMs;
        },
        async clearInterrupt() {
          scheduledAt = null;
        },
      },
      notifier: {
        async showInterruption() {
          renderCalls += 1;
          return false; // simulate stale tab without content script
        },
        async closeInterruption() {},
        async showFallbackNotification() {
          fallbackCount += 1;
        },
        async leaveTab() {},
        async openBreakPage() {},
      },
      tabInspector: {
        async getActiveFocusedTab() {
          return ytTab;
        },
        async getIdleState() {
          return 'active';
        },
      },
    });

    await engine.syncActiveTab({ ...ytTab, focused: true });
    now += 300_000;
    await engine.onInterruptAlarm();

    expect(renderCalls).toBe(1);
    expect(fallbackCount).toBe(1);
    expect(scheduledAt).toBe(now + 180_000);

    const state = await storage.getTrackingState();
    expect(state.activeInterruptionId).toBeNull();
  });

  it('does not double-count IndexedDB activeDurationMs across tab switches', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=1' };
    const discordTab = { tabId: 2, windowId: 10, url: 'https://discord.com/channels/@me' };

    // 5m on YouTube
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });
    h.advance(5 * 60_000);

    // 1m on Discord
    h.setActiveTab(discordTab);
    await h.engine.syncActiveTab({ ...discordTab, focused: true });
    h.advance(60_000);

    // 4m more on YouTube (total YT should be 9m, NOT 5 + 9 = 14m!)
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });
    h.advance(4 * 60_000);
    await h.engine.onWindowFocusChanged(false);

    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    const ytTotal = sessions
      .filter((s) => s.domain === 'youtube.com')
      .reduce((sum, s) => sum + s.activeDurationMs, 0);
    expect(ytTotal).toBe(9 * 60_000);

    // Cumulative rule timer still remembers 9m, so returning schedules 6m left
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });
    expect(h.getScheduledAt()).toBe(h.getNow() + 6 * 60_000);
  });

  it('triggers cross-site global distraction pool when hopping across distracting sites', async () => {
    const h = createHarness();
    const hops = [
      { tabId: 1, windowId: 10, url: 'https://instagram.com' },
      { tabId: 2, windowId: 10, url: 'https://reddit.com' },
      { tabId: 3, windowId: 10, url: 'https://x.com' },
      { tabId: 4, windowId: 10, url: 'https://tiktok.com' },
      { tabId: 5, windowId: 10, url: 'https://www.youtube.com/watch?v=1' },
    ];

    for (const tab of hops) {
      h.setActiveTab(tab);
      await h.engine.syncActiveTab({ ...tab, focused: true });
      h.advance(3 * 60_000); // 3m each, strictly under every individual limit
    }

    // 5 * 3m = 15m combined distracting time hits the default 15m global distraction pool!
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(1);
    expect(h.shownInterruptions[0]?.payload.triggeredByGlobalPool).toBe(true);
    expect(h.shownInterruptions[0]?.payload.domain).toBe('youtube.com');
  });

  it('tracks lastProductiveTab and invokes notifier.returnToTab on Leave with returnToProductiveTab', async () => {
    const storage = new InMemoryStorageRepository();
    let now = 1766400000000;
    let activeTab: ActiveTabSnapshot | null = null;
    const returnedTo: Array<{ targetTabId: number; currentTabId: number; domain: string }> = [];
    const shown: ShowInterruptionPayload[] = [];
    let seq = 0;

    const engine = new TrackerEngine({
      storage,
      clock: { now: () => now },
      idGenerator: () => `p-${++seq}`,
      alarms: {
        async scheduleInterrupt() {},
        async clearInterrupt() {},
      },
      notifier: {
        async showInterruption(_tabId, payload) {
          shown.push(payload);
          return true;
        },
        async closeInterruption() {},
        async showFallbackNotification() {},
        async leaveTab() {},
        async openBreakPage() {},
        async returnToTab(targetTabId, currentTabId, domain) {
          returnedTo.push({ targetTabId, currentTabId, domain });
          return true;
        },
      },
      tabInspector: {
        async getActiveFocusedTab() {
          return activeTab;
        },
        async getIdleState() {
          return 'active';
        },
      },
    });

    // Visit productive tab first
    const docsTab = {
      tabId: 42,
      windowId: 10,
      url: 'https://tryhackme.com/room/activerecon',
      title: 'TryHackMe',
    };
    activeTab = docsTab;
    await engine.syncActiveTab({ ...docsTab, focused: true });

    // Drift to Reddit
    const redditTab = { tabId: 99, windowId: 10, url: 'https://reddit.com' };
    activeTab = redditTab;
    await engine.syncActiveTab({ ...redditTab, focused: true });

    now += 300_000;
    await engine.onInterruptAlarm();
    expect(shown[0]?.returnTab).toEqual({
      tabId: 42,
      domain: 'tryhackme.com',
      title: 'TryHackMe',
    });

    await engine.handleInterruptionAction({
      interruptionId: shown[0]!.interruptionId,
      action: 'leave',
      returnToProductiveTab: true,
    });
    expect(returnedTo).toEqual([
      { targetTabId: 42, currentTabId: 99, domain: 'reddit.com' },
    ]);
  });

  it('preserves active snooze window when onRulesUpdated runs', async () => {
    const h = createHarness();
    const ytTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=1' };
    h.setActiveTab(ytTab);
    await h.engine.syncActiveTab({ ...ytTab, focused: true });

    h.advance(15 * 60_000);
    await h.engine.onInterruptAlarm();
    await h.engine.handleInterruptionAction({
      interruptionId: h.shownInterruptions[0]!.payload.interruptionId,
      action: 'continue',
    });

    const expectedAlarm = h.getScheduledAt();
    // Advance 60s into the 5m snooze and trigger onRulesUpdated
    h.advance(60_000);
    await h.engine.onRulesUpdated();

    expect(h.getScheduledAt()).toBe(expectedAlarm);
  });

  it('scopes addTempException to current pathname when called without explicit urlPattern', async () => {
    const h = createHarness();
    const watchTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/watch?v=study' };
    h.setActiveTab(watchTab);
    await h.engine.syncActiveTab({ ...watchTab, focused: true });

    const exc = await h.engine.addTempException('youtube.com', 30 * 60_000, 'Popup');
    expect(exc.urlPattern).toBe('/watch*');

    // /shorts/* must still trigger rules!
    const shortsTab = { tabId: 1, windowId: 10, url: 'https://www.youtube.com/shorts/scroll' };
    h.setActiveTab(shortsTab);
    await h.engine.syncActiveTab({ ...shortsTab, focused: true });
    expect(h.getScheduledAt()).toBe(h.getNow() + 180_000);
  });

  it('hard-blocks blockInFocus sites immediately with focus_block stage in Focus mode', async () => {
    const h = createHarness();
    await h.engine.setActiveMode('focus');

    const igTab = { tabId: 1, windowId: 10, url: 'https://instagram.com' };
    h.setActiveTab(igTab);
    await h.engine.syncActiveTab({ ...igTab, focused: true });

    // Scheduled almost immediately (within 1s)
    expect(h.getScheduledAt()).not.toBeNull();
    expect((h.getScheduledAt() ?? 0) - h.getNow()).toBeLessThanOrEqual(500);

    h.advance(300);
    await h.engine.onInterruptAlarm();
    expect(h.shownInterruptions).toHaveLength(1);
    expect(h.shownInterruptions[0]?.payload.stage).toBe('focus_block');
    expect(h.shownInterruptions[0]?.payload.domain).toBe('instagram.com');
  });

  it('suppresses interruptions in Free Time while still tracking cumulative active duration', async () => {
    const h = createHarness();
    await h.engine.setActiveMode('free_time');

    const discordTab = { tabId: 1, windowId: 10, url: 'https://discord.com/channels/@me' };
    h.setActiveTab(discordTab);
    await h.engine.syncActiveTab({ ...discordTab, focused: true });
    expect(h.getScheduledAt()).toBeNull();

    // Spend 12 minutes in Free Time (with 1-min MV3 heartbeats) -> no interruption, time still recorded!
    for (let i = 0; i < 12; i += 1) {
      h.advance(60_000);
      await h.engine.onHeartbeat();
    }
    await h.engine.onWindowFocusChanged(false);

    expect(h.shownInterruptions).toHaveLength(0);
    const totals = await h.storage.getDomainTotals('discord.com', h.getNow());
    expect(totals.todayMs).toBe(12 * 60_000);
    expect(totals.weekMs).toBe(12 * 60_000);
  });

  it('starts a timed Focus Sprint and auto-reverts to Balanced after expiry', async () => {
    const h = createHarness();
    const { endsAt } = await h.engine.startFocusSprint(15 * 60_000, 'Finish lab notes');
    expect(endsAt).toBe(h.getNow() + 15 * 60_000);

    const cfgDuring = await h.storage.getConfig();
    expect(cfgDuring.settings.activeModeId).toBe('focus');
    expect(cfgDuring.settings.focusAnchor).toBe('Finish lab notes');

    // Advance past sprint expiry -> heartbeat auto-reverts to Balanced ('normal')
    h.advance(16 * 60_000);
    await h.engine.onHeartbeat();

    const cfgAfter = await h.storage.getConfig();
    expect(cfgAfter.settings.activeModeId).toBe('normal');
    expect(cfgAfter.settings.focusSprintEndsAt).toBeNull();
  });

  it('stamps precedingDomain when drifting from a work tab to a distracting tab', async () => {
    const h = createHarness();
    const workTab = { tabId: 1, windowId: 10, url: 'https://github.com/org/repo' };
    h.setActiveTab(workTab);
    await h.engine.syncActiveTab({ ...workTab, focused: true });
    h.advance(60_000);

    const igTab = { tabId: 2, windowId: 10, url: 'https://instagram.com' };
    h.setActiveTab(igTab);
    await h.engine.syncActiveTab({ ...igTab, focused: true });
    h.advance(30_000);
    await h.engine.onWindowFocusChanged(false);

    const sessions = await h.storage.getUsageSessionsByDate(
      getLocalDateKey(h.getNow())
    );
    const igSession = sessions.find((s) => s.domain === 'instagram.com');
    expect(igSession?.precedingDomain).toBe('github.com');
  });
});
