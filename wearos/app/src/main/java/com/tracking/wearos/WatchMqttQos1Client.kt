package com.tracking.wearos

import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.math.roundToLong

/**
 * Lightweight native MQTT 3.1.1 over WebSocket client for Wear OS (built on OkHttp).
 *
 * Used when the watch has direct internet (LTE/Wi-Fi) and no paired Bluetooth phone:
 * - Connects to `wss://<host>/mqtt` (or `ws://<host>:9003/mqtt` in local dev)
 * - Publishes compact UTF-8 JSON `track_point` payloads to `usertracking/<userId>` with QoS 1
 * - Waits for MQTT `PUBACK` (`0x40`) matching each `packetId` before advancing the MQTT cursor
 */
class WatchMqttQos1Client {

    companion object {
        private const val TAG = "WatchMqttQos1"

        fun resolveMqttWsUrl(cfg: CompanionConfig): String {
            cfg.mqttWsUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            val api = cfg.backendBaseUrl.trim().trimEnd('/')
            if (api.startsWith("https://", ignoreCase = true)) {
                return "wss://${api.removePrefix("https://")}/mqtt"
            }
            val withoutScheme = api.removePrefix("http://").removePrefix("https://")
            val host = withoutScheme.substringBefore('/').substringBefore(':').ifBlank { "10.0.2.2" }
            return "ws://$host:9003/mqtt"
        }
    }

    private val httpClient: OkHttpClient = buildHttpClient()
    private val nextPacketId = AtomicInteger(1)
    private val pendingPubAcks = ConcurrentHashMap<Int, CompletableDeferred<Boolean>>()

    @Volatile
    private var socket: WebSocket? = null
    @Volatile
    private var connected = false
    @Volatile
    private var connAckDeferred: CompletableDeferred<Boolean>? = null

    val isConnected: Boolean
        get() = connected && socket != null

    private fun buildHttpClient(): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(20, TimeUnit.SECONDS)

