import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import {
  SQLITE_FLUSH_BATCH_SIZE,
  SQLITE_MAX_CACHED_POINTS,
  type TelemetryIngestPayload,
} from '@tracking/shared';

interface TrackingSqliteNativeModule {
  prepareForEvent(sessionId: string): Promise<boolean>;
  flushBatch(
    sessionId: string,
    itemsJson: string,
    maxCachedPoints: number,
    evictBatchSize: number,
  ): Promise<string>;
  saveCursor(
    sessionId: string,
    lastAckedTimestampMs: number,
    totalRecorded: number,
    totalAcked: number,
  ): Promise<boolean>;
  loadCursor(): Promise<string | null>;
  loadPoints(
    sessionId: string,
    afterTimestampMs: number,
    limit: number,
    offset: number,
  ): Promise<string>;
  countPoints(sessionId: string): Promise<number>;
}

const NativeSqlite =
  Platform.OS === 'android'
    ? (NativeModules.TrackingSqlite as TrackingSqliteNativeModule | undefined)
    : undefined;

const FALLBACK_POINTS_KEY = 'tracking.sqlite_fallback.points.v1';
const FALLBACK_CURSOR_KEY = 'tracking.sqlite_fallback.cursor.v1';

export interface SqliteTrackEntry {
  recordedAtMs: number;
  payload: TelemetryIngestPayload;
}

export interface SqliteSyncCursor {
  sessionId: string;
  lastAckedTimestampMs: number;
  totalRecorded: number;
  totalAcked: number;
  storedCount: number;
}

export interface SqliteTrackStoreAdapter {
  prepareForEvent(sessionId: string): Promise<void>;
  flushBatch(
    sessionId: string,
    entries: SqliteTrackEntry[],
    opts?: { maxCachedPoints?: number; evictBatchSize?: number },
  ): Promise<{ storedCount: number; evictedCount: number }>;
  saveCursor(cursor: Omit<SqliteSyncCursor, 'storedCount'>): Promise<void>;
  loadCursor(): Promise<SqliteSyncCursor | null>;
  loadPoints(
    sessionId: string,
    opts?: { afterTimestampMs?: number; limit?: number; offset?: number },
  ): Promise<TelemetryIngestPayload[]>;
  countPoints(sessionId: string): Promise<number>;
}

interface FallbackStoredRow {
  sessionId: string;
  recordedAtMs: number;
  payload: TelemetryIngestPayload;
}

async function readFallbackRows(): Promise<FallbackStoredRow[]> {
  const raw = await AsyncStorage.getItem(FALLBACK_POINTS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as FallbackStoredRow[];
  } catch {
    return [];
  }
}

async function writeFallbackRows(rows: FallbackStoredRow[]): Promise<void> {
  await AsyncStorage.setItem(FALLBACK_POINTS_KEY, JSON.stringify(rows));
}

/**
 * Mobile local SQLite store for the most recent recorded event.
 * - Uses Android's native `TrackingSqlite` (`SQLiteOpenHelper`, `mobile_tracking.db`) on Android.
 * - Falls back to AsyncStorage with identical 1,000-entry ring eviction semantics on iOS/Web.
 */
export const mobileSqliteTrackStore: SqliteTrackStoreAdapter = {
  async prepareForEvent(sessionId: string): Promise<void> {
    if (NativeSqlite) {
      await NativeSqlite.prepareForEvent(sessionId);
      return;
    }
    const existing = await readFallbackRows();
    const kept = existing.filter((r) => r.sessionId === sessionId);
    await writeFallbackRows(kept);
    const prevCursor = await this.loadCursor();
    if (!prevCursor || prevCursor.sessionId !== sessionId) {
      await this.saveCursor({
        sessionId,
        lastAckedTimestampMs: 0,
        totalRecorded: kept.length,
        totalAcked: 0,
      });
    }
  },

  async flushBatch(
    sessionId: string,
    entries: SqliteTrackEntry[],
    opts?: { maxCachedPoints?: number; evictBatchSize?: number },
  ): Promise<{ storedCount: number; evictedCount: number }> {
    const maxCap = Math.max(1000, opts?.maxCachedPoints ?? SQLITE_MAX_CACHED_POINTS);
    const evictBatch = Math.max(1, opts?.evictBatchSize ?? SQLITE_FLUSH_BATCH_SIZE);

    if (NativeSqlite) {
      const serialized = JSON.stringify(
        entries.map((e) => ({
          recordedAtMs: Math.round(e.recordedAtMs),
          payloadJson: JSON.stringify(e.payload),
        })),
      );
      const resJson = await NativeSqlite.flushBatch(
        sessionId,
        serialized,
        maxCap,
        evictBatch,
      );
      return JSON.parse(resJson) as { storedCount: number; evictedCount: number };
    }

    const existing = (await readFallbackRows()).filter((r) => r.sessionId === sessionId);
    let evictedCount = 0;
    while (existing.length + entries.length > maxCap && existing.length > 0) {
      const removeCount = Math.min(evictBatch, existing.length);
      existing.splice(0, removeCount);
      evictedCount += removeCount;
    }
    for (const e of entries) {
      existing.push({
        sessionId,
        recordedAtMs: Math.round(e.recordedAtMs),
        payload: e.payload,
      });
    }
    await writeFallbackRows(existing);
    return { storedCount: existing.length, evictedCount };
  },

  async saveCursor(cursor: Omit<SqliteSyncCursor, 'storedCount'>): Promise<void> {
    if (NativeSqlite) {
      await NativeSqlite.saveCursor(
        cursor.sessionId,
        cursor.lastAckedTimestampMs,
        cursor.totalRecorded,
        cursor.totalAcked,
      );
      return;
    }
    await AsyncStorage.setItem(FALLBACK_CURSOR_KEY, JSON.stringify(cursor));
  },

  async loadCursor(): Promise<SqliteSyncCursor | null> {
    if (NativeSqlite) {
      const raw = await NativeSqlite.loadCursor();
      if (!raw) return null;
      return JSON.parse(raw) as SqliteSyncCursor;
    }
    const raw = await AsyncStorage.getItem(FALLBACK_CURSOR_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Omit<SqliteSyncCursor, 'storedCount'>;
      const rows = (await readFallbackRows()).filter(
        (r) => r.sessionId === parsed.sessionId,
      );
      return { ...parsed, storedCount: rows.length };
    } catch {
      return null;
    }
  },

  async loadPoints(
    sessionId: string,
    opts?: { afterTimestampMs?: number; limit?: number; offset?: number },
  ): Promise<TelemetryIngestPayload[]> {
    const afterMs = opts?.afterTimestampMs ?? 0;
    const limit = opts?.limit ?? 0;
    const offset = opts?.offset ?? 0;

    if (NativeSqlite) {
      const raw = await NativeSqlite.loadPoints(sessionId, afterMs, limit, offset);
      const arr = JSON.parse(raw) as string[];
      return arr.map((item) => JSON.parse(item) as TelemetryIngestPayload);
    }

    const rows = (await readFallbackRows())
      .filter((r) => r.sessionId === sessionId && (afterMs <= 0 || r.recordedAtMs > afterMs))
      .sort((a, b) => a.recordedAtMs - b.recordedAtMs);
    const sliced = limit > 0 ? rows.slice(offset, offset + limit) : rows.slice(offset);
    return sliced.map((r) => r.payload);
  },

  async countPoints(sessionId: string): Promise<number> {
    if (NativeSqlite) {
      return NativeSqlite.countPoints(sessionId);
    }
    const rows = await readFallbackRows();
    return rows.filter((r) => r.sessionId === sessionId).length;
  },
};
