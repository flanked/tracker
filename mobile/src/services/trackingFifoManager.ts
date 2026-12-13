import {
  computeRetryBackoffMs,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  SQLITE_FLUSH_BATCH_SIZE,
  SQLITE_MAX_CACHED_POINTS,
  type TelemetryIngestPayload,
} from '@tracking/shared';
import type { SqliteTrackEntry, SqliteTrackStoreAdapter } from './sqliteTrackStore';

export interface MqttQos1Transport {
  readonly isConnected: boolean;
  publishTrackPointQos1(
    userId: string,
    sample: TelemetryIngestPayload,
    ackTimeoutMs?: number,
  ): Promise<number>;
  reconnectNow(): void;
}

export interface TrackingFifoState {
  sessionId: string | null;
  ackedCursorMs: number;
  pendingFifoCount: number;
  unflushedSqliteCount: number;
  sqliteStoredCount: number;
  totalRecorded: number;
  totalAcked: number;
  retryAttempt: number;
  nextRetryDelayMs: number | null;
  resyncingAll: boolean;
  lastError: string | null;
}

export interface TrackingFifoManagerOptions {
  mqttTransport: MqttQos1Transport;
  sqliteStore: SqliteTrackStoreAdapter;
  flushBatchSize?: number;
  maxCachedPoints?: number;
  retryInitialMs?: number;
  retryMaxMs?: number;
  onStateChange?: (state: TrackingFifoState) => void;
}

interface FifoEntry {
  timestampMs: number;
  sample: TelemetryIngestPayload;
  forceResend?: boolean;
}

/**
 * Local FIFO + MQTT QoS 1 PUBACK cursor + SQLite batch flusher for the mobile app.
 *
 * Behavior:
 * 1. On `startSession`, prepares local SQLite for the active event (retaining only the
 *    most recent event cache) and initializes the in-memory FIFO + cursor (`ackedCursorMs`).
 * 2. Incoming tracking points append to the FIFO and the unflushed SQLite buffer.
 * 3. Every `flushBatchSize` (1,000) messages, flushes a batch of 1,000 points to SQLite,
 *    evicting the earliest 1,000 rows whenever the practical cache limit (`50,000`) is reached.
 * 4. Sends un-acked FIFO points sequentially/ordered over MQTT QoS 1; updates `ackedCursorMs`
 *    to the sample's timestamp ONLY upon receiving the broker's QoS 1 `PUBACK`.
 * 5. Retries failed/unacknowledged sends on an exponential backoff timer up to 10s
 *    (`1s -> 2s -> 4s -> 8s -> 10s`), either retrying on the connected socket or reconnecting.
 * 6. On `stopSession`, flushes all remaining unflushed FIFO contents to SQLite immediately.
 * 7. `resyncAllFromSqlite` loads the entire cached event from SQLite and re-sends every point
 *    over MQTT QoS 1 (server deduplicates on `(sessionId, userId, deviceId, recordedAt)`).
 */
export class TrackingFifoManager {
  private readonly mqttTransport: MqttQos1Transport;
  private readonly sqliteStore: SqliteTrackStoreAdapter;
  private readonly flushBatchSize: number;
  private readonly maxCachedPoints: number;
  private readonly retryInitialMs: number;
  private readonly retryMaxMs: number;
  private readonly onStateChange?: (state: TrackingFifoState) => void;

  private sessionId: string | null = null;
  private userId: string | null = null;
  private fifoQueue: FifoEntry[] = [];
  private unflushedSqliteBuffer: SqliteTrackEntry[] = [];

  private ackedCursorMs = 0;
  private totalRecorded = 0;
  private totalAcked = 0;
  private sqliteStoredCount = 0;
  private retryAttempt = 0;
  private nextRetryDelayMs: number | null = null;
  private resyncingAll = false;
  private lastError: string | null = null;

  private draining = false;
  private flushingSqlite = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private acksSinceCursorSave = 0;

  constructor(opts: TrackingFifoManagerOptions) {
    this.mqttTransport = opts.mqttTransport;
    this.sqliteStore = opts.sqliteStore;
    this.flushBatchSize = Math.max(1, opts.flushBatchSize ?? SQLITE_FLUSH_BATCH_SIZE);
    this.maxCachedPoints = Math.max(
      this.flushBatchSize,
      opts.maxCachedPoints ?? SQLITE_MAX_CACHED_POINTS,
    );
    this.retryInitialMs = opts.retryInitialMs ?? MQTT_RETRY_INITIAL_MS;
    this.retryMaxMs = opts.retryMaxMs ?? MQTT_RETRY_MAX_MS;
    this.onStateChange = opts.onStateChange;
  }

  getState(): TrackingFifoState {
    return {
      sessionId: this.sessionId,
      ackedCursorMs: this.ackedCursorMs,
      pendingFifoCount: this.fifoQueue.length,
      unflushedSqliteCount: this.unflushedSqliteBuffer.length,
      sqliteStoredCount: this.sqliteStoredCount,
      totalRecorded: this.totalRecorded,
      totalAcked: this.totalAcked,
      retryAttempt: this.retryAttempt,
      nextRetryDelayMs: this.nextRetryDelayMs,
      resyncingAll: this.resyncingAll,
      lastError: this.lastError,
    };
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }

