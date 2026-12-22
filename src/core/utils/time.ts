/**
 * Returns local calendar date key formatted as YYYY-MM-DD.
 */
export function getLocalDateKey(timestampMs: number = Date.now()): string {
  const d = new Date(timestampMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats an elapsed duration in ms for compact readouts:
 * - under 1 hour: MM:SS (e.g. "04:12", "15:00")
 * - 1 hour or more: "1h 12m"
 */
export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Formats a human-friendly readable duration (e.g. "15 min", "1h 5m", "45s").
 */
export function formatHumanDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.round(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes} min`;
}

/**
 * Formats a countdown timer concisely (e.g. "2m 15s", "45s", "1h 4m").
 */
export function formatCountdown(ms: number): string {
  const safeMs = Math.max(0, Math.ceil(ms));
  const totalSeconds = Math.ceil(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/**
 * Returns local calendar YYYY-MM-DD keys for the last `days` days (oldest to newest),
 * inclusive of the date containing `nowMs`.
 */
export function getRecentDateKeys(
  days: number,
  nowMs: number = Date.now()
): string[] {
  const count = Math.max(1, Math.floor(days));
  const keys: string[] = [];
  const base = new Date(nowMs);
  base.setHours(12, 0, 0, 0); // noon avoids DST edge shifts
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(base.getTime() - i * 86_400_000);
    keys.push(getLocalDateKey(d.getTime()));
  }
  return keys;
}

/**
 * Formats a YYYY-MM-DD key into a short weekday label (e.g. "Mon", "Tue").
 */
export function formatShortWeekday(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
  return dt.toLocaleDateString(undefined, { weekday: 'short' });
}

/**
 * Formats a YYYY-MM-DD key into a short month/day label (e.g. "Dec 23").
 */
export function formatShortDateLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
