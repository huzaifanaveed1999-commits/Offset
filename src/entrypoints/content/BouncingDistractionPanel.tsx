import { useEffect, useRef, useState } from 'react';
import type { SiteTimerState } from '@/core/types';

interface BouncingDistractionPanelProps {
  timerState: SiteTimerState;
  onLeave: (returnToProductiveTab: boolean) => void;
  onSnooze: () => void;
}

const ACCENT_COLORS = ['#1ED760', '#F59E0B', '#EF4444', '#38BDF8'] as const;
const CARD_WIDTH_FALLBACK = 250;
const CARD_HEIGHT_FALLBACK = 136;

function formatDigitalClock(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatShortReturnLabel(tab: {
  domain: string;
  title?: string;
}): string {
  const raw = tab.title?.trim() || tab.domain;
  if (raw.length <= 22) return raw;
  return `${raw.slice(0, 21).trimEnd()}…`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function BouncingDistractionPanel({
  timerState,
  onLeave,
  onSnooze,
}: BouncingDistractionPanelProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(false);
  const posRef = useRef<{ x: number; y: number } | null>(null);
  const velRef = useRef<{ vx: number; vy: number }>({ vx: 1.5, vy: 1.15 });

  const [accentIndex, setAccentIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [tickOffsetMs, setTickOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isVisible, setIsVisible] = useState(
    () =>
      typeof document === 'undefined' || document.visibilityState === 'visible'
  );

  const isBalanced =
    timerState.activeModeId === 'normal' ||
    timerState.activeModeName.toLowerCase() === 'balanced';
  const snoozedUntil = timerState.bouncerSnoozedUntil;
  const isSnoozed = snoozedUntil !== null && snoozedUntil > nowMs;
  const shouldShow = timerState.showBouncer && isBalanced && !isSnoozed;

  // Re-evaluate snooze expiration without polling.
  useEffect(() => {
    if (snoozedUntil === null) return;
    const waitMs = snoozedUntil - Date.now();
    if (waitMs <= 0) {
      setNowMs(Date.now());
      return;
    }
    const id = window.setTimeout(() => {
      setNowMs(Date.now());
    }, waitMs + 50);
    return () => window.clearTimeout(id);
  }, [snoozedUntil]);

  // Keep live timer synced with authoritative background updates.
  useEffect(() => {
    setTickOffsetMs(0);
  }, [timerState.todayMs, timerState.domain]);

  useEffect(() => {
    const onVisibility = () => {
      setIsVisible(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (!shouldShow || !timerState.isTracking || !isVisible) return;
    const id = window.setInterval(() => {
      setTickOffsetMs((prev) => prev + 1000);
    }, 1000);
    return () => window.clearInterval(id);
  }, [shouldShow, timerState.isTracking, isVisible, timerState.domain, timerState.todayMs]);

  // Classic DVD-screensaver bouncing physics using transform: translate3d(x, y, 0).
  useEffect(() => {
    if (!shouldShow) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const speedX = prefersReduced ? 0.35 : 1.5;
    const speedY = prefersReduced ? 0.25 : 1.15;

    if (!posRef.current) {
      const maxX = Math.max(0, window.innerWidth - CARD_WIDTH_FALLBACK);
      const maxY = Math.max(0, window.innerHeight - CARD_HEIGHT_FALLBACK);
      posRef.current = {
        x: Math.round(Math.random() * maxX),
        y: Math.round(Math.random() * maxY),
      };
      velRef.current = {
        vx: Math.random() < 0.5 ? speedX : -speedX,
        vy: Math.random() < 0.5 ? speedY : -speedY,
      };
    } else {
      velRef.current = {
        vx: velRef.current.vx >= 0 ? speedX : -speedX,
        vy: velRef.current.vy >= 0 ? speedY : -speedY,
      };
    }

    const applyTransform = () => {
      const el = cardRef.current;
      const pos = posRef.current;
      if (el && pos) {
        el.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;
      }
    };

    applyTransform();

    let rafId = 0;
    const step = () => {
      const el = cardRef.current;
      const pos = posRef.current;
      if (el && pos && !pausedRef.current) {
        const width = el.offsetWidth || CARD_WIDTH_FALLBACK;
        const height = el.offsetHeight || CARD_HEIGHT_FALLBACK;
        const maxX = Math.max(0, window.innerWidth - width);
        const maxY = Math.max(0, window.innerHeight - height);

        let nextX = pos.x + velRef.current.vx;
        let nextY = pos.y + velRef.current.vy;
        let bounced = false;

        if (nextX <= 0) {
          nextX = 0;
          velRef.current.vx = Math.abs(velRef.current.vx);
          bounced = true;
        } else if (nextX >= maxX) {
          nextX = maxX;
          velRef.current.vx = -Math.abs(velRef.current.vx);
          bounced = true;
        }

        if (nextY <= 0) {
          nextY = 0;
          velRef.current.vy = Math.abs(velRef.current.vy);
          bounced = true;
        } else if (nextY >= maxY) {
          nextY = maxY;
          velRef.current.vy = -Math.abs(velRef.current.vy);
          bounced = true;
        }

        pos.x = nextX;
        pos.y = nextY;
        applyTransform();

        if (bounced) {
          setAccentIndex((prev) => (prev + 1) % ACCENT_COLORS.length);
        }
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [shouldShow]);

  if (!shouldShow) {
    return null;
  }

  const accentColor = ACCENT_COLORS[accentIndex] ?? '#1ED760';
  const totalTodayMs = Math.max(0, timerState.todayMs + tickOffsetMs);
  const leaveLabel = timerState.returnTab
    ? `Back to ${formatShortReturnLabel(timerState.returnTab)}`
    : 'Leave';

  return (
    <div
      ref={cardRef}
      className={`offset-bouncer-card${hovered ? ' offset-bouncer-card--paused' : ''}`}
      style={{
        borderColor: hexToRgba(accentColor, 0.72),
        boxShadow: `0 16px 40px rgba(0, 0, 0, 0.65), 0 0 22px ${hexToRgba(accentColor, 0.28)}`,
      }}
      role="status"
      aria-label={`Distraction alert for ${timerState.domain}`}
      onMouseEnter={() => {
        pausedRef.current = true;
        setHovered(true);
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
        setHovered(false);
      }}
    >
      <div className="offset-bouncer-header">
        <span className="offset-bouncer-badge">
          <span
            className="offset-bouncer-dot"
            style={{ background: accentColor }}
          />
          Balanced · Distraction Alert
        </span>
      </div>

      <div className="offset-bouncer-body">
        <span className="offset-bouncer-domain" title={timerState.domain}>
          {timerState.domain}
        </span>
        <span className="offset-bouncer-clock" style={{ color: accentColor }}>
          {formatDigitalClock(totalTodayMs)}
        </span>
      </div>

      <div className="offset-bouncer-actions">
        <button
          type="button"
          className="offset-btn offset-btn--primary offset-btn--sm offset-bouncer-primary"
          onClick={() => onLeave(Boolean(timerState.returnTab))}
          title={
            timerState.returnTab
              ? `Return to ${timerState.returnTab.title || timerState.returnTab.domain}`
              : 'Leave this site'
          }
        >
          {leaveLabel}
        </button>
        <button
          type="button"
          className="offset-btn offset-btn--secondary offset-btn--sm"
          onClick={onSnooze}
        >
          Snooze 5m
        </button>
      </div>
    </div>
  );
}
