import { createInitialTrackingState } from '../defaults';
import {
  parseTrackableUrl,
  resolveEffectiveRule,
  resolveScheduledModeId,
} from '../rules/matcher';
import type { StorageRepository } from '../storage/repository';
import type {
  ActiveTrackingState,
  ConfigBundle,
  InterruptionActionPayload,
  LiveStateResponse,
  OverlayStage,
  ShowInterruptionPayload,
  TempException,
  UsageSession,
} from '../types';
import { getLocalDateKey } from '../utils/time';

const GLOBAL_POOL_KEY = '__global_distracting__';

export interface ActiveTabSnapshot {
  tabId: number;
  windowId: number;
  url?: string;
  title?: string;
  audible?: boolean;
}

export interface TrackerDeps {
  storage: StorageRepository;
  clock: { now(): number };
  alarms: {
    scheduleInterrupt(whenMs: number): Promise<void>;
    clearInterrupt(): Promise<void>;
  };
  notifier: {
    showInterruption(
      tabId: number,
      payload: ShowInterruptionPayload
    ): Promise<boolean>;
    closeInterruption(tabId: number, interruptionId: string): Promise<void>;
    showFallbackNotification(payload: ShowInterruptionPayload): Promise<void>;
    leaveTab(tabId: number, domain: string): Promise<void>;
    openBreakPage(
      tabId: number,
      domain: string,
      durationSec: number
    ): Promise<void>;
    returnToTab?: (
      targetTabId: number,
      currentTabId: number,
      domain: string
    ) => Promise<boolean>;
  };
  tabInspector: {
    getActiveFocusedTab(): Promise<ActiveTabSnapshot | null>;
    getIdleState(thresholdSec: number): Promise<'active' | 'idle' | 'locked'>;
  };
  onIdleThresholdChanged?: (thresholdSec: number) => Promise<void> | void;
  idGenerator?: () => string;
}

