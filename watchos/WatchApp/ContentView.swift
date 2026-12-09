import SwiftUI

struct ContentView: View {
    @StateObject private var manager = WatchTrackingManager()

    var body: some View {
        VStack(spacing: 10) {
            Text(manager.isTracking ? "Apple Watch Live" : "Tracking Idle")
                .font(.headline)

            Text(manager.lastCoordinateText)
                .font(.caption2)
                .foregroundStyle(.secondary)

            Button(manager.isTracking ? "Stop" : "Start") {
                if manager.isTracking {
                    manager.stopTracking()
                } else {
                    manager.startTracking()
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(manager.isTracking ? .red : .blue)

            Button("Rate: \(Int(manager.sampleRateHz)) Hz") {
                if manager.sampleRateHz == 1 {
                    manager.sampleRateHz = 5
                } else if manager.sampleRateHz == 5 {
                    manager.sampleRateHz = 10
                } else {
                    manager.sampleRateHz = 1
                }
            }
            .font(.caption)
        }
        .padding()
    }
}
