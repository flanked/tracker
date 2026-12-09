package com.tracking.wearos

import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService

/**
 * Receives incoming Bluetooth Wearable Data Layer messages from the Android phone
 * companion app (schedule sync, checksum verification acks, etc.).
 */
class WatchWearableListenerService : WearableListenerService() {
    override fun onMessageReceived(messageEvent: MessageEvent) {
        PhoneCompanionBridge.initialize(applicationContext)
        val payload = String(messageEvent.data, Charsets.UTF_8)
        PhoneCompanionBridge.handleIncomingMessage(messageEvent.path, payload)
    }
}
