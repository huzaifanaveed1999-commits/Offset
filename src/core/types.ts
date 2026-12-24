export type CategoryPolarity = 'productive' | 'neutral' | 'distracting';

export type InterruptionStyle =
  | 'ladder'
  | 'floating'
  | 'modal'
  | 'veil'
  | 'notification';

export type OverlayStage = 'floating' | 'modal' | 'veil' | 'focus_block';

export type InterruptionAction =
  | 'leave'
  | 'continue'
  | 'break'
  | 'intentional'
  | 'dismissed_nav';

export interface Category {
  id: string;
  name: string;
  color: string;
  polarity: CategoryPolarity;
  isSystem: boolean;
}

export interface WebsiteRule {
  id: string;
  domain: string;
  /** Optional glob pattern matched against pathname + search, e.g. `/shorts/*`. */
  urlPattern?: string;
  categoryId: string;
  intervalSec: number;
  snoozeDurationSec: number;
  maxSnoozes: number;
  interruptionStyle: InterruptionStyle;
  enabled: boolean;
  trackWhenAudible: boolean;
  /** Shows a moving DVD-style distraction panel in Balanced state. */
  balancedBouncer?: boolean;
  /** Hard-blocks this site while Focus state is active. */
  blockInFocus?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FocusMode {
  id: string;
  name: string;
  description: string;
  color: string;
  /** Multiplies base WebsiteRule.intervalSec when no explicit override exists. */
  globalIntervalMultiplier: number;
  isDefault: boolean;
  isSystem: boolean;
}

export interface ModeRuleOverride {
  id: string;
  modeId: string;
  ruleId: string;
  intervalSec?: number;
  interruptionStyle?: InterruptionStyle;
  enabled?: boolean;
}

export interface ScheduleRule {
  id: string;
  name: string;
  modeId: string;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  enabled: boolean;
  priority: number;
}

export interface TempException {
  id: string;
  domain: string;
  urlPattern?: string;
  reason?: string;
  expiresAt: number;
  createdAt: number;
}

export interface UsageSession {
  id: string;
  dateKey: string;
  domain: string;
  categoryId: string;
  modeId: string;
  ruleId: string | null;
  subActivity?: string;
  precedingDomain?: string;
  startTime: number;
  endTime: number | null;
  lastCheckpointAt: number;
  activeDurationMs: number;
  voiceDurationMs?: number;
  interruptionCount: number;
}

export interface InterruptionEvent {
  id: string;
  dateKey: string;
  sessionId: string;
  domain: string;
  modeId: string;
  timestamp: number;
  snoozeIndex: number;
  styleShown: OverlayStage | 'notification';
  action: InterruptionAction;
  intentTag?: string;
  sessionDurationMs: number;
}

export interface DomainBreakdownEntry {
  domain: string;
  categoryId: string;
  activeMs: number;
  voiceMs?: number;
  visitCount?: number;
  longestSessionMs?: number;
  interruptions: number;
  exits: number;
  subBreakdown?: Record<string, number>;
}

export interface DailySummary {
  dateKey: string;
  totalActiveMs: number;
  productiveMs: number;
  distractingMs: number;
  neutralMs: number;
  interruptionsTotal: number;
  exitsCount: number;
  continuesCount: number;
  domainBreakdown: Record<string, DomainBreakdownEntry>;
}

export interface UserSettings {
  globalDefaultIntervalSec: number;
  idleThresholdSec: number;
  defaultSnoozeDurationSec: number;
  defaultMaxSnoozes: number;
  breathingDelaySec: number;
  trackUnlistedSites: boolean;
  activeModeId: string;
  manualModeOverrideUntil: number | null;
  focusAnchor?: string;
  focusSprintEndsAt?: number | null;
  timerHudVisible?: boolean;
  globalDistractionPoolEnabled?: boolean;
  globalDistractionLimitSec?: number;
}

export interface HudPrefs {
  hidden: boolean;
  x: number | null;
  y: number | null;
}

export interface SiteTimerState {
  domain: string;
  todayMs: number;
  weekMs: number;
  isTracking: boolean;
  activeModeId: string;
  activeModeName: string;
  focusSprintEndsAt: number | null;
  showBouncer: boolean;
  bouncerSnoozedUntil: number | null;
  returnTab: { tabId: number; domain: string; title?: string } | null;
  hudPrefs: HudPrefs;
}

export type TrackingStatus = 'tracking' | 'idle' | 'unfocused' | 'paused';

export interface RuleTimerState {
  dateKey: string;
  accumulatedMs: number;
  nextThresholdMs: number;
  snoozeCount: number;
  lastActiveAt: number;
  leftAt?: number;
}

export interface ProductiveTabRef {
  tabId: number;
  windowId: number;
  domain: string;
  title?: string;
  url: string;
  updatedAt: number;
}

export interface ActiveTrackingState {
  status: TrackingStatus;
  tabId: number | null;
  windowId: number | null;
  url: string | null;
  domain: string | null;
  ruleId: string | null;
  matchedPattern: string | null;
  categoryId: string | null;
  sessionId: string | null;
  sessionStartedAt: number | null;
  lastCheckpointAt: number | null;
  accumulatedMs: number;
  sessionDurationMs?: number;
  nextInterruptAt: number | null;
  effectiveIntervalSec: number | null;
  snoozeCount: number;
  activeInterruptionId: string | null;
  activeInterruptionStage: OverlayStage | 'notification' | null;
  pauseUntil: number | null;
  ruleTimers?: Record<string, RuleTimerState>;
  lastProductiveTab?: ProductiveTabRef | null;
  lastIntentTag?: string;
}

export interface ResolvedRule {
  rule: WebsiteRule | null;
  effectiveIntervalSec: number | null;
  effectiveSnoozeDurationSec: number;
  effectiveMaxSnoozes: number;
  effectiveStyle: InterruptionStyle;
  categoryId: string;
  shouldInterrupt: boolean;
  suppressedByException: TempException | null;
  matchedPattern: string | null;
  isUnlistedFallback: boolean;
}

export interface TodayStats {
  dateKey: string;
  totalActiveMs: number;
  productiveMs: number;
  distractingMs: number;
  neutralMs: number;
  interruptionsTotal: number;
  exitsCount: number;
  continuesCount: number;
  breaksCount: number;
  intentionalCount: number;
}

export interface ShowInterruptionPayload {
  interruptionId: string;
  domain: string;
  urlPattern: string | null;
  elapsedMs: number;
  limitMs: number;
  stage: OverlayStage;
  snoozeCount: number;
  maxSnoozes: number;
  snoozeDurationSec: number;
  breathingDelaySec: number;
  modeName: string;
  modeColor: string;
  focusAnchor?: string;
  returnTab?: { tabId: number; domain: string; title?: string } | null;
  triggeredByGlobalPool?: boolean;
  focusSprintEndsAt?: number | null;
  previousIntentTag?: string;
}

export interface InterruptionActionPayload {
  interruptionId: string;
  action: InterruptionAction;
  intentTag?: string;
  customDurationSec?: number;
  returnToProductiveTab?: boolean;
}

export interface ConfigBundle {
  schemaVersion: number;
  categories: Category[];
  rules: WebsiteRule[];
  modes: FocusMode[];
  modeOverrides: ModeRuleOverride[];
  schedules: ScheduleRule[];
  tempExceptions: TempException[];
  settings: UserSettings;
}

export interface LiveStateResponse {
  state: ActiveTrackingState;
  activeMode: FocusMode;
  activeRule: WebsiteRule | null;
  activeException: TempException | null;
  settings: UserSettings;
  categories: Category[];
  modes: FocusMode[];
  todayStats: TodayStats;
  hudPrefs?: HudPrefs;
}
