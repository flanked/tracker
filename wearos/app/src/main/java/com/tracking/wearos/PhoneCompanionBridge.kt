package com.tracking.wearos

import android.content.Context
import android.util.Log
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap

/**
 * Companion Bluetooth bridge between the Wear OS watch app and the Android phone app:
 * 1. Primary: Google Play Services Wearable Data Layer over Bluetooth (physical Pixel Watch + phone).
 * 2. Emulator Bluetooth Bridge fallback: TCP client to 127.0.0.1:5609 / 10.0.2.2:5609
 *    paired via `adb forward` / `adb reverse` to the emulated Pixel 11 Pro companion app.
 */
object PhoneCompanionBridge {
    private const val TAG = "PhoneCompanionBridge"
    private const val BRIDGE_PORT = 5609

    const val PATH_SCHEDULE_REQUEST = "/tracking/schedule/request"
    const val PATH_SCHEDULE_SYNC = "/tracking/schedule/sync"
    const val PATH_TELEMETRY_STREAM = "/tracking/telemetry/stream"
    const val PATH_SESSION_START = "/tracking/session/start"
    const val PATH_SESSION_STOP = "/tracking/session/stop"
    const val PATH_SESSION_VERIFY = "/tracking/session/verify"
    const val PATH_SESSION_RECONCILE = "/tracking/session/reconcile"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var appContext: Context? = null
    private var db: TrackingDatabaseHelper? = null

    private val _phoneConnected = MutableStateFlow(false)
    val phoneConnected: StateFlow<Boolean> = _phoneConnected

    private val _events = MutableStateFlow<List<WatchEvent>>(emptyList())
    val events: StateFlow<List<WatchEvent>> = _events

    @Volatile
    private var bridgeSocket: Socket? = null
    @Volatile
    private var bridgeWriter: BufferedWriter? = null
    @Volatile
    private var loopStarted = false

    private val pendingAcks = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
    private var onReconnectedCallback: (() -> Unit)? = null

    fun initialize(context: Context, onReconnected: (() -> Unit)? = null) {
        appContext = context.applicationContext
        if (db == null) {
            db = TrackingDatabaseHelper(context.applicationContext)
        }
        if (onReconnected != null) {
            onReconnectedCallback = onReconnected
        }
        _events.value = db!!.loadAllEventsChronological()

        if (!loopStarted) {
            loopStarted = true
            startConnectionSupervisor()
        }
    }

    fun reloadEventsFromDb() {
        db?.let { _events.value = it.loadAllEventsChronological() }
    }

    fun handleIncomingMessage(path: String, payloadJson: String) {
        when (path) {
            PATH_SCHEDULE_SYNC -> {
                parseAndSaveSchedule(payloadJson)
            }
            "/tracking/session/verify/ack",
            "/tracking/session/reconcile/ack",
            "/tracking/session/start/ack",
            "/tracking/session/stop/ack" -> {
                val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: JSONObject()
                pendingAcks.remove(path)?.complete(obj)
            }
        }
    }

