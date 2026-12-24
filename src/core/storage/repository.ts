import {
  buildDailySummary,
  buildOverviewSnapshot,
  type LiveExtraMs,
  type OverviewSnapshot,
} from '../analytics/rollups';
import {
  createDefaultConfigBundle,
  createInitialTrackingState,
  DEFAULT_CATEGORIES,
  DEFAULT_FOCUS_MODES,
  DEFAULT_MODE_OVERRIDES,
  DEFAULT_SETTINGS,
  DEFAULT_WEBSITE_RULES,
  SCHEMA_VERSION,
} from '../defaults';
import type {
  ActiveTrackingState,
  Category,
  ConfigBundle,
  DailySummary,
  FocusMode,
  HudPrefs,
  InterruptionEvent,
  ModeRuleOverride,
  ScheduleRule,
  TempException,
  TodayStats,
  UsageSession,
  UserSettings,
  WebsiteRule,
} from '../types';
import { getLocalDateKey, getRecentDateKeys } from '../utils/time';
import { createOffsetDB, type OffsetDB } from './db';

export type { LiveExtraMs };

export const STORAGE_KEYS = {
  schemaVersion: 'offset:schemaVersion',
  categories: 'offset:categories',
  rules: 'offset:rules',
  modes: 'offset:modes',
  modeOverrides: 'offset:modeOverrides',
  schedules: 'offset:schedules',
  tempExceptions: 'offset:tempExceptions',
  settings: 'offset:settings',
  trackingState: 'offset:trackingState',
  ruleTimers: 'offset:ruleTimers',
  hudPrefs: 'offset:hudPrefs',
} as const;

export const DEFAULT_HUD_PREFS: HudPrefs = {
  hidden: false,
  x: null,
  y: null,
};

export interface StorageRepository {
  ensureInitialized(): Promise<void>;
  getConfig(): Promise<ConfigBundle>;
  replaceConfig(bundle: ConfigBundle): Promise<void>;
  saveRules(rules: WebsiteRule[]): Promise<void>;
  saveSchedules(schedules: ScheduleRule[]): Promise<void>;
  saveCategories(categories: Category[]): Promise<void>;
  saveSettings(settings: UserSettings): Promise<void>;
  saveTempExceptions(exceptions: TempException[]): Promise<void>;
  getTrackingState(): Promise<ActiveTrackingState>;
  saveTrackingState(state: ActiveTrackingState): Promise<void>;
  getHudPrefs(): Promise<HudPrefs>;
  saveHudPrefs(prefs: HudPrefs): Promise<void>;
  getDomainTotals(
    domain: string,
    nowMs?: number
  ): Promise<{ todayMs: number; weekMs: number }>;
  upsertUsageSession(session: UsageSession): Promise<void>;
  closeOrphanSessions(fallbackEndTime?: number): Promise<number>;
  recordInterruptionEvent(event: InterruptionEvent): Promise<void>;
  getTodayStats(dateKey: string, liveExtra?: LiveExtraMs): Promise<TodayStats>;
  getOverviewSnapshot(
    days?: number,
    nowMs?: number,
    liveExtra?: LiveExtraMs
  ): Promise<OverviewSnapshot>;
  upsertDailySummary(summary: DailySummary): Promise<void>;
  getDailySummaries(dateKeys: string[]): Promise<DailySummary[]>;
  clearHistory(): Promise<void>;
  getUsageSessionsByDate(dateKey: string): Promise<UsageSession[]>;
  getUsageSessionsByDateRange(dateKeys: string[]): Promise<UsageSession[]>;
  getInterruptionEventsByDate(dateKey: string): Promise<InterruptionEvent[]>;
  getInterruptionEventsByDateRange(
    dateKeys: string[]
  ): Promise<InterruptionEvent[]>;
}

