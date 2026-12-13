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
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Companion Bluetooth bridge between the Wear OS watch app and the Android phone app:
 * 1. Primary: Google Play Services Wearable Data Layer over Bluetooth (physical Watch + Phone).
 * 2. Emulator Bluetooth Bridge fallback: TCP client to 127.0.0.1:5609 / 10.0.2.2:5609
 *    paired via `adb forward` / `adb reverse` to the emulated companion phone app.
 */
object PhoneCompanionBridge {
    private const val TAG = "PhoneCompanionBridge"
    private const val BRIDGE_PORT = 5609

    const val PATH_SCHEDULE_REQUEST = "/tracking/schedule/request"
    const val PATH_SCHEDULE_SYNC = "/tracking/schedule/sync"
    const val PATH_TELEMETRY_STREAM = "/tracking/telemetry/stream"
    const val PATH_TELEMETRY_RESYNC = "/tracking/telemetry/resync"
    const val PATH_TELEMETRY_ACK = "/tracking/telemetry/stream/ack"
    const val PATH_SESSION_START = "/tracking/session/start"
    const val PATH_SESSION_STOP = "/tracking/session/stop"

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
            PATH_TELEMETRY_ACK -> {
                val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: JSONObject()
                val batchId = obj.optString("batchId", "")
                if (batchId.isNotEmpty()) {
                    pendingAcks.remove("$PATH_TELEMETRY_ACK:$batchId")?.complete(obj)
                } else {
                    pendingAcks.remove(PATH_TELEMETRY_ACK)?.complete(obj)
                }
            }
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
            val mqttWsUrl = root.optString("mqttWsUrl", "").takeIf { it.isNotBlank() }
            val authToken = root.optString("authToken", "").takeIf { it.isNotBlank() }
            val userObj = root.optJSONObject("user")
            database.saveCompanionConfig(
                CompanionConfig(
                    backendBaseUrl = backendUrl,
                    authToken = authToken,
                    userId = userObj?.optString("id")?.takeIf { it.isNotBlank() },
                    userDisplayName = userObj?.optString("displayName")?.takeIf { it.isNotBlank() },
                    userEmail = userObj?.optString("email")?.takeIf { it.isNotBlank() },
                    mqttWsUrl = mqttWsUrl,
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

                // 2. Fallback for local emulated watch <-> phone bridge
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
                Log.i(TAG, "Connected to phone companion via BT bridge ($host:$BRIDGE_PORT)")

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

    /**
     * Sends a telemetry batch over Bluetooth to the paired phone and waits for a Bluetooth ACK
     * confirming delivery. Returns the acknowledged last timestamp (epoch ms) on success, or
     * `null` on failure/timeout so the watch FIFO retries on backoff without advancing the cursor.
     */
    suspend fun sendTelemetryBatchWithAck(
        sessionId: String,
        samplesJson: JSONArray,
        isResync: Boolean = false,
    ): Long? {
        val batchId = UUID.randomUUID().toString().take(12)
        val ackKey = "$PATH_TELEMETRY_ACK:$batchId"
        val deferred = CompletableDeferred<JSONObject>()
        pendingAcks[ackKey] = deferred

        val body = JSONObject()
            .put("sessionId", sessionId)
            .put("batchId", batchId)
            .put("samples", samplesJson)
            .toString()
        val path = if (isResync) PATH_TELEMETRY_RESYNC else PATH_TELEMETRY_STREAM
        val sent = sendMessageToPhone(path, body)
        if (!sent) {
            pendingAcks.remove(ackKey)
            return null
        }

        val resp = withTimeoutOrNull(6000L) { deferred.await() }
        pendingAcks.remove(ackKey)
        if (resp?.optBoolean("ok", false) != true) return null
        return resp.optLong("lastAckedTimestampMs", 0L)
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
}
