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
    LTE_DIRECT("LTE Direct"),
    PHONE_BT_RELAY("BT → Phone"),
    OFFLINE_LOCAL("Offline SQLite"),
}

enum class RecordingPhase {
    IDLE,
    RECORDING,
    PAUSED,
    VERIFYING,
    COMPLETED,
    FINISHED_PENDING_SYNC,
}

data class RecordingUiState(
    val phase: RecordingPhase = RecordingPhase.IDLE,
    val activeEventId: String? = null,
    val elapsedMs: Long = 0L,
    val currentSpeedMps: Double = 0.0,
    val sampleCount: Int = 0,
    val transportMode: TransportMode = TransportMode.OFFLINE_LOCAL,
    val phoneConnected: Boolean = false,
    val hasLte: Boolean = false,
    val checksumStatusText: String? = null,
    val lastChecksumHex: String? = null,
)

data class CompanionConfig(
    val backendBaseUrl: String,
    val authToken: String?,
    val userId: String?,
    val userDisplayName: String?,
    val userEmail: String?,
)

data class ChecksumVerifyResult(
    val matched: Boolean,
    val status: String,
    val serverChecksum: String?,
    val serverCount: Int,
    val error: String? = null,
)
