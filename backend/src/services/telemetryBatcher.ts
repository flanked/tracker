import { ObjectId, type AnyBulkWriteOperation } from 'mongodb';
import type {
  DeviceDocument,
  GeofenceDocument,
  MongoTrackingDatabase,
  PositionDocument,
  SessionDocument,
} from '../db/mongo.js';

export interface TelemetryBatcherConfig {
  /** Flush interval in milliseconds (default: 150ms) */
  flushIntervalMs?: number;
  /** Maximum buffered positions before triggering an immediate flush (default: 500) */
  maxBatchSize?: number;
  /** TTL for in-memory session routing & geofence caches in milliseconds (default: 5000ms) */
  cacheTtlMs?: number;
}

export interface TelemetryBatcherStats {
  flushIntervalMs: number;
  maxBatchSize: number;
  cacheTtlMs: number;
  bufferedPositions: number;
  bufferedDevices: number;
  bufferedSessionTouches: number;
  totalFlushes: number;
  totalPositionsWritten: number;
  totalDeviceUpdatesEnqueued: number;
  totalDeviceWritesExecuted: number;
  totalSessionTouchesEnqueued: number;
  totalSessionWritesExecuted: number;
  routingCacheHits: number;
  routingCacheMisses: number;
  geofenceCacheHits: number;
  geofenceCacheMisses: number;
  lastFlushAt: string | null;
  lastFlushDurationMs: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export interface CachedGeofence {
  id: string;
  name: string;
  rings: number[][][];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInCachedGeofence(lon: number, lat: number, gf: CachedGeofence): boolean {
  if (lon < gf.minLon || lon > gf.maxLon || lat < gf.minLat || lat > gf.maxLat) {
    return false;
  }
  if (gf.rings.length === 0) return false;
  if (!pointInRing(lon, lat, gf.rings[0])) return false;
  // Exclude interior polygon holes if any exist
  for (let i = 1; i < gf.rings.length; i += 1) {
    if (pointInRing(lon, lat, gf.rings[i])) return false;
  }
  return true;
}

function toCachedGeofence(doc: GeofenceDocument): CachedGeofence {
  const rings = doc.geometry.coordinates ?? [];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const pt of rings[0] ?? []) {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  }
  return {
    id: doc._id?.toHexString() ?? doc.name,
    name: doc.name,
    rings,
    minLon,
    maxLon,
    minLat,
    maxLat,
  };
}

/**
 * High-throughput telemetry write batcher and in-memory routing/geofence cache.
 *
 * - Buffers incoming `positions` documents and writes them via MongoDB `insertMany(..., { ordered: false })`
 *   every `flushIntervalMs` (default 150ms) or immediately when `maxBatchSize` is reached.
 * - Coalesces `devices` latest-snapshot upserts and `sessions.updatedAt` touches per flush window
 *   via `bulkWrite(..., { ordered: false })`, eliminating redundant writes under 10 Hz streams.
 * - Caches session routing lookups and active geofence polygons in memory with immediate
 *   write-through invalidation on session/geofence mutations.
 * - Exposes `flush()` so read/checksum/claim/shutdown paths observe 100% of buffered writes.
 */
export class TelemetryWriteBatcher {
  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly cacheTtlMs: number;

  private positionQueue: PositionDocument[] = [];
  private deviceUpserts = new Map<string, DeviceDocument>();
  private sessionTouches = new Map<string, Date>();

  private routingCache = new Map<string, CacheEntry<SessionDocument[]>>();
  private activeGeofencesCache: CacheEntry<CachedGeofence[]> | null = null;

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private inFlightFlush: Promise<void> | null = null;
  private stopped = false;

  // Counters for observability
  private totalFlushes = 0;
  private totalPositionsWritten = 0;
  private totalDeviceUpdatesEnqueued = 0;
  private totalDeviceWritesExecuted = 0;
  private totalSessionTouchesEnqueued = 0;
  private totalSessionWritesExecuted = 0;
  private routingCacheHits = 0;
  private routingCacheMisses = 0;
  private geofenceCacheHits = 0;
  private geofenceCacheMisses = 0;
  private lastFlushAt: string | null = null;
  private lastFlushDurationMs = 0;

