import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { HudPrefs, SiteTimerState } from '@/core/types';
import { formatHumanDuration } from '@/core/utils/time';

interface FloatingTimerHudProps {
  timerState: SiteTimerState;
  onUpdatePrefs: (prefs: Partial<HudPrefs>) => void;
}

const EDGE_MARGIN_PX = 8;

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

function getModeDotColor(modeId: string, modeName: string): string {
  const id = modeId.toLowerCase();
  const name = modeName.toLowerCase();
  if (id === 'focus' || name.includes('focus')) return '#6366F1';
  if (id === 'free_time' || name.includes('free')) return '#F59E0B';
  return '#1ED760';
}

function clampPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  vw: number,
  vh: number
): { x: number; y: number } {
  const maxX = Math.max(EDGE_MARGIN_PX, vw - width - EDGE_MARGIN_PX);
  const maxY = Math.max(EDGE_MARGIN_PX, vh - height - EDGE_MARGIN_PX);
  return {
    x: Math.min(maxX, Math.max(EDGE_MARGIN_PX, Math.round(x))),
    y: Math.min(maxY, Math.max(EDGE_MARGIN_PX, Math.round(y))),
  };
}

export function FloatingTimerHud({
  timerState,
  onUpdatePrefs,
}: FloatingTimerHudProps) {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const dragMetaRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  } | null>(null);
  const hiddenRef = useRef<boolean>(timerState.hudPrefs.hidden);
  const onUpdatePrefsRef = useRef(onUpdatePrefs);

  hiddenRef.current = timerState.hudPrefs.hidden;
  onUpdatePrefsRef.current = onUpdatePrefs;

  const [tickOffsetMs, setTickOffsetMs] = useState(0);
  const [showWeekly, setShowWeekly] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [isVisible, setIsVisible] = useState(
    () =>
      typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));

  // Reset local tick offset whenever the authoritative background total or domain changes.
  useEffect(() => {
    setTickOffsetMs(0);
  }, [timerState.todayMs, timerState.domain]);

  // Increment live display elapsed every 1000ms while actively tracking in a visible tab.
  useEffect(() => {
    if (!timerState.isTracking || !isVisible) return;
    const id = window.setInterval(() => {
      setTickOffsetMs((prev) => prev + 1000);
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerState.isTracking, isVisible, timerState.domain, timerState.todayMs]);

  // Track visibility, fullscreen (auto-hide on videos/movies), and viewport resize.
  useEffect(() => {
    const onVisibility = () => {
      setIsVisible(document.visibilityState === 'visible');
    };
    const onFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };

    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreen);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Alt+Shift+T toggles HUD visibility on/off anytime without stopping tracking.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.altKey &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.code === 'KeyT' || e.key.toLowerCase() === 't')
      ) {
        e.preventDefault();
        onUpdatePrefsRef.current({ hidden: !hiddenRef.current });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (timerState.hudPrefs.hidden || isFullscreen) {
    return null;
  }

  const totalTodayMs = Math.max(0, timerState.todayMs + tickOffsetMs);
  const totalWeekMs = Math.max(0, timerState.weekMs + tickOffsetMs);
  const dotColor = getModeDotColor(
    timerState.activeModeId,
    timerState.activeModeName
  );

  const hasSavedPos =
    timerState.hudPrefs.x !== null && timerState.hudPrefs.y !== null;
  let positionStyle: CSSProperties;

  if (dragPos) {
    positionStyle = {
      left: `${dragPos.x}px`,
      top: `${dragPos.y}px`,
      bottom: 'auto',
    };
  } else if (hasSavedPos) {
    const rect = pillRef.current?.getBoundingClientRect();
    const clamped = clampPosition(
      timerState.hudPrefs.x as number,
      timerState.hudPrefs.y as number,
      rect?.width ?? 210,
      rect?.height ?? 36,
      viewport.width,
      viewport.height
    );
    positionStyle = {
      left: `${clamped.x}px`,
      top: `${clamped.y}px`,
      bottom: 'auto',
    };
  } else {
    positionStyle = {
      left: '20px',
      bottom: '20px',
    };
  }

  const handleDragPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const pill = pillRef.current;
    if (!pill) return;

    const rect = pill.getBoundingClientRect();
    dragMetaRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events.
    }

    const clamped = clampPosition(
      rect.left,
      rect.top,
      rect.width,
      rect.height,
      window.innerWidth,
      window.innerHeight
    );
    setDragPos(clamped);
    setIsDragging(true);
    e.preventDefault();
  };

  const handleDragPointerMove = (
    e: ReactPointerEvent<HTMLButtonElement>
  ) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.pointerId !== e.pointerId) return;
    const next = clampPosition(
      e.clientX - meta.offsetX,
      e.clientY - meta.offsetY,
      meta.width,
      meta.height,
      window.innerWidth,
      window.innerHeight
    );
    setDragPos(next);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.pointerId !== e.pointerId) return;

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released.
    }

    const finalPos = clampPosition(
      e.clientX - meta.offsetX,
      e.clientY - meta.offsetY,
      meta.width,
      meta.height,
      window.innerWidth,
      window.innerHeight
    );

    dragMetaRef.current = null;
    setIsDragging(false);
    setDragPos(null);
    onUpdatePrefs({ x: finalPos.x, y: finalPos.y });
  };

  return (
    <div
      ref={pillRef}
      className={`offset-hud-pill${isDragging ? ' offset-hud-pill--dragging' : ''}`}
      style={positionStyle}
      role="status"
      aria-live="off"
      aria-label={`Offset timer for ${timerState.domain}`}
    >
      <button
        type="button"
        className="offset-hud-drag"
        title="Drag timer"
        aria-label="Drag timer"
        onPointerDown={handleDragPointerDown}
        onPointerMove={handleDragPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <svg
          width="10"
          height="14"
          viewBox="0 0 10 14"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="3" cy="3" r="1.2" />
          <circle cx="7" cy="3" r="1.2" />
          <circle cx="3" cy="7" r="1.2" />
          <circle cx="7" cy="7" r="1.2" />
          <circle cx="3" cy="11" r="1.2" />
          <circle cx="7" cy="11" r="1.2" />
        </svg>
      </button>

      <span
        className="offset-hud-dot"
        style={{ background: dotColor }}
        title={`Mode: ${timerState.activeModeName}`}
      />

      <span className="offset-hud-domain" title={timerState.domain}>
        {timerState.domain}
      </span>

      <button
        type="button"
        className="offset-hud-clock-btn"
        title={
          showWeekly
            ? 'Hide 7-day total'
            : `Show 7-day total (${formatHumanDuration(totalWeekMs)})`
        }
        onClick={() => setShowWeekly((prev) => !prev)}
      >
        <span className="offset-hud-clock">
          {formatDigitalClock(totalTodayMs)}
        </span>
        {showWeekly && (
          <span className="offset-hud-week">
            7d: {formatHumanDuration(totalWeekMs)}
          </span>
        )}
        <svg
          className={`offset-hud-chevron${showWeekly ? ' offset-hud-chevron--open' : ''}`}
          width="10"
          height="10"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 2.5L8 6l-3.5 3.5" />
        </svg>
      </button>

      <button
        type="button"
        className="offset-hud-btn"
        title="Hide timer (clock keeps running)"
        aria-label="Hide timer (Alt+Shift+T to restore)"
        onClick={() => onUpdatePrefs({ hidden: true })}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
          <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </svg>
      </button>
    </div>
  );
}
