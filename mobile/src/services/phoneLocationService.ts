import * as Location from 'expo-location';
import {
  clampSampleRateHz,
  NORMAL_LOW_FREQUENCY_RATE_HZ,
  type TelemetryIngestPayload,
  type TrackingRateMode,
} from '@tracking/shared';

export class PhoneLocationService {
  private subscription: Location.LocationSubscription | null = null;
  private rateMode: TrackingRateMode = 'normal_low_frequency';
  private activeRateHz: number = NORMAL_LOW_FREQUENCY_RATE_HZ;

  getRateState(): { mode: TrackingRateMode; hz: number } {
    return { mode: this.rateMode, hz: this.activeRateHz };
  }

  /**
   * Enables high-frequency event tracking (1–10 Hz based on user profile settings).
   */
  async startWatching(
    sampleRateHz: number,
    onTelemetry: (payload: TelemetryIngestPayload) => void,
  ): Promise<void> {
    this.stopWatching();

    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') {
      throw new Error('Location permission is required to track this device.');
    }

    const clampedHz = clampSampleRateHz(Math.max(1, sampleRateHz));
    const intervalMs = Math.max(100, Math.round(1000 / clampedHz));
    this.rateMode = 'high_frequency';
    this.activeRateHz = clampedHz;

    this.subscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval: intervalMs,
        distanceInterval: 0,
      },
      (loc) => {
        onTelemetry({
          deviceId: 'phone-local-gps',
          deviceName: 'Phone GPS',
          sourceType: 'phone',
          protocol: 'device_gps',
          entityKind: 'person',
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
          altitudeMeters: loc.coords.altitude ?? undefined,
          accuracyMeters: loc.coords.accuracy ?? undefined,
          speedMetersPerSec:
            loc.coords.speed !== null && loc.coords.speed >= 0
              ? loc.coords.speed
              : undefined,
          headingDegrees:
            loc.coords.heading !== null && loc.coords.heading >= 0
              ? loc.coords.heading
              : undefined,
          recordedAt: new Date(loc.timestamp).toISOString(),
        });
      },
    );
  }

  /**
   * Returns the device to normal, lower-frequency standby tracking after an event stops.
   */
  async enterNormalLowFrequencyMode(): Promise<void> {
    this.stopWatching();
    this.rateMode = 'normal_low_frequency';
    this.activeRateHz = NORMAL_LOW_FREQUENCY_RATE_HZ;

    try {
      const perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') return;
      const intervalMs = Math.round(1000 / NORMAL_LOW_FREQUENCY_RATE_HZ); // 5000ms
      this.subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: intervalMs,
          distanceInterval: 25,
        },
        () => {
          // Low-frequency standby keepalive — no high-rate event recording
        },
      );
    } catch {
      // Ignore permission or background watch limitations
    }
  }

  stopWatching(): void {
    this.subscription?.remove();
    this.subscription = null;
    this.rateMode = 'normal_low_frequency';
    this.activeRateHz = NORMAL_LOW_FREQUENCY_RATE_HZ;
  }

  async resolveCurrentLocationName(): Promise<string | null> {
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') return null;
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const places = await Location.reverseGeocodeAsync({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
      });
      const first = places[0];
      if (!first) return null;
      return (
        [first.name, first.city, first.region].filter(Boolean).join(', ') || null
      );
    } catch {
      return null;
    }
  }
}
