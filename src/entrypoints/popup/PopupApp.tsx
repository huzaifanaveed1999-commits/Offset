import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  Clock,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { LiveStateResponse, WebsiteRule } from '@/core/types';
import {
  formatCountdown,
  formatDuration,
  formatHumanDuration,
} from '@/core/utils/time';
import { ChromeStorageRepository } from '@/core/storage/repository';
import { sendToBackground } from '@/messaging/protocol';
import { OffsetLogo } from '@/ui/OffsetLogo';

const QUICK_INTERVALS = [300, 600, 900, 1800] as const;

export function PopupApp() {
  const [live, setLive] = useState<LiveStateResponse | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [pauseMenuOpen, setPauseMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [anchorDraft, setAnchorDraft] = useState('');
  const [anchorLoaded, setAnchorLoaded] = useState(false);
  const [pendingGuard, setPendingGuard] = useState<{
    kind: 'pause' | 'intentional';
    durationMs: number;
    label: string;
    remainingSec: number;
  } | null>(null);

  useEffect(() => {
    if (!pendingGuard || pendingGuard.remainingSec <= 0) return;
    const t = window.setTimeout(() => {
      setPendingGuard((prev) =>
        prev ? { ...prev, remainingSec: Math.max(0, prev.remainingSec - 1) } : null
      );
    }, 1000);
    return () => window.clearTimeout(t);
  }, [pendingGuard]);

  const loadState = useCallback(async () => {
    try {
      const res = await sendToBackground({ type: 'GET_LIVE_STATE' });
      if (res && res.state) {
        setLive(res);
        if (!anchorLoaded) {
          setAnchorDraft(res.settings.focusAnchor ?? '');
          setAnchorLoaded(true);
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
    };
  }, [loadState]);

  const handleSaveAnchor = async () => {
    setBusy(true);
    try {
      await sendToBackground({
        type: 'SET_FOCUS_ANCHOR',
        anchor: anchorDraft,
      });
      await loadState();
      showNotice(anchorDraft.trim() ? 'Focus anchor saved' : 'Focus anchor cleared');
    } finally {
      setBusy(false);
    }
  };

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => setStatusNotice(null), 2400);
  };

  const handleModeChange = async (modeId: string) => {
    setModeMenuOpen(false);
    setBusy(true);
    try {
      await sendToBackground({ type: 'SET_ACTIVE_MODE', modeId });
      await loadState();
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async (durationMs: number) => {
    setPauseMenuOpen(false);
    setBusy(true);
    try {
      await sendToBackground({ type: 'PAUSE_MONITORING', durationMs });
      await loadState();
      showNotice(`Paused for ${Math.round(durationMs / 60000)}m`);
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    setPauseMenuOpen(false);
    setBusy(true);
    try {
      await sendToBackground({ type: 'RESUME_MONITORING' });
      await loadState();
      showNotice('Monitoring resumed');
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
      showNotice('30m intentional exception added');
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
      showNotice(`Added ${domain}`);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickInterval = async (intervalSec: number) => {
    if (!live?.activeRule) return;
    setBusy(true);
    try {
      const repo = new ChromeStorageRepository();
      const cfg = await repo.getConfig();
      const updated = cfg.rules.map((r) =>
        r.id === live.activeRule!.id
          ? { ...r, intervalSec, updatedAt: Date.now() }
          : r
      );
      await repo.saveRules(updated);
      await sendToBackground({ type: 'RULES_UPDATED' });
      await loadState();
      showNotice(`Updated limit to ${Math.round(intervalSec / 60)}m`);
    } finally {
      setBusy(false);
    }
  };

  const openDashboard = () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('/dashboard.html') });
  };

  const state = live?.state;
  const activeMode = live?.activeMode;
  const modeColor = activeMode?.color ?? '#1ED760';
  const isPaused =
    state?.status === 'paused' &&
    state.pauseUntil !== null &&
    state.pauseUntil > now;

  const startGuardedAction = (
    kind: 'pause' | 'intentional',
    durationMs: number,
    label: string
  ) => {
    setPauseMenuOpen(false);
    setPendingGuard({ kind, durationMs, label, remainingSec: 4 });
  };

  const confirmGuardedAction = async () => {
    if (!pendingGuard || pendingGuard.remainingSec > 0) return;
    const action = pendingGuard;
    setPendingGuard(null);
    if (action.kind === 'pause') {
      await handlePause(action.durationMs);
    } else {
      await handleIntentionalSession();
    }
  };

  // Compute live elapsed timer purely client-side without polling SW.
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

  const activeCategory = live?.categories.find(
    (c) => c.id === state?.categoryId
  );

  const stats = live?.todayStats;
  const totalTodayActive = (stats?.totalActiveMs ?? 0) + 0;
  const totalInterrupts = stats?.interruptionsTotal ?? 0;
  const exitsTotal = (stats?.exitsCount ?? 0) + (stats?.breaksCount ?? 0);

  // Live Cross-Site Global Distraction Pool readout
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
    <div className="w-[380px] min-h-[520px] bg-[#121212] text-white flex flex-col relative overflow-hidden">
      {/* Subtle mode-tinted ambient top gradient */}
      <div
        className="pointer-events-none absolute -top-24 -left-12 w-[460px] h-[220px] opacity-20 blur-3xl"
        style={{
          background: `radial-gradient(ellipse at center, ${modeColor}, transparent 70%)`,
        }}
      />

      {/* Header */}
      <header className="relative z-20 flex items-center justify-between px-4 pt-4 pb-3 border-b border-white/[0.06]">
        <div className="flex items-center gap-2.5">
          <OffsetLogo size={26} accentColor={modeColor} />
          <span className="font-bold tracking-tight text-[15px]">Offset</span>
        </div>

        <div className="flex items-center gap-2">
          {/* Mode Picker */}
          <div className="relative">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setModeMenuOpen((v) => !v);
                setPauseMenuOpen(false);
              }}
              className="flex items-center gap-1.5 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/[0.08] px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
              aria-haspopup="listbox"
              aria-expanded={modeMenuOpen}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: modeColor }}
              />
              <span>{activeMode?.name ?? 'Normal'}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#b3b3b3]" />
            </button>

            {modeMenuOpen && (
              <div
                role="listbox"
                className="absolute right-0 mt-1.5 w-60 rounded-xl bg-[#242424] border border-white/10 shadow-2xl p-1.5 z-50"
              >
                {live?.modes.map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    role="option"
                    aria-selected={mode.id === activeMode?.id}
                    onClick={() => void handleModeChange(mode.id)}
                    className={`w-full flex flex-col gap-0.5 px-2.5 py-2 rounded-lg text-left transition cursor-pointer ${
                      mode.id === activeMode?.id
                        ? 'bg-white/10 text-white'
                        : 'text-[#b3b3b3] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: mode.color }}
                      />
                      <span className="flex-1 text-white">{mode.name}</span>
                      <span className="text-[10px] text-[#727272] tabular-nums">
                        {mode.globalIntervalMultiplier}×
                      </span>
                    </div>
                    {mode.description && (
                      <span className="text-[10px] text-[#9a9a9a] pl-4 leading-snug">
                        {mode.description}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Pause Button */}
          <div className="relative">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (isPaused) {
                  void handleResume();
                } else {
                  setPauseMenuOpen((v) => !v);
                  setModeMenuOpen(false);
                }
              }}
              aria-label={isPaused ? 'Resume monitoring' : 'Pause monitoring'}
              className={`w-8 h-8 rounded-full flex items-center justify-center border transition cursor-pointer ${
                isPaused
                  ? 'bg-[#1ED760] text-black border-transparent hover:bg-[#1FDF64]'
                  : 'bg-[#242424] text-[#b3b3b3] border-white/[0.08] hover:bg-[#2a2a2a] hover:text-white'
              }`}
            >
              {isPaused ? (
                <Play className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Pause className="w-3.5 h-3.5" />
              )}
            </button>

            {pauseMenuOpen && !isPaused && (
              <div className="absolute right-0 mt-1.5 w-36 rounded-xl bg-[#242424] border border-white/10 shadow-2xl p-1.5 z-50">
                <button
                  type="button"
                  onClick={() =>
                    startGuardedAction('pause', 15 * 60 * 1000, 'Pause 15 min')
                  }
                  className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-[#d4d4d4] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                >
                  Pause 15 min
                </button>
                <button
                  type="button"
                  onClick={() =>
                    startGuardedAction('pause', 60 * 60 * 1000, 'Pause 1 hour')
                  }
                  className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-[#d4d4d4] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                >
                  Pause 1 hour
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 px-4 py-4 flex flex-col gap-3.5">
        {statusNotice && (
          <div className="rounded-lg bg-[#1ED760]/15 border border-[#1ED760]/30 px-3 py-1.5 text-xs font-medium text-[#1ED760] text-center">
            {statusNotice}
          </div>
        )}

        {pendingGuard && (
          <div className="rounded-xl bg-[#1E1E1E] border border-[#F59E0B]/40 p-3 space-y-2">
            <div className="text-xs text-[#d4d4d4]">
              Take a quick breath before choosing{' '}
              <strong className="text-white">{pendingGuard.label}</strong>.
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pendingGuard.remainingSec > 0 || busy}
                onClick={() => void confirmGuardedAction()}
                className="flex-1 rounded-full bg-[#F59E0B] disabled:bg-[#2A2A2A] disabled:text-[#727272] text-black font-bold text-xs py-1.5 transition cursor-pointer"
              >
                {pendingGuard.remainingSec > 0
                  ? `Confirm in ${pendingGuard.remainingSec}s…`
                  : `Confirm ${pendingGuard.label}`}
              </button>
              <button
                type="button"
                onClick={() => setPendingGuard(null)}
                className="rounded-full bg-[#242424] hover:bg-[#2a2a2a] text-[#b3b3b3] hover:text-white text-xs font-semibold px-3 py-1.5 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Active Website Hero Card */}
        <section className="rounded-2xl bg-[#1E1E1E] border border-white/[0.07] p-4 shadow-lg">
          {isPaused ? (
            <div className="py-5 text-center">
              <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mx-auto mb-3">
                <Pause className="w-4 h-4 text-[#b3b3b3]" />
              </div>
              <p className="text-sm font-semibold text-white mb-1">
                Monitoring Paused
              </p>
              <p className="text-xs text-[#b3b3b3] mb-4 tabular-nums">
                Resumes in{' '}
                {formatCountdown(Math.max(0, (state?.pauseUntil ?? now) - now))}
              </p>
              <button
                type="button"
                onClick={() => void handleResume()}
                className="rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black text-xs font-bold px-5 py-2 transition cursor-pointer"
              >
                Resume Now
              </button>
            </div>
          ) : state?.status === 'tracking' && state.domain ? (
            <>
              <div className="flex items-start justify-between gap-2 mb-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="text-[17px] font-bold tracking-tight truncate">
                      {state.domain}
                    </h1>
                    {state.matchedPattern && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.08] text-[#b3b3b3] shrink-0">
                        {state.matchedPattern}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: activeCategory?.color ?? '#a1a1aa',
                      }}
                    />
                    <span className="text-[11px] font-medium text-[#b3b3b3]">
                      {activeCategory?.name ?? 'General'}
                    </span>
                  </div>
                </div>

                <span className="text-[10px] uppercase tracking-wider font-semibold text-[#727272] shrink-0 pt-1">
                  Active
                </span>
              </div>

              <div className="flex items-baseline justify-between mb-2">
                <span className="text-[36px] leading-none font-extrabold tracking-tight tabular-nums">
                  {formatDuration(elapsedMs)}
                </span>
                {intervalMs && (
                  <span className="text-xs text-[#b3b3b3] tabular-nums">
                    of {formatHumanDuration(intervalMs)}
                  </span>
                )}
              </div>

              {/* Progress Bar */}
              {intervalMs ? (
                <div className="mb-3">
                  <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${progressPct}%`,
                        backgroundColor:
                          progressPct >= 85 ? '#F59E0B' : modeColor,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between mt-1.5 text-[11px] text-[#b3b3b3]">
                    <span className="flex items-center gap-1 tabular-nums">
                      <Clock className="w-3 h-3" />
                      {state.activeInterruptionId
                        ? 'Check-in open on tab'
                        : remainingMs !== null
                          ? `Next check-in in ${formatCountdown(remainingMs)}`
                          : 'Active'}
                    </span>
                    {state.snoozeCount > 0 && (
                      <span className="text-[#F59E0B] font-medium tabular-nums">
                        Snooze {state.snoozeCount}
                      </span>
                    )}
                  </div>
                </div>
              ) : live?.activeException ? (
                <div className="mb-3 rounded-lg bg-[#1ED760]/10 border border-[#1ED760]/25 px-3 py-2 flex items-center gap-2 text-xs text-[#1ED760]">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span className="tabular-nums">
                    Intentional session ·{' '}
                    {formatCountdown(
                      Math.max(0, live.activeException.expiresAt - now)
                    )}{' '}
                    left
                  </span>
                </div>
              ) : (
                <p className="text-xs text-[#727272] mb-3">
                  No check-in timer set for this website.
                </p>
              )}

              {/* Contextual Quick Controls */}
              {live?.activeRule ? (
                <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-1.5">
                    {QUICK_INTERVALS.map((sec) => {
                      const active = live.activeRule?.intervalSec === sec;
                      return (
                        <button
                          key={sec}
                          type="button"
                          disabled={busy}
                          onClick={() => void handleQuickInterval(sec)}
                          className={`flex-1 py-1.5 rounded-full text-[11px] font-semibold transition cursor-pointer tabular-nums ${
                            active
                              ? 'bg-white text-black'
                              : 'bg-[#2A2A2A] text-[#b3b3b3] hover:text-white hover:bg-[#333333]'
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
                      onClick={() =>
                        startGuardedAction(
                          'intentional',
                          30 * 60 * 1000,
                          'Intentional (+30m)'
                        )
                      }
                      className="w-full py-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/[0.08] text-xs font-semibold text-white transition cursor-pointer"
                    >
                      Intentional Session (+30 min)
                    </button>
                  )}
                </div>
              ) : (
                <div className="pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleQuickAddRule(state.domain!)}
                    className="w-full flex items-center justify-center gap-1.5 py-2 rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black text-xs font-bold transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Check-in Rule for {state.domain}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="py-5 text-center">
              <div className="w-10 h-10 rounded-full bg-[#242424] flex items-center justify-center mx-auto mb-3">
                <ShieldCheck className="w-5 h-5 text-[#1ED760]" />
              </div>
              <p className="text-sm font-semibold text-white mb-1">
                Ready when you browse
              </p>
              <p className="text-xs text-[#b3b3b3]">
                Switch to any website to monitor active time and restore focus.
              </p>
            </div>
          )}
        </section>

        {/* Focus Anchor */}
        <section className="rounded-xl bg-[#181818] border border-white/[0.06] p-3">
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor="offset-focus-anchor"
              className="text-[10px] font-bold uppercase tracking-wider text-[#727272]"
            >
              Right now I&apos;m doing
            </label>
            {anchorDraft !== (live?.settings.focusAnchor ?? '') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveAnchor()}
                className="text-[10px] font-bold text-[#1ED760] hover:underline cursor-pointer"
              >
                Save
              </button>
            )}
          </div>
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
            placeholder="e.g. Finish lab notes — 15 min"
            className="w-full rounded-lg bg-[#242424] border border-white/[0.08] px-2.5 py-1.5 text-xs text-white placeholder-[#727272] focus:border-[#1ED760] focus:outline-none"
          />
        </section>

        {/* Cross-Site Global Distraction Pool */}
        {poolEnabled && (
          <section className="rounded-xl bg-[#181818] border border-white/[0.06] px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] mb-1.5">
              <span className="font-semibold text-[#b3b3b3]">
                Global Distraction Pool
              </span>
              <span className="tabular-nums font-bold text-white">
                {formatHumanDuration(poolCycleUsedMs)}{' '}
                <span className="text-[#727272] font-normal">
                  / {formatHumanDuration(poolLimitMs)}
                </span>
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${poolPct}%`,
                  backgroundColor:
                    poolPct >= 85
                      ? '#EF4444'
                      : poolPct >= 60
                        ? '#F59E0B'
                        : '#1ED760',
                }}
              />
            </div>
          </section>
        )}

        {/* Today's Compact Summary */}
        <section className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-[#181818] border border-white/[0.06] p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#727272] mb-1">
              Active
            </div>
            <div className="text-sm font-bold tabular-nums text-white">
              {formatHumanDuration(totalTodayActive)}
            </div>
          </div>
          <div className="rounded-xl bg-[#181818] border border-white/[0.06] p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#727272] mb-1">
              Drift
            </div>
            <div className="text-sm font-bold tabular-nums text-[#FB7185]">
              {formatHumanDuration(stats?.distractingMs ?? 0)}
            </div>
          </div>
          <div className="rounded-xl bg-[#181818] border border-white/[0.06] p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#727272] mb-1">
              Exits
            </div>
            <div className="text-sm font-bold tabular-nums text-[#1ED760]">
              {exitsTotal} / {totalInterrupts}
            </div>
          </div>
        </section>
      </main>

      {/* Footer CTA */}
      <footer className="relative z-10 px-4 pb-4 pt-1">
        <button
          type="button"
          onClick={openDashboard}
          className="w-full flex items-center justify-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/[0.08] py-2.5 text-xs font-bold text-white transition cursor-pointer"
        >
          <span>Manage Rules &amp; Settings</span>
          <ArrowUpRight className="w-3.5 h-3.5 text-[#b3b3b3]" />
        </button>
      </footer>
    </div>
  );
}
