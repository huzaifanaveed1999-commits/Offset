import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Coffee } from 'lucide-react';
import type { ProductiveTabRef } from '@/core/types';
import { formatDuration } from '@/core/utils/time';
import { sendToBackground } from '@/messaging/protocol';
import { OffsetLogo } from '@/ui/OffsetLogo';

export function ExitApp() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const mode = params.get('mode') === 'break' ? 'break' : 'leave';
  const fromDomain = params.get('from') || 'that website';
  const totalSec = Math.max(
    10,
    Number.parseInt(params.get('duration') || '300', 10) || 300
  );

  const [remainingMs, setRemainingMs] = useState(totalSec * 1000);
  const [focusAnchor, setFocusAnchor] = useState<string>('');
  const [returnTab, setReturnTab] = useState<ProductiveTabRef | null>(null);

  useEffect(() => {
    void chrome.storage.local
      .get('offset:settings')
      .then((res) => {
        const settings = res['offset:settings'] as
          | { focusAnchor?: string }
          | undefined;
        if (settings?.focusAnchor?.trim()) {
          setFocusAnchor(settings.focusAnchor.trim());
        }
      })
      .catch(() => undefined);

    void sendToBackground({ type: 'GET_LIVE_STATE' })
      .then((res) => {
        if (res?.state?.lastProductiveTab) {
          setReturnTab(res.state.lastProductiveTab);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleJumpBack = () => {
    void sendToBackground({ type: 'JUMP_TO_PRODUCTIVE_TAB' });
  };

  const returnLabel = returnTab
    ? (() => {
        const raw = returnTab.title?.trim() || returnTab.domain;
        return raw.length <= 28 ? raw : `${raw.slice(0, 27).trimEnd()}…`;
      })()
    : null;

  useEffect(() => {
    if (mode !== 'break') return;
    const endAt = Date.now() + totalSec * 1000;
    const timer = window.setInterval(() => {
      const next = Math.max(0, endAt - Date.now());
      setRemainingMs(next);
      if (next === 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [mode, totalSec]);

  const progress =
    totalSec > 0 ? Math.min(1, 1 - remainingMs / (totalSec * 1000)) : 1;

  const openDashboard = () => {
    window.location.href = chrome.runtime.getURL('/dashboard.html');
  };

  const closeCurrentTab = () => {
    chrome.tabs.getCurrent((tab) => {
      if (tab?.id !== undefined) {
        void chrome.tabs.remove(tab.id);
      } else {
        window.close();
      }
    });
  };

  const breathPhase =
    Math.floor((totalSec * 1000 - remainingMs) / 4000) % 2 === 0
      ? 'Breathe in slowly…'
      : 'Exhale gently…';

  return (
    <div className="min-h-screen bg-bg text-text-primary flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-md text-center">
        <div className="inline-flex items-center gap-2 mb-10 px-3 py-1.5 rounded-[6px] bg-surface border border-border bezel-card">
          <OffsetLogo size={18} />
          <span className="text-[11px] font-semibold tracking-[0.08em] uppercase text-text-secondary">
            Offset
          </span>
        </div>

        {mode === 'break' ? (
          <>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-accent mb-4">
              <Coffee className="w-3.5 h-3.5" strokeWidth={1.9} />
              <span>{remainingMs > 0 ? 'Screen Break' : 'Break Complete'}</span>
            </div>

            <div className="font-clock text-6xl font-medium tracking-tight text-text-primary mb-5">
              {formatDuration(remainingMs)}
            </div>

            <div
              className="w-full max-w-[260px] h-[2px] mx-auto bg-border rounded-[2px] overflow-hidden mb-3"
              aria-hidden="true"
            >
              <div
                className="h-full bg-[#F3EFE8] transition-[width] duration-300 ease-linear"
                style={{ width: `${(progress * 100).toFixed(1)}%` }}
              />
            </div>

            <p className="text-xs text-text-muted mb-9">
              {remainingMs > 0 ? breathPhase : 'Ready when you are.'}
            </p>

            <h1 className="font-editorial text-3xl font-normal tracking-tight text-text-primary mb-2.5">
              {remainingMs > 0
                ? 'Take a real screen break'
                : 'Ready to return intentionally?'}
            </h1>
            <p className="text-sm text-text-secondary leading-relaxed mb-8">
              You stepped away from{' '}
              <span className="text-text-primary font-medium">{fromDomain}</span>.
              Look away from the screen, stretch, or grab water.
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5">
              {returnTab && returnLabel && (
                <button
                  type="button"
                  onClick={handleJumpBack}
                  className="w-full sm:w-auto rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] font-semibold text-sm px-5 py-2.5 transition cursor-pointer"
                >
                  Return to {returnLabel}
                </button>
              )}
              <button
                type="button"
                onClick={closeCurrentTab}
                className={`w-full sm:w-auto rounded-[8px] font-semibold text-sm px-5 py-2.5 transition cursor-pointer ${
                  returnTab
                    ? 'bg-surface-elevated hover:bg-surface-hover border border-border bezel-card text-text-primary font-medium'
                    : 'bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311]'
                }`}
              >
                Close Tab
              </button>
              <button
                type="button"
                onClick={openDashboard}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-[8px] bg-surface-elevated hover:bg-surface-hover border border-border bezel-card text-text-primary font-medium text-sm px-5 py-2.5 transition cursor-pointer"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="w-4 h-4 text-text-secondary" strokeWidth={1.75} />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="w-11 h-11 rounded-[10px] bg-surface border border-border bezel-card flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 className="w-5 h-5 text-accent" strokeWidth={1.85} />
            </div>

            <h1 className="font-editorial text-4xl font-normal tracking-tight text-text-primary mb-3">
              Good catch.
            </h1>
            <p className="text-[15px] text-text-secondary mb-7 leading-relaxed">
              You stepped away from{' '}
              <span className="text-text-primary font-medium">{fromDomain}</span>{' '}
              before losing track of time.
            </p>

            {focusAnchor && (
              <div className="mb-8 rounded-[12px] bg-surface border border-border border-l-2 border-l-accent bezel-card px-5 py-4 text-left">
                <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-accent mb-1">
                  Return to your focus
                </div>
                <div className="text-sm font-medium text-text-primary">
                  {focusAnchor}
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5">
              {returnTab && returnLabel && (
                <button
                  type="button"
                  onClick={handleJumpBack}
                  className="w-full sm:w-auto rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] font-semibold text-sm px-5 py-2.5 transition cursor-pointer"
                >
                  Return to {returnLabel}
                </button>
              )}
              <button
                type="button"
                onClick={closeCurrentTab}
                className={`w-full sm:w-auto rounded-[8px] font-semibold text-sm px-5 py-2.5 transition cursor-pointer ${
                  returnTab
                    ? 'bg-surface-elevated hover:bg-surface-hover border border-border bezel-card text-text-primary font-medium'
                    : 'bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311]'
                }`}
              >
                Close Tab
              </button>
              <button
                type="button"
                onClick={openDashboard}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-[8px] bg-surface-elevated hover:bg-surface-hover border border-border bezel-card text-text-primary font-medium text-sm px-5 py-2.5 transition cursor-pointer"
              >
                <span>Open Rules Dashboard</span>
                <ArrowRight className="w-4 h-4 text-text-secondary" strokeWidth={1.75} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
