package com.tracking.wearos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchKalmanFilterTest {

    @Test
    fun kalman10HzInterpolationAndImuFusionProducesSmoothOutput() {
        val kf = WatchKalmanFilter(targetRateHz = 10)
        val originLat = 43.6332
        val originLon = -79.4186
        val metersPerDegLon = 111_320.0 * kotlin.math.cos(Math.toRadians(originLat))
        val baseMs = 1_764_950_400_000L

        val first = kf.processFix(
            sessionId = "s1",
            timestampMs = baseMs,
            latitude = originLat,
            longitude = originLon,
            altitudeMeters = 85.0,
            accuracyMeters = 3.0,
            speedMetersPerSec = 4.0,
            headingDegrees = 90.0,
        )
        assertEquals(1, first.size)
        assertEquals(false, first[0].kalmanInterpolated)

        // Feed 10 Hz IMU acceleration burst (1.0 m/s^2 East) during second 0 -> 1
        for (step in 1..10) {
            kf.addImuSample(
                WatchImuSample(
                    timestampMs = baseMs + step * 100L,
                    accelEastMps2 = 1.0,
                    accelNorthMps2 = 0.0,
                ),
            )
        }

        // Next 1 Hz GPS fix at t = 1s (x = v0*t + 0.5*a*t^2 = 4.5m East)
        val second = kf.processFix(
            sessionId = "s1",
            timestampMs = baseMs + 1000L,
            latitude = originLat,
            longitude = originLon + 4.5 / metersPerDegLon,
            altitudeMeters = 85.1,
            accuracyMeters = 3.0,
            speedMetersPerSec = 5.0,
            headingDegrees = 90.0,
        )
        assertEquals(10, second.size)
        assertEquals(9, second.count { it.kalmanInterpolated })
        assertEquals(1, second.count { !it.kalmanInterpolated })
        assertTrue(second.all { it.imuFused })
        for (i in 1 until second.size) {
            assertEquals(100L, second[i].recordedAtMs - second[i - 1].recordedAtMs)
            assertTrue(second[i].longitude > second[i - 1].longitude)
        }
    }

    @Test
    fun mqttWsUrlResolutionHandlesHttpsHttpAndExplicitUrl() {
        val explicit = CompanionConfig(
            backendBaseUrl = "http://192.168.1.10:8080",
            authToken = "tok",
            userId = "u1",
            userDisplayName = "Nate",
            userEmail = "nate@test.internal",
            mqttWsUrl = "wss://track.example.com/mqtt",
        )
        assertEquals("wss://track.example.com/mqtt", WatchMqttQos1Client.resolveMqttWsUrl(explicit))

        val httpsCfg = explicit.copy(backendBaseUrl = "https://192.168.1.10", mqttWsUrl = null)
        assertEquals("wss://192.168.1.10/mqtt", WatchMqttQos1Client.resolveMqttWsUrl(httpsCfg))

        val httpCfg = explicit.copy(backendBaseUrl = "http://192.168.1.10:8080", mqttWsUrl = null)
        assertEquals("ws://192.168.1.10:9003/mqtt", WatchMqttQos1Client.resolveMqttWsUrl(httpCfg))
    }
}
