package com.tracking.wearos

import java.security.MessageDigest
import java.time.Instant
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * 10 Hz IMU-Fused Kalman Filter & Smoother-Interpolator for Wear OS (1 Hz GPS + 10 Hz IMU)
 * plus canonical SHA-256 dataset checksum matching `@tracking/shared` bit-for-bit.
 */
class WatchKalmanFilter(
    private val targetRateHz: Int = 10,
    processNoiseAccelMps2: Double = 2.5,
    imuAccelNoiseMps2: Double = 0.9,
    private val defaultAccuracyMeters: Double = 5.0,
    private val maxInterpolationGapMs: Long = 5000L,
) {
    companion object {
        private const val METERS_PER_DEG_LAT = 111_320.0
        private const val MAX_CLAMPED_ACCEL = 18.0

        private fun normalizeZero(value: Double, decimals: Int): String {
            val formatted = String.format(Locale.US, "%.${decimals}f", value)
            val negZero = "-0." + "0".repeat(decimals)
            return if (formatted == negZero) "0." + "0".repeat(decimals) else formatted
        }

        /**
         * Canonical SHA-256 checksum matching `computeTrackDatasetChecksum` in `@tracking/shared`:
         * Sorted by (recordedAtMs asc, lat6 asc, lon6 asc):
         *   "<epochMs>|<latFixed6>|<lonFixed6>|<speedFixed2>\n"
         */
        fun computeDatasetChecksum(points: List<WatchTrackPoint>): Pair<String, Int> {
            data class Row(val ms: Long, val lat: String, val lon: String, val speed: String)

            val sorted = points.map { pt ->
                val speed = if (pt.speedMetersPerSec.isFinite() && pt.speedMetersPerSec >= 0.0) {
                    pt.speedMetersPerSec
                } else {
                    0.0
                }
                Row(
                    ms = pt.recordedAtMs,
                    lat = normalizeZero(pt.latitude, 6),
                    lon = normalizeZero(pt.longitude, 6),
                    speed = normalizeZero(speed, 2),
                )
            }.sortedWith(compareBy<Row>({ it.ms }, { it.lat }, { it.lon }))

            val sb = StringBuilder(sorted.size * 40)
            for (r in sorted) {
                sb.append(r.ms).append('|')
                    .append(r.lat).append('|')
                    .append(r.lon).append('|')
                    .append(r.speed).append('\n')
            }

            val digest = MessageDigest.getInstance("SHA-256")
                .digest(sb.toString().toByteArray(Charsets.UTF_8))
            val hex = digest.joinToString("") { "%02x".format(it) }
            return hex to sorted.size
        }
    }

    private data class AxisState(
        val p: Double,
        val v: Double,
        val p00: Double,
        val p01: Double,
        val p11: Double,
    )

    private val sigmaA2 = processNoiseAccelMps2 * processNoiseAccelMps2
    private val imuSigmaA2 = imuAccelNoiseMps2 * imuAccelNoiseMps2
    private val altSigmaA2 = 0.25

    private var originLat: Double? = null
    private var originLon: Double? = null
    private var cosOriginLat: Double = 1.0

    private var stateX: AxisState? = null
    private var stateY: AxisState? = null
    private var stateAlt: AxisState? = null
    private var lastTimestampMs: Long? = null
    private val imuBuffer = ArrayList<WatchImuSample>()

    fun reset() {
        originLat = null
        originLon = null
        cosOriginLat = 1.0
        stateX = null
        stateY = null
        stateAlt = null
        lastTimestampMs = null
        synchronized(imuBuffer) { imuBuffer.clear() }
    }

    fun addImuSample(sample: WatchImuSample) {
        synchronized(imuBuffer) {
            imuBuffer.add(
                WatchImuSample(
                    timestampMs = sample.timestampMs,
                    accelEastMps2 = clampAccel(sample.accelEastMps2),
                    accelNorthMps2 = clampAccel(sample.accelNorthMps2),
                    accelUpMps2 = clampAccel(sample.accelUpMps2),
                    headingDegrees = sample.headingDegrees,
                ),
            )
            if (imuBuffer.size > 200) {
                imuBuffer.subList(0, imuBuffer.size - 200).clear()
            }
        }
    }

    private fun clampAccel(a: Double): Double =
        if (!a.isFinite()) 0.0 else a.coerceIn(-MAX_CLAMPED_ACCEL, MAX_CLAMPED_ACCEL)

    private fun predictAxis(s: AxisState, dt: Double, qSigmaA2: Double, controlAccel: Double = 0.0): AxisState {
        val a = clampAccel(controlAccel)
        val dt2 = dt * dt
        val dt3 = dt2 * dt
        val dt4 = dt2 * dt2
        return AxisState(
            p = s.p + s.v * dt + 0.5 * a * dt2,
            v = s.v + a * dt,
            p00 = s.p00 + 2.0 * dt * s.p01 + dt2 * s.p11 + 0.25 * dt4 * qSigmaA2,
            p01 = s.p01 + dt * s.p11 + 0.5 * dt3 * qSigmaA2,
            p11 = s.p11 + dt2 * qSigmaA2,
        )
    }

    private fun updateAxisPosition(pred: AxisState, z: Double, measVar: Double): AxisState {
        val innov = z - pred.p
        val s = max(1e-9, pred.p00 + measVar)
        val k0 = pred.p00 / s
        val k1 = pred.p01 / s
        return AxisState(
            p = pred.p + k0 * innov,
            v = pred.v + k1 * innov,
            p00 = max(1e-6, (1.0 - k0) * pred.p00),
            p01 = (1.0 - k0) * pred.p01,
            p11 = max(1e-6, pred.p11 - k1 * pred.p01),
        )
    }

    private fun evaluateBridge(
        start: AxisState,
        end: AxisState,
        totalDtSec: Double,
        u: Double,
        qSigmaA2: Double,
    ): AxisState {
        val u2 = u * u
        val u3 = u2 * u
        val h00 = 2 * u3 - 3 * u2 + 1
        val h10 = u3 - 2 * u2 + u
        val h01 = -2 * u3 + 3 * u2
        val h11 = u3 - u2

        val dh00 = 6 * u2 - 6 * u
        val dh10 = 3 * u2 - 4 * u + 1
        val dh01 = -6 * u2 + 6 * u
        val dh11 = 3 * u2 - 2 * u

        val p = h00 * start.p + h10 * totalDtSec * start.v + h01 * end.p + h11 * totalDtSec * end.v
        val v = (dh00 * start.p + dh10 * totalDtSec * start.v + dh01 * end.p + dh11 * totalDtSec * end.v) /
            max(1e-6, totalDtSec)
        val endpointVar = (1.0 - u) * start.p00 + u * end.p00
        val bridgeVar = (qSigmaA2 * totalDtSec.pow(4.0) * u2 * (1.0 - u) * (1.0 - u)) / 12.0

        return AxisState(
            p = p,
            v = v,
            p00 = max(1e-6, endpointVar + bridgeVar),
            p01 = (1.0 - u) * start.p01 + u * end.p01,
            p11 = max(1e-6, (1.0 - u) * start.p11 + u * end.p11),
        )
    }

    private fun applyResidual(
        imuPred: AxisState,
        deltaP: Double,
        deltaV: Double,
        totalDtSec: Double,
        u: Double,
        endP00: Double,
        startP00: Double,
    ): AxisState {
        val u2 = u * u
        val u3 = u2 * u
        val h01 = -2 * u3 + 3 * u2
        val h11 = u3 - u2
        val dh01 = -6 * u2 + 6 * u
        val dh11 = 3 * u2 - 2 * u

        val corrP = h01 * deltaP + h11 * totalDtSec * deltaV
        val corrV = (dh01 * deltaP + dh11 * totalDtSec * deltaV) / max(1e-6, totalDtSec)
        return AxisState(
            p = imuPred.p + corrP,
            v = imuPred.v + corrV,
            p00 = max(1e-6, min(imuPred.p00, (1.0 - u) * startP00 + u * endP00)),
            p01 = imuPred.p01,
            p11 = imuPred.p11,
        )
    }

    private fun averageImu(samples: List<WatchImuSample>, startMs: Long, endMs: Long): Triple<Double, Double, Int> {
        var sx = 0.0
        var sy = 0.0
        var count = 0
        for (s in samples) {
            if (s.timestampMs > startMs && s.timestampMs <= endMs) {
                sx += s.accelEastMps2
                sy += s.accelNorthMps2
                count += 1
            }
        }
        if (count > 0) return Triple(sx / count, sy / count, count)
        val mid = (startMs + endMs) / 2L
        var best: WatchImuSample? = null
        var bestDist = 150L
        for (s in samples) {
            val d = abs(s.timestampMs - mid)
            if (d <= bestDist) {
                bestDist = d
                best = s
            }
        }
        return if (best != null) Triple(best.accelEastMps2, best.accelNorthMps2, 1) else Triple(0.0, 0.0, 0)
    }

    private fun toLocalMeters(lat: Double, lon: Double): Pair<Double, Double> {
        val oLat = originLat ?: lat
        val oLon = originLon ?: lon
        return ((lon - oLon) * METERS_PER_DEG_LAT * cosOriginLat) to ((lat - oLat) * METERS_PER_DEG_LAT)
    }

    private fun buildPoint(
        sessionId: String,
        timestampMs: Long,
        x: AxisState,
        y: AxisState,
        alt: AxisState?,
        fallbackHeading: Double?,
        interpolated: Boolean,
        imuFused: Boolean,
    ): WatchTrackPoint {
        val oLat = originLat ?: 0.0
        val oLon = originLon ?: 0.0
        val lat = oLat + y.p / METERS_PER_DEG_LAT
        val lon = oLon + x.p / (METERS_PER_DEG_LAT * cosOriginLat)
        val speed = round(hypot(x.v, y.v) * 100.0) / 100.0
        val heading = if (speed >= 0.15) {
            round(((atan2(x.v, y.v) * 180.0 / PI + 360.0) % 360.0) * 10.0) / 10.0
        } else {
            fallbackHeading
        }
        val estAcc = round(sqrt(max(0.25, (x.p00 + y.p00) / 2.0)) * 100.0) / 100.0
        val roundedAlt = alt?.let { round(it.p * 100.0) / 100.0 }

        return WatchTrackPoint(
            sessionId = sessionId,
            recordedAtMs = timestampMs,
            recordedAtIso = Instant.ofEpochMilli(timestampMs).toString(),
            latitude = lat,
            longitude = lon,
            altitudeMeters = roundedAlt,
            accuracyMeters = estAcc,
            speedMetersPerSec = speed,
            headingDegrees = heading,
            kalmanFiltered = true,
            kalmanInterpolated = interpolated,
            imuFused = imuFused,
        )
    }

    fun processFix(
        sessionId: String,
        timestampMs: Long,
        latitude: Double,
        longitude: Double,
        altitudeMeters: Double?,
        accuracyMeters: Double?,
        speedMetersPerSec: Double?,
        headingDegrees: Double?,
    ): List<WatchTrackPoint> {
        val acc = if (accuracyMeters != null && accuracyMeters.isFinite() && accuracyMeters > 0.0) {
            max(1.5, accuracyMeters)
        } else {
            defaultAccuracyMeters
        }
        val measVar = acc * acc

        val prevX = stateX
        val prevY = stateY
        val prevMs = lastTimestampMs

        if (prevX == null || prevY == null || prevMs == null || timestampMs - prevMs > maxInterpolationGapMs) {
            originLat = latitude
            originLon = longitude
            cosOriginLat = max(0.15, cos(latitude * PI / 180.0))

            var initVx = 0.0
            var initVy = 0.0
            if (speedMetersPerSec != null && speedMetersPerSec >= 0.0 && headingDegrees != null) {
                val rad = headingDegrees * PI / 180.0
                initVx = speedMetersPerSec * sin(rad)
                initVy = speedMetersPerSec * cos(rad)
            }

            stateX = AxisState(0.0, initVx, measVar, 0.0, 4.0)
            stateY = AxisState(0.0, initVy, measVar, 0.0, 4.0)
            stateAlt = altitudeMeters?.let { AxisState(it, 0.0, measVar * 2.0, 0.0, 1.0) }
            lastTimestampMs = timestampMs
            synchronized(imuBuffer) { imuBuffer.removeAll { it.timestampMs <= timestampMs } }

            return listOf(
                buildPoint(
                    sessionId = sessionId,
                    timestampMs = timestampMs,
                    x = stateX!!,
                    y = stateY!!,
                    alt = stateAlt,
                    fallbackHeading = headingDegrees,
                    interpolated = false,
                    imuFused = false,
                ),
            )
        }

        if (timestampMs <= prevMs) return emptyList()

        val totalGapMs = timestampMs - prevMs
        val totalDtSec = totalGapMs / 1000.0
        val prevAlt = stateAlt

        val intervalImu: List<WatchImuSample>
        synchronized(imuBuffer) {
            intervalImu = imuBuffer.filter { it.timestampMs > prevMs - 100L && it.timestampMs <= timestampMs + 50L }
            imuBuffer.removeAll { it.timestampMs <= timestampMs }
        }
        val hasImu = intervalImu.any { it.timestampMs > prevMs && it.timestampMs <= timestampMs }

        val stepMs = 1000L / max(1, targetRateHz)
        val stepTimestamps = ArrayList<Long>()
        if (targetRateHz > 1 && totalGapMs > stepMs) {
            var t = prevMs + stepMs
            while (t < timestampMs - 1L) {
                stepTimestamps.add(t)
                t += stepMs
            }
        }
        stepTimestamps.add(timestampMs)

        val (zx, zy) = toLocalMeters(latitude, longitude)

        if (hasImu) {
            val predStepsX = ArrayList<AxisState>(stepTimestamps.size)
            val predStepsY = ArrayList<AxisState>(stepTimestamps.size)
            var curT: Long = prevMs
            var curX: AxisState = prevX
            var curY: AxisState = prevY
            for (t in stepTimestamps) {
                val dt = max(0.001, (t - curT) / 1000.0)
                val (ax, ay, cnt) = averageImu(intervalImu, curT, t)
                val qVar = if (cnt > 0) imuSigmaA2 else sigmaA2
                curX = predictAxis(curX, dt, qVar, ax)
                curY = predictAxis(curY, dt, qVar, ay)
                predStepsX.add(curX)
                predStepsY.add(curY)
                curT = t
            }

            val endPredX = predStepsX.last()
            val endPredY = predStepsY.last()
            val nextX = updateAxisPosition(endPredX, zx, measVar)
            val nextY = updateAxisPosition(endPredY, zy, measVar)
            val nextAlt = updateAlt(prevAlt, totalDtSec, altitudeMeters, measVar)

            val dPx = nextX.p - endPredX.p
            val dVx = nextX.v - endPredX.v
            val dPy = nextY.p - endPredY.p
            val dVy = nextY.v - endPredY.v

            val out = ArrayList<WatchTrackPoint>(stepTimestamps.size)
            for (i in 0 until stepTimestamps.size - 1) {
                val t = stepTimestamps[i]
                val u = (t - prevMs).toDouble() / totalGapMs.toDouble()
                val corrX = applyResidual(predStepsX[i], dPx, dVx, totalDtSec, u, nextX.p00, prevX.p00)
                val corrY = applyResidual(predStepsY[i], dPy, dVy, totalDtSec, u, nextY.p00, prevY.p00)
                val midAlt = if (prevAlt != null && nextAlt != null) {
                    evaluateBridge(prevAlt, nextAlt, totalDtSec, u, altSigmaA2)
                } else {
                    nextAlt
                }
                out.add(buildPoint(sessionId, t, corrX, corrY, midAlt, headingDegrees, true, true))
            }
            out.add(buildPoint(sessionId, timestampMs, nextX, nextY, nextAlt, headingDegrees, false, true))

            stateX = nextX
            stateY = nextY
            stateAlt = nextAlt
            lastTimestampMs = timestampMs
            return out
        }

        val nextX = updateAxisPosition(predictAxis(prevX, totalDtSec, sigmaA2), zx, measVar)
        val nextY = updateAxisPosition(predictAxis(prevY, totalDtSec, sigmaA2), zy, measVar)
        val nextAlt = updateAlt(prevAlt, totalDtSec, altitudeMeters, measVar)

        val out = ArrayList<WatchTrackPoint>(stepTimestamps.size)
        for (i in 0 until stepTimestamps.size - 1) {
            val t = stepTimestamps[i]
            val u = (t - prevMs).toDouble() / totalGapMs.toDouble()
            val midX = evaluateBridge(prevX, nextX, totalDtSec, u, sigmaA2)
            val midY = evaluateBridge(prevY, nextY, totalDtSec, u, sigmaA2)
            val midAlt = if (prevAlt != null && nextAlt != null) {
                evaluateBridge(prevAlt, nextAlt, totalDtSec, u, altSigmaA2)
            } else {
                nextAlt
            }
            out.add(buildPoint(sessionId, t, midX, midY, midAlt, headingDegrees, true, false))
        }
        out.add(buildPoint(sessionId, timestampMs, nextX, nextY, nextAlt, headingDegrees, false, false))

        stateX = nextX
        stateY = nextY
        stateAlt = nextAlt
        lastTimestampMs = timestampMs
        return out
    }

    private fun updateAlt(
        prevAlt: AxisState?,
        totalDtSec: Double,
        altitudeMeters: Double?,
        measVar: Double,
    ): AxisState? {
        val pred = prevAlt?.let { predictAxis(it, totalDtSec, altSigmaA2) }
        return if (altitudeMeters != null && altitudeMeters.isFinite()) {
            if (pred != null) updateAxisPosition(pred, altitudeMeters, measVar * 2.0)
            else AxisState(altitudeMeters, 0.0, measVar * 2.0, 0.0, 1.0)
        } else {
            pred
        }
    }
}
