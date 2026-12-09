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
import java.time.Instant
import kotlin.math.abs

class TrackingService : Service(), SensorEventListener {

    companion object {
        private const val TAG = "WearTrackingService"

        const val ACTION_START = "com.tracking.wearos.START"
        const val ACTION_PAUSE = "com.tracking.wearos.PAUSE"
        const val ACTION_RESUME = "com.tracking.wearos.RESUME"
        const val ACTION_STOP = "com.tracking.wearos.STOP"
        const val ACTION_RETRY_VERIFY = "com.tracking.wearos.RETRY_VERIFY"
        const val EXTRA_SESSION_ID = "session_id"

        private const val CHANNEL_ID = "tracking_watch_channel"
        private const val NOTIFICATION_ID = 101
        private const val GPS_INTERVAL_MS = 1000L
        private const val IMU_INTERVAL_MS = 100L

        private val _uiState = MutableStateFlow(RecordingUiState())
        val uiState: StateFlow<RecordingUiState> = _uiState

        fun startEvent(context: Context, sessionId: String) {
            val intent = Intent(context, TrackingService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_SESSION_ID, sessionId)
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

        fun stopAndFinishEvent(context: Context) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_STOP
            })
        }

        fun retryPendingVerification(context: Context) {
            context.startService(Intent(context, TrackingService::class.java).apply {
                action = ACTION_RETRY_VERIFY
            })
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var db: TrackingDatabaseHelper
    private lateinit var backendClient: BackendDirectClient
    private val kalmanFilter = WatchKalmanFilter(targetRateHz = 10)

    private val fusedClient by lazy {
        LocationServices.getFusedLocationProviderClient(this)
    }
    private val sensorManager by lazy {
        getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    }

    private var activeSessionId: String? = null
    private var accumulatedElapsedMs: Long = 0L
    private var lastResumedAtMs: Long = 0L
    private var timerJob: Job? = null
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
        PhoneCompanionBridge.initialize(applicationContext) {
            scope.launch { attemptPendingVerificationIfAny() }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val sid = intent.getStringExtra(EXTRA_SESSION_ID) ?: return START_NOT_STICKY
                handleStart(sid)
            }
            ACTION_PAUSE -> handlePause()
            ACTION_RESUME -> handleResume()
            ACTION_STOP -> handleStopAndFinish()
            ACTION_RETRY_VERIFY -> {
                scope.launch { attemptPendingVerificationIfAny() }
            }
        }
        return START_STICKY
    }

    private fun resolveTransportMode(): TransportMode {
        val hasLte = backendClient.hasLteConnectivity()
        val phoneConnected = PhoneCompanionBridge.phoneConnected.value
        return when {
            hasLte -> TransportMode.LTE_DIRECT
            phoneConnected -> TransportMode.PHONE_BT_RELAY
            backendClient.hasAnyDirectInternet() -> TransportMode.LTE_DIRECT
            else -> TransportMode.OFFLINE_LOCAL
        }
    }

    private fun handleStart(sessionId: String) {
        db.prepareForNewEventStart(sessionId)
        db.updateEventStatus(sessionId, "active")
        PhoneCompanionBridge.reloadEventsFromDb()

        activeSessionId = sessionId
        accumulatedElapsedMs = 0L
        lastResumedAtMs = System.currentTimeMillis()
        kalmanFilter.reset()

        val transport = resolveTransportMode()
        _uiState.value = RecordingUiState(
            phase = RecordingPhase.RECORDING,
            activeEventId = sessionId,
            elapsedMs = 0L,
            currentSpeedMps = 0.0,
            sampleCount = db.countTrackPoints(sessionId),
            transportMode = transport,
            phoneConnected = PhoneCompanionBridge.phoneConnected.value,
            hasLte = backendClient.hasLteConnectivity(),
            checksumStatusText = null,
        )

        startForeground(NOTIFICATION_ID, createNotification("Recording Event (1 Hz GPS + 10 Hz Kalman)"))
        startSensors()
        startTimerLoop()

        scope.launch {
            val cfg = db.loadCompanionConfig()
            val mode = resolveTransportMode()
            if (mode == TransportMode.LTE_DIRECT) {
                backendClient.startSession(cfg, sessionId)
            } else if (mode == TransportMode.PHONE_BT_RELAY) {
                PhoneCompanionBridge.relayStartSession(sessionId)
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
        startForeground(NOTIFICATION_ID, createNotification("Event Paused — Press side button to resume"))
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
        startForeground(NOTIFICATION_ID, createNotification("Recording Event (1 Hz GPS + 10 Hz Kalman)"))
        startSensors()
        startTimerLoop()
    }

    private fun handleStopAndFinish() {
        val sid = activeSessionId ?: _uiState.value.activeEventId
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

        val endedIso = Instant.now().toString()
        db.updateEventStatus(sid, "finished", endedIso)
        db.setPendingVerifySessionId(sid)
        PhoneCompanionBridge.reloadEventsFromDb()

        val allPoints = db.loadTrackPoints(sid)
        val (checksumHex, count) = WatchKalmanFilter.computeDatasetChecksum(allPoints)

        _uiState.value = _uiState.value.copy(
            phase = RecordingPhase.VERIFYING,
            activeEventId = sid,
            elapsedMs = accumulatedElapsedMs,
            currentSpeedMps = 0.0,
            sampleCount = count,
            lastChecksumHex = checksumHex,
            checksumStatusText = "Finished • Verifying SHA-256 ($count pts)...",
        )

        scope.launch {
            val cfg = db.loadCompanionConfig()
            val mode = resolveTransportMode()
            if (mode == TransportMode.LTE_DIRECT) {
                backendClient.stopSession(cfg, sid)
            } else if (mode == TransportMode.PHONE_BT_RELAY) {
                PhoneCompanionBridge.relayStopSession(sid)
            }

            verifyAndReconcileSession(sid)
            stopForeground(STOP_FOREGROUND_REMOVE)
        }
    }

    private suspend fun attemptPendingVerificationIfAny() {
        val pendingSid = db.getPendingVerifySessionId() ?: return
        if (_uiState.value.phase == RecordingPhase.RECORDING || _uiState.value.phase == RecordingPhase.PAUSED) {
            return
        }
        verifyAndReconcileSession(pendingSid)
    }

    private suspend fun verifyAndReconcileSession(sessionId: String) {
        val cfg = db.loadCompanionConfig()
        val points = db.loadTrackPoints(sessionId)
        val (localChecksum, localCount) = WatchKalmanFilter.computeDatasetChecksum(points)
        val mode = resolveTransportMode()

        if (mode == TransportMode.OFFLINE_LOCAL) {
            _uiState.value = _uiState.value.copy(
                phase = RecordingPhase.FINISHED_PENDING_SYNC,
                activeEventId = sessionId,
                sampleCount = localCount,
                lastChecksumHex = localChecksum,
                transportMode = mode,
                checksumStatusText = "Finished • Waiting for LTE/BT to verify checksum",
            )
            return
        }

        var verify = if (mode == TransportMode.LTE_DIRECT) {
            backendClient.verifyChecksum(cfg, sessionId, localChecksum, localCount)
        } else {
            PhoneCompanionBridge.relayVerifyChecksum(sessionId, localChecksum, localCount)
        }

        if (verify != null && !verify.matched) {
            _uiState.value = _uiState.value.copy(
                phase = RecordingPhase.VERIFYING,
                checksumStatusText = "Checksum mismatch (${verify.serverCount}/$localCount) • Re-uploading SQLite...",
            )
            val reconciled = if (mode == TransportMode.LTE_DIRECT) {
                backendClient.reconcileDataset(cfg, sessionId, points)
            } else {
                PhoneCompanionBridge.relayReconcileDataset(sessionId, points, backendClient, cfg)
            }
            if (reconciled) {
                verify = if (mode == TransportMode.LTE_DIRECT) {
                    backendClient.verifyChecksum(cfg, sessionId, localChecksum, localCount)
                } else {
                    PhoneCompanionBridge.relayVerifyChecksum(sessionId, localChecksum, localCount)
                }
            }
        }

        if (verify?.matched == true) {
            db.updateEventStatus(sessionId, "completed")
            db.setPendingVerifySessionId(null)
            PhoneCompanionBridge.reloadEventsFromDb()
            PhoneCompanionBridge.requestScheduleFromPhone()
            _uiState.value = _uiState.value.copy(
                phase = RecordingPhase.COMPLETED,
                activeEventId = sessionId,
                sampleCount = localCount,
                lastChecksumHex = localChecksum,
                transportMode = mode,
                checksumStatusText = "Completed ✓ Checksum verified ($localCount pts)",
            )
            Log.i(TAG, "Event $sessionId verified COMPLETED (sha256=${localChecksum.take(12)}..., count=$localCount)")
        } else {
            db.updateEventStatus(sessionId, "finished")
            db.setPendingVerifySessionId(sessionId)
            PhoneCompanionBridge.reloadEventsFromDb()
            _uiState.value = _uiState.value.copy(
                phase = RecordingPhase.FINISHED_PENDING_SYNC,
                activeEventId = sessionId,
                sampleCount = localCount,
                lastChecksumHex = localChecksum,
                transportMode = mode,
                checksumStatusText = "Finished • Re-upload pending (${verify?.error ?: "offline"})",
            )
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

        db.insertTrackPoints(points)
        val totalCount = db.countTrackPoints(sessionId)
        val latest = points.last()
        val mode = resolveTransportMode()

        _uiState.value = _uiState.value.copy(
            currentSpeedMps = latest.speedMetersPerSec,
            sampleCount = totalCount,
            transportMode = mode,
            phoneConnected = PhoneCompanionBridge.phoneConnected.value,
            hasLte = backendClient.hasLteConnectivity(),
        )

        val cfg = db.loadCompanionConfig()
        when (mode) {
            TransportMode.LTE_DIRECT -> {
                backendClient.sendLiveBatch(cfg, sessionId, points)
            }
            TransportMode.PHONE_BT_RELAY -> {
                val arr = backendClient.pointsToJsonArray(points, cfg)
                PhoneCompanionBridge.sendLiveTelemetryToPhone(sessionId, arr)
            }
            TransportMode.OFFLINE_LOCAL -> {
                // Live-only resume: drop missed frames while recording; reconcile post-event via checksum
            }
        }
    }

    private fun startTimerLoop() {
        timerJob?.cancel()
        timerJob = scope.launch {
            while (isActive && _uiState.value.phase == RecordingPhase.RECORDING) {
                val elapsed = accumulatedElapsedMs + (System.currentTimeMillis() - lastResumedAtMs).coerceAtLeast(0L)
                _uiState.value = _uiState.value.copy(
                    elapsedMs = elapsed,
                    transportMode = resolveTransportMode(),
                    phoneConnected = PhoneCompanionBridge.phoneConnected.value,
                    hasLte = backendClient.hasLteConnectivity(),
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
        scope.cancel()
        super.onDestroy()
    }
}
