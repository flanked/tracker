package com.tracking.wearos

import android.Manifest
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.rememberSwipeToDismissBoxState
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.SwipeToDismissBox
import androidx.wear.compose.material.Text
import java.util.Locale

class MainActivity : ComponentActivity() {

    private var selectedEventIdState = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PhoneCompanionBridge.initialize(applicationContext)
        PhoneCompanionBridge.requestScheduleFromPhone()

        setContent {
            MaterialTheme {
                WearTrackingApp(
                    selectedEventId = selectedEventIdState.value,
                    onSelectEvent = { selectedEventIdState.value = it },
                    onStartEvent = { sid, isHost -> TrackingService.startEvent(this, sid, isHost) },
                    onPauseEvent = { TrackingService.pauseEvent(this) },
                    onResumeEvent = { TrackingService.resumeEvent(this) },
                    onStopTracking = { TrackingService.stopTracking(this) },
                    onEndEventAsHost = { sid -> TrackingService.endEventAsHost(this, sid) },
                    onPushAllStored = { sid -> TrackingService.pushAllStoredData(this, sid) },
                    onRequestSync = { PhoneCompanionBridge.requestScheduleFromPhone() },
                )
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val isPhysicalWatchButton = when (event.keyCode) {
                KeyEvent.KEYCODE_STEM_PRIMARY,
                KeyEvent.KEYCODE_STEM_1,
                KeyEvent.KEYCODE_STEM_2,
                KeyEvent.KEYCODE_STEM_3,
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_SPACE -> true
                else -> false
            }

            if (isPhysicalWatchButton) {
                val state = TrackingService.uiState.value
                when (state.phase) {
                    RecordingPhase.RECORDING -> {
                        TrackingService.pauseEvent(this)
                        return true
                    }
                    RecordingPhase.PAUSED -> {
                        TrackingService.resumeEvent(this)
                        return true
                    }
                    else -> Unit
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }
}

private val BgDark = Color(0xFF020617)
private val CardDark = Color(0xFF0F172A)
private val SkyAccent = Color(0xFF38BDF8)
private val EmeraldAccent = Color(0xFF34D399)
private val AmberAccent = Color(0xFFFBBF24)
private val OrangeAccent = Color(0xFFFB923C)
private val RedAccent = Color(0xFFEF4444)
private val SlateMuted = Color(0xFF94A3B8)

@Composable
fun WearTrackingApp(
    selectedEventId: String?,
    onSelectEvent: (String?) -> Unit,
    onStartEvent: (String, Boolean) -> Unit,
    onPauseEvent: () -> Unit,
    onResumeEvent: () -> Unit,
    onStopTracking: () -> Unit,
    onEndEventAsHost: (String) -> Unit,
    onPushAllStored: (String) -> Unit,
    onRequestSync: () -> Unit,
) {
    val events by PhoneCompanionBridge.events.collectAsState()
    val phoneConnected by PhoneCompanionBridge.phoneConnected.collectAsState()
    val phoneNodeName by PhoneCompanionBridge.phoneNodeName.collectAsState()
    val lastSyncedAt by PhoneCompanionBridge.lastSyncedAt.collectAsState()
    val syncedUserName by PhoneCompanionBridge.syncedUserName.collectAsState()
    val syncStatusText by PhoneCompanionBridge.syncStatusText.collectAsState()
    val syncInProgress by PhoneCompanionBridge.syncInProgress.collectAsState()
    val recState by TrackingService.uiState.collectAsState()

    var pendingStartEvent by remember { mutableStateOf<Pair<String, Boolean>?>(null) }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val fine = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true
        val coarse = grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        val pending = pendingStartEvent
        pendingStartEvent = null
        if ((fine || coarse) && pending != null) {
            onStartEvent(pending.first, pending.second)
        }
    }

    val requestStartWithPerms: (WatchEvent) -> Unit = { ev ->
        pendingStartEvent = ev.id to ev.isHost
        permissionLauncher.launch(
            arrayOf(
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            ),
        )
    }

    val selectedEvent = selectedEventId?.let { id -> events.firstOrNull { it.id == id } }

    // Intercept system back / Wear OS right-swipe when viewing an event so it returns
    // one level back to the event feed instead of dismissing the entire app.
    BackHandler(enabled = selectedEvent != null) {
        onSelectEvent(null)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark),
    ) {
        if (selectedEvent != null) {
            val dismissState = rememberSwipeToDismissBoxState()
            SwipeToDismissBox(
                state = dismissState,
                onDismissed = { onSelectEvent(null) },
                backgroundKey = "events_feed",
                contentKey = selectedEvent.id,
            ) { isBackground ->
                if (isBackground) {
                    EventFullWatchfacePager(
                        events = events,
                        recState = recState,
                        phoneConnected = phoneConnected,
                        phoneNodeName = phoneNodeName,
                        lastSyncedAt = lastSyncedAt,
                        syncedUserName = syncedUserName,
                        syncStatusText = syncStatusText,
                        syncInProgress = syncInProgress,
                        onSelectEvent = { ev -> onSelectEvent(ev.id) },
                        onRequestSync = onRequestSync,
                    )
                } else {
                    EventDetailRecordingScreen(
                        event = selectedEvent,
                        recState = recState,
                        phoneConnected = phoneConnected,
                        onBack = { onSelectEvent(null) },
                        onStart = { requestStartWithPerms(selectedEvent) },
                        onPause = onPauseEvent,
                        onResume = onResumeEvent,
                        onStopTracking = onStopTracking,
                        onEndEventAsHost = { onEndEventAsHost(selectedEvent.id) },
                        onPushAllStored = { onPushAllStored(selectedEvent.id) },
                    )
                }
            }
        } else {
            EventFullWatchfacePager(
                events = events,
                recState = recState,
                phoneConnected = phoneConnected,
                phoneNodeName = phoneNodeName,
                lastSyncedAt = lastSyncedAt,
                syncedUserName = syncedUserName,
                syncStatusText = syncStatusText,
                syncInProgress = syncInProgress,
                onSelectEvent = { ev -> onSelectEvent(ev.id) },
                onRequestSync = onRequestSync,
            )
        }
    }
}

@Composable
fun EventFullWatchfacePager(
    events: List<WatchEvent>,
    recState: RecordingUiState,
    phoneConnected: Boolean,
    phoneNodeName: String?,
    lastSyncedAt: String?,
    syncedUserName: String?,
    syncStatusText: String,
    syncInProgress: Boolean,
    onSelectEvent: (WatchEvent) -> Unit,
    onRequestSync: () -> Unit,
) {
    if (events.isEmpty()) {
        val headline = when {
            lastSyncedAt != null -> {
                val who = syncedUserName?.let { " ($it)" } ?: ""
                "Synced$who\nNo events yet"
            }
            phoneConnected -> "Connected to ${phoneNodeName ?: "Phone"}\nSyncing schedule..."
            else -> "Waiting for Phone\ncompanion app..."
        }
        val headlineColor = when {
            lastSyncedAt != null || phoneConnected -> EmeraldAccent
            else -> AmberAccent
        }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "Tracking Watch",
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = headline,
                color = headlineColor,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = syncStatusText,
                color = SlateMuted,
                fontSize = 9.sp,
                textAlign = TextAlign.Center,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = onRequestSync,
                enabled = !syncInProgress,
                colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF0284C7)),
                modifier = Modifier.height(34.dp),
            ) {
                Text(
                    text = if (syncInProgress) "Syncing..." else "Sync",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        return
    }

    val nowMs = remember { System.currentTimeMillis() }
    val nextUpcomingIdx = remember(events) {
        val idx = events.indexOfFirst { it.isUpcoming && it.sortTimestampMs >= nowMs - 2 * 60 * 60 * 1000L }
        when {
            idx >= 0 -> idx
            else -> {
                val anyUpcoming = events.indexOfFirst { it.isUpcoming }
                if (anyUpcoming >= 0) anyUpcoming else (events.size - 1).coerceAtLeast(0)
            }
        }
    }

    val pagerState = rememberPagerState(
        initialPage = nextUpcomingIdx,
        pageCount = { events.size },
    )

    LaunchedEffect(events.size, nextUpcomingIdx) {
        if (pagerState.currentPage >= events.size) {
            pagerState.scrollToPage(nextUpcomingIdx.coerceIn(0, (events.size - 1).coerceAtLeast(0)))
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        VerticalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize(),
        ) { page ->
            val ev = events[page]
            val isActivelyRecording = recState.activeEventId == ev.id &&
                (recState.phase == RecordingPhase.RECORDING || recState.phase == RecordingPhase.PAUSED)
            FullWatchfaceEventCard(
                event = ev,
                index = page,
                total = events.size,
                phoneConnected = phoneConnected,
                isActivelyRecording = isActivelyRecording,
                onClick = { onSelectEvent(ev) },
            )
        }
    }
}

