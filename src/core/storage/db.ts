import Dexie, { type EntityTable } from 'dexie';
import type { DailySummary, InterruptionEvent, UsageSession } from '../types';

export class OffsetDB extends Dexie {
  usageSessions!: EntityTable<UsageSession, 'id'>;
  interruptionEvents!: EntityTable<InterruptionEvent, 'id'>;
  dailySummaries!: EntityTable<DailySummary, 'dateKey'>;

  constructor(name = 'OffsetDB') {
    super(name);
    this.version(1).stores({
      usageSessions:
        'id, dateKey, domain, categoryId, modeId, startTime, endTime',
      interruptionEvents:
        'id, dateKey, sessionId, domain, timestamp, action',
      dailySummaries: 'dateKey',
    });
  }
}

export function createOffsetDB(name = 'OffsetDB'): OffsetDB {
  return new OffsetDB(name);
}
