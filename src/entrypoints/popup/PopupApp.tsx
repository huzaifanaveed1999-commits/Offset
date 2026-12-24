import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  Eye,
  EyeOff,
  Pause,
  Plus,
  Settings,
  ShieldCheck,
  Square,
  Timer,
} from 'lucide-react';
import type {
  LiveStateResponse,
  SiteTimerState,
  WebsiteRule,
} from '@/core/types';
import {
  formatCountdown,
  formatDuration,
  formatHumanDuration,
} from '@/core/utils/time';
import { ChromeStorageRepository } from '@/core/storage/repository';
import { sendToBackground } from '@/messaging/protocol';
import { OffsetLogo } from '@/ui/OffsetLogo';

const QUICK_INTERVALS = [300, 600, 900, 1800] as const;
const SPRINT_PRESETS = [
  { label: '15m', durationMs: 15 * 60 * 1000 },
  { label: '25m', durationMs: 25 * 60 * 1000 },
  { label: '45m', durationMs: 45 * 60 * 1000 },
  { label: '60m', durationMs: 60 * 60 * 1000 },
] as const;

const STATE_ORDER = ['free_time', 'normal', 'focus'] as const;
const STATE_PALETTE: Record<string, { name: string; color: string }> = {
  free_time: { name: 'Free Time', color: '#D6A14A' },
  normal: { name: 'Balanced', color: '#6BA882' },
  focus: { name: 'Focus', color: '#E26D43' },
};

const CATEGORY_COLOR_MAP: Record<string, string> = {
  productive: '#6BA882',
  neutral: '#D6A14A',
  distracting: '#D96852',
};

function resolveModeColor(modeId: string, fallbackColor?: string): string {
  const mapped = STATE_PALETTE[modeId];
  if (mapped) return mapped.color;
  if (
    fallbackColor &&
    fallbackColor !== '#1ED760' &&
    fallbackColor !== '#6366F1' &&
    fallbackColor !== '#F59E0B'
  ) {
    return fallbackColor;
  }
  return '#6BA882';
}

