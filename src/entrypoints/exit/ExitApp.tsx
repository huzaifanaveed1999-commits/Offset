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
  const radius = 84;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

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
    <div className="min-h-screen bg-[#121212] text-white flex flex-col items-center justify-center p-6 relative overflow-hidden">
      <div
        className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[780px] h-[380px] opacity-20 blur-3xl"
        style={{
          background:
            'radial-gradient(ellipse at center, #1ED760, transparent 70%)',
        }}
      />

      <div className="relative z-10 w-full max-w-md text-center">
        <div className="inline-flex items-center gap-2.5 mb-8 px-4 py-1.5 rounded-full bg-white/[0.05] border border-white/[0.08]">
          <OffsetLogo size={20} />
          <span className="text-xs font-bold tracking-wider uppercase text-[#b3b3b3]">
            Offset
          </span>
        </div>

        {mode === 'break' ? (
          <>
            <div className="relative w-52 h-52 mx-auto mb-8 flex items-center justify-center">
              <svg className="w-52 h-52 -rotate-90" viewBox="0 0 200 200">
                <circle
                  cx="100"
                  cy="100"
                  r={radius}
                  fill="none"
                  stroke="rgba(255,255,255,0.08)"
                  strokeWidth="8"
                />
                <circle
                  cx="100"
                  cy="100"
                  r={radius}
                  fill="none"
                  stroke="#1ED760"
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="transition-all duration-300"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <Coffee className="w-5 h-5 text-[#1ED760] mb-1.5" />
                <span className="text-4xl font-extrabold tracking-tight tabular-nums">
                  {formatDuration(remainingMs)}
                </span>
                <span className="text-xs text-[#b3b3b3] mt-1">
                  {remainingMs > 0 ? breathPhase : 'Break complete'}
                </span>
              </div>
            </div>

            <h1 className="text-2xl font-bold tracking-tight mb-2">
              {remainingMs > 0
                ? 'Take a real screen break'
                : 'Ready to return intentionally?'}
            </h1>
            <p className="text-sm text-[#b3b3b3] mb-8">
              You stepped away from{' '}
              <span className="text-white font-semibold">{fromDomain}</span>.
              Look away from the screen, stretch, or grab water.
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              {returnTab && returnLabel && (
                <button
                  type="button"
                  onClick={handleJumpBack}
                  className="w-full sm:w-auto rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black font-bold text-sm px-6 py-3 transition cursor-pointer"
                >
                  Return to {returnLabel}
                </button>
              )}
              <button
                type="button"
                onClick={closeCurrentTab}
                className={`w-full sm:w-auto rounded-full font-bold text-sm px-6 py-3 transition cursor-pointer ${
                  returnTab
                    ? 'bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 text-white font-semibold'
                    : 'bg-[#1ED760] hover:bg-[#1FDF64] text-black'
                }`}
              >
                Close Tab
              </button>
              <button
                type="button"
                onClick={openDashboard}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 text-white font-semibold text-sm px-6 py-3 transition cursor-pointer"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="w-4 h-4 text-[#b3b3b3]" />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="w-16 h-16 rounded-full bg-[#1ED760]/12 border border-[#1ED760]/30 flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 className="w-8 h-8 text-[#1ED760]" />
            </div>

            <h1 className="text-3xl font-extrabold tracking-tight mb-3">
              Good catch.
            </h1>
            <p className="text-base text-[#b3b3b3] mb-6 leading-relaxed">
              You stepped away from{' '}
              <span className="text-white font-semibold">{fromDomain}</span>{' '}
              before losing track of time.
            </p>

            {focusAnchor && (
              <div className="mb-8 rounded-2xl bg-[#181818] border border-[#1ED760]/30 px-5 py-4 text-left">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#1ED760] mb-1">
                  Return to your focus
                </div>
                <div className="text-sm font-semibold text-white">
                  {focusAnchor}
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              {returnTab && returnLabel && (
                <button
                  type="button"
                  onClick={handleJumpBack}
                  className="w-full sm:w-auto rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black font-bold text-sm px-6 py-3 transition cursor-pointer"
                >
                  Return to {returnLabel}
                </button>
              )}
              <button
                type="button"
                onClick={closeCurrentTab}
                className={`w-full sm:w-auto rounded-full font-bold text-sm px-6 py-3 transition cursor-pointer ${
                  returnTab
                    ? 'bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 text-white font-semibold'
                    : 'bg-[#1ED760] hover:bg-[#1FDF64] text-black'
                }`}
              >
                Close Tab
              </button>
              <button
                type="button"
                onClick={openDashboard}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 text-white font-semibold text-sm px-6 py-3 transition cursor-pointer"
              >
                <span>Open Rules Dashboard</span>
                <ArrowRight className="w-4 h-4 text-[#b3b3b3]" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
