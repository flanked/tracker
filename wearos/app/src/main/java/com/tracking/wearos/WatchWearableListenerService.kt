package com.tracking.wearos

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService

/**
 * Receives incoming Bluetooth Wearable Data Layer messages and persisted DataItem
 * updates from the Android phone companion app (schedule sync, Bluetooth telemetry
 * ACKs, session control ACKs).
 */
class WatchWearableListenerService : WearableListenerService() {
    override fun onMessageReceived(messageEvent: MessageEvent) {
        PhoneCompanionBridge.initialize(applicationContext)
        val payload = String(messageEvent.data, Charsets.UTF_8)
        PhoneCompanionBridge.handleIncomingMessage(messageEvent.path, payload)
    }

    override fun onDataChanged(dataEvents: DataEventBuffer) {
        PhoneCompanionBridge.initialize(applicationContext)
        try {
            for (event in dataEvents) {
                if (event.type != DataEvent.TYPE_CHANGED) continue
                val path = event.dataItem.uri.path ?: continue
                if (path == PhoneCompanionBridge.PATH_SCHEDULE_SYNC) {
                    val dataMap = DataMapItem.fromDataItem(event.dataItem).dataMap
                    val payload = dataMap.getString("payload")
                    if (!payload.isNullOrBlank()) {
                        PhoneCompanionBridge.handleIncomingMessage(path, payload)
                    }
                }
            }
        } finally {
            dataEvents.release()
        }
    }
}
