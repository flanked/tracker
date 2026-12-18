package com.tracking.wearos

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.os.IBinder
import android.os.Looper
import android.util.Log
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.pow

/**
 * Wear OS foreground tracking service with:
 * - Local in-memory FIFO + unflushed SQLite buffer (flushed every 1,000 messages and on Stop).
 * - Ring-capped SQLite cache of the most recent event (`MAX_CACHED_POINTS`, dropping earliest 1,000).
 * - Dual cursor tracking (no checksum validation):
 *   1. When Bluetooth-paired with phone: tracks `btAckedCursorMs` for points confirmed delivered
 *      over Bluetooth to the paired phone.
 *   2. When directly connected over LTE/Wi-Fi (without BT): publishes over native MQTT QoS 1
 *      and tracks `mqttAckedCursorMs` for broker `PUBACK`s.
 * - Exponential retry backoff up to 10s (`1s -> 2s -> 4s -> 8s -> 10s`) on failures/disconnects.
 * - Optional full re-sync (`ACTION_RESYNC_ALL`) pushing all SQLite stored points to paired phone
 *   over Bluetooth or directly to MQTT if connected over internet.
 */
class TrackingService : Service(), SensorEventListener {

    companion object {
        private const val TAG = "WearTrackingService"

        const val ACTION_START = "com.tracking.wearos.START"
        const val ACTION_PAUSE = "com.tracking.wearos.PAUSE"
        const val ACTION_RESUME = "com.tracking.wearos.RESUME"
        const val ACTION_STOP = "com.tracking.wearos.STOP"
        const val ACTION_END_EVENT = "com.tracking.wearos.END_EVENT"
        const val ACTION_RESYNC_ALL = "com.tracking.wearos.RESYNC_ALL"
        const val EXTRA_SESSION_ID = "session_id"
        const val EXTRA_IS_HOST = "is_host"

        private const val CHANNEL_ID = "tracking_watch_channel"
        private const val NOTIFICATION_ID = 101
        private const val GPS_INTERVAL_MS = 1000L
        private const val IMU_INTERVAL_MS = 100L
        private const val BT_BATCH_SIZE = 25
        private const val RETRY_BASE_MS = 1000L
        private const val RETRY_MAX_MS = 10_000L

        private val _uiState = MutableStateFlow(RecordingUiState())
        val uiState: StateFlow<RecordingUiState> = _uiState

        fun startEvent(context: Context, sessionId: String, isHost: Boolean = false) {
            val intent = Intent(context, TrackingService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_SESSION_ID, sessionId)
                putExtra(EXTRA_IS_HOST, isHost)
            }
            context.startForegroundService(intent)
        }