function makeId(gen?: () => string): string {
  if (gen) return gen();
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function deriveSubActivity(state: ActiveTrackingState): string | undefined {
  if (state.matchedPattern) return state.matchedPattern;
  if (state.domain === 'youtube.com' && state.url?.includes('/watch')) {
    return '/watch';
  }
  return undefined;
}

function getActiveMode(config: ConfigBundle) {
  return (
    config.modes.find((m) => m.id === config.settings.activeModeId) ??
    config.modes.find((m) => m.isDefault) ?? {
      id: 'normal',
      name: 'Normal',
      description: '',
      color: '#6BA882',
      globalIntervalMultiplier: 1.0,
      isDefault: true,
      isSystem: true,
    }
  );
}

/**
 * Pure, deterministic, timestamp-anchored MV3 tracking engine.
 * Holds zero mutable session state in memory; every operation rehydrates
 * from StorageRepository so MV3 service worker suspension never loses timers.
 */
export class TrackerEngine {
  private readonly deps: TrackerDeps;
  private readonly sessionPrecedingDomains = new Map<string, string>();

  constructor(deps: TrackerDeps) {
    this.deps = deps;
  }

  private getMaxAllowedDeltaMs(config: ConfigBundle): number {
    return (config.settings.idleThresholdSec + 60) * 1000;
  }

  private async upsertSessionFromState(
    state: ActiveTrackingState,
    modeId: string,
    endTime: number | null,
    precedingDomain?: string
  ): Promise<void> {
    if (!state.sessionId || !state.domain || state.sessionStartedAt === null) {
      return;
    }
    if (precedingDomain && precedingDomain !== state.domain) {
      this.sessionPrecedingDomains.set(state.sessionId, precedingDomain);
    }
    const storedPreceding = this.sessionPrecedingDomains.get(state.sessionId);
    const effectivePreceding =
      storedPreceding && storedPreceding !== state.domain
        ? storedPreceding
        : undefined;
    const session: UsageSession = {
      id: state.sessionId,
      dateKey: getLocalDateKey(state.sessionStartedAt),
      domain: state.domain,
      categoryId: state.categoryId ?? 'neutral',
      modeId,
      ruleId: state.ruleId,
      subActivity: deriveSubActivity(state),
      ...(effectivePreceding ? { precedingDomain: effectivePreceding } : {}),
      startTime: state.sessionStartedAt,
      endTime,
      lastCheckpointAt: endTime ?? state.lastCheckpointAt ?? state.sessionStartedAt,
      activeDurationMs: state.sessionDurationMs ?? state.accumulatedMs,
      interruptionCount: state.snoozeCount + (state.activeInterruptionId ? 1 : 0),
    };
    await this.deps.storage.upsertUsageSession(session);
    if (endTime !== null) {
      this.sessionPrecedingDomains.delete(state.sessionId);
    }
  }

  private async flushCurrentDelta(
    state: ActiveTrackingState,
    config: ConfigBundle,
    now: number,
    options?: {
      closeSession?: boolean;
      overrideEndTime?: number;
      allowScheduledInterrupt?: boolean;
    }
  ): Promise<{ sleepDetected: boolean }> {
    if (state.status !== 'tracking' || state.lastCheckpointAt === null) {
      return { sleepDetected: false };
    }

    const effectiveNow = options?.overrideEndTime ?? now;
    const rawDelta = Math.max(0, effectiveNow - state.lastCheckpointAt);
    const baseMaxAllowed = this.getMaxAllowedDeltaMs(config);
    const scheduledSpanAllowed =
      state.nextInterruptAt !== null &&
      effectiveNow <= state.nextInterruptAt + 60_000
        ? Math.max(
            baseMaxAllowed,
            state.nextInterruptAt - state.lastCheckpointAt + 60_000
          )
        : baseMaxAllowed;

    // Sleep/crash guard: never credit massive gaps when laptop slept or process froze.
    if (rawDelta > scheduledSpanAllowed) {
      const closedAt = state.lastCheckpointAt;
      await this.upsertSessionFromState(
        state,
        config.settings.activeModeId,
        closedAt
      );
      state.sessionId = null;
      state.sessionStartedAt = null;
      state.accumulatedMs = 0;
      state.sessionDurationMs = 0;
      state.lastCheckpointAt = now;
      state.activeInterruptionId = null;
      state.activeInterruptionStage = null;
      state.nextInterruptAt = null;
      return { sleepDetected: true };
    }

    state.accumulatedMs += rawDelta;
    state.sessionDurationMs = (state.sessionDurationMs ?? 0) + rawDelta;
    state.lastCheckpointAt = effectiveNow;

    // Advance the cross-site global distraction pool when actively tracking a
    // distracting site without an active intentional exception.
    const polarity =
      config.categories.find((c) => c.id === state.categoryId)?.polarity ??
      'neutral';
    const activeMode = getActiveMode(config);
    if (
      rawDelta > 0 &&
      activeMode.id !== 'free_time' &&
      config.settings.globalDistractionPoolEnabled !== false &&
      polarity === 'distracting' &&
      state.effectiveIntervalSec !== null
    ) {
      const todayKey = getLocalDateKey(effectiveNow);
      const limitMs = Math.max(
        60_000,
        Math.round(
          Math.max(60, config.settings.globalDistractionLimitSec ?? 1200) *
            1000 *
            activeMode.globalIntervalMultiplier
        )
      );
      const ruleTimers = state.ruleTimers ?? {};
      const existing = ruleTimers[GLOBAL_POOL_KEY];
      if (!existing || existing.dateKey !== todayKey) {
        ruleTimers[GLOBAL_POOL_KEY] = {
          dateKey: todayKey,
          accumulatedMs: rawDelta,
          nextThresholdMs: limitMs,
          snoozeCount: 0,
          lastActiveAt: effectiveNow,
        };
      } else {
        existing.accumulatedMs += rawDelta;
        existing.lastActiveAt = effectiveNow;
      }
      state.ruleTimers = ruleTimers;
    }

    const endTime = options?.closeSession ? effectiveNow : null;
    await this.upsertSessionFromState(
      state,
      config.settings.activeModeId,
      endTime
    );

    if (options?.closeSession) {
      state.sessionId = null;
      state.sessionStartedAt = null;
      state.lastCheckpointAt = null;
      state.sessionDurationMs = 0;
    }

    return { sleepDetected: false };
  }

  private async clearOpenInterruption(state: ActiveTrackingState): Promise<void> {
    if (state.activeInterruptionId && state.tabId !== null) {
      const oldId = state.activeInterruptionId;
      const oldTab = state.tabId;
      state.activeInterruptionId = null;
      state.activeInterruptionStage = null;
      await this.deps.notifier.closeInterruption(oldTab, oldId);
    } else {
      state.activeInterruptionId = null;
      state.activeInterruptionStage = null;
    }
  }

  private getRuleTimerKey(domain: string, ruleId: string | null): string {
    return `${domain}::${ruleId ?? 'unlisted'}`;
  }

  private saveCurrentRuleTimer(
    state: ActiveTrackingState,
    now: number,
    options?: {
      nextThresholdMs?: number;
      snoozeCount?: number;
      accumulatedMs?: number;
      leftAt?: number;
    }
  ): void {
    if (!state.domain) return;
    const todayKey = getLocalDateKey(now);
    const key = this.getRuleTimerKey(state.domain, state.ruleId);
    const ruleTimers = state.ruleTimers ?? {};
    // Prune stale previous-day timers so storage stays tiny.
    for (const [k, entry] of Object.entries(ruleTimers)) {
      if (entry.dateKey !== todayKey) {
        delete ruleTimers[k];
      }
    }
    const accumulatedMs = options?.accumulatedMs ?? state.accumulatedMs;
    const snoozeCount = options?.snoozeCount ?? state.snoozeCount;
    const existing = ruleTimers[key];
    const fallbackThreshold =
      state.nextInterruptAt !== null
        ? accumulatedMs + Math.max(0, state.nextInterruptAt - now)
        : existing?.dateKey === todayKey
          ? existing.nextThresholdMs
          : state.effectiveIntervalSec !== null
            ? state.effectiveIntervalSec * 1000
            : accumulatedMs;

    ruleTimers[key] = {
      dateKey: todayKey,
      accumulatedMs,
      nextThresholdMs: options?.nextThresholdMs ?? fallbackThreshold,
      snoozeCount,
      lastActiveAt: now,
      leftAt: options?.leftAt,
    };
    state.ruleTimers = ruleTimers;
  }

  private restoreRuleTimer(
    state: ActiveTrackingState,
    domain: string,
    ruleId: string | null,
    now: number
  ): {
    accumulatedMs: number;
    nextThresholdMs: number | null;
    snoozeCount: number;
    leftAt?: number;
  } {
    const todayKey = getLocalDateKey(now);
    const entry = state.ruleTimers?.[this.getRuleTimerKey(domain, ruleId)];
    if (!entry || entry.dateKey !== todayKey) {
      return { accumulatedMs: 0, nextThresholdMs: null, snoozeCount: 0 };
    }
    return {
      accumulatedMs: Math.max(0, entry.accumulatedMs),
      nextThresholdMs: entry.nextThresholdMs,
      snoozeCount: Math.max(0, entry.snoozeCount),
      leftAt: entry.leftAt,
    };
  }

  private async shouldIgnoreIdleForAudibleTab(
    state: ActiveTrackingState,
    config: ConfigBundle,
    idleState: 'active' | 'idle' | 'locked',
    now: number
  ): Promise<boolean> {
    if (idleState !== 'idle' || !state.url || state.status !== 'tracking') {
      return false;
    }
    const resolved = resolveEffectiveRule({
      url: state.url,
      rules: config.rules,
      modes: config.modes,
      overrides: config.modeOverrides,
      exceptions: config.tempExceptions,
      settings: config.settings,
      now,
    });
    if (!resolved?.rule?.trackWhenAudible) {
      return false;
    }
    const liveTab = await this.deps.tabInspector.getActiveFocusedTab();
    return Boolean(liveTab && liveTab.tabId === state.tabId && liveTab.audible);
  }

  private getGlobalPoolRemainingMs(
    state: ActiveTrackingState,
    config: ConfigBundle,
    categoryId: string,
    now: number
  ): number | null {
    const activeMode = getActiveMode(config);
    if (activeMode.id === 'free_time') {
      return null;
    }
    if (
      config.settings.globalDistractionPoolEnabled === false ||
      config.settings.globalDistractionLimitSec === undefined
    ) {
      return null;
    }
    const polarity =
      config.categories.find((c) => c.id === categoryId)?.polarity ?? 'neutral';
    if (polarity !== 'distracting') return null;

    const todayKey = getLocalDateKey(now);
    const limitMs = Math.max(
      60_000,
      Math.round(
        Math.max(60, config.settings.globalDistractionLimitSec) *
          1000 *
          activeMode.globalIntervalMultiplier
      )
    );
    const ruleTimers = state.ruleTimers ?? {};
    const existing = ruleTimers[GLOBAL_POOL_KEY];
    if (!existing || existing.dateKey !== todayKey) {
      ruleTimers[GLOBAL_POOL_KEY] = {
        dateKey: todayKey,
        accumulatedMs: 0,
        nextThresholdMs: limitMs,
        snoozeCount: 0,
        lastActiveAt: now,
      };
      state.ruleTimers = ruleTimers;
      return limitMs;
    }
    return Math.max(0, existing.nextThresholdMs - existing.accumulatedMs);
  }

  private async applyScheduledModeIfNeeded(
    config: ConfigBundle,
    now: number
  ): Promise<ConfigBundle> {
    if (
      typeof config.settings.focusSprintEndsAt === 'number' &&
      now >= config.settings.focusSprintEndsAt
    ) {
      const nextSettings = {
        ...config.settings,
        activeModeId: 'normal',
        focusSprintEndsAt: null,
        manualModeOverrideUntil: null,
      };
      await this.deps.storage.saveSettings(nextSettings);
      return { ...config, settings: nextSettings };
    }

    const scheduledModeId = resolveScheduledModeId(
      config.schedules,
      config.settings,
      now
    );
    if (
      scheduledModeId &&
      scheduledModeId !== config.settings.activeModeId &&
      config.modes.some((m) => m.id === scheduledModeId)
    ) {
      const nextSettings = {
        ...config.settings,
        activeModeId: scheduledModeId,
        manualModeOverrideUntil: null,
      };
      await this.deps.storage.saveSettings(nextSettings);
      return { ...config, settings: nextSettings };
    }

    if (
      scheduledModeId === null &&
      config.schedules.some((s) => s.enabled) &&
      config.settings.activeModeId !== 'normal' &&
      config.settings.activeModeId !== 'free_time' &&
      !config.settings.focusSprintEndsAt &&
      (config.settings.manualModeOverrideUntil === null ||
        config.settings.manualModeOverrideUntil <= now)
    ) {
      const nextSettings = {
        ...config.settings,
        activeModeId: 'normal',
        manualModeOverrideUntil: null,
      };
      await this.deps.storage.saveSettings(nextSettings);
      return { ...config, settings: nextSettings };
    }

    return config;
  }

  private resetActiveFields(
    state: ActiveTrackingState,
    status: ActiveTrackingState['status']
  ): void {
    state.status = status;
    state.tabId = null;
    state.windowId = null;
    state.url = null;
    state.domain = null;
    state.ruleId = null;
    state.matchedPattern = null;
    state.categoryId = null;
    state.sessionId = null;
    state.sessionStartedAt = null;
    state.lastCheckpointAt = null;
    state.accumulatedMs = 0;
    state.sessionDurationMs = 0;
    state.nextInterruptAt = null;
    state.effectiveIntervalSec = null;
    state.snoozeCount = 0;
    state.activeInterruptionId = null;
    state.activeInterruptionStage = null;
  }

  private computeOverlayStage(
    style: NonNullable<ReturnType<typeof resolveEffectiveRule>>['effectiveStyle'],
    snoozeCount: number,
    maxSnoozes: number
  ): OverlayStage | 'notification' {
    if (style === 'notification') return 'notification';
    if (style === 'floating' || style === 'modal' || style === 'veil') {
      return style;
    }
    // Escalating Friction Ladder:
    // Start with a clear, screen-blocking centered modal so check-ins are impossible
    // to miss, then escalate to the full-page frosted veil once snooze limit hits.
    if (maxSnoozes <= 0 || snoozeCount >= maxSnoozes) return 'veil';
    return 'modal';
  }

  async onBrowserStartup(): Promise<void> {
    await this.deps.storage.ensureInitialized();
    const config = await this.deps.storage.getConfig();
    await this.deps.storage.closeOrphanSessions(this.deps.clock.now());
    if (this.deps.onIdleThresholdChanged) {
      await this.deps.onIdleThresholdChanged(config.settings.idleThresholdSec);
    }
    const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (activeTab) {
      await this.syncActiveTab({ ...activeTab, focused: true });
    } else {
      await this.deps.storage.saveTrackingState(createInitialTrackingState());
      await this.deps.alarms.clearInterrupt();
    }
  }

  async syncActiveTab(context: {
    tabId: number;
    windowId: number;
    url?: string;
    title?: string;
    focused: boolean;
  }): Promise<void> {
    await this.deps.storage.ensureInitialized();
    const now = this.deps.clock.now();
    const [loadedConfig, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);
    const config = await this.applyScheduledModeIfNeeded(loadedConfig, now);

    // Check pause window
    if (state.pauseUntil !== null && state.pauseUntil > now) {
      if (state.status === 'tracking') {
        await this.flushCurrentDelta(state, config, now, { closeSession: true });
        await this.clearOpenInterruption(state);
      }
      this.resetActiveFields(state, 'paused');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    } else if (state.pauseUntil !== null && state.pauseUntil <= now) {
      state.pauseUntil = null;
    }

    if (!context.focused) {
      if (state.status === 'tracking') {
        await this.flushCurrentDelta(state, config, now, { closeSession: true });
      }
      await this.clearOpenInterruption(state);
      state.status = 'unfocused';
      state.nextInterruptAt = null;
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const parsed = parseTrackableUrl(context.url);
    if (!parsed) {
      if (state.status === 'tracking') {
        await this.flushCurrentDelta(state, config, now, { closeSession: true });
      }
      await this.clearOpenInterruption(state);
      this.resetActiveFields(state, 'unfocused');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const resolved = resolveEffectiveRule({
      url: parsed.fullUrl,
      rules: config.rules,
      modes: config.modes,
      overrides: config.modeOverrides,
      exceptions: config.tempExceptions,
      settings: config.settings,
      now,
    });

    if (!resolved) {
      await this.deps.alarms.clearInterrupt();
      return;
    }

    const prevDomain = state.domain ?? state.lastProductiveTab?.domain;
    const prevSessionPreceding = state.sessionId
      ? this.sessionPrecedingDomains.get(state.sessionId)
      : undefined;
    const isFocusHardBlocked =
      getActiveMode(config).id === 'focus' &&
      Boolean(resolved.rule?.blockInFocus) &&
      resolved.suppressedByException === null;

    const resolvedPolarity =
      config.categories.find((c) => c.id === resolved.categoryId)?.polarity ??
      'neutral';
    if (
      resolvedPolarity !== 'distracting' &&
      parsed.hostname !== 'discord.com'
    ) {
      state.lastProductiveTab = {
        tabId: context.tabId,
        windowId: context.windowId,
        domain: parsed.hostname,
        title: context.title,
        url: parsed.fullUrl,
        updatedAt: now,
      };
    }

    const nextRuleId = resolved.rule?.id ?? null;
    const isSameContext =
      state.status === 'tracking' &&
      state.sessionId !== null &&
      state.domain === parsed.hostname &&
      state.ruleId === nextRuleId;

    if (isSameContext) {
      const { sleepDetected } = await this.flushCurrentDelta(state, config, now);
      if (state.tabId !== null && state.tabId !== context.tabId && state.activeInterruptionId) {
        await this.clearOpenInterruption(state);
      }

      state.tabId = context.tabId;
      state.windowId = context.windowId;
      state.url = parsed.fullUrl;
      state.categoryId = resolved.categoryId;
      state.matchedPattern = resolved.matchedPattern;
      state.effectiveIntervalSec = resolved.shouldInterrupt
        ? resolved.effectiveIntervalSec
        : null;

      if (sleepDetected) {
        state.sessionId = makeId(this.deps.idGenerator);
        state.sessionStartedAt = now;
        state.lastCheckpointAt = now;
        state.accumulatedMs = 0;
        state.sessionDurationMs = 0;
        state.snoozeCount = 0;
        await this.upsertSessionFromState(state, config.settings.activeModeId, null);
      }

      if (isFocusHardBlocked) {
        if (state.activeInterruptionId === null) {
          state.nextInterruptAt = now + 200;
          await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
        }
      } else if (resolved.shouldInterrupt && resolved.effectiveIntervalSec !== null) {
        if (state.activeInterruptionId === null) {
          if (sleepDetected || state.nextInterruptAt === null) {
            const remainingMs = Math.max(
              0,
              resolved.effectiveIntervalSec * 1000 - state.accumulatedMs
            );
            state.nextInterruptAt = now + remainingMs;
            await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
          } else {
            await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
          }
        }
      } else {
        state.nextInterruptAt = null;
        await this.clearOpenInterruption(state);
        await this.deps.alarms.clearInterrupt();
      }

      await this.deps.storage.saveTrackingState(state);
      return;
    }

    // Domain or matched rule changed (including SPA transitions like Watch -> Shorts).
    if (state.status === 'tracking') {
      await this.flushCurrentDelta(state, config, now, { closeSession: true });
      this.saveCurrentRuleTimer(state, now);
    }
    await this.clearOpenInterruption(state);

    const precedingDomain =
      prevDomain && prevDomain !== parsed.hostname
        ? prevDomain
        : prevSessionPreceding && prevSessionPreceding !== parsed.hostname
          ? prevSessionPreceding
          : undefined;

    const restored = this.restoreRuleTimer(state, parsed.hostname, nextRuleId, now);

    state.status = 'tracking';
    state.tabId = context.tabId;
    state.windowId = context.windowId;
    state.url = parsed.fullUrl;
    state.domain = parsed.hostname;
    state.ruleId = nextRuleId;
    state.matchedPattern = resolved.matchedPattern;
    state.categoryId = resolved.categoryId;
    state.sessionId = makeId(this.deps.idGenerator);
    state.sessionStartedAt = now;
    state.lastCheckpointAt = now;
    state.accumulatedMs = restored.accumulatedMs;
    state.sessionDurationMs = 0;
    state.snoozeCount = restored.snoozeCount;
    state.activeInterruptionId = null;
    state.activeInterruptionStage = null;
    state.effectiveIntervalSec = resolved.shouldInterrupt
      ? resolved.effectiveIntervalSec
      : null;

    if (isFocusHardBlocked) {
      state.nextInterruptAt = now + 200;
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
    } else if (resolved.shouldInterrupt && resolved.effectiveIntervalSec !== null) {
      const intervalMs = resolved.effectiveIntervalSec * 1000;
      const LEAVE_COOLDOWN_MS = 3 * 60 * 1000;
      const reopenedTooSoon =
        typeof restored.leftAt === 'number' &&
        now - restored.leftAt < LEAVE_COOLDOWN_MS;

      const targetThresholdMs = reopenedTooSoon
        ? restored.accumulatedMs + 15_000
        : restored.nextThresholdMs !== null
          ? restored.snoozeCount === 0
            ? Math.min(restored.nextThresholdMs, intervalMs)
            : restored.nextThresholdMs
          : intervalMs;
      const siteRemainingMs = Math.max(0, targetThresholdMs - restored.accumulatedMs);
      const poolRemainingMs = this.getGlobalPoolRemainingMs(
        state,
        config,
        resolved.categoryId,
        now
      );
      const effectiveRemainingMs =
        poolRemainingMs !== null
          ? Math.min(siteRemainingMs, poolRemainingMs)
          : siteRemainingMs;
      state.nextInterruptAt = now + effectiveRemainingMs;
      this.saveCurrentRuleTimer(state, now, {
        accumulatedMs: restored.accumulatedMs,
        nextThresholdMs: targetThresholdMs,
        snoozeCount: restored.snoozeCount,
        leftAt: reopenedTooSoon ? restored.leftAt : undefined,
      });
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
    } else {
      state.nextInterruptAt = null;
      await this.deps.alarms.clearInterrupt();
    }

    await this.upsertSessionFromState(
      state,
      config.settings.activeModeId,
      null,
      precedingDomain
    );
    await this.deps.storage.saveTrackingState(state);
  }

  async onTabRemoved(tabId: number): Promise<void> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    let productiveCleared = false;
    if (state.lastProductiveTab?.tabId === tabId) {
      state.lastProductiveTab = null;
      productiveCleared = true;
    }

    if (state.tabId !== tabId) {
      if (productiveCleared) {
        await this.deps.storage.saveTrackingState(state);
      }
      return;
    }

    if (state.status === 'tracking') {
      await this.flushCurrentDelta(state, config, now, { closeSession: true });
      this.saveCurrentRuleTimer(state, now);
    }
    this.resetActiveFields(state, 'unfocused');
    await this.deps.alarms.clearInterrupt();
    await this.deps.storage.saveTrackingState(state);
  }

  async onWindowFocusChanged(focused: boolean): Promise<void> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    if (!focused) {
      if (state.status === 'tracking') {
        await this.flushCurrentDelta(state, config, now, { closeSession: true });
        this.saveCurrentRuleTimer(state, now);
      }
      await this.clearOpenInterruption(state);
      this.resetActiveFields(state, 'unfocused');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (activeTab) {
      await this.syncActiveTab({ ...activeTab, focused: true });
    }
  }

  async onIdleStateChanged(
    idleState: 'active' | 'idle' | 'locked'
  ): Promise<void> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    if (idleState === 'idle' || idleState === 'locked') {
      // Keep counting passive video playback when rule opts into trackWhenAudible.
      if (
        await this.shouldIgnoreIdleForAudibleTab(state, config, idleState, now)
      ) {
        return;
      }

      if (state.status === 'tracking' && state.lastCheckpointAt !== null) {
        // Subtract idle detection window so idle time isn't credited as active usage.
        const idleWindowMs = config.settings.idleThresholdSec * 1000;
        const effectiveEndTime = Math.max(
          state.lastCheckpointAt,
          now - idleWindowMs
        );
        await this.flushCurrentDelta(state, config, now, {
          closeSession: true,
          overrideEndTime: effectiveEndTime,
        });
        this.saveCurrentRuleTimer(state, now);
      }
      await this.clearOpenInterruption(state);
      this.resetActiveFields(state, 'idle');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (activeTab) {
      await this.syncActiveTab({ ...activeTab, focused: true });
    }
  }

  async onInterruptAlarm(): Promise<void> {
    await this.deps.storage.ensureInitialized();
    const now = this.deps.clock.now();
    const [loadedConfig, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);
    const config = await this.applyScheduledModeIfNeeded(loadedConfig, now);

    if (
      state.status !== 'tracking' ||
      state.tabId === null ||
      !state.url ||
      !state.domain
    ) {
      return;
    }

    if (state.pauseUntil !== null && state.pauseUntil > now) {
      await this.deps.alarms.clearInterrupt();
      return;
    }

    // Deduplication: never stack a second interruption while one is already open.
    if (state.activeInterruptionId !== null) {
      return;
    }

    // Guard against missed blur/tab-switch events.
    const liveTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (!liveTab || liveTab.tabId !== state.tabId) {
      if (liveTab) {
        await this.syncActiveTab({ ...liveTab, focused: true });
      } else {
        await this.onWindowFocusChanged(false);
      }
      return;
    }

    // Guard against missed idle transitions (unless rule tracks audible video playback).
    const idleState = await this.deps.tabInspector.getIdleState(
      config.settings.idleThresholdSec
    );
    if (idleState !== 'active') {
      const ignoreIdle = await this.shouldIgnoreIdleForAudibleTab(
        state,
        config,
        idleState,
        now
      );
      if (!ignoreIdle) {
        await this.onIdleStateChanged(idleState);
        return;
      }
    }

    const { sleepDetected } = await this.flushCurrentDelta(state, config, now, {
      allowScheduledInterrupt: true,
    });
    const resolved = resolveEffectiveRule({
      url: state.url,
      rules: config.rules,
      modes: config.modes,
      overrides: config.modeOverrides,
      exceptions: config.tempExceptions,
      settings: config.settings,
      now,
    });

    const activeMode = getActiveMode(config);
    const isFocusHardBlocked = Boolean(
      resolved &&
        activeMode.id === 'focus' &&
        resolved.rule?.blockInFocus &&
        resolved.suppressedByException === null
    );

    if (
      !resolved ||
      (!isFocusHardBlocked &&
        (!resolved.shouldInterrupt || resolved.effectiveIntervalSec === null))
    ) {
      state.nextInterruptAt = null;
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const limitMs = (resolved.effectiveIntervalSec ?? 60) * 1000;

    if (sleepDetected) {
      state.sessionId = makeId(this.deps.idGenerator);
      state.sessionStartedAt = now;
      state.lastCheckpointAt = now;
      state.accumulatedMs = 0;
      state.snoozeCount = 0;
      state.nextInterruptAt = isFocusHardBlocked ? now + 200 : now + limitMs;
      await this.upsertSessionFromState(state, config.settings.activeModeId, null);
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const todayKey = getLocalDateKey(now);
    const poolEntry = state.ruleTimers?.[GLOBAL_POOL_KEY];
    const resolvedPolarity =
      config.categories.find((c) => c.id === resolved.categoryId)?.polarity ??
      'neutral';
    const dueByGlobalPool = Boolean(
      config.settings.globalDistractionPoolEnabled !== false &&
        resolvedPolarity === 'distracting' &&
        poolEntry &&
        poolEntry.dateKey === todayKey &&
        poolEntry.accumulatedMs >= poolEntry.nextThresholdMs
    );
    const dueByTimestamp =
      state.nextInterruptAt !== null && now >= state.nextInterruptAt - 1000;
    const dueByDuration =
      state.snoozeCount === 0 && state.accumulatedMs >= limitMs;

    if (
      !isFocusHardBlocked &&
      !dueByTimestamp &&
      !dueByDuration &&
      !dueByGlobalPool
    ) {
      const rescheduleAt =
        state.nextInterruptAt ?? now + (limitMs - state.accumulatedMs);
      await this.deps.alarms.scheduleInterrupt(rescheduleAt);
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const stage: OverlayStage | 'notification' = isFocusHardBlocked
      ? 'focus_block'
      : this.computeOverlayStage(
          resolved.effectiveStyle,
          state.snoozeCount,
          resolved.effectiveMaxSnoozes
        );
    const interruptionId = makeId(this.deps.idGenerator);

    state.activeInterruptionId = interruptionId;
    state.activeInterruptionStage = stage;
    await this.upsertSessionFromState(state, config.settings.activeModeId, null);
    await this.deps.storage.saveTrackingState(state);

    const returnTab =
      state.lastProductiveTab && state.lastProductiveTab.tabId !== state.tabId
        ? {
            tabId: state.lastProductiveTab.tabId,
            domain: state.lastProductiveTab.domain,
            title: state.lastProductiveTab.title,
          }
        : null;

    const payload: ShowInterruptionPayload = {
      interruptionId,
      domain: state.domain,
      urlPattern: resolved.matchedPattern,
      elapsedMs: state.accumulatedMs,
      limitMs,
      stage: stage === 'notification' ? 'floating' : stage,
      snoozeCount: state.snoozeCount,
      maxSnoozes: resolved.effectiveMaxSnoozes,
      snoozeDurationSec: resolved.effectiveSnoozeDurationSec,
      breathingDelaySec: config.settings.breathingDelaySec,
      modeName: activeMode.name,
      modeColor: activeMode.color,
      focusAnchor: config.settings.focusAnchor?.trim() || undefined,
      returnTab,
      triggeredByGlobalPool: dueByGlobalPool,
      focusSprintEndsAt: config.settings.focusSprintEndsAt ?? null,
      previousIntentTag: state.lastIntentTag,
    };

    if (stage === 'notification') {
      await this.deps.notifier.showFallbackNotification(payload);
      // Clear immediately after non-blocking system notification so future snooze checks work.
      state.activeInterruptionId = null;
      state.activeInterruptionStage = null;
      state.snoozeCount += 1;
      state.nextInterruptAt = now + resolved.effectiveSnoozeDurationSec * 1000;
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    const rendered = await this.deps.notifier.showInterruption(
      state.tabId,
      payload
    );
    if (!rendered) {
      await this.deps.notifier.showFallbackNotification(payload);
      // Clear activeInterruptionId so future heartbeats/alarms retry instead of deadlocking.
      state.activeInterruptionId = null;
      state.activeInterruptionStage = null;
      state.nextInterruptAt = now + resolved.effectiveSnoozeDurationSec * 1000;
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
      await this.deps.storage.saveTrackingState(state);
    }
  }

  async handleInterruptionAction(
    req: InterruptionActionPayload
  ): Promise<{ ok: boolean }> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    if (
      !state.activeInterruptionId ||
      state.activeInterruptionId !== req.interruptionId
    ) {
      return { ok: false };
    }

    const tabId = state.tabId;
    const domain = state.domain ?? 'unknown';
    const sessionId = state.sessionId ?? makeId(this.deps.idGenerator);
    const styleShown = state.activeInterruptionStage ?? 'floating';
    const snoozeIndex = state.snoozeCount;

    await this.flushCurrentDelta(state, config, now);

    const resolved = state.url
      ? resolveEffectiveRule({
          url: state.url,
          rules: config.rules,
          modes: config.modes,
          overrides: config.modeOverrides,
          exceptions: config.tempExceptions,
          settings: config.settings,
          now,
        })
      : null;

    await this.deps.storage.recordInterruptionEvent({
      id: makeId(this.deps.idGenerator),
      dateKey: getLocalDateKey(now),
      sessionId,
      domain,
      modeId: config.settings.activeModeId,
      timestamp: now,
      snoozeIndex,
      styleShown,
      action: req.action,
      intentTag: req.intentTag,
      sessionDurationMs: state.accumulatedMs,
    });

    state.activeInterruptionId = null;
    state.activeInterruptionStage = null;

    if (req.action === 'leave') {
      const nextIntervalMs =
        (resolved?.effectiveIntervalSec ??
          config.settings.globalDefaultIntervalSec) * 1000;
      const targetTabId =
        req.returnToProductiveTab && state.lastProductiveTab
          ? state.lastProductiveTab.tabId
          : null;
      // Preserve snoozeCount with a 3-minute re-entry cooldown so immediate
      // Ctrl+Shift+T cannot reset Stage 3 back to a fresh 15m Stage 1 visit.
      this.saveCurrentRuleTimer(state, now, {
        accumulatedMs: state.accumulatedMs,
        nextThresholdMs: state.accumulatedMs + nextIntervalMs,
        snoozeCount: state.snoozeCount,
        leftAt: now,
      });
      const pool = state.ruleTimers?.[GLOBAL_POOL_KEY];
      if (
        pool &&
        pool.dateKey === getLocalDateKey(now) &&
        pool.accumulatedMs >= pool.nextThresholdMs
      ) {
        pool.nextThresholdMs =
          pool.accumulatedMs +
          Math.max(60, config.settings.globalDistractionLimitSec ?? 1200) * 1000;
      }
      await this.upsertSessionFromState(state, config.settings.activeModeId, now);
      this.resetActiveFields(state, 'unfocused');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      if (tabId !== null) {
        if (targetTabId !== null && this.deps.notifier.returnToTab) {
          const jumped = await this.deps.notifier.returnToTab(
            targetTabId,
            tabId,
            domain
          );
          if (!jumped) {
            await this.deps.notifier.leaveTab(tabId, domain);
          }
        } else {
          await this.deps.notifier.leaveTab(tabId, domain);
        }
      }
      return { ok: true };
    }

    if (req.action === 'break') {
      const durationSec = req.customDurationSec ?? 300;
      const nextIntervalMs =
        (resolved?.effectiveIntervalSec ??
          config.settings.globalDefaultIntervalSec) * 1000;
      this.saveCurrentRuleTimer(state, now, {
        accumulatedMs: state.accumulatedMs,
        nextThresholdMs: state.accumulatedMs + nextIntervalMs,
        snoozeCount: state.snoozeCount,
        leftAt: now,
      });
      const pool = state.ruleTimers?.[GLOBAL_POOL_KEY];
      if (
        pool &&
        pool.dateKey === getLocalDateKey(now) &&
        pool.accumulatedMs >= pool.nextThresholdMs
      ) {
        pool.nextThresholdMs =
          pool.accumulatedMs +
          Math.max(60, config.settings.globalDistractionLimitSec ?? 1200) * 1000;
      }
      await this.upsertSessionFromState(state, config.settings.activeModeId, now);
      this.resetActiveFields(state, 'unfocused');
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      if (tabId !== null) {
        await this.deps.notifier.openBreakPage(tabId, domain, durationSec);
      }
      return { ok: true };
    }

    if (req.action === 'continue') {
      if (req.intentTag) {
        state.lastIntentTag = req.intentTag;
      }
      const snoozeSec =
        req.customDurationSec ??
        resolved?.effectiveSnoozeDurationSec ??
        config.settings.defaultSnoozeDurationSec;
      const snoozeMs = Math.max(5, snoozeSec) * 1000;
      state.snoozeCount += 1;
      state.nextInterruptAt = now + snoozeMs;
      this.saveCurrentRuleTimer(state, now, {
        accumulatedMs: state.accumulatedMs,
        nextThresholdMs: state.accumulatedMs + snoozeMs,
        snoozeCount: state.snoozeCount,
      });
      const pool = state.ruleTimers?.[GLOBAL_POOL_KEY];
      if (
        pool &&
        pool.dateKey === getLocalDateKey(now) &&
        (pool.accumulatedMs + snoozeMs > pool.nextThresholdMs ||
          pool.accumulatedMs >= pool.nextThresholdMs - 5000)
      ) {
        pool.nextThresholdMs = pool.accumulatedMs + snoozeMs;
      }
      await this.upsertSessionFromState(state, config.settings.activeModeId, null);
      await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
      await this.deps.storage.saveTrackingState(state);
      return { ok: true };
    }

    if (req.action === 'intentional') {
      const durationMs = (req.customDurationSec ?? 1800) * 1000;
      const pruned = config.tempExceptions.filter((e) => e.expiresAt > now);
      // Scope exception to the matched pattern or current pathname so whitelisting
      // a YouTube lecture (/watch) does not whitelist /shorts/*.
      const parsedCurrent = state.url ? parseTrackableUrl(state.url) : null;
      const scopedPattern =
        resolved?.matchedPattern ??
        (parsedCurrent && parsedCurrent.pathname && parsedCurrent.pathname !== '/'
          ? `${parsedCurrent.pathname}*`
          : undefined);
      const exception: TempException = {
        id: makeId(this.deps.idGenerator),
        domain,
        urlPattern: scopedPattern,
        reason: req.intentTag ?? 'Intentional session',
        expiresAt: now + durationMs,
        createdAt: now,
      };
      pruned.push(exception);
      await this.deps.storage.saveTempExceptions(pruned);
      const pool = state.ruleTimers?.[GLOBAL_POOL_KEY];
      if (
        pool &&
        pool.dateKey === getLocalDateKey(now) &&
        pool.accumulatedMs >= pool.nextThresholdMs
      ) {
        pool.nextThresholdMs =
          pool.accumulatedMs +
          Math.max(60, config.settings.globalDistractionLimitSec ?? 900) * 1000;
      }
      state.nextInterruptAt = null;
      state.effectiveIntervalSec = null;
      await this.upsertSessionFromState(state, config.settings.activeModeId, null);
      await this.deps.alarms.clearInterrupt();
      await this.deps.storage.saveTrackingState(state);
      return { ok: true };
    }

    // dismissed_nav fallback
    state.nextInterruptAt = null;
    await this.deps.alarms.clearInterrupt();
    await this.deps.storage.saveTrackingState(state);
    return { ok: true };
  }

  async onHeartbeat(): Promise<void> {
    await this.deps.storage.ensureInitialized();
    const now = this.deps.clock.now();
    const [loadedConfig, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);
    const config = await this.applyScheduledModeIfNeeded(loadedConfig, now);

    // Prune expired temporary exceptions.
    const activeExceptions = config.tempExceptions.filter(
      (e) => e.expiresAt > now
    );
    if (activeExceptions.length !== config.tempExceptions.length) {
      await this.deps.storage.saveTempExceptions(activeExceptions);
    }

    // Resume after temporary pause finishes.
    if (
      state.status === 'paused' &&
      state.pauseUntil !== null &&
      now >= state.pauseUntil
    ) {
      state.pauseUntil = null;
      await this.deps.storage.saveTrackingState(state);
      const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
      if (activeTab) {
        await this.syncActiveTab({ ...activeTab, focused: true });
      }
      return;
    }

    if (state.status === 'tracking') {
      await this.flushCurrentDelta(state, config, now);
      await this.deps.storage.saveTrackingState(state);

      if (
        state.nextInterruptAt !== null &&
        now >= state.nextInterruptAt &&
        state.activeInterruptionId === null
      ) {
        await this.onInterruptAlarm();
      }
    }
  }

  async pauseMonitoring(durationMs: number): Promise<{ pauseUntil: number }> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    if (state.status === 'tracking') {
      await this.flushCurrentDelta(state, config, now, { closeSession: true });
      this.saveCurrentRuleTimer(state, now);
    }
    await this.clearOpenInterruption(state);
    const pauseUntil = now + Math.max(1000, durationMs);
    this.resetActiveFields(state, 'paused');
    state.pauseUntil = pauseUntil;
    await this.deps.alarms.clearInterrupt();
    await this.deps.storage.saveTrackingState(state);
    return { pauseUntil };
  }

  async resumeMonitoring(): Promise<void> {
    const state = await this.deps.storage.getTrackingState();
    state.pauseUntil = null;
    state.status = 'unfocused';
    await this.deps.storage.saveTrackingState(state);
    const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (activeTab) {
      await this.syncActiveTab({ ...activeTab, focused: true });
    }
  }

  async setActiveMode(modeId: string): Promise<void> {
    const config = await this.deps.storage.getConfig();
    if (!config.modes.some((m) => m.id === modeId)) return;
    const hasEnabledSchedules = config.schedules.some((s) => s.enabled);
    await this.deps.storage.saveSettings({
      ...config.settings,
      activeModeId: modeId,
      focusSprintEndsAt: null,
      manualModeOverrideUntil: hasEnabledSchedules
        ? this.deps.clock.now() + 60 * 60 * 1000
        : null,
    });
    await this.onRulesUpdated();
  }

  async startFocusSprint(
    durationMs: number,
    anchor?: string
  ): Promise<{ endsAt: number }> {
    await this.deps.storage.ensureInitialized();
    const config = await this.deps.storage.getConfig();
    const now = this.deps.clock.now();
    const endsAt = now + Math.max(60_000, durationMs);
    await this.deps.storage.saveSettings({
      ...config.settings,
      activeModeId: 'focus',
      focusSprintEndsAt: endsAt,
      manualModeOverrideUntil: endsAt,
      ...(anchor !== undefined
        ? { focusAnchor: anchor.trim().slice(0, 140) }
        : {}),
    });
    await this.onRulesUpdated();
    return { endsAt };
  }

  async endFocusSprint(): Promise<void> {
    await this.deps.storage.ensureInitialized();
    const config = await this.deps.storage.getConfig();
    await this.deps.storage.saveSettings({
      ...config.settings,
      activeModeId: 'normal',
      focusSprintEndsAt: null,
      manualModeOverrideUntil: null,
    });
    await this.onRulesUpdated();
  }

  async addTempException(
    domain: string,
    durationMs: number,
    reason?: string,
    urlPattern?: string
  ): Promise<TempException> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);
    const normDomain = domain.toLowerCase().replace(/^www\./, '');
    let scopedPattern = urlPattern;
    if (!scopedPattern && state.domain === normDomain && state.url) {
      const parsedCurrent = parseTrackableUrl(state.url);
      scopedPattern =
        state.matchedPattern ??
        (parsedCurrent && parsedCurrent.pathname && parsedCurrent.pathname !== '/'
          ? `${parsedCurrent.pathname}*`
          : undefined);
    }
    const exception: TempException = {
      id: makeId(this.deps.idGenerator),
      domain: normDomain,
      urlPattern: scopedPattern,
      reason,
      expiresAt: now + Math.max(1000, durationMs),
      createdAt: now,
    };
    const next = [
      ...config.tempExceptions.filter((e) => e.expiresAt > now),
      exception,
    ];
    await this.deps.storage.saveTempExceptions(next);
    await this.onRulesUpdated();
    return exception;
  }

  async onRulesUpdated(): Promise<void> {
    const now = this.deps.clock.now();
    const [config, state] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
    ]);

    if (this.deps.onIdleThresholdChanged) {
      await this.deps.onIdleThresholdChanged(config.settings.idleThresholdSec);
    }

    if (state.status === 'paused' && state.pauseUntil && state.pauseUntil > now) {
      return;
    }

    const activeTab = await this.deps.tabInspector.getActiveFocusedTab();
    if (!activeTab) {
      return;
    }

    const parsed = parseTrackableUrl(activeTab.url);
    if (!parsed) {
      await this.syncActiveTab({ ...activeTab, focused: true });
      return;
    }

    const resolved = resolveEffectiveRule({
      url: parsed.fullUrl,
      rules: config.rules,
      modes: config.modes,
      overrides: config.modeOverrides,
      exceptions: config.tempExceptions,
      settings: config.settings,
      now,
    });

    if (!resolved) return;

    const nextRuleId = resolved.rule?.id ?? null;
    const isSameSession =
      state.status === 'tracking' &&
      state.tabId === activeTab.tabId &&
      state.domain === parsed.hostname &&
      state.ruleId === nextRuleId;

    if (isSameSession) {
      await this.flushCurrentDelta(state, config, now);
      state.categoryId = resolved.categoryId;
      state.matchedPattern = resolved.matchedPattern;
      state.effectiveIntervalSec = resolved.shouldInterrupt
        ? resolved.effectiveIntervalSec
        : null;

      const isFocusHardBlocked =
        getActiveMode(config).id === 'focus' &&
        Boolean(resolved.rule?.blockInFocus) &&
        resolved.suppressedByException === null;

      if (!isFocusHardBlocked && state.activeInterruptionStage === 'focus_block') {
        await this.clearOpenInterruption(state);
      }

      if (isFocusHardBlocked) {
        if (state.activeInterruptionId === null) {
          state.nextInterruptAt = now + 200;
          await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
        }
      } else if (resolved.shouldInterrupt && resolved.effectiveIntervalSec !== null) {
        if (
          state.snoozeCount > 0 &&
          state.nextInterruptAt !== null &&
          state.nextInterruptAt > now
        ) {
          // Preserve active snooze window when unrelated rules/settings change.
          await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
        } else {
          const remainingMs = Math.max(
            0,
            resolved.effectiveIntervalSec * 1000 - state.accumulatedMs
          );
          state.nextInterruptAt = now + remainingMs;
          await this.deps.alarms.scheduleInterrupt(state.nextInterruptAt);
        }
      } else {
        state.nextInterruptAt = null;
        await this.clearOpenInterruption(state);
        await this.deps.alarms.clearInterrupt();
      }
      this.saveCurrentRuleTimer(state, now);
      await this.deps.storage.saveTrackingState(state);
      return;
    }

    await this.syncActiveTab({ ...activeTab, focused: true });
  }

  async getLiveState(): Promise<LiveStateResponse> {
    await this.deps.storage.ensureInitialized();
    const now = this.deps.clock.now();
    const [config, state, hudPrefs] = await Promise.all([
      this.deps.storage.getConfig(),
      this.deps.storage.getTrackingState(),
      this.deps.storage.getHudPrefs(),
    ]);

    const activeMode = getActiveMode(config);
    const resolved = state.url
      ? resolveEffectiveRule({
          url: state.url,
          rules: config.rules,
          modes: config.modes,
          overrides: config.modeOverrides,
          exceptions: config.tempExceptions,
          settings: config.settings,
          now,
        })
      : null;

    const maxLiveSpan =
      state.nextInterruptAt !== null && state.lastCheckpointAt !== null
        ? Math.max(
            this.getMaxAllowedDeltaMs(config),
            state.nextInterruptAt - state.lastCheckpointAt + 60_000
          )
        : this.getMaxAllowedDeltaMs(config);

    const liveExtra =
      state.status === 'tracking' &&
      state.domain &&
      state.lastCheckpointAt !== null
        ? {
            domain: state.domain,
            categoryId: state.categoryId ?? 'neutral',
            ms: Math.max(
              0,
              Math.min(maxLiveSpan, now - state.lastCheckpointAt)
            ),
          }
        : undefined;

    const todayStats = await this.deps.storage.getTodayStats(
      getLocalDateKey(now),
      liveExtra
    );

    return {
      state,
      activeMode,
      activeRule: resolved?.rule ?? null,
      activeException: resolved?.suppressedByException ?? null,
      settings: config.settings,
      categories: config.categories,
      modes: config.modes,
      todayStats,
      hudPrefs,
    };
  }
}
