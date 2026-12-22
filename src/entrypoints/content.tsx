import { createRoot, type Root } from 'react-dom/client';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  createShadowRootUi,
  type ShadowRootContentScriptUi,
} from 'wxt/utils/content-script-ui/shadow-root';
import type {
  InterruptionAction,
  ShowInterruptionPayload,
} from '@/core/types';
import type { ContentMessage } from '@/messaging/protocol';
import { InterruptionOverlay } from './content/InterruptionOverlay';
import './content/overlay.css';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  cssInjectionMode: 'ui',
  runAt: 'document_idle',

  async main(ctx) {
    let activeUi: ShadowRootContentScriptUi<Root> | null = null;
    let activeInterruptionId: string | null = null;

    function unmountCurrent() {
      if (activeUi) {
        activeUi.remove();
        activeUi = null;
      }
      activeInterruptionId = null;
    }

    async function mountOverlay(payload: ShowInterruptionPayload) {
      if (activeInterruptionId === payload.interruptionId && activeUi) {
        return;
      }
      unmountCurrent();
      activeInterruptionId = payload.interruptionId;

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
            opts?: { intentTag?: string; customDurationSec?: number }
          ) => {
            void chrome.runtime.sendMessage({
              type: 'INTERRUPTION_ACTION',
              interruptionId: payload.interruptionId,
              action,
              intentTag: opts?.intentTag,
              customDurationSec: opts?.customDurationSec,
            });
            unmountCurrent();
          };

          root.render(
            <InterruptionOverlay payload={payload} onAction={handleAction} />
          );
          return root;
        },
        onRemove(root) {
          root?.unmount();
        },
      });

      activeUi = ui;
      ui.mount();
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
          'button[aria-label="Disconnect"], button[aria-label*="Disconnect" i]'
        );
        if (disconnectBtn) return true;
        const rtcEl = document.querySelector(
          '[aria-label*="Voice Connected" i], [class*="connection"] [class*="inner"]'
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
      voiceCleanup?.();
      chrome.runtime.onMessage.removeListener(onMessage);
      unmountCurrent();
    });
  },
});
