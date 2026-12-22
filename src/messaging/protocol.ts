import type { OverviewSnapshot } from '../core/analytics/rollups';
import type {
  InterruptionActionPayload,
  LiveStateResponse,
  ShowInterruptionPayload,
  TempException,
  TodayStats,
} from '../core/types';

export type BackgroundRequest =
  | { type: 'GET_LIVE_STATE' }
  | { type: 'GET_TODAY_STATS' }
  | { type: 'GET_OVERVIEW_STATS'; days?: number }
  | { type: 'SET_ACTIVE_MODE'; modeId: string }
  | { type: 'PAUSE_MONITORING'; durationMs: number }
  | { type: 'RESUME_MONITORING' }
  | {
      type: 'ADD_TEMP_EXCEPTION';
      domain: string;
      durationMs: number;
      reason?: string;
      urlPattern?: string;
    }
  | { type: 'JUMP_TO_PRODUCTIVE_TAB' }
  | { type: 'RULES_UPDATED' }
  | { type: 'SET_FOCUS_ANCHOR'; anchor: string }
  | { type: 'VOICE_STATE_UPDATE'; domain: 'discord.com'; active: boolean }
  | ({ type: 'INTERRUPTION_ACTION' } & InterruptionActionPayload);

export type BackgroundResponseMap = {
  GET_LIVE_STATE: LiveStateResponse;
  GET_TODAY_STATS: TodayStats;
  GET_OVERVIEW_STATS: OverviewSnapshot;
  SET_ACTIVE_MODE: { ok: true };
  PAUSE_MONITORING: { pauseUntil: number };
  RESUME_MONITORING: { ok: true };
  ADD_TEMP_EXCEPTION: { exception: TempException };
  JUMP_TO_PRODUCTIVE_TAB: { ok: boolean; domain?: string };
  RULES_UPDATED: { ok: true };
  SET_FOCUS_ANCHOR: { ok: true; anchor: string };
  VOICE_STATE_UPDATE: { ok: true };
  INTERRUPTION_ACTION: { ok: boolean };
};

export type ContentMessage =
  | { type: 'SHOW_INTERRUPTION'; payload: ShowInterruptionPayload }
  | { type: 'CLOSE_INTERRUPTION'; interruptionId: string };

export async function sendToBackground<K extends BackgroundRequest['type']>(
  message: Extract<BackgroundRequest, { type: K }>
): Promise<BackgroundResponseMap[K]> {
  return chrome.runtime.sendMessage(message) as Promise<
    BackgroundResponseMap[K]
  >;
}