export function PopupApp() {
  const [live, setLive] = useState<LiveStateResponse | null>(null);
  const [siteTimer, setSiteTimer] = useState<{
    data: SiteTimerState;
    fetchedAt: number;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [anchorDraft, setAnchorDraft] = useState('');
  const anchorLoadedRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const loadState = useCallback(async () => {
    try {
      const res = await sendToBackground({ type: 'GET_LIVE_STATE' });
      if (res && res.state) {
        setLive(res);
        if (!anchorLoadedRef.current) {
          setAnchorDraft(res.settings.focusAnchor ?? '');
          anchorLoadedRef.current = true;
        }
        if (res.state.domain) {
          try {
            const timer = await sendToBackground({
              type: 'GET_SITE_TIMER',
              domain: res.state.domain,
            });
            if (timer) {
              setSiteTimer({ data: timer, fetchedAt: Date.now() });
            } else {
              setSiteTimer(null);
            }
          } catch {
            // Leave previous timer readout intact if SW is busy.
          }
        } else {
          setSiteTimer(null);
        }
      }
    } catch {
      // Service worker may still be initializing.
    }
  }, []);

  useEffect(() => {
    void loadState();
    const onStorageChange = () => {
      void loadState();
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      chrome.storage.onChanged.removeListener(onStorageChange);
      window.clearInterval(tick);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, [loadState]);

  const showNotice = (msg: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setStatusNotice(msg);
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 2400);
  };

  const handleSaveAnchor = async () => {
    setBusy(true);
    try {
      await sendToBackground({
        type: 'SET_FOCUS_ANCHOR',
        anchor: anchorDraft,
      });
      await loadState();
      showNotice(anchorDraft.trim() ? 'Focus note saved' : 'Focus note cleared');
    } finally {
      setBusy(false);
    }
  };

  const handleModeChange = async (modeId: string) => {
    if (live?.activeMode?.id === modeId) return;
    setBusy(true);
    try {
      await sendToBackground({ type: 'SET_ACTIVE_MODE', modeId });
      await loadState();
      const label =
        live?.modes.find((m) => m.id === modeId)?.name ??
        STATE_PALETTE[modeId]?.name ??
        modeId;
      showNotice(`Switched to ${label}`);
    } finally {
      setBusy(false);
    }
  };

  const handleStartSprint = async (durationMs: number) => {
    setBusy(true);
    try {
      const anchor = anchorDraft.trim() || undefined;
      await sendToBackground({
        type: 'START_FOCUS_SPRINT',
        durationMs,
        anchor,
      });
      await loadState();
      showNotice(`${Math.round(durationMs / 60000)}m focus sprint started`);
    } finally {
      setBusy(false);
    }
  };

  const handleEndSprint = async () => {
    setBusy(true);
    try {
      await sendToBackground({ type: 'END_FOCUS_SPRINT' });
      await loadState();
      showNotice('Focus sprint ended');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHud = async () => {
    const currentlyHidden = Boolean(live?.hudPrefs?.hidden);
    setBusy(true);
    try {
      await sendToBackground({
        type: 'SET_HUD_PREFS',
        prefs: { hidden: !currentlyHidden },
      });
      await loadState();
      showNotice(
        currentlyHidden ? 'On-page timer shown' : 'On-page timer hidden'
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async (durationMs: number) => {
    setBusy(true);
    try {
      await sendToBackground({ type: 'PAUSE_MONITORING', durationMs });
      await loadState();
      const mins = Math.round(durationMs / 60000);
      showNotice(
        mins >= 60 ? `Paused for ${mins / 60}h` : `Paused for ${mins}m`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    setBusy(true);
    try {
      await sendToBackground({ type: 'RESUME_MONITORING' });
      await loadState();
      showNotice('Tracking resumed');
    } finally {
      setBusy(false);
    }
  };

  const handleIntentionalSession = async () => {
    if (!live?.state.domain) return;
    setBusy(true);
    try {
      await sendToBackground({
        type: 'ADD_TEMP_EXCEPTION',
        domain: live.state.domain,
        durationMs: 30 * 60 * 1000,
        reason: 'Intentional session from popup',
      });
      await loadState();
      showNotice('30m exception added');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAddRule = async (domain: string) => {
    setBusy(true);
    try {
      const repo = new ChromeStorageRepository();
      const cfg = await repo.getConfig();
      const ts = Date.now();
      const newRule: WebsiteRule = {
        id: `rule-${crypto.randomUUID().slice(0, 8)}`,
        domain,
        categoryId: 'entertainment',
        intervalSec: cfg.settings.globalDefaultIntervalSec,
        snoozeDurationSec: cfg.settings.defaultSnoozeDurationSec,
        maxSnoozes: cfg.settings.defaultMaxSnoozes,
        interruptionStyle: 'ladder',
        enabled: true,
        trackWhenAudible: false,
        createdAt: ts,
        updatedAt: ts,
      };
      await repo.saveRules([...cfg.rules, newRule]);
      await sendToBackground({ type: 'RULES_UPDATED' });
      await loadState();
      showNotice(`Rule added for ${domain}`);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickInterval = async (intervalSec: number) => {
    const activeRule = live?.activeRule;
    if (!activeRule) return;
    setBusy(true);
    try {
      const repo = new ChromeStorageRepository();
      const cfg = await repo.getConfig();
      const updated = cfg.rules.map((r) =>
        r.id === activeRule.id
          ? { ...r, intervalSec, updatedAt: Date.now() }
          : r
      );
      await repo.saveRules(updated);
      await sendToBackground({ type: 'RULES_UPDATED' });
      await loadState();
      showNotice(`Check-in set to ${Math.round(intervalSec / 60)}m`);
    } finally {
      setBusy(false);
    }
  };

  const openDashboard = () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('/dashboard.html') });
  };

  const state = live?.state;
  const activeMode = live?.activeMode;
  const activeModeId = activeMode?.id ?? 'normal';
  const isFreeTime = activeModeId === 'free_time';
  const isFocusMode = activeModeId === 'focus';
  const modeColor = resolveModeColor(activeModeId, activeMode?.color);
  const hudHidden = Boolean(live?.hudPrefs?.hidden);
  const sprintEndsAt = live?.settings.focusSprintEndsAt ?? null;
  const isSprintActive = sprintEndsAt !== null && sprintEndsAt > now;
  const isPaused =
    state?.status === 'paused' &&
    state.pauseUntil !== null &&
    state.pauseUntil > now;

  // Header status badge
  const statusPill = isPaused
    ? { label: 'Paused', color: '#D6A14A' }
    : isSprintActive
      ? { label: 'Sprint', color: '#E26D43' }
      : { label: 'Active', color: '#6BA882' };

  // Ordered 3-state hardware rocker options
  const stateOptions = STATE_ORDER.map((id) => {
    const mode = live?.modes.find((m) => m.id === id);
    const fallback = STATE_PALETTE[id] ?? {
      name: id,
      color: '#6BA882',
    };
    return {
      id,
      name: mode?.name ?? fallback.name,
      color: resolveModeColor(id, mode?.color ?? fallback.color),
    };
  });

  // Live check-in timer delta
  const liveDeltaMs =
    state?.status === 'tracking' && state.lastCheckpointAt !== null
      ? Math.max(0, Math.min(3_600_000, now - state.lastCheckpointAt))
      : 0;
  const elapsedMs = (state?.accumulatedMs ?? 0) + liveDeltaMs;
  const intervalMs = state?.effectiveIntervalSec
    ? state.effectiveIntervalSec * 1000
    : null;
  const remainingMs =
    state?.nextInterruptAt !== null && state?.nextInterruptAt !== undefined
      ? Math.max(0, state.nextInterruptAt - now)
      : null;
  const progressPct =
    intervalMs && intervalMs > 0
      ? Math.min(100, Math.max(0, (elapsedMs / intervalMs) * 100))
      : 0;

  // Live Today & 7-day site totals
  const matchingSiteTimer =
    siteTimer && state?.domain && siteTimer.data.domain === state.domain
      ? siteTimer
      : null;
  const siteTimerTickMs =
    matchingSiteTimer && state?.status === 'tracking'
      ? Math.max(0, Math.min(3_600_000, now - matchingSiteTimer.fetchedAt))
      : 0;
  const siteTodayMs = matchingSiteTimer
    ? matchingSiteTimer.data.todayMs + siteTimerTickMs
    : elapsedMs;
  const siteWeekMs = matchingSiteTimer
    ? matchingSiteTimer.data.weekMs + siteTimerTickMs
    : null;

  const activeCategory = live?.categories.find(
    (c) => c.id === state?.categoryId
  );
  const categoryDotColor = activeCategory
    ? CATEGORY_COLOR_MAP[activeCategory.polarity] ?? '#A9A297'
    : '#716B62';

  const stats = live?.todayStats;
  const totalTodayActive = stats?.totalActiveMs ?? 0;
  const totalInterrupts = stats?.interruptionsTotal ?? 0;
  const exitsTotal = (stats?.exitsCount ?? 0) + (stats?.breaksCount ?? 0);

  // Cross-site distraction pool readout
  const poolEnabled = live?.settings.globalDistractionPoolEnabled !== false;
  const poolLimitMs =
    Math.max(60, live?.settings.globalDistractionLimitSec ?? 900) * 1000;
  const poolEntry = state?.ruleTimers?.['__global_distracting__'];
  const isCurrentDistracting =
    activeCategory?.polarity === 'distracting' &&
    state?.status === 'tracking' &&
    state.effectiveIntervalSec !== null;
  const poolUsedMs =
    (poolEntry?.accumulatedMs ?? 0) + (isCurrentDistracting ? liveDeltaMs : 0);
  const poolThresholdMs = poolEntry?.nextThresholdMs ?? poolLimitMs;
  const poolRemainingMs = Math.max(0, poolThresholdMs - poolUsedMs);
  const poolCycleUsedMs = Math.max(0, poolLimitMs - poolRemainingMs);
  const poolPct =
    poolLimitMs > 0
      ? Math.min(100, Math.round((poolCycleUsedMs / poolLimitMs) * 100))
      : 0;

  return (
    <div className="w-[380px] min-h-[480px] bg-[#141311] text-[#F3EFE8] flex flex-col">
      {/* Header */}
      <header className="px-4 pt-3.5 pb-3 border-b border-[rgba(244,238,228,0.08)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <OffsetLogo size={24} accentColor={modeColor} />
            <span className="font-semibold tracking-[-0.015em] text-[15px] text-[#F3EFE8]">
              Offset
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-2 py-0.5 text-[10px] font-medium tracking-[0.02em] text-[#A9A297]">
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: statusPill.color }}
              />
              <span>{statusPill.label}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleHud()}
              className={`w-7 h-7 inline-flex items-center justify-center rounded-[8px] border transition cursor-pointer ${
                hudHidden
                  ? 'bg-[#1C1A18] text-[#716B62] border-[rgba(244,238,228,0.08)] hover:text-[#F3EFE8] hover:border-[rgba(244,238,228,0.16)]'
                  : 'bg-[#25221F] text-[#F3EFE8] border-[rgba(244,238,228,0.12)] hover:bg-[#2E2A26]'
              }`}
              title={hudHidden ? 'Show on-page timer' : 'Hide on-page timer'}
              aria-label={
                hudHidden ? 'Show on-page timer' : 'Hide on-page timer'
              }
            >
              {hudHidden ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5 text-[#6BA882]" />
              )}
            </button>

            <button
              type="button"
              onClick={openDashboard}
              className="w-7 h-7 inline-flex items-center justify-center rounded-[8px] bg-[#1C1A18] hover:bg-[#25221F] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] text-[#A9A297] hover:text-[#F3EFE8] transition cursor-pointer"
              title="Open dashboard"
              aria-label="Open dashboard"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 3-State Hardware Rocker Switch */}
        <div
          role="radiogroup"
          aria-label="Protection mode"
          className="grid grid-cols-3 gap-[3px] rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] p-[3px]"
        >
          {stateOptions.map((opt) => {
            const selected = opt.id === activeModeId;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                onClick={() => void handleModeChange(opt.id)}
                className={`flex items-center justify-center gap-1.5 rounded-[6px] py-1.5 text-[11px] font-medium transition cursor-pointer ${
                  selected
                    ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.12)] bezel-card'
                    : 'text-[#716B62] border border-transparent hover:text-[#A9A297] hover:bg-[#1C1A18]/60'
                }`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0 transition-opacity"
                  style={{
                    backgroundColor: opt.color,
                    opacity: selected ? 1 : 0.45,
                  }}
                />
                <span>{opt.name}</span>
              </button>
            );
          })}
        </div>

        {/* Compact Focus Sprint Controls (shown when Focus is selected or a sprint is running) */}
        {isSprintActive && sprintEndsAt !== null ? (
          <div className="rounded-[8px] bg-[#1C1A18] border border-[rgba(226,109,67,0.28)] px-3 py-2 bezel-card flex items-center justify-between gap-2.5">
            <div className="min-w-0 flex items-center gap-2">
              <Timer className="w-3.5 h-3.5 text-[#E26D43] shrink-0" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-clock text-[13px] font-medium text-[#F3EFE8]">
                    {formatCountdown(Math.max(0, sprintEndsAt - now))}
                  </span>
                  <span className="text-[10px] uppercase tracking-[0.06em] text-[#E26D43]">
                    Sprint
                  </span>
                </div>
                <p className="text-[11px] text-[#A9A297] truncate">
                  {live?.settings.focusAnchor?.trim() || 'Focused session'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEndSprint()}
              className="inline-flex items-center gap-1 shrink-0 rounded-[8px] bg-[#25221F] hover:bg-[#C95248]/20 hover:text-[#F3EFE8] hover:border-[rgba(201,82,72,0.4)] border border-[rgba(244,238,228,0.1)] px-2.5 py-1.5 text-[11px] font-medium text-[#A9A297] transition cursor-pointer"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>End</span>
            </button>
          </div>
        ) : isFocusMode ? (
          <div className="rounded-[8px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] p-2.5 bezel-card space-y-2">
            <div className="flex items-center gap-2">
              <input
                id="offset-focus-anchor"
                type="text"
                maxLength={140}
                value={anchorDraft}
                onChange={(e) => setAnchorDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveAnchor();
                }}
                onBlur={() => {
                  if (anchorDraft !== (live?.settings.focusAnchor ?? '')) {
                    void handleSaveAnchor();
                  }
                }}
                placeholder="What are you working on?"
                aria-label="Focus task note"
                className="flex-1 min-w-0 rounded-[6px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] px-2.5 py-1.5 text-[12px] text-[#F3EFE8] placeholder-[#716B62] focus:border-[rgba(226,109,67,0.6)] focus:outline-none"
              />
              {anchorDraft !== (live?.settings.focusAnchor ?? '') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveAnchor()}
                  className="rounded-[6px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.1)] px-2.5 py-1.5 text-[11px] font-medium text-[#F3EFE8] cursor-pointer shrink-0"
                >
                  Save
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-[#716B62] pr-1 shrink-0">
                Sprint
              </span>
              <div className="flex-1 grid grid-cols-4 gap-1">
                {SPRINT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartSprint(preset.durationMs)}
                    className="rounded-[6px] bg-[#25221F] hover:bg-[#E26D43] text-[#F3EFE8] hover:text-[#141311] border border-[rgba(244,238,228,0.08)] hover:border-[#E26D43] py-1 text-[11px] font-medium font-clock transition cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </header>

      {/* Main Content */}
      <main className="flex-1 px-4 py-3.5 flex flex-col gap-3">
        {statusNotice && (
          <div className="rounded-[8px] bg-[#25221F] border border-[rgba(244,238,228,0.12)] px-3 py-1.5 text-[11px] font-medium text-[#F3EFE8] text-center bezel-card">
            {statusNotice}
          </div>
        )}

        {/* Dominant Current-Site Instrument Card */}
        <section className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] p-4 bezel-card">
          {isPaused ? (
            <div className="py-5 text-center">
              <div className="w-9 h-9 rounded-[8px] bg-[#25221F] border border-[rgba(244,238,228,0.08)] flex items-center justify-center mx-auto mb-3">
                <Pause className="w-4 h-4 text-[#D6A14A]" />
              </div>
              <h1 className="font-editorial text-[20px] font-normal text-[#F3EFE8] leading-tight mb-1">
                Paused for now
              </h1>
              <p className="text-[12px] text-[#A9A297] mb-4 font-clock">
                Resumes in{' '}
                {formatCountdown(Math.max(0, (state?.pauseUntil ?? now) - now))}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResume()}
                className="rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] text-[12px] font-semibold px-4 py-2 transition cursor-pointer"
              >
                Resume monitoring
              </button>
            </div>
          ) : state?.status === 'tracking' && state.domain ? (
            <>
              <div className="flex items-start justify-between gap-2 mb-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="text-[15px] font-semibold tracking-[-0.01em] text-[#F3EFE8] truncate">
                      {state.domain}
                    </h1>
                    {state.matchedPattern && (
                      <span className="text-[10px] font-clock px-1.5 py-0.5 rounded-[6px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] text-[#A9A297] shrink-0">
                        {state.matchedPattern}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: categoryDotColor }}
                    />
                    <span className="text-[11px] text-[#A9A297]">
                      {activeCategory?.name ?? 'General'}
                    </span>
                  </div>
                </div>

                <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-[#716B62] shrink-0 pt-0.5">
                  Today
                </span>
              </div>

              {/* Instrument Monospace Time Readout */}
              <div className="flex items-baseline justify-between gap-2 mb-3">
                <span className="font-clock text-[38px] leading-none font-medium tracking-[-0.03em] text-[#F3EFE8]">
                  {formatDuration(siteTodayMs)}
                </span>
                <div className="flex flex-col items-end gap-0.5 text-right">
                  {siteWeekMs !== null && (
                    <span className="font-clock text-[11px] text-[#A9A297]">
                      7d {formatHumanDuration(siteWeekMs)}
                    </span>
                  )}
                  {intervalMs && (
                    <span className="font-clock text-[11px] text-[#716B62]">
                      limit {formatHumanDuration(intervalMs)}
                    </span>
                  )}
                </div>
              </div>

              {/* Check-in Hairline Progress Bar */}
              {intervalMs ? (
                <div className="mb-3.5">
                  <div className="h-[3px] w-full rounded-[2px] bg-[#0E0D0C] overflow-hidden">
                    <div
                      className="h-full transition-all duration-500"
                      style={{
                        width: `${progressPct}%`,
                        backgroundColor:
                          progressPct >= 85 ? '#D6A14A' : modeColor,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between mt-2 text-[11px] text-[#A9A297]">
                    <span className="flex items-center gap-1.5 font-clock">
                      <Clock className="w-3 h-3 text-[#716B62]" />
                      {state.activeInterruptionId
                        ? 'Check-in open'
                        : remainingMs !== null
                          ? `Next check-in ${formatCountdown(remainingMs)}`
                          : 'Tracking'}
                    </span>
                    {state.snoozeCount > 0 && (
                      <span className="text-[#D6A14A] font-clock text-[10px]">
                        Snooze {state.snoozeCount}
                      </span>
                    )}
                  </div>
                </div>
              ) : live?.activeException ? (
                <div className="mb-3.5 rounded-[8px] bg-[#6BA882]/[0.12] border border-[#6BA882]/[0.24] px-3 py-2 flex items-center gap-2 text-[11px] text-[#A9A297]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#6BA882] shrink-0" />
                  <span className="font-clock text-[#F3EFE8]">
                    Intentional ·{' '}
                    {formatCountdown(
                      Math.max(0, live.activeException.expiresAt - now)
                    )}{' '}
                    left
                  </span>
                </div>
              ) : (
                <p className="text-[11px] text-[#716B62] mb-3.5">
                  No check-in set for this site.
                </p>
              )}

              {/* Contextual Quick Controls */}
              {live?.activeRule ? (
                <div className="space-y-2 pt-3 border-t border-[rgba(244,238,228,0.06)]">
                  <div className="grid grid-cols-4 gap-1 rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] p-[3px]">
                    {QUICK_INTERVALS.map((sec) => {
                      const active = live.activeRule?.intervalSec === sec;
                      return (
                        <button
                          key={sec}
                          type="button"
                          disabled={busy}
                          onClick={() => void handleQuickInterval(sec)}
                          className={`py-1.5 rounded-[6px] text-[11px] font-medium font-clock transition cursor-pointer ${
                            active
                              ? 'bg-[#F3EFE8] text-[#141311]'
                              : 'text-[#716B62] hover:text-[#F3EFE8] hover:bg-[#1C1A18]'
                          }`}
                        >
                          {sec / 60}m
                        </button>
                      );
                    })}
                  </div>
                  {!live.activeException && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleIntentionalSession()}
                      className="w-full py-2 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] text-[12px] font-medium text-[#F3EFE8] transition cursor-pointer"
                    >
                      Intentional session (+30m)
                    </button>
                  )}
                </div>
              ) : (
                <div className="pt-3 border-t border-[rgba(244,238,228,0.06)]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleQuickAddRule(state.domain!)}
                    className="w-full flex items-center justify-center gap-1.5 py-2 rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] text-[12px] font-semibold transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span className="truncate">Add rule for {state.domain}</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="py-5 text-center">
              <div className="w-9 h-9 rounded-[8px] bg-[#25221F] border border-[rgba(244,238,228,0.08)] flex items-center justify-center mx-auto mb-3">
                <ShieldCheck className="w-4 h-4 text-[#6BA882]" />
              </div>
              <h1 className="font-editorial text-[20px] font-normal text-[#F3EFE8] leading-tight mb-1">
                Ready when you browse
              </h1>
              <p className="text-[12px] text-[#A9A297] max-w-[240px] mx-auto">
                Open any website to see live time and set a calm check-in limit.
              </p>
            </div>
          )}
        </section>

        {/* Cross-Site Global Distraction Pool */}
        {poolEnabled && (
          <section className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-3.5 py-2.5 bezel-card">
            <div className="flex items-center justify-between text-[11px] mb-2">
              <span className="font-medium text-[#A9A297]">
                Distraction pool
              </span>
              {isFreeTime ? (
                <span className="text-[10px] font-medium text-[#D6A14A]">
                  Paused in Free Time
                </span>
              ) : (
                <span className="font-clock text-[#F3EFE8]">
                  {formatHumanDuration(poolCycleUsedMs)}{' '}
                  <span className="text-[#716B62]">
                    / {formatHumanDuration(poolLimitMs)}
                  </span>
                </span>
              )}
            </div>
            <div className="h-[3px] w-full rounded-[2px] bg-[#0E0D0C] overflow-hidden">
              <div
                className="h-full transition-all duration-500"
                style={{
                  width: `${isFreeTime ? 0 : poolPct}%`,
                  backgroundColor:
                    poolPct >= 85
                      ? '#C95248'
                      : poolPct >= 60
                        ? '#D6A14A'
                        : '#6BA882',
                }}
              />
            </div>
          </section>
        )}

        {/* Today's Reality 3-Tile Readout */}
        <section className="grid grid-cols-3 gap-2">
          <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-3 py-2.5 bezel-card">
            <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-[#716B62] mb-1">
              Active
            </div>
            <div className="font-clock text-[13px] font-medium text-[#F3EFE8]">
              {formatHumanDuration(totalTodayActive)}
            </div>
          </div>
          <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-3 py-2.5 bezel-card">
            <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-[#716B62] mb-1">
              Drift
            </div>
            <div className="font-clock text-[13px] font-medium text-[#D96852]">
              {formatHumanDuration(stats?.distractingMs ?? 0)}
            </div>
          </div>
          <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-3 py-2.5 bezel-card">
            <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-[#716B62] mb-1">
              Exits
            </div>
            <div className="font-clock text-[13px] font-medium text-[#6BA882]">
              {exitsTotal}
              <span className="text-[#716B62]"> / {totalInterrupts}</span>
            </div>
          </div>
        </section>
      </main>

      {/* Footer Actions */}
      <footer className="px-4 pb-3.5 pt-1 flex items-center gap-2">
        {!isPaused && (
          <div className="flex items-center gap-1 rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] p-[2px] shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePause(15 * 60 * 1000)}
              className="rounded-[6px] px-2 py-1.5 text-[11px] font-medium text-[#A9A297] hover:text-[#F3EFE8] hover:bg-[#25221F] transition cursor-pointer font-clock"
              title="Pause monitoring for 15 minutes"
            >
              Pause 15m
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePause(60 * 60 * 1000)}
              className="rounded-[6px] px-2 py-1.5 text-[11px] font-medium text-[#A9A297] hover:text-[#F3EFE8] hover:bg-[#25221F] transition cursor-pointer font-clock"
              title="Pause monitoring for 1 hour"
            >
              1h
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={openDashboard}
          className="flex-1 flex items-center justify-center gap-1.5 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.1)] hover:border-[rgba(244,238,228,0.16)] py-2 text-[12px] font-medium text-[#F3EFE8] transition cursor-pointer"
        >
          <span>Open dashboard</span>
          <ArrowUpRight className="w-3.5 h-3.5 text-[#A9A297]" />
        </button>
      </footer>
    </div>
  );
}