function computeTodayStats(
  dateKey: string,
  categories: Category[],
  sessions: UsageSession[],
  events: InterruptionEvent[],
  liveExtra?: LiveExtraMs
): TodayStats {
  const polarityByCategory = new Map<string, Category['polarity']>();
  for (const cat of categories) {
    polarityByCategory.set(cat.id, cat.polarity);
  }

  let totalActiveMs = 0;
  let productiveMs = 0;
  let distractingMs = 0;
  let neutralMs = 0;

  for (const session of sessions) {
    const dur = Math.max(0, session.activeDurationMs);
    totalActiveMs += dur;
    const polarity = polarityByCategory.get(session.categoryId) ?? 'neutral';
    if (polarity === 'productive') productiveMs += dur;
    else if (polarity === 'distracting') distractingMs += dur;
    else neutralMs += dur;
  }

  if (liveExtra && liveExtra.ms > 0) {
    totalActiveMs += liveExtra.ms;
    const polarity = polarityByCategory.get(liveExtra.categoryId) ?? 'neutral';
    if (polarity === 'productive') productiveMs += liveExtra.ms;
    else if (polarity === 'distracting') distractingMs += liveExtra.ms;
    else neutralMs += liveExtra.ms;
  }

  let exitsCount = 0;
  let continuesCount = 0;
  let breaksCount = 0;
  let intentionalCount = 0;

  for (const ev of events) {
    if (ev.action === 'leave') exitsCount += 1;
    else if (ev.action === 'continue') continuesCount += 1;
    else if (ev.action === 'break') breaksCount += 1;
    else if (ev.action === 'intentional') intentionalCount += 1;
  }

  return {
    dateKey,
    totalActiveMs,
    productiveMs,
    distractingMs,
    neutralMs,
    interruptionsTotal: events.length,
    exitsCount,
    continuesCount,
    breaksCount,
    intentionalCount,
  };
}

/**
 * Production repository backed by chrome.storage.local (config),
 * chrome.storage.session (live tracking state), and IndexedDB via Dexie (history).
 */
export class ChromeStorageRepository implements StorageRepository {
  private readonly db: OffsetDB;

  constructor(db?: OffsetDB) {
    this.db = db ?? createOffsetDB('OffsetDB');
  }

  async ensureInitialized(): Promise<void> {
    const existing = await chrome.storage.local.get([
      STORAGE_KEYS.schemaVersion,
      STORAGE_KEYS.rules,
      STORAGE_KEYS.settings,
      STORAGE_KEYS.categories,
      STORAGE_KEYS.modes,
      STORAGE_KEYS.modeOverrides,
      STORAGE_KEYS.schedules,
      STORAGE_KEYS.tempExceptions,
    ]);

    const updates: Record<string, unknown> = {};
    if (existing[STORAGE_KEYS.schemaVersion] === undefined) {
      updates[STORAGE_KEYS.schemaVersion] = SCHEMA_VERSION;
    }
    if (!Array.isArray(existing[STORAGE_KEYS.categories])) {
      updates[STORAGE_KEYS.categories] = DEFAULT_CATEGORIES;
    }
    if (!Array.isArray(existing[STORAGE_KEYS.rules])) {
      updates[STORAGE_KEYS.rules] = DEFAULT_WEBSITE_RULES;
    }
    if (!Array.isArray(existing[STORAGE_KEYS.modes])) {
      updates[STORAGE_KEYS.modes] = DEFAULT_FOCUS_MODES;
    }
    if (!Array.isArray(existing[STORAGE_KEYS.modeOverrides])) {
      updates[STORAGE_KEYS.modeOverrides] = DEFAULT_MODE_OVERRIDES;
    }
    if (!Array.isArray(existing[STORAGE_KEYS.schedules])) {
      updates[STORAGE_KEYS.schedules] = [];
    }
    if (!Array.isArray(existing[STORAGE_KEYS.tempExceptions])) {
      updates[STORAGE_KEYS.tempExceptions] = [];
    }
    if (
      !existing[STORAGE_KEYS.settings] ||
      typeof existing[STORAGE_KEYS.settings] !== 'object'
    ) {
      updates[STORAGE_KEYS.settings] = DEFAULT_SETTINGS;
    }

    if (Object.keys(updates).length > 0) {
      await chrome.storage.local.set(updates);
    }

    const sessionData = await chrome.storage.session.get(
      STORAGE_KEYS.trackingState
    );
    if (!sessionData[STORAGE_KEYS.trackingState]) {
      await chrome.storage.session.set({
        [STORAGE_KEYS.trackingState]: createInitialTrackingState(),
      });
    }
  }