        fun pauseEvent(context: Context) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_PAUSE
            })
        }

        fun resumeEvent(context: Context) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_RESUME
            })
        }

        /** Stops tracking data capture for this watch only (does NOT end the event on the server). */
        fun stopTracking(context: Context) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_STOP
            })
        }

        /** Host-only: ends the event on the backend (and stops local tracking if recording this event). */
        fun endEventAsHost(context: Context, sessionId: String) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_END_EVENT
                putExtra(EXTRA_SESSION_ID, sessionId)
            })
        }

        fun pushAllStoredData(context: Context, sessionId: String? = null) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_RESYNC_ALL
                if (sessionId != null) putExtra(EXTRA_SESSION_ID, sessionId)
            })
        }
    }

    private data class FifoEntry(
        val point: WatchTrackPoint,
        val forceResend: Boolean = false,
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var db: TrackingDatabaseHelper
    private lateinit var backendClient: BackendDirectClient
    private val mqttClient = WatchMqttQos1Client()
    private val kalmanFilter = WatchKalmanFilter(targetRateHz = 10)

    private val fusedClient by lazy {
        LocationServices.getFusedLocationProviderClient(this)
    }
    private val sensorManager by lazy {
        getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    }

    private val queueMutex = Mutex()
    private val pendingFifo = ArrayDeque<FifoEntry>()
    private val unflushedSqliteBuffer = ArrayList<WatchTrackPoint>(TrackingDatabaseHelper.FLUSH_BATCH_SIZE)

    private var activeSessionId: String? = null
    private var lastSessionId: String? = null
    private var btAckedCursorMs: Long = 0L
    private var mqttAckedCursorMs: Long = 0L
    private var totalRecordedCount: Int = 0
    private var sqliteCachedCount: Int = 0
    private var retryAttempt: Int = 0
    private var isResyncingAll: Boolean = false

    private var accumulatedElapsedMs: Long = 0L
    private var lastResumedAtMs: Long = 0L
    private var timerJob: Job? = null
    private var drainJob: Job? = null
    private var imuActive = false
    private var lastImuMs = 0L
    private var rotationMatrix = FloatArray(9) { idx -> if (idx % 4 == 0) 1f else 0f }
    private var hasRotationMatrix = false

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val sid = activeSessionId ?: return
            if (_uiState.value.phase != RecordingPhase.RECORDING) return
            for (loc in result.locations) {
                scope.launch {
                    processGpsLocation(sid, loc)
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        db = TrackingDatabaseHelper(applicationContext)
        backendClient = BackendDirectClient(applicationContext)

        // Restore most recent event cursor & any unsent SQLite entries
        val saved = db.loadCursorState()
        lastSessionId = saved.sessionId
        btAckedCursorMs = saved.btCursorMs
        mqttAckedCursorMs = saved.mqttCursorMs
        totalRecordedCount = saved.totalRecorded
        sqliteCachedCount = saved.sqliteCount

        PhoneCompanionBridge.initialize(applicationContext) {
            // Reconnected to paired phone over Bluetooth — immediately wake drain loop
            scope.launch {
                retryAttempt = 0
                requeueUnsentAfterCursorIfIdle()
                triggerDrain()
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val sid = intent.getStringExtra(EXTRA_SESSION_ID) ?: return START_NOT_STICKY
                val isHost = intent.getBooleanExtra(EXTRA_IS_HOST, false)
                handleStart(sid, isHost)
            }
            ACTION_PAUSE -> handlePause()
            ACTION_RESUME -> handleResume()
            ACTION_STOP -> handleStopLocalTracking()
            ACTION_END_EVENT -> {
                val sid = intent.getStringExtra(EXTRA_SESSION_ID) ?: return START_NOT_STICKY
                handleEndEventAsHost(sid)
            }
            ACTION_RESYNC_ALL -> {
                val sid = intent.getStringExtra(EXTRA_SESSION_ID)
                scope.launch { handleResyncAll(sid) }
            }
        }
        return START_STICKY
    }

    private fun resolveTransportMode(): TransportMode {
        val phoneConnected = PhoneCompanionBridge.phoneConnected.value
        val hasInternet = backendClient.hasLteConnectivity() || backendClient.hasAnyDirectInternet()
        return when {
            phoneConnected -> TransportMode.PHONE_BT_RELAY
            hasInternet -> TransportMode.MQTT_DIRECT
            else -> TransportMode.OFFLINE_LOCAL
        }
    }

    private fun computeBackoffMs(attempt: Int): Long {
        val exp = 2.0.pow((attempt - 1).coerceAtLeast(0)).toLong()
        return min(RETRY_MAX_MS, (RETRY_BASE_MS * exp).coerceAtLeast(RETRY_BASE_MS))
    }

    private fun handleStart(sessionId: String, isHost: Boolean) {
        val isNewSession = lastSessionId != sessionId
        db.prepareForNewEventStart(sessionId)
        if (isHost) {
            db.updateEventStatus(sessionId, "active")
            PhoneCompanionBridge.reloadEventsFromDb()
        }

        activeSessionId = sessionId
        lastSessionId = sessionId
        accumulatedElapsedMs = 0L
        lastResumedAtMs = System.currentTimeMillis()
        kalmanFilter.reset()
        retryAttempt = 0
        isResyncingAll = false

        scope.launch {
            queueMutex.withLock {
                if (isNewSession) {
                    pendingFifo.clear()
                    unflushedSqliteBuffer.clear()
                    btAckedCursorMs = 0L
                    mqttAckedCursorMs = 0L
                    totalRecordedCount = 0
                    sqliteCachedCount = 0
                    db.saveCursorState(sessionId, 0L, 0L, 0)
                } else {
                    sqliteCachedCount = db.countTrackPoints(sessionId)
                }
            }
            updateUiSnapshot(
                phase = RecordingPhase.RECORDING,
                syncText = if (isHost) "Event started • Recording" else "Tracking active • Routing to server",
            )
        }

        startForeground(NOTIFICATION_ID, createNotification("Recording (1 Hz GPS + 10 Hz Kalman)"))
        startSensors()
        startTimerLoop()

        // Only the host begins the session on the backend; non-host participants simply stream tracking data
        // and let the server route points to the matching session.
        if (isHost) {
            scope.launch {
                val cfg = db.loadCompanionConfig()
                val mode = resolveTransportMode()
                if (mode == TransportMode.PHONE_BT_RELAY) {
                    PhoneCompanionBridge.relayStartSession(sessionId)
                } else if (mode == TransportMode.MQTT_DIRECT) {
                    backendClient.startSession(cfg, sessionId)
                }
            }
        }
    }

    private fun handlePause() {
        if (_uiState.value.phase != RecordingPhase.RECORDING) return
        accumulatedElapsedMs += (System.currentTimeMillis() - lastResumedAtMs).coerceAtLeast(0L)
        stopSensors()
        timerJob?.cancel()
        _uiState.value = _uiState.value.copy(
            phase = RecordingPhase.PAUSED,
            elapsedMs = accumulatedElapsedMs,
            currentSpeedMps = 0.0,
        )
        startForeground(NOTIFICATION_ID, createNotification("Event Paused — Side button to resume"))
    }

    private fun handleResume() {
        val sid = activeSessionId ?: return
        if (_uiState.value.phase != RecordingPhase.PAUSED) return
        lastResumedAtMs = System.currentTimeMillis()
        kalmanFilter.reset()
        _uiState.value = _uiState.value.copy(
            phase = RecordingPhase.RECORDING,
            activeEventId = sid,
            transportMode = resolveTransportMode(),
        )
        startForeground(NOTIFICATION_ID, createNotification("Recording (1 Hz GPS + 10 Hz Kalman)"))
        startSensors()
        startTimerLoop()
    }

    /**
     * Stops tracking data capture for THIS watch only.
     * Does NOT end the session on the server; the user can resume tracking later or (if host) end the event separately.
     */
    private fun handleStopLocalTracking() {
        val sid = activeSessionId ?: _uiState.value.activeEventId ?: lastSessionId
        if (_uiState.value.phase == RecordingPhase.RECORDING) {
            accumulatedElapsedMs += (System.currentTimeMillis() - lastResumedAtMs).coerceAtLeast(0L)
        }
        stopSensors()
        timerJob?.cancel()
        activeSessionId = null

        if (sid == null) {
            _uiState.value = RecordingUiState(phase = RecordingPhase.IDLE)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }

        scope.launch {
            // Flush all remaining buffered FIFO points to SQLite immediately on Stop
            flushUnflushedToSqlite(sid, flushRemainder = true)
            db.saveCursorState(sid, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)

            val pendingCount = queueMutex.withLock { pendingFifo.size }
            updateUiSnapshot(
                phase = if (pendingCount > 0) RecordingPhase.SYNCING else RecordingPhase.SYNCED,
                syncText = if (pendingCount > 0) {
                    "Stopped tracking • Syncing $pendingCount pts..."
                } else {
                    "Tracking stopped • $sqliteCachedCount pts cached"
                },
            )
            triggerDrain()
            stopForeground(STOP_FOREGROUND_REMOVE)
        }
    }

    /**
     * Host-only: ends the event on the server (and stops local tracking if this watch is recording it).
     */
    private fun handleEndEventAsHost(sessionId: String) {
        val wasRecordingThis = activeSessionId == sessionId
        if (wasRecordingThis) {
            if (_uiState.value.phase == RecordingPhase.RECORDING) {
                accumulatedElapsedMs += (System.currentTimeMillis() - lastResumedAtMs).coerceAtLeast(0L)
            }
            stopSensors()
            timerJob?.cancel()
            activeSessionId = null
        }

        val endedIso = Instant.now().toString()
        db.updateEventStatus(sessionId, "finished", endedIso)
        PhoneCompanionBridge.reloadEventsFromDb()

        scope.launch {
            if (wasRecordingThis) {
                flushUnflushedToSqlite(sessionId, flushRemainder = true)
                db.saveCursorState(sessionId, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)
            }

            val cfg = db.loadCompanionConfig()
            val mode = resolveTransportMode()
            if (mode == TransportMode.PHONE_BT_RELAY) {
                PhoneCompanionBridge.relayStopSession(sessionId)
            } else if (mode == TransportMode.MQTT_DIRECT) {
                backendClient.stopSession(cfg, sessionId)
            }

            if (wasRecordingThis) {
                val pendingCount = queueMutex.withLock { pendingFifo.size }
                updateUiSnapshot(
                    phase = if (pendingCount > 0) RecordingPhase.SYNCING else RecordingPhase.SYNCED,
                    syncText = if (pendingCount > 0) {
                        "Event ended • Syncing $pendingCount pts..."
                    } else {
                        "Event ended • $sqliteCachedCount pts cached"
                    },
                )
                triggerDrain()
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                updateUiSnapshot(syncText = "Event ended by host")
            }
        }
    }

    /**
     * Optional full re-sync: pushes ALL stored SQLite tracking data for the most recent
     * event to the paired phone (over Bluetooth) or directly to MQTT QoS 1 (over internet).
     */
    private suspend fun handleResyncAll(explicitSessionId: String?) {
        val sid = explicitSessionId ?: activeSessionId ?: lastSessionId ?: db.loadCursorState().sessionId
        if (sid == null) return
        lastSessionId = sid

        flushUnflushedToSqlite(sid, flushRemainder = true)
        val allPoints = db.loadTrackPoints(sid)
        sqliteCachedCount = allPoints.size
        if (allPoints.isEmpty()) {
            updateUiSnapshot(
                phase = RecordingPhase.SYNCED,
                syncText = "No cached SQLite points to push",
            )
            return
        }

        val mode = resolveTransportMode()
        queueMutex.withLock {
            pendingFifo.clear()
            for (pt in allPoints) {
                pendingFifo.addLast(FifoEntry(pt, forceResend = true))
            }
            if (mode == TransportMode.PHONE_BT_RELAY) {
                btAckedCursorMs = 0L
            } else if (mode == TransportMode.MQTT_DIRECT) {
                mqttAckedCursorMs = 0L
            }
            isResyncingAll = true
            retryAttempt = 0
        }
        db.saveCursorState(sid, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)

        val targetLabel = when (mode) {
            TransportMode.PHONE_BT_RELAY -> "paired phone (BT)"
            TransportMode.MQTT_DIRECT -> "MQTT QoS 1"
            TransportMode.OFFLINE_LOCAL -> "queued (offline)"
        }
        updateUiSnapshot(
            phase = if (mode == TransportMode.OFFLINE_LOCAL) RecordingPhase.PENDING_SYNC else RecordingPhase.SYNCING,
            syncText = "Pushing all ${allPoints.size} SQLite pts → $targetLabel",
        )
        triggerDrain()
    }

    private suspend fun requeueUnsentAfterCursorIfIdle() {
        val sid = activeSessionId ?: lastSessionId ?: return
        val cursor = if (PhoneCompanionBridge.phoneConnected.value) btAckedCursorMs else mqttAckedCursorMs
        queueMutex.withLock {
            if (pendingFifo.isNotEmpty()) return
            val unsent = db.loadTrackPointsAfter(sid, cursor)
            for (pt in unsent) {
                pendingFifo.addLast(FifoEntry(pt, forceResend = false))
            }
        }
    }

    private suspend fun processGpsLocation(sessionId: String, location: Location) {
        val timestampMs = if (location.time > 0L) location.time else System.currentTimeMillis()
        val points = kalmanFilter.processFix(
            sessionId = sessionId,
            timestampMs = timestampMs,
            latitude = location.latitude,
            longitude = location.longitude,
            altitudeMeters = if (location.hasAltitude()) location.altitude else null,
            accuracyMeters = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
            speedMetersPerSec = if (location.hasSpeed()) location.speed.toDouble() else null,
            headingDegrees = if (location.hasBearing()) location.bearing.toDouble() else null,
        )
        if (points.isEmpty()) return

        var shouldFlushSqlite = false
        queueMutex.withLock {
            for (pt in points) {
                pendingFifo.addLast(FifoEntry(pt))
                unflushedSqliteBuffer.add(pt)
                totalRecordedCount += 1
            }
            shouldFlushSqlite = unflushedSqliteBuffer.size >= TrackingDatabaseHelper.FLUSH_BATCH_SIZE
        }

        // Flush to SQLite every 1,000 messages (evicting earliest 1,000 if over cap)
        if (shouldFlushSqlite) {
            flushUnflushedToSqlite(sessionId, flushRemainder = false)
        }

        val latest = points.last()
        updateUiSnapshot(currentSpeedMps = latest.speedMetersPerSec)
        triggerDrain()
    }

    private suspend fun flushUnflushedToSqlite(sessionId: String, flushRemainder: Boolean) {
        while (true) {
            val batch: List<WatchTrackPoint> = queueMutex.withLock {
                val size = unflushedSqliteBuffer.size
                if (size >= TrackingDatabaseHelper.FLUSH_BATCH_SIZE) {
                    val chunk = ArrayList(unflushedSqliteBuffer.subList(0, TrackingDatabaseHelper.FLUSH_BATCH_SIZE))
                    unflushedSqliteBuffer.subList(0, TrackingDatabaseHelper.FLUSH_BATCH_SIZE).clear()
                    chunk
                } else if (flushRemainder && size > 0) {
                    val chunk = ArrayList(unflushedSqliteBuffer)
                    unflushedSqliteBuffer.clear()
                    chunk
                } else {
                    emptyList()
                }
            }
            if (batch.isEmpty()) break
            val (storedCount, _) = db.insertTrackPointsBatchWithCap(sessionId, batch)
            sqliteCachedCount = storedCount
        }
    }

    private fun triggerDrain() {
        if (drainJob?.isActive == true) return
        drainJob = scope.launch {
            drainFifoLoop()
        }
    }

    private suspend fun drainFifoLoop() {
        while (scope.isActive) {
            val hasWork = queueMutex.withLock { pendingFifo.isNotEmpty() }
            if (!hasWork) {
                isResyncingAll = false
                lastSessionId?.let { sid ->
                    db.saveCursorState(sid, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)
                }
                if (activeSessionId == null && _uiState.value.phase == RecordingPhase.SYNCING) {
                    updateUiSnapshot(
                        phase = RecordingPhase.SYNCED,
                        syncText = "Synced ✓ ($sqliteCachedCount pts cached)",
                        nextRetrySec = null,
                    )
                }
                return
            }

            val mode = resolveTransportMode()
            val cfg = db.loadCompanionConfig()

            when (mode) {
                TransportMode.PHONE_BT_RELAY -> {
                    // Maintain Bluetooth pair cursor: batch up to BT_BATCH_SIZE entries > btAckedCursorMs
                    val batch = queueMutex.withLock {
                        val list = ArrayList<FifoEntry>(BT_BATCH_SIZE)
                        while (pendingFifo.isNotEmpty() && list.size < BT_BATCH_SIZE) {
                            val head = pendingFifo.first()
                            if (!head.forceResend && head.point.recordedAtMs <= btAckedCursorMs) {
                                pendingFifo.removeFirst()
                                continue
                            }
                            list.add(head)
                            if (list.size >= BT_BATCH_SIZE) break
                            // Peek ahead without removing until BT ACK arrives
                            break
                        }
                        if (list.isNotEmpty()) {
                            val peeked = ArrayList<FifoEntry>(BT_BATCH_SIZE)
                            for (entry in pendingFifo) {
                                if (!entry.forceResend && entry.point.recordedAtMs <= btAckedCursorMs) continue
                                if (peeked.isNotEmpty() && entry.point.sessionId != peeked[0].point.sessionId) break
                                peeked.add(entry)
                                if (peeked.size >= BT_BATCH_SIZE) break
                            }
                            peeked
                        } else {
                            emptyList()
                        }
                    }

                    if (batch.isEmpty()) continue

                    val sid = batch[0].point.sessionId
                    val jsonArr = backendClient.pointsToJsonArray(batch.map { it.point }, cfg)
                    val ackedMs = PhoneCompanionBridge.sendTelemetryBatchWithAck(
                        sessionId = sid,
                        samplesJson = jsonArr,
                        isResync = isResyncingAll,
                    )

                    if (ackedMs != null) {
                        val maxSentMs = batch.maxOf { it.point.recordedAtMs }
                        val nextCursor = maxOf(btAckedCursorMs, ackedMs, maxSentMs)
                        queueMutex.withLock {
                            repeat(batch.size) {
                                if (pendingFifo.isNotEmpty()) pendingFifo.removeFirst()
                            }
                            btAckedCursorMs = nextCursor
                            retryAttempt = 0
                        }
                        db.saveCursorState(sid, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)
                        updateUiSnapshot(
                            syncText = "BT cursor updated (${formatEpochShort(btAckedCursorMs)})",
                            nextRetrySec = null,
                        )
                    } else {
                        retryAttempt += 1
                        val delayMs = computeBackoffMs(retryAttempt)
                        val delaySec = (delayMs / 1000L).toInt().coerceAtLeast(1)
                        updateUiSnapshot(
                            phase = if (activeSessionId == null) RecordingPhase.PENDING_SYNC else _uiState.value.phase,
                            syncText = "BT retry in ${delaySec}s (${queueMutex.withLock { pendingFifo.size }} pending)",
                            nextRetrySec = delaySec,
                        )
                        delay(delayMs)
                    }
                }

                TransportMode.MQTT_DIRECT -> {
                    // Maintain direct MQTT QoS 1 PUBACK cursor
                    val head = queueMutex.withLock {
                        var candidate: FifoEntry? = null
                        while (pendingFifo.isNotEmpty()) {
                            val first = pendingFifo.first()
                            if (!first.forceResend && first.point.recordedAtMs <= mqttAckedCursorMs) {
                                pendingFifo.removeFirst()
                                continue
                            }
                            candidate = first
                            break
                        }
                        candidate
                    } ?: continue

                    val pubAcked = mqttClient.publishPointQos1(cfg, head.point)
                    if (pubAcked) {
                        queueMutex.withLock {
                            if (pendingFifo.isNotEmpty()) pendingFifo.removeFirst()
                            if (head.point.recordedAtMs > mqttAckedCursorMs) {
                                mqttAckedCursorMs = head.point.recordedAtMs
                            }
                            retryAttempt = 0
                        }
                        if (queueMutex.withLock { pendingFifo.isEmpty() } || totalRecordedCount % 20 == 0) {
                            db.saveCursorState(head.point.sessionId, btAckedCursorMs, mqttAckedCursorMs, totalRecordedCount)
                        }
                        updateUiSnapshot(
                            syncText = "MQTT QoS 1 cursor (${formatEpochShort(mqttAckedCursorMs)})",
                            nextRetrySec = null,
                        )
                    } else {
                        mqttClient.disconnect()
                        retryAttempt += 1
                        val delayMs = computeBackoffMs(retryAttempt)
                        val delaySec = (delayMs / 1000L).toInt().coerceAtLeast(1)
                        updateUiSnapshot(
                            phase = if (activeSessionId == null) RecordingPhase.PENDING_SYNC else _uiState.value.phase,
                            syncText = "MQTT retry in ${delaySec}s (${queueMutex.withLock { pendingFifo.size }} pending)",
                            nextRetrySec = delaySec,
                        )
                        delay(delayMs)
                    }
                }

                TransportMode.OFFLINE_LOCAL -> {
                    retryAttempt += 1
                    val delayMs = computeBackoffMs(retryAttempt)
                    val delaySec = (delayMs / 1000L).toInt().coerceAtLeast(1)
                    updateUiSnapshot(
                        phase = if (activeSessionId == null) RecordingPhase.PENDING_SYNC else _uiState.value.phase,
                        syncText = "Offline • Retry in ${delaySec}s (${queueMutex.withLock { pendingFifo.size }} in FIFO)",
                        nextRetrySec = delaySec,
                    )
                    delay(delayMs)
                }
            }
        }
    }

    private suspend fun updateUiSnapshot(
        phase: RecordingPhase? = null,
        currentSpeedMps: Double? = null,
        syncText: String? = null,
        nextRetrySec: Int? = _uiState.value.nextRetryDelaySec,
    ) {
        val pendingCount = queueMutex.withLock { pendingFifo.size }
        val mode = resolveTransportMode()
        val prev = _uiState.value
        _uiState.value = prev.copy(
            phase = phase ?: prev.phase,
            activeEventId = activeSessionId ?: lastSessionId ?: prev.activeEventId,
            currentSpeedMps = currentSpeedMps ?: prev.currentSpeedMps,
            sampleCount = totalRecordedCount,
            sqliteCachedCount = sqliteCachedCount,
            pendingFifoCount = pendingCount,
            btAckedCursorMs = btAckedCursorMs,
            mqttAckedCursorMs = mqttAckedCursorMs,
            transportMode = mode,
            phoneConnected = PhoneCompanionBridge.phoneConnected.value,
            hasInternet = backendClient.hasLteConnectivity() || backendClient.hasAnyDirectInternet(),
            syncStatusText = syncText ?: prev.syncStatusText,
            nextRetryDelaySec = nextRetrySec,
        )
    }

    private fun formatEpochShort(epochMs: Long): String {
        if (epochMs <= 0L) return "--:--:--"
        return runCatching {
            Instant.ofEpochMilli(epochMs).toString().substring(11, 19)
        }.getOrDefault("--:--:--")
    }

    private fun startTimerLoop() {
        timerJob?.cancel()
        timerJob = scope.launch {
            while (isActive && _uiState.value.phase == RecordingPhase.RECORDING) {
                val elapsed = accumulatedElapsedMs + (System.currentTimeMillis() - lastResumedAtMs).coerceAtLeast(0L)
                val pendingCount = queueMutex.withLock { pendingFifo.size }
                _uiState.value = _uiState.value.copy(
                    elapsedMs = elapsed,
                    sampleCount = totalRecordedCount,
                    sqliteCachedCount = sqliteCachedCount,
                    pendingFifoCount = pendingCount,
                    btAckedCursorMs = btAckedCursorMs,
                    mqttAckedCursorMs = mqttAckedCursorMs,
                    transportMode = resolveTransportMode(),
                    phoneConnected = PhoneCompanionBridge.phoneConnected.value,
                    hasInternet = backendClient.hasLteConnectivity() || backendClient.hasAnyDirectInternet(),
                )
                delay(250L)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startSensors() {
        stopSensors()
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, GPS_INTERVAL_MS)
            .setMinUpdateIntervalMillis(GPS_INTERVAL_MS)
            .build()
        runCatching {
            fusedClient.requestLocationUpdates(request, locationCallback, Looper.getMainLooper())
        }.onFailure {
            Log.w(TAG, "Unable to request 1 Hz GPS updates: ${it.message}")
        }

        val sm = sensorManager ?: return
        val linAccel = sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)
            ?: sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val rotVec = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        if (linAccel != null) {
            imuActive = true
            lastImuMs = 0L
            val periodUs = (IMU_INTERVAL_MS * 1000L).toInt()
            if (rotVec != null) sm.registerListener(this, rotVec, periodUs)
            sm.registerListener(this, linAccel, periodUs)
        }
    }

    private fun stopSensors() {
        runCatching { fusedClient.removeLocationUpdates(locationCallback) }
        if (imuActive) {
            sensorManager?.unregisterListener(this)
            imuActive = false
            hasRotationMatrix = false
        }
    }

    override fun onSensorChanged(event: SensorEvent) {
        if (!imuActive || _uiState.value.phase != RecordingPhase.RECORDING) return
        when (event.sensor.type) {
            Sensor.TYPE_ROTATION_VECTOR -> {
                SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values)
                hasRotationMatrix = true
            }
            Sensor.TYPE_LINEAR_ACCELERATION, Sensor.TYPE_ACCELEROMETER -> {
                val nowMs = System.currentTimeMillis()
                if (nowMs - lastImuMs < IMU_INTERVAL_MS) return
                lastImuMs = nowMs

                val ax = event.values[0]
                val ay = event.values[1]
                val az = if (event.sensor.type == Sensor.TYPE_ACCELEROMETER) {
                    event.values[2] - SensorManager.GRAVITY_EARTH
                } else {
                    event.values[2]
                }

                val east: Double
                val north: Double
                val up: Double
                var headingDeg: Double? = null
                if (hasRotationMatrix) {
                    val r = rotationMatrix
                    east = (r[0] * ax + r[1] * ay + r[2] * az).toDouble()
                    north = (r[3] * ax + r[4] * ay + r[5] * az).toDouble()
                    up = (r[6] * ax + r[7] * ay + r[8] * az).toDouble()
                    val orient = FloatArray(3)
                    SensorManager.getOrientation(r, orient)
                    headingDeg = (Math.toDegrees(orient[0].toDouble()) + 360.0) % 360.0
                } else {
                    east = ax.toDouble()
                    north = ay.toDouble()
                    up = az.toDouble()
                }

                kalmanFilter.addImuSample(
                    WatchImuSample(
                        timestampMs = nowMs,
                        accelEastMps2 = if (abs(east) < 0.08) 0.0 else east,
                        accelNorthMps2 = if (abs(north) < 0.08) 0.0 else north,
                        accelUpMps2 = if (abs(up) < 0.08) 0.0 else up,
                        headingDegrees = headingDeg,
                    ),
                )
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    private fun createNotification(subtitle: String): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Realtime GPS Tracking",
            NotificationManager.IMPORTANCE_LOW,
        )
        manager.createNotificationChannel(channel)

        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("Tracking Watch")
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        stopSensors()
        timerJob?.cancel()
        drainJob?.cancel()
        mqttClient.disconnect()
        scope.cancel()
        super.onDestroy()
    }
}
