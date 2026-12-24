import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Lightbulb,
  LogOut,
  Mic,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import {
  formatWeeklyDigestMarkdown,
  type EscapeTriggerEntry,
  type OverviewSnapshot,
  type StrategyTip,
  type StrategyTipAction,
} from '@/core/analytics/rollups';
import type { Category, DailySummary, FocusMode } from '@/core/types';
import {
  formatHumanDuration,
  formatShortDateLabel,
  formatShortWeekday,
} from '@/core/utils/time';

interface OverviewTabProps {
  snapshot: OverviewSnapshot | null;
  categories: Category[];
  activeMode: FocusMode | null;
  loading: boolean;
  onRefresh: () => void;
  onOpenRules: () => void;
  onApplyTip?: (action: StrategyTipAction) => void;
}

type RangeMode = 'today' | '7d';

const SERIES_COLORS = {
  productive: '#1ED760',
  neutral: '#F59E0B',
  distracting: '#EF4444',
} as const;

const SUB_LABELS: Record<string, string> = {
  voice: 'Voice Call',
  text: 'Text / Channels',
  '/shorts/*': 'YouTube Shorts',
  '/watch': 'YouTube Watch',
  general: 'Browsing',
};

function pickAxisMaxMs(maxValueMs: number): number {
  const minMs = 15 * 60 * 1000;
  if (maxValueMs <= minMs) return minMs;
  const minutes = maxValueMs / 60_000;
  const step =
    minutes <= 30
      ? 10
      : minutes <= 60
        ? 15
        : minutes <= 180
          ? 30
          : minutes <= 360
            ? 60
            : 120;
  return Math.ceil(minutes / step) * step * 60_000;
}

