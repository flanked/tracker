package com.tracking.wearos

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.provider.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Direct backend HTTP client used when the Wear OS watch has LTE cellular connectivity.
 * When LTE is unavailable, TrackingService streams through PhoneCompanionBridge over Bluetooth.
 */
class BackendDirectClient(private val context: Context) {

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .writeTimeout(8, TimeUnit.SECONDS)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    /**
     * Returns true when the watch has an active cellular (LTE) internet connection.
     */
    fun hasLteConnectivity(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    /**
     * Returns true when any direct IP network (LTE or Wi-Fi) is available as a last resort
     * when no Bluetooth phone companion is connected.
     */
    fun hasAnyDirectInternet(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun buildDeviceId(): String {
        val aid = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
            ?: "pixel-watch-5"
        return "wearos-$aid"
    }

    fun pointsToJsonArray(points: List<WatchTrackPoint>, cfg: CompanionConfig): JSONArray {
        val deviceId = buildDeviceId()
        val deviceName = Build.MODEL ?: "Google Pixel Watch 5"
        val arr = JSONArray()
        for (pt in points) {
            val meta = JSONObject()
                .put("kalmanFiltered", pt.kalmanFiltered)
                .put("kalmanInterpolated", pt.kalmanInterpolated)
                .put("imuFused", pt.imuFused)
                .put("sensorRateHz", 1)
                .put("kalmanTargetRateHz", 10)

            val obj = JSONObject()
                .put("deviceId", deviceId)
                .put("deviceName", deviceName)
                .put("sourceType", "wear_os")
                .put("source", if (pt.kalmanFiltered || pt.kalmanInterpolated) "kf" else "gps")
                .put("protocol", "direct_api")
                .put("sessionId", pt.sessionId)
                .put("entityId", cfg.userId ?: deviceId)
                .put("entityKind", "person")
                .put("latitude", pt.latitude)
                .put("longitude", pt.longitude)
                .put("speedMetersPerSec", pt.speedMetersPerSec)
                .put("recordedAt", pt.recordedAtIso)
                .put("metadata", meta)
            if (cfg.userId != null) obj.put("userId", cfg.userId)
            if (cfg.userDisplayName != null) obj.put("userDisplayName", cfg.userDisplayName)
            if (pt.altitudeMeters != null) obj.put("altitudeMeters", pt.altitudeMeters)
            if (pt.accuracyMeters != null) obj.put("accuracyMeters", pt.accuracyMeters)
            if (pt.headingDegrees != null) obj.put("headingDegrees", pt.headingDegrees)
            arr.put(obj)
        }
        return arr
    }

    private fun newRequestBuilder(url: String, token: String?): Request.Builder {
        val builder = Request.Builder().url(url)
        if (!token.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $token")
        }
        return builder
    }

    suspend fun startSession(cfg: CompanionConfig, sessionId: String): Boolean =
        withContext(Dispatchers.IO) {
            val token = cfg.authToken ?: return@withContext false
            runCatching {
                val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/start"
                val req = newRequestBuilder(url, token)
                    .post("{}".toRequestBody(jsonMediaType))
                    .build()
                httpClient.newCall(req).execute().use { it.isSuccessful }
            }.getOrDefault(false)
        }

    suspend fun stopSession(cfg: CompanionConfig, sessionId: String): Boolean =
        withContext(Dispatchers.IO) {
            val token = cfg.authToken ?: return@withContext false
            runCatching {
                val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/stop"
                val req = newRequestBuilder(url, token)
                    .post("{}".toRequestBody(jsonMediaType))
                    .build()
                httpClient.newCall(req).execute().use { it.isSuccessful }
            }.getOrDefault(false)
        }

    suspend fun sendLiveBatch(
        cfg: CompanionConfig,
        sessionId: String,
        points: List<WatchTrackPoint>,
    ): Boolean = withContext(Dispatchers.IO) {
        val token = cfg.authToken ?: return@withContext false
        if (points.isEmpty()) return@withContext true
        runCatching {
            val bodyJson = JSONObject().put("samples", pointsToJsonArray(points, cfg)).toString()
            val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/telemetry"
            val req = newRequestBuilder(url, token)
                .post(bodyJson.toRequestBody(jsonMediaType))
                .build()
            httpClient.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun verifyChecksum(
        cfg: CompanionConfig,
        sessionId: String,
        checksum: String,
        sampleCount: Int,
    ): ChecksumVerifyResult? = withContext(Dispatchers.IO) {
        val token = cfg.authToken ?: return@withContext null
        runCatching {
            val bodyJson = JSONObject()
                .put("clientChecksum", checksum)
                .put("sampleCount", sampleCount)
                .toString()
            val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/verify-checksum"
            val req = newRequestBuilder(url, token)
                .post(bodyJson.toRequestBody(jsonMediaType))
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                val obj = JSONObject(resp.body?.string() ?: "{}")
                ChecksumVerifyResult(
                    matched = obj.optBoolean("matched", false),
                    status = obj.optString("status", "finished"),
                    serverChecksum = obj.optString("serverChecksum", ""),
                    serverCount = obj.optInt("serverCount", 0),
                )
            }
        }.getOrNull()
    }

    suspend fun reconcileDataset(
        cfg: CompanionConfig,
        sessionId: String,
        allPoints: List<WatchTrackPoint>,
    ): Boolean = withContext(Dispatchers.IO) {
        val token = cfg.authToken ?: return@withContext false
        runCatching {
            val chunkSize = 400
            if (allPoints.isEmpty()) {
                val bodyJson = JSONObject()
                    .put("samples", JSONArray())
                    .put("replaceExisting", true)
                    .toString()
                val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/telemetry/reconcile"
                val req = newRequestBuilder(url, token)
                    .post(bodyJson.toRequestBody(jsonMediaType))
                    .build()
                return@runCatching httpClient.newCall(req).execute().use { it.isSuccessful }
            }

            var idx = 0
            while (idx < allPoints.size) {
                val end = minOf(idx + chunkSize, allPoints.size)
                val chunk = allPoints.subList(idx, end)
                val bodyJson = JSONObject()
                    .put("samples", pointsToJsonArray(chunk, cfg))
                    .put("replaceExisting", idx == 0)
                    .toString()
                val url = "${cfg.backendBaseUrl.trimEnd('/')}/api/v1/sessions/$sessionId/telemetry/reconcile"
                val req = newRequestBuilder(url, token)
                    .post(bodyJson.toRequestBody(jsonMediaType))
                    .build()
                val ok = httpClient.newCall(req).execute().use { it.isSuccessful }
                if (!ok) return@runCatching false
                idx = end
            }
            true
        }.getOrDefault(false)
    }
}
