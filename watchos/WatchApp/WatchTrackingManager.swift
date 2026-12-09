import Foundation
import CoreLocation
import WatchConnectivity
import WatchKit

@MainActor
final class WatchTrackingManager: NSObject, ObservableObject, CLLocationManagerDelegate, WCSessionDelegate {
    @Published var isTracking = false
    @Published var lastCoordinateText = "No fix yet"
    /// Apple Watch hardware GPS is limited to 1 Hz; the iOS companion app applies a 10 Hz Kalman filter for interpolation.
    private let maxWatchGpsRateHz: Double = 1.0
    @Published var sampleRateHz: Double = 1.0

    private let locationManager = CLLocationManager()
    private var lastSentAt: Date = .distantPast

    override init() {
        super.init()
        locationManager.delegate = self
        locationManager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        locationManager.distanceFilter = kCLDistanceFilterNone
        locationManager.allowsBackgroundLocationUpdates = true

        if WCSession.isSupported() {
            WCSession.default.delegate = self
            WCSession.default.activate()
        }
    }

    func startTracking() {
        locationManager.requestAlwaysAuthorization()
        locationManager.startUpdatingLocation()
        isTracking = true
    }

    func stopTracking() {
        locationManager.stopUpdatingLocation()
        isTracking = false
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last else { return }
        Task { @MainActor in
            let effectiveHz = max(0.1, min(maxWatchGpsRateHz, sampleRateHz))
            let minInterval = 1.0 / effectiveHz
            let now = Date()
            guard now.timeIntervalSince(lastSentAt) >= minInterval else { return }
            lastSentAt = now

            lastCoordinateText = String(format: "%.5f, %.5f", latest.coordinate.latitude, latest.coordinate.longitude)

            let payload: [String: Any] = [
                "deviceId": "apple-watch-\(WKInterfaceDevice.current().identifierForVendor?.uuidString ?? "paired")",
                "deviceName": WKInterfaceDevice.current().name,
                "sourceType": "apple_watch",
                "protocol": "watch_connectivity",
                "entityKind": "person",
                "latitude": latest.coordinate.latitude,
                "longitude": latest.coordinate.longitude,
                "altitudeMeters": latest.altitude,
                "accuracyMeters": max(0, latest.horizontalAccuracy),
                "speedMetersPerSec": max(0, latest.speed),
                "headingDegrees": latest.course >= 0 ? latest.course : 0,
                "recordedAt": ISO8601DateFormatter().string(from: latest.timestamp)
            ]

            if WCSession.default.isReachable {
                WCSession.default.sendMessage(payload, replyHandler: nil, errorHandler: nil)
            } else {
                WCSession.default.transferUserInfo(payload)
            }
        }
    }

    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {}
}
