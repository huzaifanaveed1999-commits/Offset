import { useEffect, useRef, useState } from 'react';
import type {
  InterruptionAction,
  ShowInterruptionPayload,
} from '@/core/types';
import { formatHumanDuration } from '@/core/utils/time';

interface InterruptionOverlayProps {
  payload: ShowInterruptionPayload;
  onAction: (
    action: InterruptionAction,
    opts?: {
      intentTag?: string;
      customDurationSec?: number;
      returnToProductiveTab?: boolean;
    }
  ) => void;
  onEndFocus?: () => void;
}

const MODAL_INTENT_OPTIONS = [
  { label: 'Quick lookup (+3m)', tag: 'Quick lookup', durationSec: 180 },
  { label: 'Short break (+5m)', tag: 'Short break', durationSec: 300 },
  { label: 'Finish thread (+10m)', tag: 'Finish thread', durationSec: 600 },
] as const;

function getHardwareDotColor(modeName: string): string {
  const name = modeName.trim().toLowerCase();
  if (name.includes('focus')) return '#E26D43';
  if (name.includes('free')) return '#D6A14A';
  return '#6BA882';
}

function formatReturnLabel(tab: { domain: string; title?: string }): string {
  const raw = tab.title?.trim() || tab.domain;
  if (raw.length <= 28) return raw;
  return `${raw.slice(0, 27).trimEnd()}…`;
}