  async getConfig(): Promise<ConfigBundle> {
    await this.ensureInitialized();
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.schemaVersion,
      STORAGE_KEYS.categories,
      STORAGE_KEYS.rules,
      STORAGE_KEYS.modes,
      STORAGE_KEYS.modeOverrides,
      STORAGE_KEYS.schedules,
      STORAGE_KEYS.tempExceptions,
      STORAGE_KEYS.settings,
    ]);

    const rawRules =
      (data[STORAGE_KEYS.rules] as WebsiteRule[] | undefined) ??
      DEFAULT_WEBSITE_RULES;
    const starterDefaults = new Map(
      DEFAULT_WEBSITE_RULES.map((r) => [r.id, r])
    );
    const rules = rawRules.map((r) => {
      const starter = starterDefaults.get(r.id);
      if (!starter) return r;
      return {
        ...r,
        balancedBouncer:
          r.balancedBouncer !== undefined
            ? r.balancedBouncer
            : starter.balancedBouncer,
        blockInFocus:
          r.blockInFocus !== undefined ? r.blockInFocus : starter.blockInFocus,
      };
    });

    const rawModes =
      (data[STORAGE_KEYS.modes] as FocusMode[] | undefined) ??
      DEFAULT_FOCUS_MODES;
    const hasFreeTime = rawModes.some((m) => m.id === 'free_time');
    const modes = hasFreeTime
      ? rawModes.map((m) => {
          const def = DEFAULT_FOCUS_MODES.find((d) => d.id === m.id);
          return m.isSystem && def ? { ...def } : m;
        })
      : [
          ...DEFAULT_FOCUS_MODES.map((m) => ({ ...m })),
          ...rawModes.filter((m) => !m.isSystem),
        ];

    const rawSettings: UserSettings = {
      ...DEFAULT_SETTINGS,
      ...((data[STORAGE_KEYS.settings] as Partial<UserSettings> | undefined) ??
        {}),
    };
    const migratedModeId =
      rawSettings.activeModeId === 'learning'
        ? 'normal'
        : rawSettings.activeModeId === 'relaxation'
          ? 'free_time'
          : modes.some((m) => m.id === rawSettings.activeModeId)
            ? rawSettings.activeModeId
            : 'normal';

    const defaultCategoryMap = new Map(
      DEFAULT_CATEGORIES.map((c) => [c.id, c])
    );
    const rawCategories =
      (data[STORAGE_KEYS.categories] as Category[] | undefined) ??
      DEFAULT_CATEGORIES;
    const categories = rawCategories.map((c) => {
      const def = defaultCategoryMap.get(c.id);
      if (c.isSystem && def) {
        return { ...c, color: def.color };
      }
      return c;
    });

    return {
      schemaVersion:
        (data[STORAGE_KEYS.schemaVersion] as number | undefined) ??
        SCHEMA_VERSION,
      categories,
      rules,
      modes,
      modeOverrides:
        (data[STORAGE_KEYS.modeOverrides] as ModeRuleOverride[] | undefined) ??
        DEFAULT_MODE_OVERRIDES,
      schedules:
        (data[STORAGE_KEYS.schedules] as ScheduleRule[] | undefined) ?? [],
      tempExceptions:
        (data[STORAGE_KEYS.tempExceptions] as TempException[] | undefined) ??
        [],
      settings: {
        ...rawSettings,
        activeModeId: migratedModeId,
      },
    };
  }

  async replaceConfig(bundle: ConfigBundle): Promise<void> {
    await chrome.storage.local.set({
      [STORAGE_KEYS.schemaVersion]: bundle.schemaVersion,
      [STORAGE_KEYS.categories]: bundle.categories,
      [STORAGE_KEYS.rules]: bundle.rules,
      [STORAGE_KEYS.modes]: bundle.modes,
      [STORAGE_KEYS.modeOverrides]: bundle.modeOverrides,
      [STORAGE_KEYS.schedules]: bundle.schedules,
      [STORAGE_KEYS.tempExceptions]: bundle.tempExceptions,
      [STORAGE_KEYS.settings]: bundle.settings,
    });
  }

  async saveRules(rules: WebsiteRule[]): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.rules]: rules });
  }

  async saveSchedules(schedules: ScheduleRule[]): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.schedules]: schedules });
  }

  async saveCategories(categories: Category[]): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.categories]: categories });
  }

  async saveSettings(settings: UserSettings): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
  }

  async saveTempExceptions(exceptions: TempException[]): Promise<void> {
    await chrome.storage.local.set({
      [STORAGE_KEYS.tempExceptions]: exceptions,
    });
  }

  async getTrackingState(): Promise<ActiveTrackingState> {
    const [data, localTimers] = await Promise.all([
      chrome.storage.session.get(STORAGE_KEYS.trackingState),
      chrome.storage.local.get(STORAGE_KEYS.ruleTimers),
    ]);
    const saved = data[STORAGE_KEYS.trackingState] as
      | Partial<ActiveTrackingState>
      | undefined;
    const ruleTimers =
      (localTimers[STORAGE_KEYS.ruleTimers] as
        | ActiveTrackingState['ruleTimers']
        | undefined) ??
      saved?.ruleTimers ??
      {};
    if (!saved) {
      return { ...createInitialTrackingState(), ruleTimers };
    }
    return { ...createInitialTrackingState(), ...saved, ruleTimers };
  }

  async saveTrackingState(state: ActiveTrackingState): Promise<void> {
    const { ruleTimers, ...sessionState } = state;
    await Promise.all([
      chrome.storage.session.set({
        [STORAGE_KEYS.trackingState]: sessionState,
      }),
      chrome.storage.local.set({
        [STORAGE_KEYS.ruleTimers]: ruleTimers ?? {},
      }),
    ]);
  }

  async getHudPrefs(): Promise<HudPrefs> {
    const data = await chrome.storage.local.get(STORAGE_KEYS.hudPrefs);
    const saved = data[STORAGE_KEYS.hudPrefs] as Partial<HudPrefs> | undefined;
    return {
      hidden: Boolean(saved?.hidden),
      x: typeof saved?.x === 'number' ? saved.x : null,
      y: typeof saved?.y === 'number' ? saved.y : null,
    };
  }

  async saveHudPrefs(prefs: HudPrefs): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.hudPrefs]: prefs });
  }

  async getDomainTotals(
    domain: string,
    nowMs = Date.now()
  ): Promise<{ todayMs: number; weekMs: number }> {
    const normalized = domain.toLowerCase().replace(/^www\./, '');
    const todayKey = getLocalDateKey(nowMs);
    const keys = getRecentDateKeys(7, nowMs);
    const sessions = await this.getUsageSessionsByDateRange(keys);
    let todayMs = 0;
    let weekMs = 0;
    for (const s of sessions) {
      if (s.domain !== normalized) continue;
      const dur = Math.max(0, s.activeDurationMs);
      weekMs += dur;
      if (s.dateKey === todayKey) todayMs += dur;
    }
    return { todayMs, weekMs };
  }

  async upsertUsageSession(session: UsageSession): Promise<void> {
    await this.db.usageSessions.put(session);
  }

  async closeOrphanSessions(fallbackEndTime?: number): Promise<number> {
    const orphans = await this.db.usageSessions
      .filter((s) => s.endTime === null)
      .toArray();
    if (orphans.length === 0) return 0;

    for (const s of orphans) {
      const endTime = s.lastCheckpointAt || fallbackEndTime || s.startTime;
      await this.db.usageSessions.update(s.id, { endTime });
    }
    return orphans.length;
  }

  async recordInterruptionEvent(event: InterruptionEvent): Promise<void> {
    await this.db.interruptionEvents.put(event);
  }

  async getUsageSessionsByDate(dateKey: string): Promise<UsageSession[]> {
    return this.db.usageSessions.where('dateKey').equals(dateKey).toArray();
  }

  async getUsageSessionsByDateRange(
    dateKeys: string[]
  ): Promise<UsageSession[]> {
    if (dateKeys.length === 0) return [];
    return this.db.usageSessions.where('dateKey').anyOf(dateKeys).toArray();
  }

  async getInterruptionEventsByDate(
    dateKey: string
  ): Promise<InterruptionEvent[]> {
    return this.db.interruptionEvents
      .where('dateKey')
      .equals(dateKey)
      .toArray();
  }

  async getInterruptionEventsByDateRange(
    dateKeys: string[]
  ): Promise<InterruptionEvent[]> {
    if (dateKeys.length === 0) return [];
    return this.db.interruptionEvents
      .where('dateKey')
      .anyOf(dateKeys)
      .toArray();
  }

  async upsertDailySummary(summary: DailySummary): Promise<void> {
    await this.db.dailySummaries.put(summary);
  }

  async getDailySummaries(dateKeys: string[]): Promise<DailySummary[]> {
    if (dateKeys.length === 0) return [];
    return this.db.dailySummaries.where('dateKey').anyOf(dateKeys).toArray();
  }

  async getOverviewSnapshot(
    days = 7,
    nowMs = Date.now(),
    liveExtra?: LiveExtraMs
  ): Promise<OverviewSnapshot> {
    const todayKey = getLocalDateKey(nowMs);
    const allDateKeys = getRecentDateKeys(days * 2, nowMs);
    const previousDateKeys = allDateKeys.slice(0, days);
    const dateKeys = allDateKeys.slice(days);
    const [config, sessions, events] = await Promise.all([
      this.getConfig(),
      this.getUsageSessionsByDateRange(allDateKeys),
      this.getInterruptionEventsByDateRange(allDateKeys),
    ]);

    const snapshot = buildOverviewSnapshot({
      dateKeys,
      previousDateKeys,
      todayKey,
      categories: config.categories,
      sessions,
      events,
      liveExtra,
    });

    const rollupsToPersist = snapshot.dailySeries.map((day) =>
      day.dateKey === todayKey && liveExtra && liveExtra.ms > 0
        ? buildDailySummary(
            todayKey,
            config.categories,
            sessions.filter((s) => s.dateKey === todayKey),
            events.filter((ev) => ev.dateKey === todayKey)
          )
        : day
    );
    await this.db.dailySummaries.bulkPut(rollupsToPersist);

    return snapshot;
  }

  async getTodayStats(
    dateKey: string,
    liveExtra?: LiveExtraMs
  ): Promise<TodayStats> {
    const [config, sessions, events] = await Promise.all([
      this.getConfig(),
      this.getUsageSessionsByDate(dateKey),
      this.getInterruptionEventsByDate(dateKey),
    ]);
    return computeTodayStats(dateKey, config.categories, sessions, events, liveExtra);
  }

  async clearHistory(): Promise<void> {
    await this.db.transaction(
      'rw',
      this.db.usageSessions,
      this.db.interruptionEvents,
      this.db.dailySummaries,
      async () => {
        await this.db.usageSessions.clear();
        await this.db.interruptionEvents.clear();
        await this.db.dailySummaries.clear();
      }
    );
    await chrome.storage.local.remove([
      STORAGE_KEYS.ruleTimers,
      'offset:discordVoice',
    ]);
  }
}

