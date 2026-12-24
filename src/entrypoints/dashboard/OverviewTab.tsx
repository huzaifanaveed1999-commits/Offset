import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Crosshair,
  Download,
  Lightbulb,
  LogOut,
  Mic,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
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
  focusAnchor?: string;
  loading: boolean;
  onRefresh: () => void;
  onOpenRules: () => void;
  onApplyTip?: (action: StrategyTipAction) => void;
  onSaveFocusAnchor?: (anchor: string) => void;
}

type RangeMode = 'today' | '7d';

const SERIES_COLORS = {
  productive: '#6BA882',
  neutral: '#D6A14A',
  distracting: '#D96852',
} as const;

const MODE_ACCENT: Record<string, string> = {
  normal: '#6BA882',
  focus: '#E26D43',
  free_time: '#D6A14A',
};

const CATEGORY_ACCENT: Record<string, string> = {
  productive: '#6BA882',
  educational: '#6D9EB8',
  work: '#7BAE86',
  communication: '#D6A14A',
  entertainment: '#D96852',
  social: '#C95248',
  neutral: '#8A837A',
};

function resolveModeColor(modeId?: string, fallback?: string): string {
  if (modeId && MODE_ACCENT[modeId]) return MODE_ACCENT[modeId];
  if (
    fallback &&
    !['#1ed760', '#6366f1', '#10b981'].includes(fallback.toLowerCase())
  ) {
    return fallback;
  }
  return '#6BA882';
}

function resolveCategoryColor(categoryId: string, fallback?: string): string {
  if (CATEGORY_ACCENT[categoryId]) return CATEGORY_ACCENT[categoryId];
  if (
    fallback &&
    !['#1ed760', '#6366f1', '#ef4444', '#f59e0b'].includes(
      fallback.toLowerCase()
    )
  ) {
    return fallback;
  }
  return '#8A837A';
}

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

