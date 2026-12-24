import { defineBackground } from 'wxt/utils/define-background';
import {
  normalizeDomainInput,
  parseTrackableUrl,
  resolveEffectiveRule,
} from '@/core/rules/matcher';
import { ChromeStorageRepository } from '@/core/storage/repository';
import { TrackerEngine } from '@/core/tracker/engine';
import type {
  HudPrefs,
  ShowInterruptionPayload,
  SiteTimerState,
} from '@/core/types';
import { getLocalDateKey } from '@/core/utils/time';
import type { BackgroundRequest, ContentMessage } from '@/messaging/protocol';

const ALARM_HEARTBEAT = 'offset:heartbeat';
const ALARM_INTERRUPT = 'offset:interrupt';
const VOICE_STATE_KEY = 'offset:discordVoice';

interface ActiveVoiceSession {
  tabId: number;
  sessionId: string;
  startedAt: number;
  lastCheckpointAt: number;
  accumulatedMs: number;
}

export default defineBackground(() => {
  const storage = new ChromeStorageRepository();
  const bouncerSnoozedUntilByDomain = new Map<string, number>();

  // Serialize all state-mutating lifecycle events so rapid tab/navigation events
  // cannot race on chrome.storage.session.
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  async function getActiveFocusedTab(): Promise<{
    tabId: number;
    windowId: number;
    url?: string;
    title?: string;
    audible?: boolean;
  } | null> {
    try {
      const win = await chrome.windows.getLastFocused({ populate: false });
      if (!win || !win.focused || win.id === undefined) {
        return null;
      }
      const tabs = await chrome.tabs.query({
        active: true,
        windowId: win.id,
      });
      const tab = tabs[0];
      if (!tab || tab.id === undefined) return null;
      return {
        tabId: tab.id,
        windowId: win.id,
        url: tab.url,
        title: tab.title,
        audible: Boolean(tab.audible),
      };
    } catch {
      return null;
    }
  }

  async function showInterruptionInTab(
    tabId: number,
    payload: ShowInterruptionPayload
  ): Promise<boolean> {
    const msg: ContentMessage = { type: 'SHOW_INTERRUPTION', payload };
    try {
      const res = (await chrome.tabs.sendMessage(tabId, msg)) as
        | { rendered?: boolean }
        | undefined;
      if (res?.rendered) return true;
    } catch {
      // Content script may not be attached yet on already-open tabs after install/reload.
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-scripts/content.js'],
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const retry = (await chrome.tabs.sendMessage(tabId, msg)) as
        | { rendered?: boolean }
        | undefined;
      return Boolean(retry?.rendered);
    } catch {
      return false;
    }
  }

  async function closeInterruptionInTab(
    tabId: number,
    interruptionId: string
  ): Promise<void> {
    try {
      const msg: ContentMessage = {
        type: 'CLOSE_INTERRUPTION',
        interruptionId,
      };
      await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      // Tab may already be closed or navigated to a restricted page.
    }
  }

  async function showFallbackNotification(
    payload: ShowInterruptionPayload
  ): Promise<void> {
    try {
      const mins = Math.max(1, Math.round(payload.elapsedMs / 60000));
      await chrome.notifications.create(`offset:${payload.interruptionId}`, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('/icon/128.png'),
        title: `Offset — ${payload.domain}`,
        message: `You've spent ${mins} min on ${payload.domain}. Still intentional?`,
      });
    } catch {
      // Notifications permission may be blocked at OS level.
    }
  }

  async function leaveTab(tabId: number, domain: string): Promise<void> {
    try {
      const tab = await chrome.tabs.get(tabId);
      const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
      if (windowTabs.length > 1) {
        await chrome.tabs.remove(tabId);
      } else {
        const exitUrl = chrome.runtime.getURL(
          `/exit.html?mode=leave&from=${encodeURIComponent(domain)}`
        );
        await chrome.tabs.update(tabId, { url: exitUrl });
      }
    } catch {
      // Ignore if user already closed tab.
    }
  }

  async function openBreakPage(
    tabId: number,
    domain: string,
    durationSec: number
  ): Promise<void> {
    try {
      const breakUrl = chrome.runtime.getURL(
        `/exit.html?mode=break&duration=${durationSec}&from=${encodeURIComponent(domain)}`
      );
      await chrome.tabs.update(tabId, { url: breakUrl });
    } catch {
      // Ignore if user already closed tab.
    }
  }

  async function returnToTab(
    targetTabId: number,
    currentTabId: number,
    _domain: string
  ): Promise<boolean> {
    try {
      const targetTab = await chrome.tabs.get(targetTabId);
      if (targetTab.id === undefined) return false;
      await chrome.tabs.update(targetTab.id, { active: true });
      await chrome.windows.update(targetTab.windowId, { focused: true });
      if (currentTabId !== targetTab.id) {
        await chrome.tabs.remove(currentTabId).catch(() => undefined);
      }
      return true;
    } catch {
      return false;
    }
  }

  async function buildSiteTimerState(
    rawUrl: string | undefined
  ): Promise<SiteTimerState | null> {
    const parsed = parseTrackableUrl(rawUrl);
    if (!parsed) return null;
    const now = Date.now();
    const [config, state, hudPrefs, totals] = await Promise.all([
      storage.getConfig(),
      storage.getTrackingState(),
      storage.getHudPrefs(),
      storage.getDomainTotals(parsed.hostname, now),
    ]);

    const liveMs =
      state.status === 'tracking' &&
      state.domain === parsed.hostname &&
      state.lastCheckpointAt !== null
        ? Math.max(0, Math.min(3_600_000, now - state.lastCheckpointAt))
        : 0;

    const todayMs = totals.todayMs + liveMs;
    const weekMs = totals.weekMs + liveMs;

    const resolved = resolveEffectiveRule({
      url: parsed.fullUrl,
      rules: config.rules,
      modes: config.modes,
      overrides: config.modeOverrides,
      exceptions: config.tempExceptions,
      settings: config.settings,
      now,
    });

    const activeMode =
      config.modes.find((m) => m.id === config.settings.activeModeId) ??
      config.modes.find((m) => m.isDefault);
    const activeModeId = activeMode?.id ?? config.settings.activeModeId;
    const activeModeName = activeMode?.name ?? activeModeId;

    const rawSnoozed = bouncerSnoozedUntilByDomain.get(parsed.hostname) ?? null;
    const bouncerSnoozedUntil =
      rawSnoozed !== null && rawSnoozed > now ? rawSnoozed : null;
    if (rawSnoozed !== null && rawSnoozed <= now) {
      bouncerSnoozedUntilByDomain.delete(parsed.hostname);
    }

    const showBouncer =
      activeModeId === 'normal' &&
      Boolean(resolved?.rule?.balancedBouncer) &&
      resolved?.suppressedByException === null &&
      bouncerSnoozedUntil === null;

    const returnTab =
      state.lastProductiveTab &&
      state.lastProductiveTab.domain !== parsed.hostname
        ? {
            tabId: state.lastProductiveTab.tabId,
            domain: state.lastProductiveTab.domain,
            title: state.lastProductiveTab.title,
          }
        : null;

    return {
      domain: parsed.hostname,
      todayMs,
      weekMs,
      isTracking:
        state.status === 'tracking' && state.domain === parsed.hostname,
      activeModeId,
      activeModeName,
      focusSprintEndsAt: config.settings.focusSprintEndsAt ?? null,
      showBouncer,
      bouncerSnoozedUntil,
      returnTab,
      hudPrefs,
    };
  }

  async function broadcastTimerStateToActiveTab(): Promise<void> {
    const activeTab = await getActiveFocusedTab();
    if (!activeTab?.url) return;
    const payload = await buildSiteTimerState(activeTab.url);
    if (!payload) return;
    const msg: ContentMessage = { type: 'TIMER_STATE_SYNC', payload };
    await chrome.tabs.sendMessage(activeTab.tabId, msg).catch(() => undefined);
  }

  let shortInterruptTimer: ReturnType<typeof setTimeout> | null = null;

  const engine = new TrackerEngine({
    storage,
    clock: { now: () => Date.now() },
    alarms: {
      async scheduleInterrupt(whenMs: number) {
        if (shortInterruptTimer !== null) {
          clearTimeout(shortInterruptTimer);
          shortInterruptTimer = null;
        }
        const delayMs = Math.max(500, whenMs - Date.now());
        const target = Date.now() + delayMs;
        await chrome.alarms.create(ALARM_INTERRUPT, { when: target });
        // Companion setTimeout ensures sub-minute intervals fire accurately
        // even when chrome.alarms clamps short delays in MV3.
        if (delayMs <= 65_000) {
          shortInterruptTimer = setTimeout(() => {
            shortInterruptTimer = null;
            void enqueue(async () => {
              await engine.onInterruptAlarm();
            });
          }, delayMs);
        }
      },
      async clearInterrupt() {
        if (shortInterruptTimer !== null) {
          clearTimeout(shortInterruptTimer);
          shortInterruptTimer = null;
        }
        await chrome.alarms.clear(ALARM_INTERRUPT);
      },
    },
    notifier: {
      showInterruption: showInterruptionInTab,
      closeInterruption: closeInterruptionInTab,
      showFallbackNotification,
      leaveTab,
      openBreakPage,
      returnToTab,
    },
    tabInspector: {
      getActiveFocusedTab,
      async getIdleState(thresholdSec: number) {
        return chrome.idle.queryState(Math.max(15, thresholdSec));
      },
    },
    onIdleThresholdChanged(thresholdSec: number) {
      chrome.idle.setDetectionInterval(Math.max(15, thresholdSec));
    },
  });

  function ensureHeartbeatAlarm(): void {
    chrome.alarms.get(ALARM_HEARTBEAT, (existing) => {
      if (!existing) {
        chrome.alarms.create(ALARM_HEARTBEAT, { periodInMinutes: 1 });
      }
    });
  }

  async function cleanupOrphanVoiceSession(): Promise<void> {
    const voice = await getVoiceSession();
    if (!voice) return;
    const tab = await chrome.tabs.get(voice.tabId).catch(() => null);
    const isStillDiscord = Boolean(
      tab?.url && /^https?:\/\/([^/]+\.)?discord\.com(\/|$)/i.test(tab.url)
    );
    if (!tab || !isStillDiscord) {
      await flushVoiceSession(voice.lastCheckpointAt, { close: true });
    }
  }

  async function injectIntoExistingTabs(): Promise<void> {
    try {
      const tabs = await chrome.tabs.query({
        url: ['http://*/*', 'https://*/*'],
      });
      for (const tab of tabs) {
        if (tab.id === undefined) continue;
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content-scripts/content.js'],
          })
          .catch(() => undefined);
      }
    } catch {
      // Ignore restricted tabs.
    }
  }

  // Register ALL listeners synchronously per MV3 requirements.
  chrome.runtime.onInstalled.addListener(() => {
    ensureHeartbeatAlarm();
    void enqueue(async () => {
      await cleanupOrphanVoiceSession();
      await injectIntoExistingTabs();
      await engine.onBrowserStartup();
    });
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureHeartbeatAlarm();
    void enqueue(async () => {
      await cleanupOrphanVoiceSession();
      await engine.onBrowserStartup();
    });
  });

  chrome.tabs.onActivated.addListener((activeInfo) => {
    void enqueue(async () => {
      const win = await chrome.windows
        .get(activeInfo.windowId)
        .catch(() => null);
      if (!win || !win.focused) return;
      const tab = await chrome.tabs.get(activeInfo.tabId).catch(() => null);
      if (!tab || tab.id === undefined) return;
      await engine.syncActiveTab({
        tabId: tab.id,
        windowId: activeInfo.windowId,
        url: tab.url,
        title: tab.title,
        focused: true,
      });
      await broadcastTimerStateToActiveTab();
    });
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo.url) return;
    void enqueue(async () => {
      // Close Discord voice session if that tab navigated away from discord.com.
      if (!/^https?:\/\/([^/]+\.)?discord\.com(\/|$)/i.test(changeInfo.url!)) {
        await flushVoiceSession(Date.now(), { close: true, onlyTabId: tabId });
      }
      if (!tab.active) return;
      const win = await chrome.windows.get(tab.windowId).catch(() => null);
      if (!win || !win.focused) return;
      await engine.syncActiveTab({
        tabId,
        windowId: tab.windowId,
        url: changeInfo.url,
        title: tab.title,
        focused: true,
      });
    });
  });

  async function getVoiceSession(): Promise<ActiveVoiceSession | null> {
    const res = await chrome.storage.local.get(VOICE_STATE_KEY);
    return (res[VOICE_STATE_KEY] as ActiveVoiceSession | undefined) ?? null;
  }

  async function saveVoiceSession(voice: ActiveVoiceSession | null): Promise<void> {
    if (!voice) {
      await chrome.storage.local.remove(VOICE_STATE_KEY);
      return;
    }
    await chrome.storage.local.set({ [VOICE_STATE_KEY]: voice });
  }

  async function flushVoiceSession(
    now: number,
    options?: { close?: boolean; onlyTabId?: number }
  ): Promise<void> {
    const voice = await getVoiceSession();
    if (!voice) return;
    if (options?.onlyTabId !== undefined && voice.tabId !== options.onlyTabId) {
      return;
    }
    const rawDelta = Math.max(0, now - voice.lastCheckpointAt);
    // Sleep guard: ignore massive gaps (> 5 minutes between heartbeats).
    const safeDelta = rawDelta <= 5 * 60_000 ? rawDelta : 0;
    const accumulatedMs = voice.accumulatedMs + safeDelta;
    const config = await storage.getConfig();

    await storage.upsertUsageSession({
      id: voice.sessionId,
      dateKey: getLocalDateKey(voice.startedAt),
      domain: 'discord.com',
      categoryId: 'communication',
      modeId: config.settings.activeModeId,
      ruleId: 'rule-discord',
      subActivity: 'voice',
      startTime: voice.startedAt,
      endTime: options?.close ? now : null,
      lastCheckpointAt: now,
      activeDurationMs: 0,
      voiceDurationMs: accumulatedMs,
      interruptionCount: 0,
    });

    if (options?.close) {
      await saveVoiceSession(null);
    } else {
      await saveVoiceSession({
        ...voice,
        lastCheckpointAt: now,
        accumulatedMs,
      });
    }
  }

  async function handleDiscordVoiceState(
    tabId: number,
    active: boolean
  ): Promise<void> {
    const now = Date.now();
    const existing = await getVoiceSession();
    if (active) {
      if (existing && existing.tabId === tabId) {
        await flushVoiceSession(now);
        return;
      }
      if (existing) {
        await flushVoiceSession(now, { close: true });
      }
      await saveVoiceSession({
        tabId,
        sessionId: `voice-${crypto.randomUUID()}`,
        startedAt: now,
        lastCheckpointAt: now,
        accumulatedMs: 0,
      });
    } else if (existing && existing.tabId === tabId) {
      await flushVoiceSession(now, { close: true, onlyTabId: tabId });
    }
  }

  chrome.tabs.onRemoved.addListener((tabId) => {
    void enqueue(async () => {
      await flushVoiceSession(Date.now(), { close: true, onlyTabId: tabId });
      await engine.onTabRemoved(tabId);
    });
  });

  chrome.windows.onFocusChanged.addListener((windowId) => {
    void enqueue(async () => {
      if (windowId === chrome.windows.WINDOW_ID_NONE) {
        await engine.onWindowFocusChanged(false);
      } else {
        await engine.onWindowFocusChanged(true);
      }
    });
  });

  chrome.idle.onStateChanged.addListener((newState) => {
    void enqueue(async () => {
      await engine.onIdleStateChanged(newState);
    });
  });

  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0) return;
    void enqueue(async () => {
      const tab = await chrome.tabs.get(details.tabId).catch(() => null);
      if (!tab || !tab.active) return;
      const win = await chrome.windows.get(tab.windowId).catch(() => null);
      if (!win || !win.focused) return;
      await engine.syncActiveTab({
        tabId: details.tabId,
        windowId: tab.windowId,
        url: details.url,
        focused: true,
      });
    });
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_INTERRUPT) {
      void enqueue(async () => {
        await engine.onInterruptAlarm();
      });
    } else if (alarm.name === ALARM_HEARTBEAT) {
      void enqueue(async () => {
        await flushVoiceSession(Date.now());
        await engine.onHeartbeat();
      });
    }
  });

  const PRIVILEGED_MESSAGES = new Set<BackgroundRequest['type']>([
    'GET_LIVE_STATE',
    'GET_TODAY_STATS',
    'GET_OVERVIEW_STATS',
    'SET_ACTIVE_MODE',
    'PAUSE_MONITORING',
    'RESUME_MONITORING',
    'ADD_TEMP_EXCEPTION',
    'JUMP_TO_PRODUCTIVE_TAB',
    'RULES_UPDATED',
    'SET_FOCUS_ANCHOR',
    'START_FOCUS_SPRINT',
  ]);

  chrome.runtime.onMessage.addListener(
    (message: BackgroundRequest, sender, sendResponse) => {
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return false;
      }

      // Authenticate sender: only accept messages from this extension.
      if (sender.id !== chrome.runtime.id) {
        return false;
      }

      // Restrict privileged control/config messages to extension pages (popup/dashboard).
      // Content scripts may only send INTERRUPTION_ACTION.
      if (PRIVILEGED_MESSAGES.has(message.type)) {
        const extensionOrigin = chrome.runtime.getURL('');
        const fromExtensionPage = Boolean(
          sender.url && sender.url.startsWith(extensionOrigin)
        );
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: 'Unauthorized sender' });
          return false;
        }
      }

      const handle = async () => {
        switch (message.type) {
          case 'GET_LIVE_STATE':
            return engine.getLiveState();
          case 'GET_TODAY_STATS':
            return storage.getTodayStats(getLocalDateKey(Date.now()));
          case 'GET_OVERVIEW_STATS': {
            const now = Date.now();
            await flushVoiceSession(now);
            const state = await storage.getTrackingState();
            const liveExtra =
              state.status === 'tracking' &&
              state.domain &&
              state.categoryId &&
              state.lastCheckpointAt !== null
                ? {
                    domain: state.domain,
                    categoryId: state.categoryId,
                    ms: Math.max(0, now - state.lastCheckpointAt),
                  }
                : undefined;
            return storage.getOverviewSnapshot(message.days ?? 7, now, liveExtra);
          }
          case 'SET_ACTIVE_MODE':
            await engine.setActiveMode(message.modeId);
            await broadcastTimerStateToActiveTab();
            return { ok: true as const };
          case 'PAUSE_MONITORING':
            return engine.pauseMonitoring(message.durationMs);
          case 'RESUME_MONITORING':
            await engine.resumeMonitoring();
            return { ok: true as const };
          case 'ADD_TEMP_EXCEPTION': {
            const exception = await engine.addTempException(
              message.domain,
              message.durationMs,
              message.reason,
              message.urlPattern
            );
            return { exception };
          }
          case 'JUMP_TO_PRODUCTIVE_TAB': {
            const state = await storage.getTrackingState();
            const target = state.lastProductiveTab;
            if (!target) return { ok: false };
            const currentTabId = sender.tab?.id;
            try {
              const tab = await chrome.tabs.get(target.tabId);
              if (tab.id === undefined) return { ok: false };
              await chrome.tabs.update(tab.id, { active: true });
              await chrome.windows.update(tab.windowId, { focused: true });
              if (currentTabId !== undefined && currentTabId !== tab.id) {
                await chrome.tabs.remove(currentTabId).catch(() => undefined);
              }
              return { ok: true, domain: target.domain };
            } catch {
              return { ok: false };
            }
          }
          case 'RULES_UPDATED':
            await engine.onRulesUpdated();
            await broadcastTimerStateToActiveTab();
            return { ok: true as const };
          case 'START_FOCUS_SPRINT': {
            const res = await engine.startFocusSprint(
              message.durationMs,
              message.anchor
            );
            await broadcastTimerStateToActiveTab();
            return { ok: true as const, endsAt: res.endsAt };
          }
          case 'END_FOCUS_SPRINT': {
            const beforeState = await storage.getTrackingState();
            const openId = beforeState.activeInterruptionId;
            const senderTabId = sender.tab?.id;
            await engine.endFocusSprint();
            if (openId && senderTabId !== undefined) {
              await closeInterruptionInTab(senderTabId, openId);
            }
            await broadcastTimerStateToActiveTab();
            return { ok: true as const };
          }
          case 'GET_SITE_TIMER': {
            let targetUrl: string | undefined = sender.tab?.url;
            if (!targetUrl) {
              const activeTab = await getActiveFocusedTab();
              targetUrl = activeTab?.url;
            }
            if (!targetUrl && message.domain) {
              const norm = normalizeDomainInput(message.domain);
              if (norm) targetUrl = `https://${norm}/`;
            }
            return buildSiteTimerState(targetUrl);
          }
          case 'SET_HUD_PREFS': {
            const current = await storage.getHudPrefs();
            const next: HudPrefs = {
              hidden:
                typeof message.prefs.hidden === 'boolean'
                  ? message.prefs.hidden
                  : current.hidden,
              x:
                message.prefs.x === null || typeof message.prefs.x === 'number'
                  ? message.prefs.x
                  : current.x,
              y:
                message.prefs.y === null || typeof message.prefs.y === 'number'
                  ? message.prefs.y
                  : current.y,
            };
            await storage.saveHudPrefs(next);
            await broadcastTimerStateToActiveTab();
            return { ok: true as const, prefs: next };
          }
          case 'SNOOZE_BOUNCER': {
            const normDomain = normalizeDomainInput(message.domain);
            const until = Date.now() + Math.max(1000, message.durationMs);
            if (normDomain) {
              bouncerSnoozedUntilByDomain.set(normDomain, until);
            }
            await broadcastTimerStateToActiveTab();
            return { ok: true as const, until };
          }
          case 'SET_FOCUS_ANCHOR': {
            const cfg = await storage.getConfig();
            const anchor = message.anchor.trim().slice(0, 140);
            await storage.saveSettings({
              ...cfg.settings,
              focusAnchor: anchor,
            });
            return { ok: true as const, anchor };
          }
          case 'VOICE_STATE_UPDATE': {
            const senderUrl = sender?.url ?? '';
            const isDiscordTab = /^https?:\/\/([^/]+\.)?discord\.com(\/|$)/i.test(
              senderUrl
            );
            const tabId = sender?.tab?.id;
            if (!isDiscordTab || tabId === undefined) {
              return { ok: false as const };
            }
            await handleDiscordVoiceState(tabId, message.active);
            return { ok: true as const };
          }
          case 'INTERRUPTION_ACTION':
            return engine.handleInterruptionAction({
              interruptionId: message.interruptionId,
              action: message.action,
              intentTag: message.intentTag,
              customDurationSec: message.customDurationSec,
              returnToProductiveTab: message.returnToProductiveTab,
            });
        }
      };

      void enqueue(handle)
        .then((res) => sendResponse(res))
        .catch((err) => {
          console.error('[Offset SW] Error handling message:', message.type, err);
          sendResponse({ ok: false });
        });

      return true;
    }
  );

  ensureHeartbeatAlarm();
});