/**
 * Deterministic test repository backed by in-memory config/session maps and
 * a dedicated Dexie instance (works with fake-indexeddb in Node).
 */
export class InMemoryStorageRepository implements StorageRepository {
  private config: ConfigBundle;
  private trackingState: ActiveTrackingState;
  private hudPrefs: HudPrefs = { ...DEFAULT_HUD_PREFS };
  private readonly db: OffsetDB;

  constructor(options?: {
    config?: ConfigBundle;
    dbName?: string;
    db?: OffsetDB;
  }) {
    this.config = options?.config ?? createDefaultConfigBundle();
    this.trackingState = createInitialTrackingState();
    this.db =
      options?.db ??
      createOffsetDB(
        options?.dbName ?? `OffsetTestDB_${Math.random().toString(36).slice(2)}`
      );
  }

  async ensureInitialized(): Promise<void> {
    // Already seeded in constructor.
  }

  async getConfig(): Promise<ConfigBundle> {
    return structuredClone(this.config);
  }

  async replaceConfig(bundle: ConfigBundle): Promise<void> {
    this.config = structuredClone(bundle);
  }

  async saveRules(rules: WebsiteRule[]): Promise<void> {
    this.config.rules = structuredClone(rules);
  }

  async saveSchedules(schedules: ScheduleRule[]): Promise<void> {
    this.config.schedules = structuredClone(schedules);
  }

