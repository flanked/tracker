package com.tracking.wearos

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class WatchEvent(
    val id: String,
    val locationName: String,
    val activityType: String,
    val status: String, // scheduled | active | finished | completed | stopped
    val scheduledStartAt: String?,
    val scheduledEndAt: String?,
    val startedAt: String,
    val endedAt: String?,
    val ownerDisplayName: String,
    val ownerUserId: String? = null,
    val isHost: Boolean = false,
) {
    val sortTimestampMs: Long
        get() {
            val iso = scheduledStartAt ?: startedAt
            return runCatching { Instant.parse(iso).toEpochMilli() }.getOrDefault(0L)
        }

    val isUpcoming: Boolean
        get() = status == "scheduled"

    val isEnded: Boolean
        get() = status == "finished" || status == "completed" || status == "stopped"

    fun formattedDate(): String {
        val iso = scheduledStartAt ?: startedAt
        return runCatching {
            val zdt = Instant.parse(iso).atZone(ZoneId.systemDefault())
            DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US).format(zdt)
        }.getOrDefault(iso.take(10))
    }

    fun formattedStartTime(): String {
        val iso = scheduledStartAt ?: startedAt
        return runCatching {
            val zdt = Instant.parse(iso).atZone(ZoneId.systemDefault())
            DateTimeFormatter.ofPattern("h:mm a", Locale.US).format(zdt)
        }.getOrDefault("--:--")
    }

    fun statusBadgeLabel(): String = when (status) {
        "scheduled" -> "UPCOMING"
        "active" -> "LIVE"
        "finished" -> "FINISHED"
        "completed" -> "COMPLETED ✓"
        else -> status.uppercase(Locale.US)
    }
}

data class WatchImuSample(
    val timestampMs: Long,
    val accelEastMps2: Double,
    val accelNorthMps2: Double,
    val accelUpMps2: Double = 0.0,
    val headingDegrees: Double? = null,
)

data class WatchTrackPoint(
    val sessionId: String,
    val recordedAtMs: Long,
    val recordedAtIso: String,
    val latitude: Double,
    val longitude: Double,
    val altitudeMeters: Double?,
    val accuracyMeters: Double?,
    val speedMetersPerSec: Double,
    val headingDegrees: Double?,
    val kalmanFiltered: Boolean,
    val kalmanInterpolated: Boolean,
    val imuFused: Boolean,
)

enum class TransportMode(val label: String) {
    PHONE_BT_RELAY("BT → Phone"),
    MQTT_DIRECT("MQTT QoS 1"),
    OFFLINE_LOCAL("Offline SQLite"),
}

enum class RecordingPhase {
    IDLE,
    RECORDING,
    PAUSED,
    SYNCING,
    SYNCED,
    PENDING_SYNC,
}

data class WatchCursorState(
    val sessionId: String? = null,
    val btCursorMs: Long = 0L,
    val mqttCursorMs: Long = 0L,
    val totalRecorded: Int = 0,
    val sqliteCount: Int = 0,
)

data class RecordingUiState(
    val phase: RecordingPhase = RecordingPhase.IDLE,
    val activeEventId: String? = null,
    val elapsedMs: Long = 0L,
    val currentSpeedMps: Double = 0.0,
    val sampleCount: Int = 0,
    val sqliteCachedCount: Int = 0,
    val pendingFifoCount: Int = 0,
    val btAckedCursorMs: Long = 0L,
    val mqttAckedCursorMs: Long = 0L,
    val transportMode: TransportMode = TransportMode.OFFLINE_LOCAL,
    val phoneConnected: Boolean = false,
    val hasInternet: Boolean = false,
    val syncStatusText: String? = null,
    val nextRetryDelaySec: Int? = null,
)

data class CompanionConfig(
    val backendBaseUrl: String,
    val authToken: String?,
    val userId: String?,
    val userDisplayName: String?,
    val userEmail: String?,
    val mqttWsUrl: String? = null,
)