function formatSprintCountdown(ms: number): string {
  const safeMs = Math.max(0, Math.ceil(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function BreathingProgressLine({
  progress,
  centered = false,
}: {
  progress: number;
  centered?: boolean;
}) {
  const pct = Math.max(0, Math.min(100, progress * 100));
  return (
    <div
      className={`offset-breath-wrap${centered ? ' offset-breath-wrap--veil' : ''}`}
      aria-hidden="true"
    >
      <div className="offset-breath-track">
        <div
          className="offset-breath-fill"
          style={{ width: `${pct.toFixed(1)}%` }}
        />
      </div>
    </div>
  );
}

export function InterruptionOverlay({
  payload,
  onAction,
  onEndFocus,
}: InterruptionOverlayProps) {
  const leaveBtnRef = useRef<HTMLButtonElement | null>(null);
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(
    undefined
  );
  const [selectedDurationSec, setSelectedDurationSec] = useState<
    number | undefined
  >(undefined);
  const [stage1ConfirmLeftSec, setStage1ConfirmLeftSec] = useState<number | null>(
    null
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (stage1ConfirmLeftSec === null || stage1ConfirmLeftSec <= 0) return;
    const t = window.setTimeout(() => {
      setStage1ConfirmLeftSec((s) => (s !== null ? Math.max(0, s - 1) : null));
    }, 1000);
    return () => window.clearTimeout(t);
  }, [stage1ConfirmLeftSec]);

  useEffect(() => {
    if (payload.stage !== 'focus_block' || !payload.focusSprintEndsAt) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [payload.stage, payload.focusSprintEndsAt]);

  // Breathing delay gates the Continue action on Stage 2 (modal) and the
  // Intentional override on Stage 3 (veil) to interrupt autopilot clicks.
  const delaySec =
    payload.stage === 'modal'
      ? Math.max(0, payload.breathingDelaySec)
      : payload.stage === 'veil'
        ? Math.max(3, payload.breathingDelaySec + 2)
        : 0;

  const [elapsedDelayMs, setElapsedDelayMs] = useState(0);
  const unlocked = delaySec === 0 || elapsedDelayMs >= delaySec * 1000;
  const remainingSec = Math.max(
    0,
    Math.ceil((delaySec * 1000 - elapsedDelayMs) / 1000)
  );
  const progress =
    delaySec === 0 ? 1 : Math.min(1, elapsedDelayMs / (delaySec * 1000));

  useEffect(() => {
    leaveBtnRef.current?.focus({ preventScroll: true });
  }, [payload.interruptionId]);

  useEffect(() => {
    if (delaySec === 0) return;
    const start = Date.now();
    const timer = window.setInterval(() => {
      const next = Date.now() - start;
      setElapsedDelayMs(next);
      if (next >= delaySec * 1000) {
        window.clearInterval(timer);
      }
    }, 80);
    return () => window.clearInterval(timer);
  }, [delaySec, payload.interruptionId]);

  const elapsedLabel = formatHumanDuration(payload.elapsedMs);
  const limitLabel = formatHumanDuration(payload.limitMs);
  const snoozeMinutes = Math.max(1, Math.round(payload.snoozeDurationSec / 60));
  const continueMinutes = selectedDurationSec
    ? Math.max(1, Math.round(selectedDurationSec / 60))
    : snoozeMinutes;
  const checkInNumber = payload.snoozeCount + 1;
  const maxCheckIns = Math.max(checkInNumber, payload.maxSnoozes + 1);
  const returnLabel = payload.returnTab
    ? formatReturnLabel(payload.returnTab)
    : null;
  const modeDotColor = getHardwareDotColor(payload.modeName);

  if (payload.stage === 'focus_block') {
    const sprintRemainingMs = payload.focusSprintEndsAt
      ? Math.max(0, payload.focusSprintEndsAt - nowMs)
      : null;

    const handleEndFocus = () => {
      if (onEndFocus) {
        onEndFocus();
        return;
      }
      void chrome.runtime.sendMessage({ type: 'END_FOCUS_SPRINT' });
    };

    return (
      <div
        className="offset-backdrop offset-backdrop--veil offset-backdrop--focus"
        role="dialog"
        aria-modal="true"
        aria-label={`Offset focus block for ${payload.domain}`}
      >
        <div className="offset-veil-inner">
          <div
            className="offset-veil-emblem offset-veil-emblem--focus"
            aria-hidden="true"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#E26D43"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <rect x="9" y="11" width="6" height="5" rx="1" />
              <path d="M10 11V9a2 2 0 1 1 4 0v2" />
            </svg>
          </div>

          <h2 className="offset-title-lg">You&apos;re in a Focus sprint</h2>
          <p className="offset-subtitle offset-subtitle--center">
            <span className="offset-domain-pill offset-domain-pill--focus">
              {payload.domain}
            </span>{' '}
            is paused quietly while you protect this block.
          </p>

          {sprintRemainingMs !== null && (
            <div className="offset-focus-block-chip">
              <span className="offset-focus-block-dot" aria-hidden="true" />
              <span>Focus Sprint</span>
              <span className="offset-mono offset-focus-block-time">
                {sprintRemainingMs > 0
                  ? `${formatSprintCountdown(sprintRemainingMs)} left`
                  : 'ending…'}
              </span>
            </div>
          )}

          {payload.focusAnchor && (
            <div className="offset-anchor-pill offset-anchor-pill--veil offset-anchor-pill--focus">
              <span className="offset-anchor-label offset-anchor-label--focus">
                Return to:
              </span>{' '}
              <span className="offset-anchor-text">{payload.focusAnchor}</span>
            </div>
          )}

          <div className="offset-actions-center">
            {payload.returnTab && returnLabel ? (
              <button
                ref={leaveBtnRef}
                type="button"
                className="offset-btn offset-btn--focus offset-btn--full"
                onClick={() =>
                  onAction('leave', { returnToProductiveTab: true })
                }
              >
                Return to {returnLabel}
              </button>
            ) : (
              <button
                ref={leaveBtnRef}
                type="button"
                className="offset-btn offset-btn--focus offset-btn--full"
                onClick={() => onAction('leave')}
              >
                Close Tab
              </button>
            )}
            <button
              type="button"
              className="offset-link-btn offset-link-btn--subtle"
              onClick={handleEndFocus}
            >
              End Focus Mode
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (payload.stage === 'floating') {
    return (
      <div
        className="offset-floating-wrap"
        role="dialog"
        aria-label={`Offset check-in for ${payload.domain}`}
      >
        <div className="offset-card offset-card--floating">
          <div className="offset-brand-row">
            <div className="offset-brand-left">
              <span className="offset-logo-mark" aria-hidden="true" />
              <span className="offset-brand-name">Offset</span>
            </div>
            <span className="offset-badge">
              <span
                className="offset-badge-dot"
                style={{ background: modeDotColor }}
              />
              {payload.modeName}
            </span>
          </div>

          <h2 className="offset-title-sm">
            <span className="offset-mono">{elapsedLabel}</span> on{' '}
            <span className="offset-domain-pill offset-domain-pill--sage">
              {payload.domain}
            </span>
            {payload.urlPattern && (
              <span className="offset-pattern">{payload.urlPattern}</span>
            )}
          </h2>
          <p className="offset-subtitle">
            {payload.triggeredByGlobalPool
              ? 'Cross-site limit reached. Still here on purpose?'
              : `You've reached your ${limitLabel} limit. Still here on purpose?`}
          </p>

          <div className="offset-actions-row">
            {payload.returnTab && returnLabel ? (
              <button
                ref={leaveBtnRef}
                type="button"
                className="offset-btn offset-btn--primary offset-btn--sm"
                onClick={() =>
                  onAction('leave', { returnToProductiveTab: true })
                }
              >
                Back to {returnLabel}
              </button>
            ) : (
              <button
                ref={leaveBtnRef}
                type="button"
                className="offset-btn offset-btn--primary offset-btn--sm"
                onClick={() => onAction('leave')}
              >
                Leave
              </button>
            )}
            <button
              type="button"
              className="offset-btn offset-btn--secondary offset-btn--sm"
              onClick={() => onAction('continue')}
            >
              +{snoozeMinutes}m
            </button>
            <button
              type="button"
              className="offset-btn offset-btn--secondary offset-btn--sm"
              onClick={() => onAction('break', { customDurationSec: 300 })}
            >
              Break 5m
            </button>
          </div>

          <div className="offset-links-row">
            {stage1ConfirmLeftSec === null ? (
              <button
                type="button"
                className="offset-link-btn"
                onClick={() => setStage1ConfirmLeftSec(3)}
              >
                I&apos;m using this intentionally (+30m)
              </button>
            ) : stage1ConfirmLeftSec > 0 ? (
              <button type="button" disabled className="offset-link-btn">
                Confirm +30m in {stage1ConfirmLeftSec}s…
              </button>
            ) : (
              <button
                type="button"
                className="offset-link-btn offset-link-btn--confirm"
                onClick={() =>
                  onAction('intentional', {
                    intentTag: 'Intentional session',
                    customDurationSec: 1800,
                  })
                }
              >
                Confirm +30m intentional
              </button>
            )}
            {payload.returnTab && (
              <button
                type="button"
                className="offset-link-btn"
                onClick={() => onAction('leave')}
              >
                Just close
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (payload.stage === 'modal') {
    return (
      <div
        className="offset-backdrop offset-backdrop--modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Offset intentional pause for ${payload.domain}`}
      >
        <div className="offset-card offset-card--modal">
          <div className="offset-brand-row">
            <div className="offset-brand-left">
              <span className="offset-logo-mark" aria-hidden="true" />
              <span className="offset-brand-name">Offset</span>
            </div>
            <span className="offset-badge">
              Check-in {checkInNumber} of {maxCheckIns}
            </span>
          </div>

          <h2 className="offset-title-md">Pause for a moment</h2>
          <p className="offset-subtitle">
            You&apos;ve been on{' '}
            <span className="offset-domain-pill">{payload.domain}</span> past
            your limit. Take a slow breath before choosing your next step.
          </p>

          {payload.focusAnchor && (
            <div className="offset-anchor-pill">
              <span className="offset-anchor-label">Return to:</span>{' '}
              <span className="offset-anchor-text">{payload.focusAnchor}</span>
            </div>
          )}

          <div className="offset-stat-strip">
            <div className="offset-stat-box">
              <div className="offset-stat-label">Time Spent</div>
              <div className="offset-stat-value">{elapsedLabel}</div>
            </div>
            <div className="offset-stat-box">
              <div className="offset-stat-label">Configured Limit</div>
              <div className="offset-stat-value">{limitLabel}</div>
            </div>
          </div>

          {payload.previousIntentTag && (
            <div className="offset-intent-echo">
              Earlier you picked:{' '}
              <strong>&lsquo;{payload.previousIntentTag}&rsquo;</strong>. Still
              intentional?
            </div>
          )}

          <div className="offset-intent-section">
            <div className="offset-intent-label">
              Optional: what brought you here?
            </div>
            <div className="offset-intent-pills">
              {MODAL_INTENT_OPTIONS.map((opt) => (
                <button
                  key={opt.tag}
                  type="button"
                  className={`offset-chip ${
                    selectedIntent === opt.tag ? 'offset-chip--selected' : ''
                  }`}
                  onClick={() => {
                    if (selectedIntent === opt.tag) {
                      setSelectedIntent(undefined);
                      setSelectedDurationSec(undefined);
                    } else {
                      setSelectedIntent(opt.tag);
                      setSelectedDurationSec(opt.durationSec);
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="offset-actions-stack">
            {payload.returnTab && returnLabel && (
              <button
                ref={leaveBtnRef}
                type="button"
                className="offset-btn offset-btn--primary offset-btn--full"
                onClick={() =>
                  onAction('leave', {
                    intentTag: selectedIntent,
                    returnToProductiveTab: true,
                  })
                }
              >
                Return to {returnLabel}
              </button>
            )}
            <button
              ref={payload.returnTab ? undefined : leaveBtnRef}
              type="button"
              className={`offset-btn offset-btn--full ${
                payload.returnTab
                  ? 'offset-btn--secondary'
                  : 'offset-btn--primary'
              }`}
              onClick={() => onAction('leave', { intentTag: selectedIntent })}
            >
              Leave {payload.domain}
            </button>
            <button
              type="button"
              disabled={!unlocked}
              className="offset-btn offset-btn--secondary offset-btn--full"
              onClick={() =>
                onAction('continue', {
                  intentTag: selectedIntent,
                  customDurationSec: selectedDurationSec,
                })
              }
            >
              {unlocked
                ? `Continue for ${continueMinutes} min`
                : `Continue unlocks in ${remainingSec}s`}
            </button>
            {!unlocked && <BreathingProgressLine progress={progress} />}
          </div>

          <div className="offset-links-row">
            <button
              type="button"
              className="offset-link-btn"
              onClick={() =>
                onAction('break', {
                  intentTag: selectedIntent,
                  customDurationSec: 300,
                })
              }
            >
              Take a 5-min break
            </button>
            <button
              type="button"
              className="offset-link-btn"
              disabled={!unlocked}
              onClick={() =>
                onAction('intentional', {
                  intentTag: selectedIntent ?? 'Intentional session',
                  customDurationSec: 1800,
                })
              }
            >
              Intentional session (+30m)
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Stage 3: Full-page warm matte veil
  return (
    <div
      className="offset-backdrop offset-backdrop--veil"
      role="dialog"
      aria-modal="true"
      aria-label={`Offset pause veil for ${payload.domain}`}
    >
      <div className="offset-veil-inner">
        <div className="offset-veil-emblem" aria-hidden="true">
          <span className="offset-veil-dot" />
        </div>
        <h2 className="offset-title-lg">
          Step back from {payload.domain}
        </h2>
        <p className="offset-subtitle offset-subtitle--center">
          You&apos;ve spent{' '}
          <span className="offset-mono" style={{ color: '#f3efe8' }}>
            {elapsedLabel}
          </span>{' '}
          across {checkInNumber} check-ins on this visit. Ready to close the
          loop and reset?
        </p>

        {payload.focusAnchor && (
          <div className="offset-anchor-pill offset-anchor-pill--veil">
            <span className="offset-anchor-label">Return to:</span>{' '}
            <span className="offset-anchor-text">{payload.focusAnchor}</span>
          </div>
        )}

        <div className="offset-actions-center">
          {payload.returnTab && returnLabel && (
            <button
              ref={leaveBtnRef}
              type="button"
              className="offset-btn offset-btn--primary offset-btn--full"
              onClick={() =>
                onAction('leave', { returnToProductiveTab: true })
              }
            >
              Return to {returnLabel}
            </button>
          )}
          <button
            ref={payload.returnTab ? undefined : leaveBtnRef}
            type="button"
            className={`offset-btn offset-btn--full ${
              payload.returnTab
                ? 'offset-btn--secondary'
                : 'offset-btn--primary'
            }`}
            onClick={() => onAction('leave')}
          >
            Leave &amp; Close Tab
          </button>
          <button
            type="button"
            className="offset-btn offset-btn--secondary offset-btn--full"
            onClick={() => onAction('break', { customDurationSec: 300 })}
          >
            Take a 5-minute break
          </button>
          <button
            type="button"
            disabled={!unlocked}
            className="offset-link-btn"
            onClick={() =>
              onAction('intentional', {
                intentTag: 'Extended intentional override',
                customDurationSec: 900,
              })
            }
          >
            {unlocked
              ? "I'm using this intentionally (grant 15m)"
              : `Intentional override unlocks in ${remainingSec}s…`}
          </button>
          {!unlocked && <BreathingProgressLine progress={progress} centered />}
        </div>
      </div>
    </div>
  );
}