function SevenDayChart({
  series,
  todayKey,
}: {
  series: DailySummary[];
  todayKey: string;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const maxTotalMs = useMemo(
    () => Math.max(0, ...series.map((d) => d.totalActiveMs)),
    [series]
  );
  const axisMaxMs = pickAxisMaxMs(maxTotalMs);
  const hasAnyData = maxTotalMs > 0;
  const yTicks = [1, 0.75, 0.5, 0.25, 0];
  const hoveredDay = hoveredKey
    ? series.find((d) => d.dateKey === hoveredKey) ?? null
    : null;

  return (
    <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h2 className="text-base font-bold text-white">7-Day Focus Trend</h2>
          <p className="text-xs text-[#b3b3b3] mt-0.5">
            Active foreground time split by category polarity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] font-medium text-[#b3b3b3]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-sm"
              style={{ backgroundColor: SERIES_COLORS.productive }}
            />
            Productive
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-sm"
              style={{ backgroundColor: SERIES_COLORS.neutral }}
            />
            Neutral
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-sm"
              style={{ backgroundColor: SERIES_COLORS.distracting }}
            />
            Distracting
          </span>
        </div>
      </div>

      <div className="min-h-[28px] mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {hoveredDay ? (
          <>
            <span className="font-bold text-white">
              {formatShortWeekday(hoveredDay.dateKey)}{' '}
              {formatShortDateLabel(hoveredDay.dateKey)}
              {hoveredDay.dateKey === todayKey ? ' (Today)' : ''}
            </span>
            <span className="text-[#b3b3b3] tabular-nums">
              Total:{' '}
              <strong className="text-white">
                {formatHumanDuration(hoveredDay.totalActiveMs)}
              </strong>
            </span>
            <span className="tabular-nums text-[#1ED760]">
              {formatHumanDuration(hoveredDay.productiveMs)} prod
            </span>
            <span className="tabular-nums text-[#F59E0B]">
              {formatHumanDuration(hoveredDay.neutralMs)} neutral
            </span>
            <span className="tabular-nums text-[#EF4444]">
              {formatHumanDuration(hoveredDay.distractingMs)} distract
            </span>
            <span className="tabular-nums text-[#b3b3b3]">
              {hoveredDay.interruptionsTotal} check-ins
            </span>
          </>
        ) : (
          <span className="text-[#727272]">
            {hasAnyData
              ? 'Hover or focus a day bar to inspect exact totals.'
              : 'No session history recorded yet — browse normally and Offset will chart your days here.'}
          </span>
        )}
      </div>

      <div className="relative flex gap-3 h-[210px]">
        <div className="w-12 shrink-0 flex flex-col justify-between pb-7 text-right text-[10px] text-[#727272] tabular-nums select-none">
          {yTicks.map((fraction) => (
            <span key={fraction}>
              {fraction === 0 ? '0' : formatHumanDuration(axisMaxMs * fraction)}
            </span>
          ))}
        </div>

        <div className="relative flex-1 flex flex-col">
          <div className="pointer-events-none absolute inset-x-0 top-0 bottom-7 flex flex-col justify-between">
            {yTicks.map((fraction) => (
              <div key={fraction} className="w-full border-t border-white/[0.06]" />
            ))}
          </div>

          <div className="relative z-10 flex-1 grid grid-cols-7 gap-2 sm:gap-4 items-end pb-7">
            {series.map((day) => {
              const isToday = day.dateKey === todayKey;
              const isHovered = hoveredKey === day.dateKey;
              const prodPct = (day.productiveMs / axisMaxMs) * 100;
              const neutralPct = (day.neutralMs / axisMaxMs) * 100;
              const distractPct = (day.distractingMs / axisMaxMs) * 100;

              return (
                <button
                  key={day.dateKey}
                  type="button"
                  onMouseEnter={() => setHoveredKey(day.dateKey)}
                  onMouseLeave={() => setHoveredKey(null)}
                  onFocus={() => setHoveredKey(day.dateKey)}
                  onBlur={() => setHoveredKey(null)}
                  aria-label={`${formatShortWeekday(day.dateKey)} ${formatShortDateLabel(day.dateKey)}: ${formatHumanDuration(day.totalActiveMs)} total`}
                  className="group relative h-full flex flex-col items-center justify-end focus:outline-none cursor-pointer"
                >
                  <div
                    className={`w-full max-w-[44px] h-full flex flex-col justify-end rounded-t-md overflow-hidden transition ${
                      isHovered ? 'brightness-110' : 'opacity-95'
                    }`}
                  >
                    {day.totalActiveMs > 0 ? (
                      <div className="w-full h-full flex flex-col justify-end gap-[2px]">
                        {distractPct > 0 && (
                          <div
                            className="w-full rounded-t-sm transition-all duration-300"
                            style={{
                              height: `${Math.max(1.5, distractPct)}%`,
                              backgroundColor: SERIES_COLORS.distracting,
                            }}
                          />
                        )}
                        {neutralPct > 0 && (
                          <div
                            className="w-full transition-all duration-300"
                            style={{
                              height: `${Math.max(1.5, neutralPct)}%`,
                              backgroundColor: SERIES_COLORS.neutral,
                            }}
                          />
                        )}
                        {prodPct > 0 && (
                          <div
                            className="w-full transition-all duration-300"
                            style={{
                              height: `${Math.max(1.5, prodPct)}%`,
                              backgroundColor: SERIES_COLORS.productive,
                            }}
                          />
                        )}
                      </div>
                    ) : (
                      <div className="w-full h-[3px] rounded-full bg-white/[0.08]" />
                    )}
                  </div>

                  <div className="absolute -bottom-7 inset-x-0 text-center leading-tight">
                    <div
                      className={`text-[11px] font-semibold ${
                        isToday || isHovered ? 'text-white' : 'text-[#b3b3b3]'
                      }`}
                    >
                      {isToday ? 'Today' : formatShortWeekday(day.dateKey)}
                    </div>
                    <div className="text-[10px] text-[#727272] tabular-nums">
                      {formatShortDateLabel(day.dateKey)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function PeakDriftHoursCard({ hourlyDriftMs }: { hourlyDriftMs: number[] }) {
  const maxMs = Math.max(0, ...hourlyDriftMs);
  const peakHour = maxMs > 0 ? hourlyDriftMs.indexOf(maxMs) : -1;

  return (
    <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
        <div>
          <h2 className="text-base font-bold text-white">Peak Drift Hours</h2>
          <p className="text-xs text-[#b3b3b3] mt-0.5">
            When distracting sessions start across the last 7 days.
          </p>
        </div>
        {peakHour >= 0 && (
          <span className="rounded-full bg-[#EF4444]/15 border border-[#EF4444]/30 px-2.5 py-1 text-[11px] font-semibold text-[#FCA5A5] tabular-nums">
            Peak {String(peakHour).padStart(2, '0')}:00
          </span>
        )}
      </div>

      {maxMs === 0 ? (
        <div className="rounded-xl bg-[#121212] border border-white/[0.05] px-4 py-8 text-center text-xs text-[#727272]">
          No distracting sessions logged in the last 7 days.
        </div>
      ) : (
        <div className="space-y-2">
          <div className="h-24 grid grid-cols-24 gap-1 items-end">
            {hourlyDriftMs.map((ms, hour) => {
              const pct = maxMs > 0 ? Math.round((ms / maxMs) * 100) : 0;
              const isPeak = hour === peakHour && ms > 0;
              return (
                <div
                  key={hour}
                  title={`${String(hour).padStart(2, '0')}:00 — ${formatHumanDuration(ms)}`}
                  className="h-full flex items-end"
                >
                  <div
                    className={`w-full rounded-t-xs transition-all duration-300 ${
                      ms === 0
                        ? 'bg-white/[0.05] h-[2px]'
                        : isPeak
                          ? 'bg-[#EF4444]'
                          : 'bg-[#FB7185]/70'
                    }`}
                    style={ms > 0 ? { height: `${Math.max(8, pct)}%` } : undefined}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[10px] text-[#727272] tabular-nums">
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>23:00</span>
          </div>
        </div>
      )}
    </div>
  );
}

function StrategyTipsCard({
  tips,
  onApplyTip,
}: {
  tips: StrategyTip[];
  onApplyTip?: (action: StrategyTipAction) => void;
}) {
  const toneStyles: Record<StrategyTip['tone'], string> = {
    warning: 'border-[#F59E0B]/30 bg-[#F59E0B]/[0.06]',
    insight: 'border-[#38BDF8]/30 bg-[#38BDF8]/[0.06]',
    positive: 'border-[#1ED760]/30 bg-[#1ED760]/[0.06]',
  };

  return (
    <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
      <div className="flex items-center gap-2 mb-1">
        <Lightbulb className="w-4 h-4 text-[#1ED760]" />
        <h2 className="text-base font-bold text-white">Strategy Tips</h2>
      </div>
      <p className="text-xs text-[#b3b3b3] mb-4">
        Local feedback from your last 7 days to help tune your rules.
      </p>

      {tips.length === 0 ? (
        <div className="rounded-xl bg-[#121212] border border-white/[0.05] px-4 py-8 text-center text-xs text-[#727272]">
          Keep browsing for a few sessions and Offset will surface personalized
          rule-tuning suggestions here.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {tips.map((tip) => (
            <li
              key={tip.id}
              className={`rounded-xl border p-3.5 ${toneStyles[tip.tone]}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white mb-0.5">
                    {tip.title}
                  </div>
                  <p className="text-[11px] text-[#d4d4d4] leading-relaxed">
                    {tip.detail}
                  </p>
                </div>
                {tip.action && onApplyTip && (
                  <button
                    type="button"
                    onClick={() => onApplyTip(tip.action!)}
                    className="shrink-0 rounded-full bg-white/10 hover:bg-[#1ED760] hover:text-black text-white text-[10px] font-bold px-2.5 py-1 transition cursor-pointer whitespace-nowrap"
                  >
                    {tip.action.label}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EscapeTriggersCard({ triggers }: { triggers: EscapeTriggerEntry[] }) {
  const maxCount = Math.max(1, ...triggers.map((t) => t.count));

  return (
    <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
      <div className="mb-4">
        <h2 className="text-base font-bold text-white">Escape Triggers</h2>
        <p className="text-xs text-[#b3b3b3] mt-0.5">
          Top site switches that led into distracting sessions over the last 7
          days.
        </p>
      </div>

      {triggers.length === 0 ? (
        <div className="rounded-xl bg-[#121212] border border-white/[0.05] px-4 py-6 text-center text-xs text-[#727272]">
          No escape transitions recorded yet — Offset will surface which sites
          pull you off task here.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {triggers.slice(0, 6).map((t) => {
            const widthPct = Math.max(8, Math.round((t.count / maxCount) * 100));
            return (
              <li
                key={`${t.fromDomain}->${t.toDomain}`}
                className="rounded-xl bg-[#121212] border border-white/[0.05] px-3.5 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-semibold text-[#d4d4d4] truncate">
                      {t.fromDomain}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#727272] shrink-0" />
                    <span className="font-semibold text-[#FCA5A5] truncate">
                      {t.toDomain}
                    </span>
                  </div>
                  <span className="rounded-full bg-[#EF4444]/15 border border-[#EF4444]/30 px-2 py-0.5 text-[11px] font-bold text-[#FCA5A5] tabular-nums shrink-0">
                    {t.count}×
                  </span>
                </div>
                <div className="h-1 w-full rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#FB7185]/80 transition-all duration-300"
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function OverviewTab({
  snapshot,
  categories,
  activeMode,
  loading,
  onRefresh,
  onOpenRules,
  onApplyTip,
}: OverviewTabProps) {
  const [range, setRange] = useState<RangeMode>('7d');
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const totals =
    range === 'today' ? snapshot?.todayTotals : snapshot?.weekTotals;
  const topDomains =
    range === 'today'
      ? snapshot?.todayTopDomains ?? []
      : snapshot?.weekTopDomains ?? [];
  const outcomes =
    range === 'today' ? snapshot?.todayOutcomes : snapshot?.weekOutcomes;

  const maxDomainMs = useMemo(
    () =>
      Math.max(
        1,
        ...topDomains.map((d) => d.activeMs + (d.voiceMs ?? 0))
      ),
    [topDomains]
  );

  const modeColor = activeMode?.color ?? '#1ED760';

  const outcomeRows = [
    { label: 'Left site', count: outcomes?.exitsCount ?? 0, color: '#1ED760' },
    { label: 'Took a break', count: outcomes?.breaksCount ?? 0, color: '#38BDF8' },
    {
      label: 'Snoozed / continued',
      count: outcomes?.continuesCount ?? 0,
      color: '#F59E0B',
    },
    {
      label: 'Intentional override',
      count: outcomes?.intentionalCount ?? 0,
      color: '#A78BFA',
    },
  ];
  const outcomeTotal = Math.max(
    1,
    outcomeRows.reduce((sum, r) => sum + r.count, 0)
  );

  const intentEntries = useMemo(
    () =>
      Object.entries(snapshot?.intentBreakdown ?? {}).sort((a, b) => b[1] - a[1]),
    [snapshot?.intentBreakdown]
  );

  const handleExportDigest = () => {
    if (!snapshot) return;
    const md = formatWeeklyDigestMarkdown(snapshot);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `offset-weekly-digest-${snapshot.todayKey}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-[#b3b3b3] mb-2">
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: modeColor }}
            />
            <span>{activeMode?.name ?? 'Balanced'}</span>
            <span className="text-[#727272]">·</span>
            <span>Local Overview</span>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight">Overview</h1>
          <p className="text-sm text-[#b3b3b3] mt-1">
            Daily rollups, Discord voice time, drift hours, and local strategy
            feedback.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-full bg-[#181818] border border-white/[0.08] p-1"
            role="tablist"
            aria-label="Overview timeframe"
          >
            <button
              type="button"
              role="tab"
              aria-selected={range === 'today'}
              onClick={() => setRange('today')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                range === 'today'
                  ? 'bg-white text-black'
                  : 'text-[#b3b3b3] hover:text-white'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={range === '7d'}
              onClick={() => setRange('7d')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                range === '7d'
                  ? 'bg-white text-black'
                  : 'text-[#b3b3b3] hover:text-white'
              }`}
            >
              7 Days
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportDigest}
            disabled={!snapshot}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#181818] hover:bg-[#242424] border border-white/[0.08] px-3.5 py-2 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export .md</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            aria-label="Refresh overview data"
            className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#181818] hover:bg-[#242424] border border-white/[0.08] text-[#b3b3b3] hover:text-white transition cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* Stat Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#b3b3b3] mb-3">
            <span>Active Time</span>
            <Clock className="w-4 h-4 text-[#b3b3b3]" />
          </div>
          <div className="text-2xl font-extrabold tabular-nums tracking-tight">
            {formatHumanDuration(totals?.totalActiveMs ?? 0)}
          </div>
          <div className="text-[11px] text-[#727272] mt-1.5 tabular-nums flex flex-wrap items-center gap-1.5">
            <span>
              {(totals?.totalVoiceMs ?? 0) > 0
                ? `+ ${formatHumanDuration(totals!.totalVoiceMs)} Discord voice`
                : `${range === 'today' ? 'Today' : 'Last 7 days'} · ${formatHumanDuration(totals?.distractingMs ?? 0)} distracting`}
            </span>
            {range === '7d' &&
              snapshot?.weekDelta?.distractingDeltaPct !== null &&
              snapshot?.weekDelta?.distractingDeltaPct !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    snapshot.weekDelta.distractingDeltaPct <= 0
                      ? 'bg-[#1ED760]/15 text-[#1ED760]'
                      : 'bg-[#EF4444]/15 text-[#FCA5A5]'
                  }`}
                >
                  {snapshot.weekDelta.distractingDeltaPct > 0 ? '+' : ''}
                  {snapshot.weekDelta.distractingDeltaPct}% drift vs prev 7d
                </span>
              )}
          </div>
        </div>

        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#b3b3b3] mb-3">
            <span>True Recovery Rate</span>
            <RotateCcw className="w-4 h-4 text-[#1ED760]" />
          </div>
          <div className="text-2xl font-extrabold tabular-nums tracking-tight text-[#1ED760]">
            {snapshot?.trueRecoveryRatePct ?? 0}%
          </div>
          <div className="text-[11px] text-[#727272] mt-1.5 tabular-nums">
            Clean streak: {formatHumanDuration(snapshot?.longestCleanStreakMs ?? 0)}
          </div>
        </div>

        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#b3b3b3] mb-3">
            <span>Check-ins</span>
            <Activity className="w-4 h-4 text-[#F59E0B]" />
          </div>
          <div className="text-2xl font-extrabold tabular-nums tracking-tight">
            {totals?.interruptionsTotal ?? 0}
          </div>
          <div className="text-[11px] text-[#727272] mt-1.5 tabular-nums">
            {totals?.continuesCount ?? 0} snoozed ·{' '}
            {totals?.intentionalCount ?? 0} intentional
          </div>
        </div>

        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#b3b3b3] mb-3">
            <span>Mindful Exits</span>
            <LogOut className="w-4 h-4 text-[#38BDF8]" />
          </div>
          <div className="text-2xl font-extrabold tabular-nums tracking-tight">
            {(totals?.exitsCount ?? 0) + (totals?.breaksCount ?? 0)}
          </div>
          <div className="text-[11px] text-[#727272] mt-1.5 tabular-nums">
            {totals?.leaveRatePct ?? 0}% leave or break rate
          </div>
        </div>
      </section>

      {/* 7-Day Stacked Bar Chart */}
      <section className="mb-6">
        <SevenDayChart
          series={snapshot?.dailySeries ?? []}
          todayKey={snapshot?.todayKey ?? ''}
        />
      </section>

      {/* Top Websites + Check-in Outcomes */}
      <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-4 mb-6">
        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
          <div className="flex items-center justify-between gap-3 mb-5">
            <div>
              <h2 className="text-base font-bold text-white">Top Websites</h2>
              <p className="text-xs text-[#b3b3b3] mt-0.5">
                Click a row to inspect sub-activity (Voice vs. Text, Shorts vs.
                Watch) and streaks.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenRules}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1ED760] hover:underline cursor-pointer shrink-0"
            >
              <span>Manage Rules</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {topDomains.length === 0 ? (
            <div className="rounded-xl bg-[#121212] border border-white/[0.05] px-5 py-10 text-center">
              <ShieldCheck className="w-6 h-6 text-[#727272] mx-auto mb-2" />
              <p className="text-sm font-semibold text-white">
                No tracked sites yet
              </p>
              <p className="text-xs text-[#727272] mt-1">
                Visit any monitored site with this tab focused to start building
                your local summary.
              </p>
            </div>
          ) : (
            <ul className="space-y-3.5">
              {topDomains.map((entry, idx) => {
                const cat = categoryMap.get(entry.categoryId);
                const color = cat?.color ?? '#A1A1AA';
                const combinedMs = entry.activeMs + (entry.voiceMs ?? 0);
                const widthPct = Math.max(
                  3,
                  Math.round((combinedMs / maxDomainMs) * 100)
                );
                const isExpanded = expandedDomain === entry.domain;
                const subEntries = Object.entries(entry.subBreakdown ?? {}).sort(
                  (a, b) => b[1] - a[1]
                );

                return (
                  <li key={entry.domain} className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDomain(isExpanded ? null : entry.domain)
                      }
                      className="w-full text-left cursor-pointer group"
                    >
                      <div className="flex items-center justify-between gap-3 text-sm mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#727272] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[#727272] shrink-0" />
                          )}
                          <span className="w-4 text-[11px] font-bold text-[#727272] tabular-nums shrink-0">
                            {idx + 1}
                          </span>
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: color }}
                          />
                          <span className="font-semibold text-white truncate group-hover:text-[#1ED760] transition">
                            {entry.domain}
                          </span>
                          {(entry.voiceMs ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#6366F1]/20 border border-[#6366F1]/40 px-2 py-0.5 text-[10px] font-semibold text-[#C7D2FE] shrink-0 tabular-nums">
                              <Mic className="w-2.5 h-2.5" />
                              {formatHumanDuration(entry.voiceMs!)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                          {entry.interruptions > 0 && (
                            <span className="hidden sm:inline text-[11px] text-[#727272]">
                              {entry.interruptions} check-in
                              {entry.interruptions === 1 ? '' : 's'}
                              {entry.exits > 0 ? ` · ${entry.exits} left` : ''}
                            </span>
                          )}
                          <span className="font-bold text-white text-xs min-w-[48px] text-right">
                            {formatHumanDuration(entry.activeMs)}
                          </span>
                        </div>
                      </div>

                      <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden pl-10">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${widthPct}%`,
                            backgroundColor: color,
                          }}
                        />
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="ml-10 mt-2 rounded-xl bg-[#121212] border border-white/[0.06] p-3 text-xs space-y-2">
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[#b3b3b3] tabular-nums">
                          <span>
                            Visits:{' '}
                            <strong className="text-white">
                              {entry.visitCount ?? 0}
                            </strong>
                          </span>
                          <span>
                            Longest streak:{' '}
                            <strong className="text-white">
                              {formatHumanDuration(entry.longestSessionMs ?? 0)}
                            </strong>
                          </span>
                          <span>
                            Check-ins:{' '}
                            <strong className="text-white">
                              {entry.interruptions}
                            </strong>
                          </span>
                          <span>
                            Left:{' '}
                            <strong className="text-[#1ED760]">
                              {entry.exits}
                            </strong>
                          </span>
                        </div>

                        {subEntries.length > 0 && (
                          <div className="flex flex-wrap gap-2 pt-1.5 border-t border-white/[0.06]">
                            {subEntries.map(([key, ms]) => (
                              <span
                                key={key}
                                className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] tabular-nums"
                              >
                                <span className="text-[#b3b3b3]">
                                  {SUB_LABELS[key] ?? key}
                                </span>
                                <span className="font-bold text-white">
                                  {formatHumanDuration(ms)}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Check-in Outcomes + Intent Breakdown */}
        <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6">
          <h2 className="text-base font-bold text-white">Check-in Outcomes</h2>
          <p className="text-xs text-[#b3b3b3] mt-0.5 mb-5">
            How you responded when Offset checked in.
          </p>

          {(totals?.interruptionsTotal ?? 0) === 0 ? (
            <div className="rounded-xl bg-[#121212] border border-white/[0.05] px-5 py-10 text-center">
              <p className="text-sm font-semibold text-white">
                No check-ins yet
              </p>
              <p className="text-xs text-[#727272] mt-1">
                Responses from the 3-stage ladder will appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {outcomeRows.map((row) => {
                const pct = Math.round((row.count / outcomeTotal) * 100);
                return (
                  <div key={row.label} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#d4d4d4]">
                        {row.label}
                      </span>
                      <span className="tabular-nums text-white font-semibold">
                        {row.count}{' '}
                        <span className="text-[#727272] font-normal">
                          ({pct}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${row.count > 0 ? Math.max(4, pct) : 0}%`,
                          backgroundColor: row.color,
                        }}
                      />
                    </div>
                  </div>
                );
              })}

              {intentEntries.length > 0 && (
                <div className="pt-3 border-t border-white/[0.06]">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#727272] mb-2">
                    Intent tags (7d)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {intentEntries.map(([tag, count]) => (
                      <span
                        key={tag}
                        className="rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] text-[#d4d4d4] tabular-nums"
                      >
                        {tag} <strong className="text-white">{count}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-3 mt-2 border-t border-white/[0.06] flex items-center justify-between text-xs text-[#b3b3b3]">
                <span>Total check-ins</span>
                <span className="font-bold text-white tabular-nums">
                  {totals?.interruptionsTotal ?? 0}
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Peak Drift Hours + Strategy Tips */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
        <PeakDriftHoursCard
          hourlyDriftMs={snapshot?.hourlyDriftMs ?? new Array<number>(24).fill(0)}
        />
        <StrategyTipsCard
          tips={snapshot?.strategyTips ?? []}
          onApplyTip={onApplyTip}
        />
      </section>

      {/* Escape Triggers */}
      <section>
        <EscapeTriggersCard triggers={snapshot?.escapeTriggers ?? []} />
      </section>
    </>
  );
}
