import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { TelemetryIngestPayload } from '@tracking/shared';

interface AppleWatchNativeModule {
  isPaired?: () => Promise<boolean>;
  startWatchTracking?: (sampleRateHz?: number) => Promise<void>;
  stopWatchTracking?: () => Promise<void>;
}

const AppleWatchModule = NativeModules.AppleWatchTrackingBridge as
  | AppleWatchNativeModule
  | undefined;

/**
 * Bridges iOS WatchConnectivity (WCSession) telemetry from the watchos/ companion app
 * into the React Native tracking pipeline.
 */
export function subscribeAppleWatchRelay(
  onTelemetry: (payload: TelemetryIngestPayload) => void,
): () => void {
  if (Platform.OS !== 'ios' || !AppleWatchModule) {
    return () => {};
  }

  const emitter = new NativeEventEmitter(AppleWatchModule as never);
  const sub = emitter.addListener(
    'appleWatchLocationUpdate',
    (event: TelemetryIngestPayload) => {
      onTelemetry({
        ...event,
        sourceType: 'apple_watch',
        protocol: 'watch_connectivity',
        entityKind: event.entityKind ?? 'person',
      });
    },
  );

  return () => sub.remove();
}

export function isAppleWatchBridgeAvailable(): boolean {
  return Platform.OS === 'ios' && Boolean(AppleWatchModule);
}

export function getAppleWatchTransportMode(): string {
  if (Platform.OS === 'ios') {
    return AppleWatchModule
      ? 'WatchConnectivity (WCSession) Live Bridge'
      : 'Apple Watch Companion (watchos/ Ready)';
  }
  return 'Not supported on Android (use Wear OS or BLE GNSS)';
}