        // Allow self-signed local dev TLS certificates when connecting to wss://<lan-ip>/mqtt
        runCatching {
            val trustAll = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val sslCtx = SSLContext.getInstance("TLS")
            sslCtx.init(null, arrayOf<TrustManager>(trustAll), SecureRandom())
            builder.sslSocketFactory(sslCtx.socketFactory, trustAll)
            builder.hostnameVerifier { _, _ -> true }
        }
        return builder.build()
    }

    suspend fun ensureConnected(cfg: CompanionConfig): Boolean {
        if (isConnected) return true
        val userId = cfg.userId?.takeIf { it.isNotBlank() } ?: return false
        val token = cfg.authToken?.takeIf { it.isNotBlank() } ?: return false
        val url = resolveMqttWsUrl(cfg)

        disconnect()

        val deferred = CompletableDeferred<Boolean>()
        connAckDeferred = deferred

        val req = Request.Builder()
            .url(url)
            .header("Sec-WebSocket-Protocol", "mqtt")
            .build()

        val ws = httpClient.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val connectBytes = encodeConnect(
                        clientId = "wearos-$userId-${System.currentTimeMillis() % 10000}",
                        username = userId,
                        password = token,
                    )
                    webSocket.send(connectBytes.toByteString())
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    handleIncomingBytes(bytes.toByteArray())
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    Log.w(TAG, "MQTT WS failure: ${t.message}")
                    markDisconnected()
                    deferred.complete(false)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    markDisconnected()
                    deferred.complete(false)
                }
            },
        )
        socket = ws

        val ok = withTimeoutOrNull(6000L) { deferred.await() } == true
        if (!ok) {
            disconnect()
        }
        return ok
    }

    suspend fun publishPointQos1(cfg: CompanionConfig, pt: WatchTrackPoint): Boolean {
        val userId = cfg.userId?.takeIf { it.isNotBlank() } ?: return false
        if (!ensureConnected(cfg)) return false
        val ws = socket ?: return false

        val payloadJson = JSONObject().apply {
            put("tp", "track_point")
            put("ev", pt.sessionId)
            put("u", userId)
            put("t", pt.recordedAtMs)
            put("la", (pt.latitude * 1e7).roundToLong() / 1e7)
            put("lo", (pt.longitude * 1e7).roundToLong() / 1e7)
            put("al", ((pt.altitudeMeters ?: 0.0) * 100.0).roundToLong() / 100.0)
            if (pt.accuracyMeters != null) {
                put("ac", (pt.accuracyMeters * 100.0).roundToLong() / 100.0)
            }
            put("sp", (pt.speedMetersPerSec.coerceAtLeast(0.0) * 100.0).roundToLong() / 100.0)
            put("sr", if (pt.kalmanFiltered || pt.kalmanInterpolated) "kf" else "gps")
        }.toString()

        val pid = allocatePacketId()
        val ackDeferred = CompletableDeferred<Boolean>()
        pendingPubAcks[pid] = ackDeferred

        val pkt = encodePublishQos1("usertracking/$userId", pid, payloadJson.toByteArray(Charsets.UTF_8))
        val sent = runCatching { ws.send(pkt.toByteString()) }.getOrDefault(false)
        if (!sent) {
            pendingPubAcks.remove(pid)
            markDisconnected()
            return false
        }

        val acked = withTimeoutOrNull(5000L) { ackDeferred.await() } == true
        pendingPubAcks.remove(pid)
        return acked
    }

    fun disconnect() {
        val old = socket
        markDisconnected()
        runCatching {
            old?.send(byteArrayOf(0xE0.toByte(), 0x00).toByteString())
            old?.close(1000, "client disconnect")
        }
    }

    private fun markDisconnected() {
        connected = false
        socket = null
        connAckDeferred?.complete(false)
        connAckDeferred = null
        for ((pid, d) in pendingPubAcks) {
            pendingPubAcks.remove(pid)
            d.complete(false)
        }
    }

    private fun allocatePacketId(): Int {
        val next = nextPacketId.getAndUpdate { cur -> if (cur >= 65535) 1 else cur + 1 }
        return next.coerceIn(1, 65535)
    }

    private fun handleIncomingBytes(data: ByteArray) {
        var offset = 0
        while (offset + 2 <= data.size) {
            val pktType = (data[offset].toInt() ushr 4) and 0x0F
            var remLen = 0
            var mult = 1
            var idx = offset + 1
            var valid = false
            while (idx < data.size) {
                val b = data[idx].toInt() and 0xFF
                remLen += (b and 0x7F) * mult
                idx += 1
                if ((b and 0x80) == 0) {
                    valid = true
                    break
                }
                mult *= 128
                if (mult > 128 * 128 * 128) break
            }
            if (!valid || idx + remLen > data.size) break

            when (pktType) {
                2 -> { // CONNACK
                    if (remLen >= 2) {
                        val returnCode = data[idx + 1].toInt() and 0xFF
                        connected = returnCode == 0
                        connAckDeferred?.complete(connected)
                    }
                }
                4 -> { // PUBACK (QoS 1)
                    if (remLen >= 2) {
                        val pid = ((data[idx].toInt() and 0xFF) shl 8) or (data[idx + 1].toInt() and 0xFF)
                        pendingPubAcks.remove(pid)?.complete(true)
                    }
                }
            }
            offset = idx + remLen
        }
    }

    private fun writeUtf8String(out: ByteArrayOutputStream, s: String) {
        val bytes = s.toByteArray(Charsets.UTF_8)
        out.write((bytes.size ushr 8) and 0xFF)
        out.write(bytes.size and 0xFF)
        out.write(bytes)
    }

    private fun writeVarInt(out: ByteArrayOutputStream, value: Int) {
        var x = value
        do {
            var b = x % 128
            x /= 128
            if (x > 0) b = b or 0x80
            out.write(b)
        } while (x > 0)
    }

    private fun encodeConnect(clientId: String, username: String, password: String): ByteArray {
        val body = ByteArrayOutputStream()
        writeUtf8String(body, "MQTT")
        body.write(0x04) // MQTT 3.1.1
        body.write(0xC2) // CleanSession + Username + Password
        body.write(0x00)
        body.write(30)   // KeepAlive 30s
        writeUtf8String(body, clientId)
        writeUtf8String(body, username)
        writeUtf8String(body, password)

        val bodyBytes = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x10)
        writeVarInt(pkt, bodyBytes.size)
        pkt.write(bodyBytes)
        return pkt.toByteArray()
    }

    private fun encodePublishQos1(topic: String, packetId: Int, payload: ByteArray): ByteArray {
        val body = ByteArrayOutputStream()
        writeUtf8String(body, topic)
        body.write((packetId ushr 8) and 0xFF)
        body.write(packetId and 0xFF)
        body.write(payload)

        val bodyBytes = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x32) // PUBLISH QoS 1
        writeVarInt(pkt, bodyBytes.size)
        pkt.write(bodyBytes)
        return pkt.toByteArray()
    }
}