  /**
   * Restores the most recent event's SQLite cursor on app boot so the user can
   * resume unsent points past the cursor or trigger a full re-sync anytime.
   */
  async restoreFromSqlite(userId: string): Promise<void> {
    this.userId = userId;
    const saved = await this.sqliteStore.loadCursor();
    if (!saved) return;
    this.sessionId = saved.sessionId;
    this.ackedCursorMs = saved.lastAckedTimestampMs;
    this.totalRecorded = saved.totalRecorded;
    this.totalAcked = saved.totalAcked;
    this.sqliteStoredCount = saved.storedCount;

    // Re-queue any stored points newer than the last QoS 1 PUBACK cursor
    const unsent = await this.sqliteStore.loadPoints(saved.sessionId, {
      afterTimestampMs: saved.lastAckedTimestampMs,
    });
    if (unsent.length > 0) {
      this.fifoQueue = unsent.map((sample) => ({
        timestampMs: this.extractTimestampMs(sample),
        sample,
      }));
      this.triggerDrain();
    }
    this.emitState();
  }

  /**
   * Called when "Start" is pressed for a tracking session.
   * Initializes the local FIFO, resets the MQTT QoS 1 cursor, and prepares SQLite.
   */
  async startSession(sessionId: string, userId: string): Promise<void> {
    this.clearRetryTimer();
    const isSameSession = this.sessionId === sessionId;
    this.sessionId = sessionId;
    this.userId = userId;
    this.retryAttempt = 0;
    this.nextRetryDelayMs = null;
    this.lastError = null;
    this.resyncingAll = false;

    await this.sqliteStore.prepareForEvent(sessionId);

    if (!isSameSession) {
      this.fifoQueue = [];
      this.unflushedSqliteBuffer = [];
      this.ackedCursorMs = 0;
      this.totalRecorded = 0;
      this.totalAcked = 0;
      this.sqliteStoredCount = 0;
      await this.sqliteStore.saveCursor({
        sessionId,
        lastAckedTimestampMs: 0,
        totalRecorded: 0,
        totalAcked: 0,
      });
    } else {
      this.sqliteStoredCount = await this.sqliteStore.countPoints(sessionId);
    }

    this.emitState();
  }

  /**
   * Records incoming tracking samples into the FIFO & unflushed SQLite buffer.
   * Automatically flushes every 1,000 messages to SQLite and triggers QoS 1 MQTT delivery.
   */
  async enqueue(samples: TelemetryIngestPayload[]): Promise<void> {
    if (!this.sessionId || samples.length === 0) return;

    for (const sample of samples) {
      const tsMs = this.extractTimestampMs(sample);
      const enriched: TelemetryIngestPayload = {
        ...sample,
        sessionId: sample.sessionId ?? this.sessionId,
        recordedAt: sample.recordedAt ?? new Date(tsMs).toISOString(),
      };
      this.fifoQueue.push({ timestampMs: tsMs, sample: enriched });
      this.unflushedSqliteBuffer.push({ recordedAtMs: tsMs, payload: enriched });
      this.totalRecorded += 1;
    }

    // Flush to SQLite every 1,000 messages
    if (this.unflushedSqliteBuffer.length >= this.flushBatchSize) {
      await this.flushSqliteBatches(false);
    }

    this.emitState();
    this.triggerDrain();
  }

  /**
   * Called when "Stop" is pressed. Flushes all remaining unflushed FIFO points to SQLite
   * immediately and persists the latest QoS 1 cursor, while keeping any un-acked entries
   * retrying until delivered.
   */
  async stopAndFlushToSqlite(): Promise<{ storedCount: number; ackedCursorMs: number }> {
    await this.flushSqliteBatches(true);
    await this.persistCursor();
    this.emitState();
    this.triggerDrain();
    return {
      storedCount: this.sqliteStoredCount,
      ackedCursorMs: this.ackedCursorMs,
    };
  }

  /**
   * Notifies the manager that the MQTT WebSocket connected/reconnected (CONNACK received),
   * canceling any backoff wait and immediately draining pending FIFO messages.
   */
  onMqttConnected(): void {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.nextRetryDelayMs = null;
    this.lastError = null;
    this.emitState();
    this.triggerDrain();
  }

