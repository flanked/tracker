package com.tracking.wearos

import android.content.Context
import android.net.Uri
import android.util.Log
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageClient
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
 * 1. Primary: Google Play Services Wearable Data Layer over Bluetooth (physical Watch + Phone)
 *    using MessageClient, DataClient (persisted schedule items), and live foreground listeners.
 * 2. Emulator Bluetooth Bridge fallback: TCP client to 127.0.0.1:5609 / 10.0.2.2:5609
 *    paired via `adb forward` / `adb reverse` to the emulated companion phone app.
 */
object PhoneCompanionBridge {
    private const val TAG = "PhoneCompanionBridge"
    private const val BRIDGE_PORT = 5609
    private const val PREFS_NAME = "tracking_wear_companion"
    private const val KEY_LAST_SYNCED_AT = "last_synced_at"
    private const val KEY_SYNCED_USER_NAME = "synced_user_name"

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

    private val _phoneNodeName = MutableStateFlow<String?>(null)
    val phoneNodeName: StateFlow<String?> = _phoneNodeName

    private val _lastSyncedAt = MutableStateFlow<String?>(null)
    val lastSyncedAt: StateFlow<String?> = _lastSyncedAt

    private val _syncedUserName = MutableStateFlow<String?>(null)
    val syncedUserName: StateFlow<String?> = _syncedUserName

    private val _syncStatusText = MutableStateFlow("Checking companion link...")
    val syncStatusText: StateFlow<String> = _syncStatusText

    private val _syncInProgress = MutableStateFlow(false)
    val syncInProgress: StateFlow<Boolean> = _syncInProgress

    private val _events = MutableStateFlow<List<WatchEvent>>(emptyList())
    val events: StateFlow<List<WatchEvent>> = _events

    @Volatile
    private var bridgeSocket: Socket? = null
    @Volatile
    private var bridgeWriter: BufferedWriter? = null
    @Volatile
    private var loopStarted = false
    @Volatile
    private var liveListenersRegistered = false

    private val pendingAcks = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
    private var onReconnectedCallback: (() -> Unit)? = null

    private val foregroundMessageListener = MessageClient.OnMessageReceivedListener { messageEvent ->
        val payload = String(messageEvent.data, Charsets.UTF_8)
        handleIncomingMessage(messageEvent.path, payload)
    }

    private val foregroundDataListener = DataClient.OnDataChangedListener { dataEvents ->
        try {
            for (event in dataEvents) {
                if (event.type != DataEvent.TYPE_CHANGED) continue
                val path = event.dataItem.uri.path ?: continue
                if (path == PATH_SCHEDULE_SYNC) {
                    val dataMap = DataMapItem.fromDataItem(event.dataItem).dataMap
                    val payload = dataMap.getString("payload")
                    if (!payload.isNullOrBlank()) {
                        handleIncomingMessage(path, payload)
                    }
                }
            }
        } finally {
            dataEvents.release()
        }
    }