function FocusAnchorBar({
  value,
  modeColor,
  onSave,
}: {
  value: string;
  modeColor: string;
  onSave?: (anchor: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave?.(draft);
    setEditing(false);
  };

  return (
    <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card px-4 py-3 mb-6">
      {editing ? (
        <form
          onSubmit={handleSubmit}
          className="flex flex-wrap items-center gap-2.5"
        >
          <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[#716B62] shrink-0">
            <Crosshair className="w-3.5 h-3.5" style={{ color: modeColor }} />
            Focus Anchor
          </span>
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="What single thing matters right now?"
            maxLength={120}
            className="flex-1 min-w-[200px] rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.12)] focus:border-[rgba(244,238,228,0.28)] px-3 py-1.5 text-xs text-[#F3EFE8] placeholder-[#716B62] focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] text-xs font-medium px-3 py-1.5 transition cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(value);
              setEditing(false);
            }}
            className="inline-flex items-center justify-center rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] text-[#A9A297] hover:text-[#F3EFE8] p-1.5 transition cursor-pointer"
            aria-label="Cancel anchor edit"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[#716B62] shrink-0">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: value ? modeColor : '#716B62' }}
              />
              Focus Anchor
            </span>
            <span className="h-3.5 w-px bg-[rgba(244,238,228,0.08)] hidden sm:block" />
            <span
              className={`text-xs truncate ${
                value ? 'text-[#F3EFE8] font-medium' : 'text-[#716B62]'
              }`}
            >
              {value || 'No anchor set — write one intention to keep tabs honest.'}
            </span>
          </div>

          {onSave && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] px-2.5 py-1 text-[11px] font-medium text-[#F3EFE8] transition cursor-pointer"
              >
                <Pencil className="w-3 h-3 text-[#A9A297]" />
                {value ? 'Edit' : 'Set Anchor'}
              </button>
              {value && (
                <button
                  type="button"
                  onClick={() => onSave('')}
                  className="inline-flex items-center justify-center rounded-[8px] text-[#716B62] hover:text-[#F3EFE8] hover:bg-[#2E2A26] p-1.5 transition cursor-pointer"
                  aria-label="Clear focus anchor"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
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
    <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-[15px] font-medium text-[#F3EFE8]">
            7-Day Focus Trend
          </h2>
          <p className="text-xs text-[#A9A297] mt-0.5">
            Active foreground time split by category polarity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#A9A297]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2 h-2 rounded-[2px]"
              style={{ backgroundColor: SERIES_COLORS.productive }}
            />
            Productive
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2 h-2 rounded-[2px]"
              style={{ backgroundColor: SERIES_COLORS.neutral }}
            />
            Neutral
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2 h-2 rounded-[2px]"
              style={{ backgroundColor: SERIES_COLORS.distracting }}
            />
            Distracting
          </span>
        </div>
      </div>

      {/* Tactile readout bar */}
      <div className="rounded-[6px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-3 py-1.5 min-h-[30px] mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        {hoveredDay ? (
          <>
            <span className="font-medium text-[#F3EFE8]">
              {formatShortWeekday(hoveredDay.dateKey)}{' '}
              {formatShortDateLabel(hoveredDay.dateKey)}
              {hoveredDay.dateKey === todayKey ? ' (Today)' : ''}
            </span>
            <span className="text-[#A9A297] font-clock">
              Total{' '}
              <span className="text-[#F3EFE8]">
                {formatHumanDuration(hoveredDay.totalActiveMs)}
              </span>
            </span>
            <span className="font-clock text-[#6BA882]">
              {formatHumanDuration(hoveredDay.productiveMs)} prod
            </span>
            <span className="font-clock text-[#D6A14A]">
              {formatHumanDuration(hoveredDay.neutralMs)} neutral
            </span>
            <span className="font-clock text-[#D96852]">
              {formatHumanDuration(hoveredDay.distractingMs)} drift
            </span>
            <span className="font-clock text-[#A9A297]">
              {hoveredDay.interruptionsTotal} check-ins
            </span>
          </>
        ) : (
          <span className="text-[#716B62]">
            {hasAnyData
              ? 'Hover or focus any day bar to inspect exact totals.'
              : 'No session history yet — browse normally and Offset will chart your week here.'}
          </span>
        )}
      </div>

      <div className="relative flex gap-3 h-[216px]">
        <div className="w-12 shrink-0 flex flex-col justify-between pb-8 text-right font-clock text-[10px] text-[#716B62] select-none">
          {yTicks.map((fraction) => (
            <span key={fraction}>
              {fraction === 0 ? '0' : formatHumanDuration(axisMaxMs * fraction)}
            </span>
          ))}
        </div>

        <div className="relative flex-1 flex flex-col">
          <div className="pointer-events-none absolute inset-x-0 top-0 bottom-8 flex flex-col justify-between">
            {yTicks.map((fraction) => (
              <div
                key={fraction}
                className="w-full border-t border-[rgba(244,238,228,0.06)]"
              />
            ))}
          </div>

          <div className="relative z-10 flex-1 grid grid-cols-7 gap-2 sm:gap-4 items-end pb-8">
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
                  {isHovered && day.totalActiveMs > 0 && (
                    <div className="pointer-events-none absolute -top-2 -translate-y-full z-20 rounded-[6px] bg-[#25221F] border border-[rgba(244,238,228,0.16)] px-2 py-1 font-clock text-[10px] text-[#F3EFE8] whitespace-nowrap shadow-lg">
                      {formatHumanDuration(day.totalActiveMs)}
                    </div>
                  )}

                  <div
                    className={`w-full max-w-[42px] h-full flex flex-col justify-end transition-opacity ${
                      hoveredKey && !isHovered ? 'opacity-55' : 'opacity-100'
                    }`}
                  >
                    {day.totalActiveMs > 0 ? (
                      <div className="w-full h-full flex flex-col justify-end gap-[2px]">
                        {distractPct > 0 && (
                          <div
                            className="w-full rounded-t-[2px] transition-all duration-300"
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
                      <div className="w-full h-[2px] bg-[rgba(244,238,228,0.08)]" />
                    )}
                  </div>

                  <div className="absolute -bottom-8 inset-x-0 text-center leading-tight">
                    <div
                      className={`text-[11px] font-medium ${
                        isToday || isHovered
                          ? 'text-[#F3EFE8]'
                          : 'text-[#A9A297]'
                      }`}
                    >
                      {isToday ? 'Today' : formatShortWeekday(day.dateKey)}
                    </div>
                    <div className="font-clock text-[10px] text-[#716B62]">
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
    <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-5">
        <div>
          <h2 className="text-[15px] font-medium text-[#F3EFE8]">
            Peak Drift Hours
          </h2>
          <p className="text-xs text-[#A9A297] mt-0.5">
            When distracting sessions start across the last 7 days.
          </p>
        </div>
        {peakHour >= 0 && (
          <span className="rounded-[6px] bg-[rgba(201,82,72,0.14)] border border-[rgba(201,82,72,0.28)] px-2 py-0.5 font-clock text-[11px] text-[#D96852]">
            Peak {String(peakHour).padStart(2, '0')}:00
          </span>
        )}
      </div>

      {maxMs === 0 ? (
        <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-4 py-8 text-center text-xs text-[#716B62]">
          No distracting sessions logged in the last 7 days.
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="h-24 grid grid-cols-24 gap-1 items-end border-b border-[rgba(244,238,228,0.08)] pb-1">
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
                    className={`w-full rounded-t-[2px] transition-all duration-300 ${
                      ms === 0
                        ? 'bg-[rgba(244,238,228,0.05)] h-[2px]'
                        : isPeak
                          ? 'bg-[#C95248]'
                          : 'bg-[#D96852]/65'
                    }`}
                    style={
                      ms > 0 ? { height: `${Math.max(8, pct)}%` } : undefined
                    }
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-between font-clock text-[10px] text-[#716B62]">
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
    warning:
      'border-[rgba(214,161,74,0.24)] bg-[rgba(214,161,74,0.06)]',
    insight:
      'border-[rgba(109,158,184,0.24)] bg-[rgba(109,158,184,0.06)]',
    positive:
      'border-[rgba(107,168,130,0.24)] bg-[rgba(107,168,130,0.06)]',
  };

  const toneDot: Record<StrategyTip['tone'], string> = {
    warning: '#D6A14A',
    insight: '#6D9EB8',
    positive: '#6BA882',
  };

  return (
    <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
      <div className="flex items-center gap-2 mb-1">
        <Lightbulb className="w-4 h-4 text-[#D6A14A]" />
        <h2 className="text-[15px] font-medium text-[#F3EFE8]">
          Strategy Tips
        </h2>
      </div>
      <p className="text-xs text-[#A9A297] mb-4">
        Local feedback from your last 7 days to help tune your rules.
      </p>

      {tips.length === 0 ? (
        <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-4 py-8 text-center text-xs text-[#716B62]">
          Keep browsing for a few sessions and Offset will surface rule-tuning
          notes here.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {tips.map((tip) => {
            const action = tip.action;
            return (
              <li
                key={tip.id}
                className={`rounded-[8px] border p-3.5 ${toneStyles[tip.tone]}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-medium text-[#F3EFE8] mb-1">
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: toneDot[tip.tone] }}
                      />
                      <span>{tip.title}</span>
                    </div>
                    <p className="text-[11px] text-[#A9A297] leading-relaxed pl-3.5">
                      {tip.detail}
                    </p>
                  </div>
                  {action && onApplyTip && (
                    <button
                      type="button"
                      onClick={() => onApplyTip(action)}
                      className="shrink-0 rounded-[8px] bg-[#25221F] hover:bg-[#F3EFE8] border border-[rgba(244,238,228,0.12)] hover:border-[#F3EFE8] text-[#F3EFE8] hover:text-[#141311] text-[11px] font-medium px-3 py-1.5 transition cursor-pointer whitespace-nowrap"
                    >
                      {action.label}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EscapeTriggersCard({ triggers }: { triggers: EscapeTriggerEntry[] }) {
  const maxCount = Math.max(1, ...triggers.map((t) => t.count));

  return (
    <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
      <div className="mb-4">
        <h2 className="text-[15px] font-medium text-[#F3EFE8]">
          Escape Triggers
        </h2>
        <p className="text-xs text-[#A9A297] mt-0.5">
          Top site switches that led into distracting sessions over the last 7
          days.
        </p>
      </div>

      {triggers.length === 0 ? (
        <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-4 py-6 text-center text-xs text-[#716B62]">
          No escape transitions recorded yet — Offset will surface which sites
          pull you off task here.
        </div>
      ) : (
        <ul className="space-y-2">
          {triggers.slice(0, 6).map((t) => {
            const widthPct = Math.max(8, Math.round((t.count / maxCount) * 100));
            return (
              <li
                key={`${t.fromDomain}->${t.toDomain}`}
                className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-3.5 py-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-[#A9A297] truncate">
                      {t.fromDomain}
                    </span>
                    <ArrowRight className="w-3 h-3 text-[#716B62] shrink-0" />
                    <span className="font-medium text-[#F3EFE8] truncate">
                      {t.toDomain}
                    </span>
                  </div>
                  <span className="rounded-[6px] bg-[rgba(217,104,82,0.14)] border border-[rgba(217,104,82,0.28)] px-2 py-0.5 font-clock text-[10px] text-[#D96852] shrink-0">
                    {t.count}×
                  </span>
                </div>
                <div className="h-[3px] w-full bg-[rgba(244,238,228,0.06)] overflow-hidden">
                  <div
                    className="h-full bg-[#D96852] transition-all duration-300"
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
  focusAnchor = '',
  loading,
  onRefresh,
  onOpenRules,
  onApplyTip,
  onSaveFocusAnchor,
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
      Math.max(1, ...topDomains.map((d) => d.activeMs + (d.voiceMs ?? 0))),
    [topDomains]
  );

  const modeColor = resolveModeColor(activeMode?.id, activeMode?.color);
  const totalVoiceMs = totals?.totalVoiceMs ?? 0;

  const outcomeRows = [
    { label: 'Left site', count: outcomes?.exitsCount ?? 0, color: '#6BA882' },
    {
      label: 'Took a break',
      count: outcomes?.breaksCount ?? 0,
      color: '#6D9EB8',
    },
    {
      label: 'Snoozed / continued',
      count: outcomes?.continuesCount ?? 0,
      color: '#D6A14A',
    },
    {
      label: 'Intentional override',
      count: outcomes?.intentionalCount ?? 0,
      color: '#E26D43',
    },
  ];
  const outcomeTotal = Math.max(
    1,
    outcomeRows.reduce((sum, r) => sum + r.count, 0)
  );

  const intentEntries = useMemo(
    () =>
      Object.entries(snapshot?.intentBreakdown ?? {}).sort(
        (a, b) => b[1] - a[1]
      ),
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

  const driftDelta = snapshot?.weekDelta?.distractingDeltaPct;

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-medium text-[#A9A297] mb-2">
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: modeColor }}
            />
            <span>{activeMode?.name ?? 'Balanced'}</span>
            <span className="text-[#716B62]">·</span>
            <span className="text-[#716B62]">
              {range === 'today' ? 'Today' : 'Last 7 days'}
            </span>
          </div>
          <h1 className="font-editorial text-[34px] font-normal leading-tight text-[#F3EFE8]">
            Overview
          </h1>
          <p className="text-[13px] text-[#A9A297] mt-1">
            Daily rollups, Discord voice time, drift hours, and rule feedback.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] p-0.5"
            role="tablist"
            aria-label="Overview timeframe"
          >
            <button
              type="button"
              role="tab"
              aria-selected={range === 'today'}
              onClick={() => setRange('today')}
              className={`px-3 py-1.5 rounded-[6px] text-xs font-medium transition cursor-pointer ${
                range === 'today'
                  ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.1)]'
                  : 'text-[#A9A297] border border-transparent hover:text-[#F3EFE8]'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={range === '7d'}
              onClick={() => setRange('7d')}
              className={`px-3 py-1.5 rounded-[6px] text-xs font-medium transition cursor-pointer ${
                range === '7d'
                  ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.1)]'
                  : 'text-[#A9A297] border border-transparent hover:text-[#F3EFE8]'
              }`}
            >
              7 Days
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportDigest}
            disabled={!snapshot}
            className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#1C1A18] hover:bg-[#25221F] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] bezel-card px-3.5 py-2 text-xs font-medium text-[#F3EFE8] transition cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-[#A9A297]" />
            <span>Export .md</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            aria-label="Refresh overview data"
            className="inline-flex items-center justify-center w-9 h-9 rounded-[8px] bg-[#1C1A18] hover:bg-[#25221F] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] bezel-card text-[#A9A297] hover:text-[#F3EFE8] transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* Focus Anchor Bar */}
      <FocusAnchorBar
        value={focusAnchor}
        modeColor={modeColor}
        onSave={onSaveFocusAnchor}
      />

      {/* Metric Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-[#A9A297] mb-3">
              <span>Active Time</span>
              <Clock className="w-3.5 h-3.5 text-[#716B62]" />
            </div>
            <div className="font-clock text-[26px] leading-none font-normal tracking-tight text-[#F3EFE8]">
              {formatHumanDuration(totals?.totalActiveMs ?? 0)}
            </div>
          </div>
          <div className="border-t border-[rgba(244,238,228,0.06)] pt-2.5 mt-4 font-clock text-[10px] text-[#716B62] flex flex-wrap items-center gap-1.5">
            <span>
              {totalVoiceMs > 0
                ? `+ ${formatHumanDuration(totalVoiceMs)} voice`
                : `${formatHumanDuration(totals?.distractingMs ?? 0)} drift`}
            </span>
            {range === '7d' && driftDelta !== null && driftDelta !== undefined && (
              <span
                className={`rounded-[6px] px-1.5 py-0.5 text-[10px] ${
                  driftDelta <= 0
                    ? 'bg-[rgba(107,168,130,0.14)] text-[#6BA882]'
                    : 'bg-[rgba(217,104,82,0.14)] text-[#D96852]'
                }`}
              >
                {driftDelta > 0 ? '+' : ''}
                {driftDelta}% vs prev 7d
              </span>
            )}
          </div>
        </div>

        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-[#A9A297] mb-3">
              <span>True Recovery</span>
              <RotateCcw className="w-3.5 h-3.5 text-[#6BA882]" />
            </div>
            <div className="font-clock text-[26px] leading-none font-normal tracking-tight text-[#6BA882]">
              {snapshot?.trueRecoveryRatePct ?? 0}%
            </div>
          </div>
          <div className="border-t border-[rgba(244,238,228,0.06)] pt-2.5 mt-4 font-clock text-[10px] text-[#716B62]">
            Clean streak {formatHumanDuration(snapshot?.longestCleanStreakMs ?? 0)}
          </div>
        </div>

        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-[#A9A297] mb-3">
              <span>Check-ins</span>
              <Activity className="w-3.5 h-3.5 text-[#D6A14A]" />
            </div>
            <div className="font-clock text-[26px] leading-none font-normal tracking-tight text-[#F3EFE8]">
              {totals?.interruptionsTotal ?? 0}
            </div>
          </div>
          <div className="border-t border-[rgba(244,238,228,0.06)] pt-2.5 mt-4 font-clock text-[10px] text-[#716B62]">
            {totals?.continuesCount ?? 0} snoozed ·{' '}
            {totals?.intentionalCount ?? 0} intentional
          </div>
        </div>

        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-[#A9A297] mb-3">
              <span>Mindful Exits</span>
              <LogOut className="w-3.5 h-3.5 text-[#6D9EB8]" />
            </div>
            <div className="font-clock text-[26px] leading-none font-normal tracking-tight text-[#F3EFE8]">
              {(totals?.exitsCount ?? 0) + (totals?.breaksCount ?? 0)}
            </div>
          </div>
          <div className="border-t border-[rgba(244,238,228,0.06)] pt-2.5 mt-4 font-clock text-[10px] text-[#716B62]">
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
        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[15px] font-medium text-[#F3EFE8]">
                Top Websites
              </h2>
              <p className="text-xs text-[#A9A297] mt-0.5">
                Click a row to inspect sub-activity and session streaks.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenRules}
              className="inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1.5 text-xs font-medium text-[#A9A297] hover:text-[#F3EFE8] hover:bg-[#25221F] border border-transparent hover:border-[rgba(244,238,228,0.08)] transition cursor-pointer shrink-0"
            >
              <span>Websites</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {topDomains.length === 0 ? (
            <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-5 py-10 text-center">
              <ShieldCheck className="w-5 h-5 text-[#716B62] mx-auto mb-2" />
              <p className="text-sm font-medium text-[#F3EFE8]">
                No tracked sites yet
              </p>
              <p className="text-xs text-[#716B62] mt-1">
                Visit any monitored site with this tab focused to build your
                local summary.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[rgba(244,238,228,0.06)]">
              {topDomains.map((entry, idx) => {
                const cat = categoryMap.get(entry.categoryId);
                const color = resolveCategoryColor(entry.categoryId, cat?.color);
                const voiceMs = entry.voiceMs ?? 0;
                const combinedMs = entry.activeMs + voiceMs;
                const widthPct = Math.max(
                  3,
                  Math.round((combinedMs / maxDomainMs) * 100)
                );
                const isExpanded = expandedDomain === entry.domain;
                const subEntries = Object.entries(entry.subBreakdown ?? {}).sort(
                  (a, b) => b[1] - a[1]
                );

                return (
                  <li key={entry.domain} className="py-3 first:pt-1 last:pb-1">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDomain(isExpanded ? null : entry.domain)
                      }
                      className="w-full text-left cursor-pointer group"
                    >
                      <div className="flex items-center justify-between gap-3 text-sm mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#716B62] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[#716B62] shrink-0" />
                          )}
                          <span className="w-4 font-clock text-[10px] text-[#716B62] shrink-0">
                            {idx + 1}
                          </span>
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: color }}
                          />
                          <span className="font-medium text-[#F3EFE8] truncate group-hover:underline decoration-[rgba(244,238,228,0.3)] underline-offset-4">
                            {entry.domain}
                          </span>
                          {voiceMs > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[rgba(214,161,74,0.12)] border border-[rgba(214,161,74,0.28)] px-1.5 py-0.5 font-clock text-[10px] text-[#D6A14A] shrink-0">
                              <Mic className="w-2.5 h-2.5" />
                              {formatHumanDuration(voiceMs)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          {entry.interruptions > 0 && (
                            <span className="hidden sm:inline font-clock text-[10px] text-[#716B62]">
                              {entry.interruptions} check-in
                              {entry.interruptions === 1 ? '' : 's'}
                              {entry.exits > 0 ? ` · ${entry.exits} left` : ''}
                            </span>
                          )}
                          <span className="font-clock text-xs text-[#F3EFE8] min-w-[52px] text-right">
                            {formatHumanDuration(entry.activeMs)}
                          </span>
                        </div>
                      </div>

                      <div className="pl-10">
                        <div className="h-[3px] w-full bg-[rgba(244,238,228,0.06)] overflow-hidden">
                          <div
                            className="h-full transition-all duration-300"
                            style={{
                              width: `${widthPct}%`,
                              backgroundColor: color,
                            }}
                          />
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="ml-10 mt-2.5 rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] p-3 text-xs space-y-2">
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[#A9A297] font-clock text-[11px]">
                          <span>
                            Visits{' '}
                            <span className="text-[#F3EFE8]">
                              {entry.visitCount ?? 0}
                            </span>
                          </span>
                          <span>
                            Longest{' '}
                            <span className="text-[#F3EFE8]">
                              {formatHumanDuration(entry.longestSessionMs ?? 0)}
                            </span>
                          </span>
                          <span>
                            Check-ins{' '}
                            <span className="text-[#F3EFE8]">
                              {entry.interruptions}
                            </span>
                          </span>
                          <span>
                            Left{' '}
                            <span className="text-[#6BA882]">
                              {entry.exits}
                            </span>
                          </span>
                        </div>

                        {subEntries.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-2 border-t border-[rgba(244,238,228,0.06)]">
                            {subEntries.map(([key, ms]) => (
                              <span
                                key={key}
                                className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] px-2 py-0.5 text-[10px] font-clock"
                              >
                                <span className="text-[#A9A297] font-sans">
                                  {SUB_LABELS[key] ?? key}
                                </span>
                                <span className="text-[#F3EFE8]">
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
        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6">
          <h2 className="text-[15px] font-medium text-[#F3EFE8]">
            Check-in Outcomes
          </h2>
          <p className="text-xs text-[#A9A297] mt-0.5 mb-5">
            How you responded when Offset checked in.
          </p>

          {(totals?.interruptionsTotal ?? 0) === 0 ? (
            <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-5 py-10 text-center">
              <p className="text-sm font-medium text-[#F3EFE8]">
                No check-ins yet
              </p>
              <p className="text-xs text-[#716B62] mt-1">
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
                      <span className="text-[#A9A297]">{row.label}</span>
                      <span className="font-clock text-[#F3EFE8]">
                        {row.count}{' '}
                        <span className="text-[#716B62]">({pct}%)</span>
                      </span>
                    </div>
                    <div className="h-[4px] w-full bg-[rgba(244,238,228,0.06)] overflow-hidden">
                      <div
                        className="h-full transition-all duration-300"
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
                <div className="pt-3 border-t border-[rgba(244,238,228,0.06)]">
                  <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-[#716B62] mb-2">
                    Intent tags (7d)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {intentEntries.map(([tag, count]) => (
                      <span
                        key={tag}
                        className="rounded-[6px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.06)] px-2 py-0.5 text-[11px] text-[#A9A297]"
                      >
                        {tag}{' '}
                        <span className="font-clock text-[#F3EFE8]">
                          {count}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-3 mt-2 border-t border-[rgba(244,238,228,0.06)] flex items-center justify-between text-xs text-[#A9A297]">
                <span>Total check-ins</span>
                <span className="font-clock text-[#F3EFE8]">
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