  /**
   * Pushes ALL stored SQLite points for the most recent event back through the FIFO
   * over MQTT QoS 1, updating the cursor as PUBACKs arrive.
   */
  async resyncAllFromSqlite(userId?: string): Promise<number> {
    const uid = userId ?? this.userId;
    if (!uid) return 0;
    this.userId = uid;

    let sid = this.sessionId;
    if (!sid) {
      const saved = await this.sqliteStore.loadCursor();
      if (!saved) return 0;
      sid = saved.sessionId;
      this.sessionId = sid;
    }

    // Make sure any unflushed memory buffer is persisted first so nothing is missed
    await this.flushSqliteBatches(true);

    const allStored = await this.sqliteStore.loadPoints(sid, { afterTimestampMs: 0 });
    this.sqliteStoredCount = allStored.length;
    if (allStored.length === 0) {
      this.emitState();
      return 0;
    }

    this.clearRetryTimer();
    this.resyncingAll = true;
    this.retryAttempt = 0;
    this.nextRetryDelayMs = null;
    this.lastError = null;
    this.ackedCursorMs = 0;
    this.fifoQueue = allStored.map((sample) => ({
      timestampMs: this.extractTimestampMs(sample),
      sample,
      forceResend: true,
    }));
    await this.persistCursor();
    this.emitState();
    this.triggerDrain();
    return allStored.length;
  }

  /**
   * Stops background retry timers cleanly (call on logout / unmount).
   */
  dispose(): void {
    this.clearRetryTimer();
  }

  private extractTimestampMs(sample: TelemetryIngestPayload): number {
    if (sample.recordedAt) {
      const parsed = new Date(sample.recordedAt).getTime();
      if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
    }
    return Date.now();
  }

  private async flushSqliteBatches(flushRemainder: boolean): Promise<void> {
    if (!this.sessionId || this.flushingSqlite) return;
    this.flushingSqlite = true;
    try {
      while (
        this.unflushedSqliteBuffer.length >= this.flushBatchSize ||
        (flushRemainder && this.unflushedSqliteBuffer.length > 0)
      ) {
        const takeCount =
          this.unflushedSqliteBuffer.length >= this.flushBatchSize
            ? this.flushBatchSize
            : this.unflushedSqliteBuffer.length;
        const batch = this.unflushedSqliteBuffer.splice(0, takeCount);
        const res = await this.sqliteStore.flushBatch(this.sessionId, batch, {
          maxCachedPoints: this.maxCachedPoints,
          evictBatchSize: this.flushBatchSize,
        });
        this.sqliteStoredCount = res.storedCount;
      }
      await this.persistCursor();
    } finally {
      this.flushingSqlite = false;
    }
  }

  private async persistCursor(): Promise<void> {
    if (!this.sessionId) return;
    await this.sqliteStore.saveCursor({
      sessionId: this.sessionId,
      lastAckedTimestampMs: this.ackedCursorMs,
      totalRecorded: this.totalRecorded,
      totalAcked: this.totalAcked,
    });
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(errorMessage: string): void {
    this.retryAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      this.retryAttempt,
      this.retryInitialMs,
      this.retryMaxMs,
    );
    this.nextRetryDelayMs = delayMs;
    this.lastError = errorMessage;
    this.emitState();

    this.clearRetryTimer();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.nextRetryDelayMs = null;
      if (!this.mqttTransport.isConnected) {
        // Reconnect socket if disconnected, and still attempt drain
        this.mqttTransport.reconnectNow();
      }
      this.triggerDrain();
    }, delayMs);
  }

  private triggerDrain(): void {
    if (this.draining || this.fifoQueue.length === 0 || !this.userId) return;
    if (this.retryTimer) return;
    void this.drainLoop();
  }

  private async drainLoop(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.fifoQueue.length > 0 && this.userId) {
        const head = this.fifoQueue[0];

        // Skip entries already at or before the acknowledged cursor unless forced by full re-sync
        if (!head.forceResend && head.timestampMs <= this.ackedCursorMs) {
          this.fifoQueue.shift();
          continue;
        }

        // Offline local-only session IDs stay cached until promoted or synced
        if (head.sample.sessionId?.startsWith('local-')) {
          break;
        }

        if (!this.mqttTransport.isConnected) {
          this.mqttTransport.reconnectNow();
          this.scheduleRetry('MQTT disconnected — reconnecting');
          return;
        }

        try {
          const ackedMs = await this.mqttTransport.publishTrackPointQos1(
            this.userId,
            head.sample,
          );
          // Only pop and advance cursor AFTER receiving QoS 1 PUBACK!
          this.fifoQueue.shift();
          if (ackedMs > this.ackedCursorMs) {
            this.ackedCursorMs = ackedMs;
          }
          this.totalAcked += 1;
          this.retryAttempt = 0;
          this.nextRetryDelayMs = null;
          this.lastError = null;
          this.acksSinceCursorSave += 1;

          if (this.acksSinceCursorSave >= 25 || this.fifoQueue.length === 0) {
            this.acksSinceCursorSave = 0;
            await this.persistCursor();
          }
          this.emitState();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'MQTT QoS 1 publish failed';
          if (!this.mqttTransport.isConnected) {
            this.mqttTransport.reconnectNow();
          }
          this.scheduleRetry(msg);
          return;
        }
      }

      if (this.fifoQueue.length === 0 && this.resyncingAll) {
        this.resyncingAll = false;
        await this.persistCursor();
        this.emitState();
      }
    } finally {
      this.draining = false;
    }
  }
}