  async saveCategories(categories: Category[]): Promise<void> {
    this.config.categories = structuredClone(categories);
  }

  async saveSettings(settings: UserSettings): Promise<void> {
    this.config.settings = structuredClone(settings);
  }

  async saveTempExceptions(exceptions: TempException[]): Promise<void> {
    this.config.tempExceptions = structuredClone(exceptions);
  }

  async getTrackingState(): Promise<ActiveTrackingState> {
    return structuredClone(this.trackingState);
  }

  async saveTrackingState(state: ActiveTrackingState): Promise<void> {
    this.trackingState = structuredClone(state);
  }

  async getHudPrefs(): Promise<HudPrefs> {
    return { ...this.hudPrefs };
  }

  async saveHudPrefs(prefs: HudPrefs): Promise<void> {
    this.hudPrefs = { ...prefs };
  }

  async getDomainTotals(
    domain: string,
    nowMs = Date.now()
  ): Promise<{ todayMs: number; weekMs: number }> {
    const normalized = domain.toLowerCase().replace(/^www\./, '');
    const todayKey = getLocalDateKey(nowMs);
    const keys = getRecentDateKeys(7, nowMs);
    const sessions = await this.getUsageSessionsByDateRange(keys);
    let todayMs = 0;
    let weekMs = 0;
    for (const s of sessions) {
      if (s.domain !== normalized) continue;
      const dur = Math.max(0, s.activeDurationMs);
      weekMs += dur;
      if (s.dateKey === todayKey) todayMs += dur;
    }
    return { todayMs, weekMs };
  }