    private fun parseAndSaveSchedule(payloadJson: String) {
        val database = db ?: return
        runCatching {
            val root = JSONObject(payloadJson)
            val backendUrl = root.optString("backendBaseUrl", BuildConfig.BACKEND_BASE_URL)
            val authToken = root.optString("authToken", "").takeIf { it.isNotBlank() }
            val userObj = root.optJSONObject("user")
            database.saveCompanionConfig(
                CompanionConfig(
                    backendBaseUrl = backendUrl,
                    authToken = authToken,
                    userId = userObj?.optString("id")?.takeIf { it.isNotBlank() },
                    userDisplayName = userObj?.optString("displayName")?.takeIf { it.isNotBlank() },
                    userEmail = userObj?.optString("email")?.takeIf { it.isNotBlank() },
                ),
            )

            val arr = root.optJSONArray("events") ?: JSONArray()
            val list = ArrayList<WatchEvent>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                list.add(
                    WatchEvent(
                        id = o.getString("id"),
                        locationName = o.optString("locationName", "Event"),
                        activityType = o.optString("activityType", "running"),
                        status = o.optString("status", "scheduled"),
                        scheduledStartAt = o.optString("scheduledStartAt", "").takeIf { it.isNotBlank() },
                        scheduledEndAt = o.optString("scheduledEndAt", "").takeIf { it.isNotBlank() },
                        startedAt = o.optString("startedAt", ""),
                        endedAt = o.optString("endedAt", "").takeIf { it.isNotBlank() },
                        ownerDisplayName = o.optString("ownerDisplayName", "Host"),
                    ),
                )
            }
            database.replaceSyncedEvents(list)
            _events.value = database.loadAllEventsChronological()
            Log.i(TAG, "Synced ${list.size} events from phone companion app")
        }.onFailure {
            Log.w(TAG, "Failed parsing schedule sync: ${it.message}")
        }
    }

    private fun startConnectionSupervisor() {
        scope.launch {
            while (isActive) {
                val ctx = appContext
                if (ctx == null) {
                    delay(2000)
                    continue
                }

                // 1. Check real Bluetooth Wearable Data Layer nodes first
                val btNodes = runCatching {
                    Wearable.getNodeClient(ctx).connectedNodes.await()
                }.getOrDefault(emptyList())

                if (btNodes.isNotEmpty()) {
                    val wasDisconnected = !_phoneConnected.value
                    _phoneConnected.value = true
                    if (wasDisconnected) {
                        requestScheduleFromPhone()
                        onReconnectedCallback?.invoke()
                    }
                    delay(4000)
                    continue
                }

                // 2. Fallback for local emulated Pixel Watch 5 <-> emulated Pixel 11 Pro bridge
                val activeSock = bridgeSocket
                if (activeSock != null && activeSock.isConnected && !activeSock.isClosed) {
                    _phoneConnected.value = true
                    delay(3000)
                    continue
                }

                val connected = tryConnectEmulatorBridge()
                _phoneConnected.value = connected
                if (connected) {
                    requestScheduleFromPhone()
                    onReconnectedCallback?.invoke()
                }
                delay(3000)
            }
        }
    }

    private fun tryConnectEmulatorBridge(): Boolean {
        val hosts = listOf("127.0.0.1", "10.0.2.2")
        for (host in hosts) {
            try {
                val sock = Socket()
                sock.connect(InetSocketAddress(host, BRIDGE_PORT), 1200)
                val writer = BufferedWriter(OutputStreamWriter(sock.getOutputStream(), Charsets.UTF_8))
                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
                bridgeSocket = sock
                bridgeWriter = writer
                _phoneConnected.value = true
                Log.i(TAG, "Connected to Pixel phone companion via BT bridge ($host:$BRIDGE_PORT)")

                scope.launch {
                    try {
                        while (isActive && !sock.isClosed) {
                            val line = reader.readLine() ?: break
                            if (line.isBlank()) continue
                            val env = runCatching { JSONObject(line) }.getOrNull() ?: continue
                            val path = env.optString("path")
                            val payload = env.optString("payload")
                            if (path.isNotEmpty()) {
                                handleIncomingMessage(path, payload)
                            }
                        }
                    } catch (_: Exception) {
                        // Bridge disconnected
                    } finally {
                        runCatching { sock.close() }
                        if (bridgeSocket === sock) {
                            bridgeSocket = null
                            bridgeWriter = null
                            _phoneConnected.value = false
                        }
                    }
                }
                return true
            } catch (_: Exception) {
                // Try next host
            }
        }
        return false
    }

    suspend fun sendMessageToPhone(path: String, payloadJson: String): Boolean =
        withContext(Dispatchers.IO) {
            val ctx = appContext ?: return@withContext false

            // 1. Try Bluetooth Wearable Data Layer
            val btSent = runCatching {
                val nodes = Wearable.getNodeClient(ctx).connectedNodes.await()
                if (nodes.isEmpty()) return@runCatching false
                val msgClient = Wearable.getMessageClient(ctx)
                val bytes = payloadJson.toByteArray(Charsets.UTF_8)
                var any = false
                for (n in nodes) {
                    runCatching {
                        msgClient.sendMessage(n.id, path, bytes).await()
                        any = true
                    }
                }
                any
            }.getOrDefault(false)
            if (btSent) return@withContext true

            // 2. Try Emulator Bluetooth Bridge socket
            val writer = bridgeWriter ?: return@withContext false
            val env = JSONObject()
                .put("path", path)
                .put("payload", payloadJson)
                .toString()
            return@withContext runCatching {
                synchronized(writer) {
                    writer.write(env)
                    writer.newLine()
                    writer.flush()
                }
                true
            }.getOrElse {
                _phoneConnected.value = false
                runCatching { bridgeSocket?.close() }
                bridgeSocket = null
                bridgeWriter = null
                false
            }
        }

    fun requestScheduleFromPhone() {
        scope.launch {
            sendMessageToPhone(PATH_SCHEDULE_REQUEST, "{}")
        }
    }

    suspend fun sendLiveTelemetryToPhone(
        sessionId: String,
        samplesJson: JSONArray,
    ): Boolean {
        val body = JSONObject()
            .put("sessionId", sessionId)
            .put("samples", samplesJson)
            .toString()
        return sendMessageToPhone(PATH_TELEMETRY_STREAM, body)
    }

    suspend fun relayStartSession(sessionId: String): Boolean {
        val ackPath = "$PATH_SESSION_START/ack"
        val deferred = CompletableDeferred<JSONObject>()
        pendingAcks[ackPath] = deferred
        val sent = sendMessageToPhone(
            PATH_SESSION_START,
            JSONObject().put("sessionId", sessionId).toString(),
        )
        if (!sent) {
            pendingAcks.remove(ackPath)
            return false
        }
        val resp = withTimeoutOrNull(5000) { deferred.await() }
        pendingAcks.remove(ackPath)
        return resp?.optBoolean("ok", false) == true
    }

    suspend fun relayStopSession(sessionId: String): Boolean {
        val ackPath = "$PATH_SESSION_STOP/ack"
        val deferred = CompletableDeferred<JSONObject>()
        pendingAcks[ackPath] = deferred
        val sent = sendMessageToPhone(
            PATH_SESSION_STOP,
            JSONObject().put("sessionId", sessionId).toString(),
        )
        if (!sent) {
            pendingAcks.remove(ackPath)
            return false
        }
        val resp = withTimeoutOrNull(5000) { deferred.await() }
        pendingAcks.remove(ackPath)
        return resp?.optBoolean("ok", false) == true
    }

    suspend fun relayVerifyChecksum(
        sessionId: String,
        checksum: String,
        sampleCount: Int,
    ): ChecksumVerifyResult? {
        val ackPath = "$PATH_SESSION_VERIFY/ack"
        val deferred = CompletableDeferred<JSONObject>()
        pendingAcks[ackPath] = deferred
        val sent = sendMessageToPhone(
            PATH_SESSION_VERIFY,
            JSONObject()
                .put("sessionId", sessionId)
                .put("clientChecksum", checksum)
                .put("sampleCount", sampleCount)
                .toString(),
        )
        if (!sent) {
            pendingAcks.remove(ackPath)
            return null
        }
        val resp = withTimeoutOrNull(8000) { deferred.await() } ?: run {
            pendingAcks.remove(ackPath)
            return null
        }
        pendingAcks.remove(ackPath)
        return ChecksumVerifyResult(
            matched = resp.optBoolean("matched", false),
            status = resp.optString("status", "finished"),
            serverChecksum = resp.optString("serverChecksum", ""),
            serverCount = resp.optInt("serverCount", 0),
            error = resp.optString("error", "").takeIf { it.isNotBlank() },
        )
    }

    suspend fun relayReconcileDataset(
        sessionId: String,
        points: List<WatchTrackPoint>,
        backendClient: BackendDirectClient,
        cfg: CompanionConfig,
    ): Boolean {
        val chunkSize = 250
        if (points.isEmpty()) {
            return sendReconcileChunk(sessionId, JSONArray(), true)
        }
        var idx = 0
        while (idx < points.size) {
            val end = minOf(idx + chunkSize, points.size)
            val arr = backendClient.pointsToJsonArray(points.subList(idx, end), cfg)
            val ok = sendReconcileChunk(sessionId, arr, idx == 0)
            if (!ok) return false
            idx = end
        }
        return true
    }

    private suspend fun sendReconcileChunk(
        sessionId: String,
        samplesJson: JSONArray,
        replaceExisting: Boolean,
    ): Boolean {
        val ackPath = "$PATH_SESSION_RECONCILE/ack"
        val deferred = CompletableDeferred<JSONObject>()
        pendingAcks[ackPath] = deferred
        val body = JSONObject()
            .put("sessionId", sessionId)
            .put("samples", samplesJson)
            .put("replaceExisting", replaceExisting)
            .toString()
        val sent = sendMessageToPhone(PATH_SESSION_RECONCILE, body)
        if (!sent) {
            pendingAcks.remove(ackPath)
            return false
        }
        val resp = withTimeoutOrNull(10_000) { deferred.await() }
        pendingAcks.remove(ackPath)
        return resp?.optBoolean("ok", false) == true
    }
}