    fun initialize(context: Context, onReconnected: (() -> Unit)? = null) {
        val ctx = context.applicationContext
        appContext = ctx
        if (db == null) {
            db = TrackingDatabaseHelper(ctx)
        }
        if (onReconnected != null) {
            onReconnectedCallback = onReconnected
        }
        val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (_lastSyncedAt.value == null) {
            _lastSyncedAt.value = prefs.getString(KEY_LAST_SYNCED_AT, null)
        }
        if (_syncedUserName.value == null) {
            _syncedUserName.value = prefs.getString(KEY_SYNCED_USER_NAME, null)
        }
        _events.value = db!!.loadAllEventsChronological()

        if (!liveListenersRegistered) {
            liveListenersRegistered = true
            runCatching {
                Wearable.getMessageClient(ctx).addListener(foregroundMessageListener)
                Wearable.getDataClient(ctx).addListener(foregroundDataListener)
            }.onFailure {
                liveListenersRegistered = false
                Log.w(TAG, "Unable to register foreground Wearable listeners: ${it.message}")
            }
        }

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
            val displayName = userObj?.optString("displayName")?.takeIf { it.isNotBlank() }
            val syncedAt = root.optString("syncedAt", "").takeIf { it.isNotBlank() }
                ?: java.time.Instant.now().toString()

            database.saveCompanionConfig(
                CompanionConfig(
                    backendBaseUrl = backendUrl,
                    authToken = authToken,
                    userId = userObj?.optString("id")?.takeIf { it.isNotBlank() },
                    userDisplayName = displayName,
                    userEmail = userObj?.optString("email")?.takeIf { it.isNotBlank() },
                    mqttWsUrl = mqttWsUrl,
                ),
            )

            val currentUserId = userObj?.optString("id")?.takeIf { it.isNotBlank() }
            val arr = root.optJSONArray("events") ?: JSONArray()
            val list = ArrayList<WatchEvent>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val ownerUserId = o.optString("ownerUserId", "").takeIf { it.isNotBlank() }
                val isHost = if (o.has("isHost")) {
                    o.optBoolean("isHost", false)
                } else {
                    ownerUserId != null && currentUserId != null && ownerUserId == currentUserId
                }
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
                        ownerUserId = ownerUserId,
                        isHost = isHost,
                    ),
                )
            }
            database.replaceSyncedEvents(list)
            _events.value = database.loadAllEventsChronological()
            _lastSyncedAt.value = syncedAt
            _syncedUserName.value = displayName
            _syncStatusText.value = if (list.isEmpty()) {
                "Synced (${displayName ?: "signed in"}) • 0 events"
            } else {
                "Synced ${list.size} event${if (list.size == 1) "" else "s"}"
            }
            _syncInProgress.value = false

            appContext?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                ?.edit()
                ?.putString(KEY_LAST_SYNCED_AT, syncedAt)
                ?.putString(KEY_SYNCED_USER_NAME, displayName)
                ?.apply()

            Log.i(TAG, "Synced ${list.size} events from phone companion app")
        }.onFailure {
            _syncInProgress.value = false
            _syncStatusText.value = "Sync parse error: ${it.message ?: "invalid data"}"
            Log.w(TAG, "Failed parsing schedule sync: ${it.message}")
        }
    }

    /**
     * Reads any schedule previously persisted to Google Play Services Wearable DataClient
     * by the phone companion app so the watch can sync immediately even if the phone app
     * is currently closed or backgrounded.
     */
    private suspend fun pullPersistedScheduleFromDataClient(ctx: Context): Boolean =
        withContext(Dispatchers.IO) {
            runCatching {
                val dataClient = Wearable.getDataClient(ctx)
                val items = runCatching {
                    dataClient.getDataItems(Uri.parse("wear://*$PATH_SCHEDULE_SYNC")).await()
                }.getOrElse {
                    dataClient.dataItems.await()
                }
                var latestPayload: String? = null
                var latestUpdatedAt = -1L
                try {
                    for (item in items) {
                        if (item.uri.path != PATH_SCHEDULE_SYNC) continue
                        val map = DataMapItem.fromDataItem(item).dataMap
                        val payload = map.getString("payload")
                        val updatedAt = map.getLong("updatedAt", 0L)
                        if (!payload.isNullOrBlank() && updatedAt >= latestUpdatedAt) {
                            latestUpdatedAt = updatedAt
                            latestPayload = payload
                        }
                    }
                } finally {
                    items.release()
                }
                if (!latestPayload.isNullOrBlank()) {
                    parseAndSaveSchedule(latestPayload)
                    true
                } else {
                    false
                }
            }.getOrDefault(false)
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
                val btNodesResult = runCatching {
                    Wearable.getNodeClient(ctx).connectedNodes.await()
                }
                val btNodes = btNodesResult.getOrDefault(emptyList())

                if (btNodes.isNotEmpty()) {
                    val wasDisconnected = !_phoneConnected.value
                    _phoneConnected.value = true
                    _phoneNodeName.value = btNodes.firstOrNull()?.displayName ?: "Phone"
                    if (wasDisconnected) {
                        pullPersistedScheduleFromDataClient(ctx)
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
                    _phoneNodeName.value = "Phone Emulator"
                    delay(3000)
                    continue
                }

                val connected = tryConnectEmulatorBridge()
                _phoneConnected.value = connected
                if (connected) {
                    _phoneNodeName.value = "Phone Emulator"
                    requestScheduleFromPhone()
                    onReconnectedCallback?.invoke()
                } else {
                    _phoneNodeName.value = null
                    val err = btNodesResult.exceptionOrNull()
                    if (err != null) {
                        _syncStatusText.value = "Wearable error: ${err.localizedMessage ?: "unavailable"}"
                    } else if (_lastSyncedAt.value == null) {
                        _syncStatusText.value = "No Wear node found.\nPair via Galaxy Wearable & sign in on phone."
                    }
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
            val ctx = appContext ?: return@launch
            _syncInProgress.value = true
            _syncStatusText.value = "Syncing with phone..."

            // 1. Immediately check connected Wear nodes
            val btNodes = runCatching {
                Wearable.getNodeClient(ctx).connectedNodes.await()
            }.getOrDefault(emptyList())
            if (btNodes.isNotEmpty()) {
                _phoneConnected.value = true
                _phoneNodeName.value = btNodes.firstOrNull()?.displayName ?: "Phone"
            }

            // 2. Read any persisted schedule from Wearable DataClient first (works even if phone app is closed)
            val pulledFromDataLayer = pullPersistedScheduleFromDataClient(ctx)

            // 3. Also send a live request message to phone for the freshest schedule
            val sent = sendMessageToPhone(PATH_SCHEDULE_REQUEST, "{}")
            if (!pulledFromDataLayer) {
                if (sent) {
                    _syncStatusText.value = "Requested schedule from ${_phoneNodeName.value ?: "phone"}...\nOpen Tracking app on phone."
                } else {
                    _syncStatusText.value = "Phone not reachable.\nPair via Galaxy Wearable & open phone app."
                }
            }
            _syncInProgress.value = false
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