  constructor(
    private readonly mongo: MongoTrackingDatabase,
    config: TelemetryBatcherConfig = {},
  ) {
    this.flushIntervalMs = Math.max(25, config.flushIntervalMs ?? 150);
    this.maxBatchSize = Math.max(10, config.maxBatchSize ?? 500);
    this.cacheTtlMs = Math.max(500, config.cacheTtlMs ?? 5000);
    this.startTimer();
  }

  private startTimer(): void {
    if (this.flushTimer || this.stopped) return;
    this.flushTimer = setInterval(() => {
      if (this.hasPendingWrites()) {
        void this.flush().catch(() => {
          // Errors handled inside executeFlushOnce
        });
      }
    }, this.flushIntervalMs);
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }
  }

  hasPendingWrites(): boolean {
    return (
      this.positionQueue.length > 0 ||
      this.deviceUpserts.size > 0 ||
      this.sessionTouches.size > 0
    );
  }

  /**
   * Enqueues a position document (pre-assigning a Mongo ObjectId so callers can
   * immediately broadcast the canonical sample ID over WebSockets), plus optional
   * coalesced latest-device upsert and session `updatedAt` touch.
   */
  enqueue(opts: {
    positions: PositionDocument[];
    device?: DeviceDocument;
    touchSessionId?: string;
    touchAt?: Date;
  }): string[] {
    const ids: string[] = [];
    for (const pos of opts.positions) {
      if (!pos._id) {
        pos._id = new ObjectId();
      }
      ids.push(pos._id.toHexString());
      this.positionQueue.push(pos);
    }

    if (opts.device) {
      this.totalDeviceUpdatesEnqueued += 1;
      this.deviceUpserts.set(opts.device._id, opts.device);
    }

    if (opts.touchSessionId) {
      this.totalSessionTouchesEnqueued += 1;
      const existing = this.sessionTouches.get(opts.touchSessionId);
      const ts = opts.touchAt ?? new Date();
      if (!existing || ts.getTime() > existing.getTime()) {
        this.sessionTouches.set(opts.touchSessionId, ts);
      }
    }

    if (this.positionQueue.length >= this.maxBatchSize) {
      void this.flush().catch(() => {});
    }

    return ids;
  }

  /**
   * Drains all buffered positions, device upserts, and session touches to MongoDB.
   * Safe to call concurrently — callers await until all data enqueued prior to the
   * call is durably written.
   */
  async flush(): Promise<void> {
    if (this.inFlightFlush) {
      await this.inFlightFlush;
      if (!this.hasPendingWrites()) return;
    }

    const run = (async () => {
      while (this.hasPendingWrites()) {
        await this.executeFlushOnce();
      }
    })();

    this.inFlightFlush = run;
    try {
      await run;
    } finally {
      if (this.inFlightFlush === run) {
        this.inFlightFlush = null;
      }
    }
  }

  private async executeFlushOnce(): Promise<void> {
    const positions = this.positionQueue;
    const devices = Array.from(this.deviceUpserts.values());
    const touches = Array.from(this.sessionTouches.entries());

    if (positions.length === 0 && devices.length === 0 && touches.length === 0) {
      return;
    }

    this.positionQueue = [];
    this.deviceUpserts = new Map();
    this.sessionTouches = new Map();

    const startMs = Date.now();
    const tasks: Array<Promise<unknown>> = [];

    if (positions.length > 0) {
      tasks.push(
        this.mongo.collections.positions
          .insertMany(positions, { ordered: false })
          .then(() => {
            this.totalPositionsWritten += positions.length;
          }),
      );
    }

    if (devices.length > 0) {
      const deviceOps: AnyBulkWriteOperation<DeviceDocument>[] = devices.map((doc) => ({
        replaceOne: {
          filter: { _id: doc._id },
          replacement: doc,
          upsert: true,
        },
      }));
      tasks.push(
        this.mongo.collections.devices
          .bulkWrite(deviceOps, { ordered: false })
          .then(() => {
            this.totalDeviceWritesExecuted += devices.length;
          }),
      );
    }

    if (touches.length > 0) {
      const sessionOps: AnyBulkWriteOperation<SessionDocument>[] = [];
      for (const [sid, updatedAt] of touches) {
        if (!ObjectId.isValid(sid)) continue;
        sessionOps.push({
          updateOne: {
            filter: { _id: new ObjectId(sid) },
            update: { $set: { updatedAt } },
          },
        });
      }
      if (sessionOps.length > 0) {
        tasks.push(
          this.mongo.collections.sessions
            .bulkWrite(sessionOps, { ordered: false })
            .then(() => {
              this.totalSessionWritesExecuted += sessionOps.length;
            }),
        );
      }
    }

    try {
      await Promise.all(tasks);
      this.totalFlushes += 1;
      this.lastFlushAt = new Date().toISOString();
      this.lastFlushDurationMs = Date.now() - startMs;
    } catch (err) {
      // Re-queue bounded positions on transient write error so data isn't silently lost
      if (positions.length > 0 && this.positionQueue.length < this.maxBatchSize * 4) {
        this.positionQueue.unshift(...positions);
      }
      throw err;
    }
  }

