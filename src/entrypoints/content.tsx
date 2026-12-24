import { createRoot, type Root } from 'react-dom/client';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  createShadowRootUi,
  type ShadowRootContentScriptUi,
} from 'wxt/utils/content-script-ui/shadow-root';
import type {
  HudPrefs,
  InterruptionAction,
  ShowInterruptionPayload,
  SiteTimerState,
} from '@/core/types';
import type { ContentMessage } from '@/messaging/protocol';
import { BouncingDistractionPanel } from './content/BouncingDistractionPanel';
import { FloatingTimerHud } from './content/FloatingTimerHud';
import { InterruptionOverlay } from './content/InterruptionOverlay';
import './content/overlay.css';

const BOUNCER_SNOOZE_MS = 5 * 60 * 1000;

interface HudLayerProps {
  timerState: SiteTimerState | null;
  overlayOpen: boolean;
  onUpdatePrefs: (prefs: Partial<HudPrefs>) => void;
  onLeave: (returnToProductiveTab: boolean) => void;
  onSnooze: () => void;
}

function HudLayer({
  timerState,
  overlayOpen,
  onUpdatePrefs,
  onLeave,
  onSnooze,
}: HudLayerProps) {
  if (!timerState) return null;
  return (
    <div className="offset-hud-layer">
      <FloatingTimerHud timerState={timerState} onUpdatePrefs={onUpdatePrefs} />
      {!overlayOpen && (
        <BouncingDistractionPanel
          timerState={timerState}
          onLeave={onLeave}
          onSnooze={onSnooze}
        />
      )}
    </div>
  );
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  cssInjectionMode: 'ui',
  runAt: 'document_idle',

  async main(ctx) {
    let activeUi: ShadowRootContentScriptUi<Root> | null = null;
    let activeInterruptionId: string | null = null;
    let tamperObserver: MutationObserver | null = null;
    let remountTimer: number | null = null;

    let hudUi: ShadowRootContentScriptUi<Root> | null = null;
    let hudRoot: Root | null = null;
    let currentTimerState: SiteTimerState | null = null;
    let overlayOpen = false;
    let disposed = false;

    const handleUpdatePrefs = (prefs: Partial<HudPrefs>) => {
      if (currentTimerState) {
        currentTimerState = {
          ...currentTimerState,
          hudPrefs: { ...currentTimerState.hudPrefs, ...prefs },
        };
        renderHud();
      }
      try {
        void chrome.runtime
          .sendMessage({ type: 'SET_HUD_PREFS', prefs })
          .then((res) => {
            if (
              !disposed &&
              currentTimerState &&
              res &&
              typeof res === 'object' &&
              'prefs' in res &&
              res.prefs
            ) {
              currentTimerState = {
                ...currentTimerState,
                hudPrefs: res.prefs as HudPrefs,
              };
              renderHud();
            }
          })
          .catch(() => undefined);
      } catch {
        // Extension context may be invalidated during reload.
      }
    };

    const handleBouncerLeave = (returnToProductiveTab: boolean) => {
      if (returnToProductiveTab) {
        try {
          void chrome.runtime
            .sendMessage({ type: 'JUMP_TO_PRODUCTIVE_TAB' })
            .catch(() => undefined);
        } catch {
          // Extension context may be invalidated during reload.
        }
        return;
      }
      const domain =
        currentTimerState?.domain || window.location.hostname || 'this site';
      window.location.href = chrome.runtime.getURL(
        `/exit.html?mode=leave&from=${encodeURIComponent(domain)}`
      );
    };

    const handleBouncerSnooze = () => {
      if (!currentTimerState) return;
      const domain = currentTimerState.domain;
      currentTimerState = {
        ...currentTimerState,
        bouncerSnoozedUntil: Date.now() + BOUNCER_SNOOZE_MS,
      };
      renderHud();
      try {
        void chrome.runtime
          .sendMessage({
            type: 'SNOOZE_BOUNCER',
            domain,
            durationMs: BOUNCER_SNOOZE_MS,
          })
          .then((res) => {
            if (
              !disposed &&
              currentTimerState &&
              currentTimerState.domain === domain &&
              res &&
              typeof res === 'object' &&
              'until' in res &&
              typeof res.until === 'number'
            ) {
              currentTimerState = {
                ...currentTimerState,
                bouncerSnoozedUntil: res.until,
              };
              renderHud();
            }
          })
          .catch(() => undefined);
      } catch {
        // Extension context may be invalidated during reload.
      }
    };

    function renderHud() {
      if (!hudRoot || disposed) return;
      hudRoot.render(
        <HudLayer
          timerState={currentTimerState}
          overlayOpen={overlayOpen}
          onUpdatePrefs={handleUpdatePrefs}
          onLeave={handleBouncerLeave}
          onSnooze={handleBouncerSnooze}
        />
      );
    }

    async function mountHud() {
      if (hudUi || disposed) return;
      const ui = await createShadowRootUi(ctx, {
        name: 'offset-hud',
        position: 'overlay',
        anchor: 'html',
        zIndex: 2147483646,
        onMount(container) {
          const wrapper = document.createElement('div');
          wrapper.setAttribute('data-offset-hud', 'true');
          wrapper.style.pointerEvents = 'none';
          container.appendChild(wrapper);
          const root = createRoot(wrapper);
          hudRoot = root;
          renderHud();
          return root;
        },
        onRemove(root) {
          root?.unmount();
          hudRoot = null;
        },
      });
      if (disposed) {
        ui.remove();
        return;
      }
      hudUi = ui;
      ui.mount();
    }

    function fetchSiteTimer() {
      if (disposed) return;
      try {
        void chrome.runtime
          .sendMessage({ type: 'GET_SITE_TIMER' })
          .then((res) => {
            if (disposed) return;
            if (res && typeof res === 'object' && 'domain' in res) {
              currentTimerState = res as SiteTimerState;
              renderHud();
            }
          })
          .catch(() => undefined);
      } catch {
        // Extension context may be invalidated during reload.
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        fetchSiteTimer();
      }
    };

    await mountHud();
    fetchSiteTimer();
    document.addEventListener('visibilitychange', onVisibilityChange);

    function clearTamperGuard() {
      if (tamperObserver) {
        tamperObserver.disconnect();
        tamperObserver = null;
      }
      if (remountTimer !== null) {
        window.clearTimeout(remountTimer);
        remountTimer = null;
      }
    }

    function unmountCurrent() {
      clearTamperGuard();
      if (activeUi) {
        activeUi.remove();
        activeUi = null;
      }
      activeInterruptionId = null;
      if (overlayOpen) {
        overlayOpen = false;
        renderHud();
      }
    }

    async function mountOverlay(payload: ShowInterruptionPayload) {
      if (activeInterruptionId === payload.interruptionId && activeUi) {
        return;
      }
      unmountCurrent();
      activeInterruptionId = payload.interruptionId;
      overlayOpen = true;
      renderHud();

      const ui = await createShadowRootUi(ctx, {
        name: 'offset-interruption',
        position: 'overlay',
        anchor: 'html',
        zIndex: 2147483647,
        isolateEvents: true,
        onMount(container) {
          const wrapper = document.createElement('div');
          wrapper.setAttribute('data-offset-root', 'true');
          container.appendChild(wrapper);
          const root = createRoot(wrapper);

          const handleAction = (
            action: InterruptionAction,
            opts?: {
              intentTag?: string;
              customDurationSec?: number;
              returnToProductiveTab?: boolean;
            }
          ) => {
            void chrome.runtime.sendMessage({
              type: 'INTERRUPTION_ACTION',
              interruptionId: payload.interruptionId,
              action,
              intentTag: opts?.intentTag,
              customDurationSec: opts?.customDurationSec,
              returnToProductiveTab: opts?.returnToProductiveTab,
            });
            unmountCurrent();
          };

          const handleEndFocus = () => {
            try {
              void chrome.runtime
                .sendMessage({ type: 'END_FOCUS_SPRINT' })
                .catch(() => undefined);
            } catch {
              // Extension context may be invalidated during reload.
            }
            unmountCurrent();
          };

          root.render(
            <InterruptionOverlay
              payload={payload}
              onAction={handleAction}
              onEndFocus={handleEndFocus}
            />
          );
          return root;
        },
        onRemove(root) {
          root?.unmount();
        },
      });

      activeUi = ui;
      ui.mount();

      // Re-mount if host page or DevTools deletes the shadow host while active.
      if (typeof MutationObserver !== 'undefined') {
        tamperObserver = new MutationObserver(() => {
          if (
            activeInterruptionId === payload.interruptionId &&
            !document.querySelector('offset-interruption') &&
            remountTimer === null
          ) {
            remountTimer = window.setTimeout(() => {
              remountTimer = null;
              if (activeInterruptionId === payload.interruptionId) {
                activeUi = null;
                activeInterruptionId = null;
                void mountOverlay(payload);
              }
            }, 250);
          }
        });
        tamperObserver.observe(document.documentElement, { childList: true });
      }
    }

    const onMessage = (
      message: ContentMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (res: unknown) => void
    ) => {
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return false;
      }
      if (message.type === 'SHOW_INTERRUPTION') {
        void mountOverlay(message.payload)
          .then(() => sendResponse({ rendered: true }))
          .catch(() => sendResponse({ rendered: false }));
        return true;
      }
      if (message.type === 'CLOSE_INTERRUPTION') {
        if (
          !message.interruptionId ||
          message.interruptionId === activeInterruptionId
        ) {
          unmountCurrent();
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === 'TIMER_STATE_SYNC') {
        currentTimerState = message.payload;
        renderHud();
        sendResponse({ ok: true });
        return false;
      }
      return false;
    };

    chrome.runtime.onMessage.addListener(onMessage);

    // Lightweight, privacy-safe Discord Web voice-channel detector.
    // Checks only UI voice-connection state (never reads messages or audio).
    let voiceCleanup: (() => void) | null = null;
    if (/(^|\.)discord\.com$/i.test(window.location.hostname)) {
      let lastVoiceActive = false;

      const isDiscordVoiceConnected = (): boolean => {
        const disconnectBtn = document.querySelector(
          'button[aria-label*="Disconnect" i]'
        );
        if (disconnectBtn) return true;
        const rtcClassEl = document.querySelector(
          '[class*="rtcConnectionStatus" i], [class*="rtcConnectionQuality" i]'
        );
        if (rtcClassEl) return true;
        const rtcEl = document.querySelector(
          '[aria-label*="Voice Connected" i], [class*="connection" i] [class*="inner" i]'
        );
        if (rtcEl && /voice connected|rtc connected/i.test(rtcEl.textContent ?? '')) {
          return true;
        }
        return false;
      };

      const reportVoice = (active: boolean) => {
        if (active === lastVoiceActive) return;
        lastVoiceActive = active;
        try {
          void chrome.runtime.sendMessage({
            type: 'VOICE_STATE_UPDATE',
            domain: 'discord.com',
            active,
          });
        } catch {
          // Extension context may be invalidated during reload.
        }
      };

      const checkVoice = () => reportVoice(isDiscordVoiceConnected());
      checkVoice();
      const intervalId = window.setInterval(checkVoice, 3000);
      const onUnload = () => reportVoice(false);
      window.addEventListener('pagehide', onUnload);

      voiceCleanup = () => {
        window.clearInterval(intervalId);
        window.removeEventListener('pagehide', onUnload);
        reportVoice(false);
      };
    }

    ctx.onInvalidated(() => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      voiceCleanup?.();
      chrome.runtime.onMessage.removeListener(onMessage);
      unmountCurrent();
      if (hudUi) {
        hudUi.remove();
        hudUi = null;
      }
      hudRoot = null;
    });
  },
});