@Composable
private fun FullWatchfaceEventCard(
    event: WatchEvent,
    index: Int,
    total: Int,
    phoneConnected: Boolean,
    isActivelyRecording: Boolean = false,
    onClick: () -> Unit,
) {
    val badgeColor = when {
        isActivelyRecording -> RedAccent
        event.status == "scheduled" -> AmberAccent
        event.status == "active" -> SkyAccent
        event.status == "completed" -> EmeraldAccent
        event.status == "finished" -> OrangeAccent
        else -> SlateMuted
    }
    val badgeText = when {
        isActivelyRecording -> "● REC"
        event.isHost -> "${event.statusBadgeLabel()} • HOST"
        else -> event.statusBadgeLabel()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .clickable(onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.SpaceBetween,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(if (phoneConnected) EmeraldAccent else SlateMuted),
            )
            Text(
                text = badgeText,
                color = badgeColor,
                fontSize = 10.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 0.6.sp,
            )
        }

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = event.activityType.uppercase(Locale.US),
                color = SkyAccent,
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 1.sp,
            )
            Text(
                text = event.locationName,
                color = Color.White,
                fontSize = 15.sp,
                fontWeight = FontWeight.ExtraBold,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = event.formattedDate(),
                color = Color(0xFFCBD5E1),
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
            )
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(CardDark)
                    .padding(horizontal = 12.dp, vertical = 4.dp),
            ) {
                Text(
                    text = event.formattedStartTime(),
                    color = Color.White,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = "Tap to open",
                color = SkyAccent,
                fontSize = 10.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "${index + 1} / $total  •  Swipe ↕",
                color = SlateMuted,
                fontSize = 9.sp,
            )
        }
    }
}

