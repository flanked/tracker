package com.tracking.wearos

import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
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
import java.net.InetSocketAddress
import java.net.Socket
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.concurrent.thread
import kotlin.math.roundToLong

/**
 * Native MQTT 3.1.1 client for Wear OS supporting direct TCP (TLS first) with
 * automatic fallback to WebSocket (TLS first):
 *
 * Connection order (non-production / testing — allows self-signed TLS certificates):
 *  1. Direct TCP TLS (`mqtts://<host>:8883`, `allowUntrustedCert = true`)
 *  2. Direct TCP plain (`mqtt://<host>:1883`)
 *  3. WebSocket TLS (`wss://<host>/mqtt`, port 443, `allowUntrustedCert = true`)
 *  4. WebSocket plain (`ws://<host>/mqtt`, port 80)
 *
 * Connection order (production mode — strict CA certificate verification):
 *  1. Direct TCP TLS (`mqtts://<host>:8883`, `allowUntrustedCert = false`)
 *  2. WebSocket TLS (`wss://<host>/mqtt`, port 443, `allowUntrustedCert = false`)
 */
class WatchMqttQos1Client(
    private val productionMode: Boolean = BuildConfig.PRODUCTION_MODE,
) {

    enum class TransportKind {
        TCP_TLS,
        TCP,
        WS_TLS,
        WS,
    }

    data class MqttEndpointCandidate(
        val kind: TransportKind,
        val url: String,
        val host: String,
        val port: Int,
        val tls: Boolean,
        val allowUntrustedCert: Boolean,
    )

    companion object {
        private const val TAG = "WatchMqttQos1"

        private fun extractHost(rawUrl: String?): String? {
            val trimmed = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val withoutScheme = trimmed
                .removePrefix("https://")
                .removePrefix("http://")
                .removePrefix("wss://")
                .removePrefix("ws://")
                .removePrefix("mqtts://")
                .removePrefix("mqtt://")
            val host = withoutScheme.substringBefore('/').substringBefore(':').trim()
            return host.ifBlank { null }
        }

        fun resolveMqttWsUrl(cfg: CompanionConfig): String {
            cfg.mqttWsUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            val api = cfg.backendBaseUrl.trim().trimEnd('/')
            if (api.startsWith("https://", ignoreCase = true)) {
                return "wss://${api.removePrefix("https://")}/mqtt"
            }
            val host = extractHost(api) ?: "10.0.2.2"
            return "ws://$host/mqtt"
        }

        fun resolveMqttCandidates(
            cfg: CompanionConfig,
            productionMode: Boolean = BuildConfig.PRODUCTION_MODE,
        ): List<MqttEndpointCandidate> {
            val host = extractHost(cfg.mqttWsUrl) ?: extractHost(cfg.backendBaseUrl) ?: "10.0.2.2"
            val allowUntrusted = !productionMode
            val list = mutableListOf<MqttEndpointCandidate>()

            // 1. Direct TCP TLS (:8883)
            list.add(
                MqttEndpointCandidate(
                    kind = TransportKind.TCP_TLS,
                    url = "mqtts://$host:8883",
                    host = host,
                    port = 8883,
                    tls = true,
                    allowUntrustedCert = allowUntrusted,
                ),
            )
            // 2. Direct TCP plain (:1883) — non-production fallback
            if (!productionMode) {
                list.add(
                    MqttEndpointCandidate(
                        kind = TransportKind.TCP,
                        url = "mqtt://$host:1883",
                        host = host,
                        port = 1883,
                        tls = false,
                        allowUntrustedCert = false,
                    ),
                )
            }
            // 3. WebSocket TLS (:443)
            val explicitWs = cfg.mqttWsUrl?.trim()?.takeIf { it.startsWith("wss://", ignoreCase = true) }
            list.add(
                MqttEndpointCandidate(
                    kind = TransportKind.WS_TLS,
                    url = explicitWs ?: "wss://$host/mqtt",
                    host = host,
                    port = 443,
                    tls = true,
                    allowUntrustedCert = allowUntrusted,
                ),
            )
            // 4. WebSocket plain (:80) — non-production fallback
            if (!productionMode) {
                val explicitPlainWs = cfg.mqttWsUrl?.trim()?.takeIf { it.startsWith("ws://", ignoreCase = true) }
                list.add(
                    MqttEndpointCandidate(
                        kind = TransportKind.WS,
                        url = explicitPlainWs ?: "ws://$host/mqtt",
                        host = host,
                        port = 80,
                        tls = false,
                        allowUntrustedCert = false,
                    ),
                )
            }
            return list
        }
    }

    private interface ActiveTransport {
        fun send(bytes: ByteArray): Boolean
        fun close()
    }

    private val nextPacketId = AtomicInteger(1)
    private val pendingPubAcks = ConcurrentHashMap<Int, CompletableDeferred<Boolean>>()
    private val rxLock = Any()
    private var rxBuffer = ByteArray(0)

    @Volatile
    private var activeTransport: ActiveTransport? = null
    @Volatile
    private var activeCandidate: MqttEndpointCandidate? = null
    @Volatile
    private var connected = false
    @Volatile
    private var connAckDeferred: CompletableDeferred<Boolean>? = null

    val isConnected: Boolean
        get() = connected && activeTransport != null

    val activeTransportUrl: String?
        get() = if (connected) activeCandidate?.url else null

    private fun createTrustAllManager(): X509TrustManager = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private fun buildSslSocketFactory(allowUntrustedCert: Boolean): SSLSocketFactory {
        if (!allowUntrustedCert) {
            return SSLSocketFactory.getDefault() as SSLSocketFactory
        }
        val trustAll = createTrustAllManager()
        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, arrayOf<TrustManager>(trustAll), SecureRandom())
        return ctx.socketFactory
    }

    private fun buildHttpClient(allowUntrustedCert: Boolean): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(20, TimeUnit.SECONDS)

        if (allowUntrustedCert) {
            runCatching {
                val trustAll = createTrustAllManager()
                val sslCtx = SSLContext.getInstance("TLS")
                sslCtx.init(null, arrayOf<TrustManager>(trustAll), SecureRandom())
                builder.sslSocketFactory(sslCtx.socketFactory, trustAll)
                builder.hostnameVerifier { _, _ -> true }
            }
        }
        return builder.build()
    }

    suspend fun ensureConnected(cfg: CompanionConfig): Boolean {
        if (isConnected) return true
        val userId = cfg.userId?.takeIf { it.isNotBlank() } ?: return false
        val token = cfg.authToken?.takeIf { it.isNotBlank() } ?: return false

        val candidates = resolveMqttCandidates(cfg, productionMode)
        for (candidate in candidates) {
            disconnect()
            val ok = when (candidate.kind) {
                TransportKind.TCP_TLS, TransportKind.TCP ->
                    tryConnectTcp(candidate, userId, token)
                TransportKind.WS_TLS, TransportKind.WS ->
                    tryConnectWebSocket(candidate, userId, token)
            }
            if (ok) {
                activeCandidate = candidate
                Log.i(TAG, "Connected to MQTT broker via ${candidate.kind} (${candidate.url})")
                return true
            }
            Log.d(TAG, "MQTT candidate ${candidate.kind} (${candidate.url}) unavailable; trying next fallback")
            disconnect()
        }
        return false
    }

    private suspend fun tryConnectTcp(
        candidate: MqttEndpointCandidate,
        userId: String,
        token: String,
    ): Boolean = withContext(Dispatchers.IO) {
        val deferred = CompletableDeferred<Boolean>()
        connAckDeferred = deferred
        synchronized(rxLock) { rxBuffer = ByteArray(0) }

        var sock: Socket? = null
        try {
            val raw = Socket()
            raw.tcpNoDelay = true
            raw.connect(InetSocketAddress(candidate.host, candidate.port), 4000)

            sock = if (candidate.tls) {
                val factory = buildSslSocketFactory(candidate.allowUntrustedCert)
                val ssl = factory.createSocket(raw, candidate.host, candidate.port, true) as SSLSocket
                if (!candidate.allowUntrustedCert) {
                    val params = ssl.sslParameters
                    params.endpointIdentificationAlgorithm = "HTTPS"
                    ssl.sslParameters = params
                }
                ssl.soTimeout = 4000
                ssl.startHandshake()
                ssl.soTimeout = 0
                ssl
            } else {
                raw.soTimeout = 0
                raw
            }

            val liveSocket = sock
            val out = liveSocket.getOutputStream()
            val closed = AtomicBoolean(false)
            val writeLock = Any()

            val transport = object : ActiveTransport {
                override fun send(bytes: ByteArray): Boolean {
                    if (closed.get() || liveSocket.isClosed) return false
                    return runCatching {
                        synchronized(writeLock) {
                            out.write(bytes)
                            out.flush()
                        }
                        true
                    }.getOrDefault(false)
                }

                override fun close() {
                    if (closed.compareAndSet(false, true)) {
                        runCatching { liveSocket.close() }
                    }
                }
            }
            activeTransport = transport

            // Start TCP reader thread
            thread(start = true, isDaemon = true, name = "watch-mqtt-tcp-rx") {
                val input = liveSocket.getInputStream()
                val buf = ByteArray(4096)
                try {
                    while (!closed.get()) {
                        val n = input.read(buf)
                        if (n < 0) break
                        if (n > 0) {
                            handleIncomingBytes(buf.copyOf(n))
                        }
                    }
                } catch (_: Throwable) {
                    // Socket closed or dropped
                } finally {
                    if (activeTransport === transport) {
                        markDisconnected()
                    }
                    transport.close()
                }
            }

            val connectBytes = encodeConnect(
                clientId = "wearos-$userId-${System.currentTimeMillis() % 10000}",
                username = userId,
                password = token,
            )
            if (!transport.send(connectBytes)) {
                transport.close()
                return@withContext false
            }

            withTimeoutOrNull(4500L) { deferred.await() } == true
        } catch (t: Throwable) {
            Log.d(TAG, "MQTT TCP (${candidate.url}) failed: ${t.message}")
            runCatching { sock?.close() }
            false
        }
    }

    private suspend fun tryConnectWebSocket(
        candidate: MqttEndpointCandidate,
        userId: String,
        token: String,
    ): Boolean {
        val deferred = CompletableDeferred<Boolean>()
        connAckDeferred = deferred
        synchronized(rxLock) { rxBuffer = ByteArray(0) }

        val client = buildHttpClient(candidate.allowUntrustedCert)
        val req = Request.Builder()
            .url(candidate.url)
            .header("Sec-WebSocket-Protocol", "mqtt")
            .build()

        val closed = AtomicBoolean(false)
        var wsRef: WebSocket? = null
        val transport = object : ActiveTransport {
            override fun send(bytes: ByteArray): Boolean {
                if (closed.get()) return false
                return runCatching { wsRef?.send(bytes.toByteString()) == true }.getOrDefault(false)
            }

            override fun close() {
                if (closed.compareAndSet(false, true)) {
                    runCatching { wsRef?.close(1000, "client disconnect") }
                    runCatching { client.dispatcher.executorService.shutdown() }
                }
            }
        }
        activeTransport = transport

        wsRef = client.newWebSocket(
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
                    Log.d(TAG, "MQTT WS (${candidate.url}) failure: ${t.message}")
                    if (activeTransport === transport) {
                        markDisconnected()
                    }
                    deferred.complete(false)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (activeTransport === transport) {
                        markDisconnected()
                    }
                    deferred.complete(false)
                }
            },
        )

        return withTimeoutOrNull(4500L) { deferred.await() } == true
    }

    suspend fun publishPointQos1(cfg: CompanionConfig, pt: WatchTrackPoint): Boolean {
        val userId = cfg.userId?.takeIf { it.isNotBlank() } ?: return false
        if (!ensureConnected(cfg)) return false
        val transport = activeTransport ?: return false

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
            put("sr", if (pt.kalmanInterpolated) "kf" else "gps")
        }.toString()

        val pid = allocatePacketId()
        val ackDeferred = CompletableDeferred<Boolean>()
        pendingPubAcks[pid] = ackDeferred

        val pkt = encodePublishQos1("usertracking/$userId", pid, payloadJson.toByteArray(Charsets.UTF_8))
        val sent = transport.send(pkt)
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
        val old = activeTransport
        markDisconnected()
        runCatching {
            old?.send(byteArrayOf(0xE0.toByte(), 0x00))
            old?.close()
        }
    }

    private fun markDisconnected() {
        connected = false
        activeTransport = null
        activeCandidate = null
        synchronized(rxLock) { rxBuffer = ByteArray(0) }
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

    private fun handleIncomingBytes(chunk: ByteArray) {
        val data: ByteArray
        synchronized(rxLock) {
            data = ByteArray(rxBuffer.size + chunk.size)
            System.arraycopy(rxBuffer, 0, data, 0, rxBuffer.size)
            System.arraycopy(chunk, 0, data, rxBuffer.size, chunk.size)
        }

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

        synchronized(rxLock) {
            rxBuffer = if (offset < data.size) data.copyOfRange(offset, data.size) else ByteArray(0)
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
        body.write(30) // KeepAlive 30s
        writeUtf8String(body, clientId)
        writeUtf8String(body, username)
        writeUtf8String(body, password)

        val payload = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x10) // CONNECT
        writeVarInt(pkt, payload.size)
        pkt.write(payload)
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