  /**
   * Stops the periodic timer and performs a final blocking flush (called on graceful shutdown).
   */
  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  // --- In-Memory Session Routing Cache ---

  async getOrLoadRoutingSessions(
    cacheKey: string,
    loader: () => Promise<SessionDocument[]>,
  ): Promise<SessionDocument[]> {
    const now = Date.now();
    const cached = this.routingCache.get(cacheKey);
    if (cached && cached.expiresAtMs > now) {
      this.routingCacheHits += 1;
      return cached.value;
    }
    this.routingCacheMisses += 1;
    const fresh = await loader();
    this.routingCache.set(cacheKey, {
      value: fresh,
      expiresAtMs: now + this.cacheTtlMs,
    });
    return fresh;
  }

  invalidateRoutingCache(): void {
    this.routingCache.clear();
  }

  // --- In-Memory Active Geofences Cache ---

  async matchActiveGeofencesInMemory(
    lon: number,
    lat: number,
  ): Promise<CachedGeofence[]> {
    const now = Date.now();
    let geofences: CachedGeofence[];
    if (this.activeGeofencesCache && this.activeGeofencesCache.expiresAtMs > now) {
      this.geofenceCacheHits += 1;
      geofences = this.activeGeofencesCache.value;
    } else {
      this.geofenceCacheMisses += 1;
      const docs = await this.mongo.collections.geofences
        .find({ active: true })
        .toArray();
      geofences = docs.map(toCachedGeofence);
      this.activeGeofencesCache = {
        value: geofences,
        expiresAtMs: now + this.cacheTtlMs * 2,
      };
    }

    if (geofences.length === 0) return [];
    return geofences.filter((gf) => pointInCachedGeofence(lon, lat, gf));
  }

  invalidateGeofenceCache(): void {
    this.activeGeofencesCache = null;
  }

  getStats(): TelemetryBatcherStats {
    return {
      flushIntervalMs: this.flushIntervalMs,
      maxBatchSize: this.maxBatchSize,
      cacheTtlMs: this.cacheTtlMs,
      bufferedPositions: this.positionQueue.length,
      bufferedDevices: this.deviceUpserts.size,
      bufferedSessionTouches: this.sessionTouches.size,
      totalFlushes: this.totalFlushes,
      totalPositionsWritten: this.totalPositionsWritten,
      totalDeviceUpdatesEnqueued: this.totalDeviceUpdatesEnqueued,
      totalDeviceWritesExecuted: this.totalDeviceWritesExecuted,
      totalSessionTouchesEnqueued: this.totalSessionTouchesEnqueued,
      totalSessionWritesExecuted: this.totalSessionWritesExecuted,
      routingCacheHits: this.routingCacheHits,
      routingCacheMisses: this.routingCacheMisses,
      geofenceCacheHits: this.geofenceCacheHits,
      geofenceCacheMisses: this.geofenceCacheMisses,
      lastFlushAt: this.lastFlushAt,
      lastFlushDurationMs: this.lastFlushDurationMs,
    };
  }
}
