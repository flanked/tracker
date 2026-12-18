package com.tracking.wearos

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * Local SQLite database (`wear_tracking.db`) on the Wear OS watch.
 *
 * Key retention & cursor guarantees:
 * - Buffers incoming points in memory and flushes every `FLUSH_BATCH_SIZE` (1,000) points
 *   (plus any remaining points on Stop) into SQLite.
 * - Retains the local cache of the most recent recorded event up to `MAX_CACHED_POINTS`
 *   (50,000 rows), removing the earliest 1,000 entries whenever a new batch exceeds the cap.
 * - Tracks separate Bluetooth-pair cursor (`btCursorMs`) and direct MQTT QoS 1 cursor
 *   (`mqttCursorMs`) so the watch can resume cleanly or optionally re-sync all stored points.
 */
class TrackingDatabaseHelper(context: Context) :
    SQLiteOpenHelper(context, DB_NAME, null, DB_VERSION) {

    companion object {
        const val DB_NAME = "wear_tracking.db"
        const val DB_VERSION = 2

        const val FLUSH_BATCH_SIZE = 1000
        const val MAX_CACHED_POINTS = 50_000

        private const val TABLE_EVENTS = "events"
        private const val TABLE_POINTS = "track_points"
        private const val TABLE_META = "kv_meta"
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE $TABLE_EVENTS (
                id TEXT PRIMARY KEY,
                location_name TEXT NOT NULL,
                activity_type TEXT NOT NULL,
                status TEXT NOT NULL,
                scheduled_start_at TEXT,
                scheduled_end_at TEXT,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                owner_display_name TEXT NOT NULL,
                owner_user_id TEXT,
                is_host INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )

        db.execSQL(
            """
            CREATE TABLE $TABLE_POINTS (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                recorded_at_ms INTEGER NOT NULL,
                recorded_at_iso TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                altitude_meters REAL,
                accuracy_meters REAL,
                speed_mps REAL NOT NULL,
                heading_deg REAL,
                kalman_filtered INTEGER NOT NULL DEFAULT 1,
                kalman_interpolated INTEGER NOT NULL DEFAULT 0,
                imu_fused INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        db.execSQL("CREATE INDEX idx_points_session_time ON $TABLE_POINTS(session_id, recorded_at_ms)")

        db.execSQL(
            """
            CREATE TABLE $TABLE_META (
                k TEXT PRIMARY KEY,
                v TEXT
            )
            """.trimIndent(),
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            runCatching { db.execSQL("ALTER TABLE $TABLE_EVENTS ADD COLUMN owner_user_id TEXT") }
            runCatching { db.execSQL("ALTER TABLE $TABLE_EVENTS ADD COLUMN is_host INTEGER NOT NULL DEFAULT 0") }
        }
    }

    // --- Companion Config & Cursor Metadata ---

    fun saveCompanionConfig(cfg: CompanionConfig) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            putMeta(db, "backendBaseUrl", cfg.backendBaseUrl)
            putMeta(db, "mqttWsUrl", cfg.mqttWsUrl)
            putMeta(db, "authToken", cfg.authToken)
            putMeta(db, "userId", cfg.userId)
            putMeta(db, "userDisplayName", cfg.userDisplayName)
            putMeta(db, "userEmail", cfg.userEmail)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadCompanionConfig(): CompanionConfig {
        val db = readableDatabase
        return CompanionConfig(
            backendBaseUrl = getMeta(db, "backendBaseUrl") ?: BuildConfig.BACKEND_BASE_URL,
            authToken = getMeta(db, "authToken"),
            userId = getMeta(db, "userId"),
            userDisplayName = getMeta(db, "userDisplayName"),
            userEmail = getMeta(db, "userEmail"),
            mqttWsUrl = getMeta(db, "mqttWsUrl"),
        )
    }

    fun saveCursorState(
        sessionId: String,
        btCursorMs: Long,
        mqttCursorMs: Long,
        totalRecorded: Int,
    ) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            putMeta(db, "lastRecordedSessionId", sessionId)
            putMeta(db, "btCursorMs", btCursorMs.toString())
            putMeta(db, "mqttCursorMs", mqttCursorMs.toString())
            putMeta(db, "totalRecorded", totalRecorded.toString())
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadCursorState(): WatchCursorState {
        val db = readableDatabase
        val sid = getMeta(db, "lastRecordedSessionId")
        val count = if (sid != null) countTrackPoints(sid) else 0
        return WatchCursorState(
            sessionId = sid,
            btCursorMs = getMeta(db, "btCursorMs")?.toLongOrNull() ?: 0L,
            mqttCursorMs = getMeta(db, "mqttCursorMs")?.toLongOrNull() ?: 0L,
            totalRecorded = getMeta(db, "totalRecorded")?.toIntOrNull() ?: count,
            sqliteCount = count,
        )
    }

    private fun putMeta(db: SQLiteDatabase, key: String, value: String?) {
        if (value == null) {
            db.delete(TABLE_META, "k = ?", arrayOf(key))
        } else {
            val cv = ContentValues().apply {
                put("k", key)
                put("v", value)
            }
            db.insertWithOnConflict(TABLE_META, null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    private fun getMeta(db: SQLiteDatabase, key: String): String? {
        db.query(TABLE_META, arrayOf("v"), "k = ?", arrayOf(key), null, null, null).use { c ->
            return if (c.moveToFirst()) c.getString(0) else null
        }
    }

    // --- Schedule / Events ---

    fun replaceSyncedEvents(events: List<WatchEvent>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete(TABLE_EVENTS, null, null)
            for (ev in events) {
                val cv = ContentValues().apply {
                    put("id", ev.id)
                    put("location_name", ev.locationName)
                    put("activity_type", ev.activityType)
                    put("status", ev.status)
                    put("scheduled_start_at", ev.scheduledStartAt)
                    put("scheduled_end_at", ev.scheduledEndAt)
                    put("started_at", ev.startedAt)
                    put("ended_at", ev.endedAt)
                    put("owner_display_name", ev.ownerDisplayName)
                    put("owner_user_id", ev.ownerUserId)
                    put("is_host", if (ev.isHost) 1 else 0)
                }
                db.insertWithOnConflict(TABLE_EVENTS, null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun updateEventStatus(eventId: String, status: String, endedAtIso: String? = null) {
        val cv = ContentValues().apply {
            put("status", status)
            if (endedAtIso != null) put("ended_at", endedAtIso)
        }
        writableDatabase.update(TABLE_EVENTS, cv, "id = ?", arrayOf(eventId))
    }

    fun loadAllEventsChronological(): List<WatchEvent> {
        val list = mutableListOf<WatchEvent>()
        readableDatabase.query(TABLE_EVENTS, null, null, null, null, null, null).use { c ->
            while (c.moveToNext()) {
                val ownerIdIdx = c.getColumnIndex("owner_user_id")
                val isHostIdx = c.getColumnIndex("is_host")
                list.add(
                    WatchEvent(
                        id = c.getString(c.getColumnIndexOrThrow("id")),
                        locationName = c.getString(c.getColumnIndexOrThrow("location_name")),
                        activityType = c.getString(c.getColumnIndexOrThrow("activity_type")),
                        status = c.getString(c.getColumnIndexOrThrow("status")),
                        scheduledStartAt = c.getString(c.getColumnIndexOrThrow("scheduled_start_at")),
                        scheduledEndAt = c.getString(c.getColumnIndexOrThrow("scheduled_end_at")),
                        startedAt = c.getString(c.getColumnIndexOrThrow("started_at")),
                        endedAt = c.getString(c.getColumnIndexOrThrow("ended_at")),
                        ownerDisplayName = c.getString(c.getColumnIndexOrThrow("owner_display_name")),
                        ownerUserId = if (ownerIdIdx >= 0 && !c.isNull(ownerIdIdx)) c.getString(ownerIdIdx) else null,
                        isHost = isHostIdx >= 0 && c.getInt(isHostIdx) == 1,
                    ),
                )
            }
        }
        return list.sortedBy { it.sortTimestampMs }
    }

    // --- Event Track Points (retained for most recent event up to MAX_CACHED_POINTS) ---

    /**
     * Clears any previous event's points ONLY when starting a brand-new event.
     * If resuming the same event, existing SQLite points and cursors are preserved.
     */
    fun prepareForNewEventStart(newSessionId: String) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val prevSid = getMeta(db, "lastRecordedSessionId")
            db.delete(TABLE_POINTS, "session_id != ?", arrayOf(newSessionId))
            putMeta(db, "lastRecordedSessionId", newSessionId)
            if (prevSid != newSessionId) {
                putMeta(db, "btCursorMs", "0")
                putMeta(db, "mqttCursorMs", "0")
                putMeta(db, "totalRecorded", "0")
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /**
     * Flushes a batch of tracking points to SQLite inside a single transaction.
     * If inserting `points` would exceed `maxCachedPoints`, removes the earliest
     * `evictBatchSize` (1,000) entries before adding the new batch.
     * Returns `(storedCount, evictedCount)`.
     */
    fun insertTrackPointsBatchWithCap(
        sessionId: String,
        points: List<WatchTrackPoint>,
        maxCachedPoints: Int = MAX_CACHED_POINTS,
        evictBatchSize: Int = FLUSH_BATCH_SIZE,
    ): Pair<Int, Int> {
        if (points.isEmpty()) return countTrackPoints(sessionId) to 0
        val db = writableDatabase
        var evictedTotal = 0
        var finalCount = 0

        db.beginTransaction()
        try {
            var currentCount = queryCount(db, sessionId)
            while (currentCount + points.size > maxCachedPoints && currentCount > 0) {
                val deleted = db.delete(
                    TABLE_POINTS,
                    "id IN (SELECT id FROM $TABLE_POINTS WHERE session_id = ? ORDER BY recorded_at_ms ASC, id ASC LIMIT ?)",
                    arrayOf(sessionId, evictBatchSize.toString()),
                )
                if (deleted <= 0) break
                evictedTotal += deleted
                currentCount -= deleted
            }

            for (pt in points) {
                val cv = ContentValues().apply {
                    put("session_id", pt.sessionId)
                    put("recorded_at_ms", pt.recordedAtMs)
                    put("recorded_at_iso", pt.recordedAtIso)
                    put("latitude", pt.latitude)
                    put("longitude", pt.longitude)
                    if (pt.altitudeMeters != null) put("altitude_meters", pt.altitudeMeters)
                    if (pt.accuracyMeters != null) put("accuracy_meters", pt.accuracyMeters)
                    put("speed_mps", pt.speedMetersPerSec)
                    if (pt.headingDegrees != null) put("heading_deg", pt.headingDegrees)
                    put("kalman_filtered", if (pt.kalmanFiltered) 1 else 0)
                    put("kalman_interpolated", if (pt.kalmanInterpolated) 1 else 0)
                    put("imu_fused", if (pt.imuFused) 1 else 0)
                }
                db.insert(TABLE_POINTS, null, cv)
            }
            putMeta(db, "lastRecordedSessionId", sessionId)
            finalCount = queryCount(db, sessionId)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return finalCount to evictedTotal
    }

    fun loadTrackPoints(sessionId: String): List<WatchTrackPoint> =
        loadTrackPointsAfter(sessionId, 0L)

    fun loadTrackPointsAfter(sessionId: String, afterTimestampMs: Long): List<WatchTrackPoint> {
        val out = mutableListOf<WatchTrackPoint>()
        val sel = if (afterTimestampMs > 0L) {
            "session_id = ? AND recorded_at_ms > ?"
        } else {
            "session_id = ?"
        }
        val args = if (afterTimestampMs > 0L) {
            arrayOf(sessionId, afterTimestampMs.toString())
        } else {
            arrayOf(sessionId)
        }
        readableDatabase.query(
            TABLE_POINTS,
            null,
            sel,
            args,
            null,
            null,
            "recorded_at_ms ASC, id ASC",
        ).use { c ->
            while (c.moveToNext()) {
                val altIdx = c.getColumnIndexOrThrow("altitude_meters")
                val accIdx = c.getColumnIndexOrThrow("accuracy_meters")
                val hdgIdx = c.getColumnIndexOrThrow("heading_deg")
                out.add(
                    WatchTrackPoint(
                        sessionId = c.getString(c.getColumnIndexOrThrow("session_id")),
                        recordedAtMs = c.getLong(c.getColumnIndexOrThrow("recorded_at_ms")),
                        recordedAtIso = c.getString(c.getColumnIndexOrThrow("recorded_at_iso")),
                        latitude = c.getDouble(c.getColumnIndexOrThrow("latitude")),
                        longitude = c.getDouble(c.getColumnIndexOrThrow("longitude")),
                        altitudeMeters = if (c.isNull(altIdx)) null else c.getDouble(altIdx),
                        accuracyMeters = if (c.isNull(accIdx)) null else c.getDouble(accIdx),
                        speedMetersPerSec = c.getDouble(c.getColumnIndexOrThrow("speed_mps")),
                        headingDegrees = if (c.isNull(hdgIdx)) null else c.getDouble(hdgIdx),
                        kalmanFiltered = c.getInt(c.getColumnIndexOrThrow("kalman_filtered")) == 1,
                        kalmanInterpolated = c.getInt(c.getColumnIndexOrThrow("kalman_interpolated")) == 1,
                        imuFused = c.getInt(c.getColumnIndexOrThrow("imu_fused")) == 1,
                    ),
                )
            }
        }
        return out
    }

    private fun queryCount(db: SQLiteDatabase, sessionId: String): Int {
        db.rawQuery(
            "SELECT COUNT(*) FROM $TABLE_POINTS WHERE session_id = ?",
            arrayOf(sessionId),
        ).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    fun countTrackPoints(sessionId: String): Int = queryCount(readableDatabase, sessionId)
}