@Composable
fun EventDetailRecordingScreen(
    event: WatchEvent,
    recState: RecordingUiState,
    phoneConnected: Boolean,
    onBack: () -> Unit,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onStopTracking: () -> Unit,
    onEndEventAsHost: () -> Unit,
    onPushAllStored: () -> Unit,
) {
    val isThisEvent = recState.activeEventId == event.id
    val phase = if (isThisEvent) recState.phase else RecordingPhase.IDLE
    val scrollState = rememberScrollState()

    val transportLabel = if (isThisEvent) {
        recState.transportMode.label
    } else if (phoneConnected) {
        "BT Phone Ready"
    } else {
        "Standalone"
    }
    val roleSuffix = if (event.isHost) " • HOST" else ""

    if (phase == RecordingPhase.IDLE) {
        // Place Start button at the TOP, event info in the middle, and Back button at the BOTTOM
        // so Start and Back are well separated on round watch screens.
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(BgDark)
                .verticalScroll(scrollState)
                .padding(horizontal = 18.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.SpaceBetween,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // TOP: Primary Start action (visible for both host and non-host participants)
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (!event.isEnded) {
                    Button(
                        onClick = onStart,
                        colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF059669)),
                        modifier = Modifier
                            .fillMaxWidth(0.76f)
                            .height(38.dp),
                    ) {
                        Text(
                            text = if (event.isHost && event.status == "scheduled") "Start Event" else "Start",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                } else if (recState.sqliteCachedCount > 0 && recState.activeEventId == event.id) {
                    Button(
                        onClick = onPushAllStored,
                        colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF0284C7)),
                        modifier = Modifier
                            .fillMaxWidth(0.76f)
                            .height(34.dp),
                    ) {
                        Text("Push Cached", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }

            // MIDDLE: Event summary details (+ Host-only End Event button when active)
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 6.dp),
            ) {
                Text(
                    text = event.locationName,
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = "${event.activityType.uppercase(Locale.US)} • $transportLabel$roleSuffix",
                    color = SkyAccent,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = "${event.formattedDate()} • ${event.formattedStartTime()}",
                    color = Color(0xFFCBD5E1),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = event.statusBadgeLabel(),
                    color = when (event.status) {
                        "completed" -> EmeraldAccent
                        "active" -> SkyAccent
                        "finished" -> OrangeAccent
                        else -> AmberAccent
                    },
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                )

                if (event.isHost && event.status == "active") {
                    Spacer(Modifier.height(4.dp))
                    Button(
                        onClick = onEndEventAsHost,
                        colors = ButtonDefaults.buttonColors(backgroundColor = RedAccent),
                        modifier = Modifier
                            .fillMaxWidth(0.68f)
                            .height(30.dp),
                    ) {
                        Text("End Event", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                    }
                }
            }

            // BOTTOM: Back to Events (well separated from Start at top)
            Text(
                text = "‹ Back to Events",
                color = SlateMuted,
                fontSize = 10.sp,
                modifier = Modifier
                    .clickable(onClick = onBack)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark)
            .verticalScroll(scrollState)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.SpaceBetween,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = event.locationName,
                color = Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
            )
            Text(
                text = "${event.activityType.uppercase(Locale.US)} • $transportLabel$roleSuffix",
                color = SkyAccent,
                fontSize = 9.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
        }

        when (phase) {
            RecordingPhase.RECORDING -> {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    modifier = Modifier.padding(vertical = 4.dp),
                ) {
                    Text(
                        text = formatTimer(recState.elapsedMs),
                        color = EmeraldAccent,
                        fontSize = 23.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    val speedMps = recState.currentSpeedMps
                    val speedKmh = speedMps * 3.6
                    Text(
                        text = String.format(Locale.US, "%.1f m/s  •  %.1f km/h", speedMps, speedKmh),
                        color = Color.White,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "${recState.sampleCount} pts • FIFO ${recState.pendingFifoCount} • SQLite ${recState.sqliteCachedCount}",
                        color = SlateMuted,
                        fontSize = 9.sp,
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Button(
                            onClick = onPause,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFFB45309)),
                            modifier = Modifier.size(width = 72.dp, height = 34.dp),
                        ) {
                            Text("Pause", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                        Button(
                            onClick = onStopTracking,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFFC2410C)),
                            modifier = Modifier.size(width = 72.dp, height = 34.dp),
                        ) {
                            Text("Stop", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                    if (event.isHost && !event.isEnded) {
                        Button(
                            onClick = onEndEventAsHost,
                            colors = ButtonDefaults.buttonColors(backgroundColor = RedAccent),
                            modifier = Modifier
                                .fillMaxWidth(0.72f)
                                .height(30.dp),
                        ) {
                            Text("End Event", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    } else {
                        Text(
                            text = "Side button: Pause",
                            color = AmberAccent,
                            fontSize = 9.sp,
                        )
                    }
                }
            }

            RecordingPhase.PAUSED -> {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    modifier = Modifier.padding(vertical = 4.dp),
                ) {
                    Text(
                        text = "PAUSED",
                        color = AmberAccent,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Text(
                        text = formatTimer(recState.elapsedMs),
                        color = Color.White,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Side button: Resume",
                        color = SlateMuted,
                        fontSize = 9.sp,
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Button(
                            onClick = onResume,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF059669)),
                            modifier = Modifier.size(width = 74.dp, height = 34.dp),
                        ) {
                            Text("Resume", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                        Button(
                            onClick = onStopTracking,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFFC2410C)),
                            modifier = Modifier.size(width = 74.dp, height = 34.dp),
                        ) {
                            Text("Stop", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                    if (event.isHost && !event.isEnded) {
                        Button(
                            onClick = onEndEventAsHost,
                            colors = ButtonDefaults.buttonColors(backgroundColor = RedAccent),
                            modifier = Modifier
                                .fillMaxWidth(0.72f)
                                .height(30.dp),
                        ) {
                            Text("End Event", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                }
            }

            RecordingPhase.SYNCING -> {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("SYNCING", color = SkyAccent, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = recState.syncStatusText ?: "Syncing FIFO (${recState.pendingFifoCount} left)...",
                        color = Color.White,
                        fontSize = 10.sp,
                        textAlign = TextAlign.Center,
                    )
                }
                Text(
                    text = "SQLite cached: ${recState.sqliteCachedCount} pts",
                    color = SlateMuted,
                    fontSize = 9.sp,
                )
            }

            RecordingPhase.SYNCED -> {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.padding(vertical = 4.dp),
                ) {
                    Text(
                        text = "SYNCED ✓",
                        color = EmeraldAccent,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Text(
                        text = recState.syncStatusText ?: "SQLite cached (${recState.sqliteCachedCount} pts)",
                        color = Color(0xFFCBD5E1),
                        fontSize = 10.sp,
                        textAlign = TextAlign.Center,
                    )
                }
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (!event.isEnded) {
                            Button(
                                onClick = onStart,
                                colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF059669)),
                                modifier = Modifier.size(width = 72.dp, height = 32.dp),
                            ) {
                                Text("Start", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                        Button(
                            onClick = onPushAllStored,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF0284C7)),
                            modifier = Modifier.size(width = 74.dp, height = 32.dp),
                        ) {
                            Text("Push All", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    if (event.isHost && !event.isEnded) {
                        Button(
                            onClick = onEndEventAsHost,
                            colors = ButtonDefaults.buttonColors(backgroundColor = RedAccent),
                            modifier = Modifier
                                .fillMaxWidth(0.72f)
                                .height(30.dp),
                        ) {
                            Text("End Event", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                    Text(
                        text = "‹ Back to Events",
                        color = SlateMuted,
                        fontSize = 10.sp,
                        modifier = Modifier
                            .clickable(onClick = onBack)
                            .padding(vertical = 2.dp),
                    )
                }
            }

            RecordingPhase.PENDING_SYNC -> {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.padding(vertical = 4.dp),
                ) {
                    Text(
                        text = "STORED LOCALLY",
                        color = OrangeAccent,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Text(
                        text = recState.syncStatusText ?: "SQLite cached (${recState.sqliteCachedCount} pts)",
                        color = Color(0xFFCBD5E1),
                        fontSize = 10.sp,
                        textAlign = TextAlign.Center,
                    )
                }
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (!event.isEnded) {
                            Button(
                                onClick = onStart,
                                colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF059669)),
                                modifier = Modifier.size(width = 72.dp, height = 32.dp),
                            ) {
                                Text("Start", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                        Button(
                            onClick = onPushAllStored,
                            colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF0284C7)),
                            modifier = Modifier.size(width = 74.dp, height = 32.dp),
                        ) {
                            Text("Push All", fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    if (event.isHost && !event.isEnded) {
                        Button(
                            onClick = onEndEventAsHost,
                            colors = ButtonDefaults.buttonColors(backgroundColor = RedAccent),
                            modifier = Modifier
                                .fillMaxWidth(0.72f)
                                .height(30.dp),
                        ) {
                            Text("End Event", fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                    Text(
                        text = "‹ Back to Events",
                        color = SlateMuted,
                        fontSize = 10.sp,
                        modifier = Modifier
                            .clickable(onClick = onBack)
                            .padding(vertical = 2.dp),
                    )
                }
            }

            RecordingPhase.IDLE -> Unit
        }
    }
}

private fun formatTimer(elapsedMs: Long): String {
    val totalSec = (elapsedMs / 1000L).coerceAtLeast(0L)
    val hrs = totalSec / 3600L
    val mins = (totalSec % 3600L) / 60L
    val secs = totalSec % 60L
    return String.format(Locale.US, "%02d:%02d:%02d", hrs, mins, secs)
}