  async upsertUsageSession(session: UsageSession): Promise<void> {
    await this.db.usageSessions.put(structuredClone(session));
  }

  async closeOrphanSessions(fallbackEndTime?: number): Promise<number> {
    const orphans = await this.db.usageSessions
      .filter((s) => s.endTime === null)
      .toArray();
    for (const s of orphans) {
      await this.db.usageSessions.update(s.id, {
        endTime: s.lastCheckpointAt || fallbackEndTime || s.startTime,
      });
    }
    return orphans.length;
  }

  async recordInterruptionEvent(event: InterruptionEvent): Promise<void> {
    await this.db.interruptionEvents.put(structuredClone(event));
  }

  async getUsageSessionsByDate(dateKey: string): Promise<UsageSession[]> {
    return this.db.usageSessions.where('dateKey').equals(dateKey).toArray();
  }

  async getUsageSessionsByDateRange(
    dateKeys: string[]
  ): Promise<UsageSession[]> {
    if (dateKeys.length === 0) return [];
    return this.db.usageSessions.where('dateKey').anyOf(dateKeys).toArray();
  }

  async getInterruptionEventsByDate(
    dateKey: string
  ): Promise<InterruptionEvent[]> {
    return this.db.interruptionEvents
      .where('dateKey')
      .equals(dateKey)
      .toArray();
  }

  async getInterruptionEventsByDateRange(
    dateKeys: string[]
  ): Promise<InterruptionEvent[]> {
    if (dateKeys.length === 0) return [];
    return this.db.interruptionEvents
      .where('dateKey')
      .anyOf(dateKeys)
      .toArray();
  }

  async upsertDailySummary(summary: DailySummary): Promise<void> {
    await this.db.dailySummaries.put(structuredClone(summary));
  }

  async getDailySummaries(dateKeys: string[]): Promise<DailySummary[]> {
    if (dateKeys.length === 0) return [];
    return this.db.dailySummaries.where('dateKey').anyOf(dateKeys).toArray();
  }

  async getOverviewSnapshot(
    days = 7,
    nowMs = Date.now(),
    liveExtra?: LiveExtraMs
  ): Promise<OverviewSnapshot> {
    const todayKey = getLocalDateKey(nowMs);
    const allDateKeys = getRecentDateKeys(days * 2, nowMs);
    const previousDateKeys = allDateKeys.slice(0, days);
    const dateKeys = allDateKeys.slice(days);
    const [sessions, events] = await Promise.all([
      this.getUsageSessionsByDateRange(allDateKeys),
      this.getInterruptionEventsByDateRange(allDateKeys),
    ]);

    const snapshot = buildOverviewSnapshot({
      dateKeys,
      previousDateKeys,
      todayKey,
      categories: this.config.categories,
      sessions,
      events,
      liveExtra,
    });

    const rollupsToPersist = snapshot.dailySeries.map((day) =>
      day.dateKey === todayKey && liveExtra && liveExtra.ms > 0
        ? buildDailySummary(
            todayKey,
            this.config.categories,
            sessions.filter((s) => s.dateKey === todayKey),
            events.filter((ev) => ev.dateKey === todayKey)
          )
        : day
    );
    await this.db.dailySummaries.bulkPut(rollupsToPersist);

    return snapshot;
  }

  async getTodayStats(
    dateKey: string,
    liveExtra?: LiveExtraMs
  ): Promise<TodayStats> {
    const [sessions, events] = await Promise.all([
      this.getUsageSessionsByDate(dateKey),
      this.getInterruptionEventsByDate(dateKey),
    ]);
    return computeTodayStats(
      dateKey,
      this.config.categories,
      sessions,
      events,
      liveExtra
    );
  }

  async clearHistory(): Promise<void> {
    await this.db.usageSessions.clear();
    await this.db.interruptionEvents.clear();
    await this.db.dailySummaries.clear();
    this.trackingState.ruleTimers = {};
  }
}
