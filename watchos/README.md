# Apple Watch Companion (`watchOS`)

SwiftUI + `WatchConnectivity` + `CoreLocation` companion target for Apple Watch paired with the iOS app in `../mobile`.

## How It Works

1. `WatchTrackingManager.swift` starts `CLLocationManager` (`kCLLocationAccuracyBestForNavigation`, `allowsBackgroundLocationUpdates = true`).
2. Each GPS fix is tagged with `sourceType = "apple_watch"` and `protocol = "watch_connectivity"` and sent to the paired iPhone via `WCSession.default.sendMessage(...)` (or `transferUserInfo` when backgrounded).
3. On the iPhone side, `mobile/src/services/appleWatchBridge.ts` listens for `appleWatchLocationUpdate` events from the native `AppleWatchTrackingBridge` module, stores each sample locally while tracking is active, and streams/batches to the MongoDB GIS backend.
