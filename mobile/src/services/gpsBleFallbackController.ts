import {
  evaluateGpsSignal,
  GPS_ACCURACY_THRESHOLD_METERS,
  type GpsSignalEvaluation,
  type TelemetryIngestPayload,
  type TrackingSignalMode,
} from '@tracking/shared';

export interface SignalFallbackStatus {
  mode: TrackingSignalMode;
  label: string;
  gpsEvaluation: GpsSignalEvaluation;
  bleConnected: boolean;
}

/**
 * Arbitrates between primary GPS fixes and Bluetooth LE fallback fixes:
 * - Uses GPS whenever GPS signal is strong (fresh and accuracy < 10m).
 * - Automatically falls back to Bluetooth LE whenever GPS signal is weak (>= 10m),
 *   missing accuracy, or stale (> 5s without a fix).
 */
export class GpsBleFallbackController {
  private lastGpsFix: TelemetryIngestPayload | null = null;
  private bleConnected = false;
  private forceBleOnly = false;
  private mode: TrackingSignalMode = 'gps';

  setBleConnected(connected: boolean): SignalFallbackStatus {
    this.bleConnected = connected;
    return this.evaluateStatus();
  }

  setForceBleOnly(force: boolean): SignalFallbackStatus {
    this.forceBleOnly = force;
    return this.evaluateStatus();
  }

  reset(): void {
    this.lastGpsFix = null;
    this.mode = this.forceBleOnly && this.bleConnected ? 'ble_fallback' : 'gps';
  }

  evaluateStatus(nowMs: number = Date.now()): SignalFallbackStatus {
    const gpsEvaluation = evaluateGpsSignal(this.lastGpsFix, nowMs);

    if (this.forceBleOnly && this.bleConnected) {
      this.mode = 'ble_fallback';
      return {
        mode: this.mode,
        label: 'Bluetooth LE (Manual)',
        gpsEvaluation,
        bleConnected: this.bleConnected,
      };
    }

    if (gpsEvaluation.strong) {
      this.mode = 'gps';
      return {
        mode: this.mode,
        label: `GPS Active (${gpsEvaluation.accuracyMeters?.toFixed(1)}m < ${GPS_ACCURACY_THRESHOLD_METERS}m)`,
        gpsEvaluation,
        bleConnected: this.bleConnected,
      };
    }

    if (this.bleConnected) {
      this.mode = 'ble_fallback';
      const detail =
        gpsEvaluation.reason === 'weak_accuracy' &&
        gpsEvaluation.accuracyMeters !== undefined
          ? `GPS weak: ${gpsEvaluation.accuracyMeters.toFixed(1)}m ≥ ${GPS_ACCURACY_THRESHOLD_METERS}m`
          : gpsEvaluation.reason === 'stale'
            ? 'GPS signal lost'
            : `awaiting GPS < ${GPS_ACCURACY_THRESHOLD_METERS}m`;
      return {
        mode: this.mode,
        label: `Bluetooth LE Fallback (${detail})`,
        gpsEvaluation,
        bleConnected: this.bleConnected,
      };
    }

    this.mode = 'gps_weak_no_ble';
    const detail =
      gpsEvaluation.reason === 'weak_accuracy' &&
      gpsEvaluation.accuracyMeters !== undefined
        ? `${gpsEvaluation.accuracyMeters.toFixed(1)}m ≥ ${GPS_ACCURACY_THRESHOLD_METERS}m`
        : gpsEvaluation.reason === 'stale'
          ? 'signal lost'
          : 'acquiring fix';
    return {
      mode: this.mode,
      label: `GPS Weak (${detail}) — Seeking Bluetooth LE Fallback`,
      gpsEvaluation,
      bleConnected: this.bleConnected,
    };
  }

  /**
   * Handles an incoming GPS fix (Phone GPS, Wear OS GPS, or Apple Watch GPS).
   * Returns the payload to emit (or null if suppressed because BLE fallback is active).
   */
  handleGpsFix(
    payload: TelemetryIngestPayload,
    nowMs: number = Date.now(),
  ): {
    emit: TelemetryIngestPayload | null;
    status: SignalFallbackStatus;
    shouldSeekBleFallback: boolean;
  } {
    this.lastGpsFix = {
      ...payload,
      recordedAt: payload.recordedAt ?? new Date(nowMs).toISOString(),
    };

    const status = this.evaluateStatus(nowMs);

    if (this.forceBleOnly && this.bleConnected) {
      return { emit: null, status, shouldSeekBleFallback: false };
    }

    if (status.gpsEvaluation.strong) {
      return {
        emit: {
          ...this.lastGpsFix,
          metadata: {
            ...this.lastGpsFix.metadata,
            signalSource: 'gps',
          },
        },
        status,
        shouldSeekBleFallback: false,
      };
    }

    // GPS signal is weak (>= 10m) or missing accuracy:
    // If Bluetooth LE is connected, suppress weak GPS and let BLE drive tracking cleanly.
    if (this.bleConnected) {
      return {
        emit: null,
        status,
        shouldSeekBleFallback: false,
      };
    }

    // No BLE device connected yet: request automatic BLE fallback scan, while still
    // preserving the weak GPS fix as a last-resort backup so track recording isn't blank.
    return {
      emit: {
        ...this.lastGpsFix,
        metadata: {
          ...this.lastGpsFix.metadata,
          signalSource: 'gps_weak_fallback_pending',
        },
      },
      status,
      shouldSeekBleFallback: true,
    };
  }

  /**
   * Handles an incoming Bluetooth LE fix (BLE GNSS / LNS receiver).
   * Emits the BLE fix whenever GPS signal is weak (>= 10m), stale, or absent,
   * or when Bluetooth LE is manually selected.
   */
  handleBleFix(
    payload: TelemetryIngestPayload,
    nowMs: number = Date.now(),
  ): {
    emit: TelemetryIngestPayload | null;
    status: SignalFallbackStatus;
  } {
    this.bleConnected = true;
    const status = this.evaluateStatus(nowMs);

    if (!this.forceBleOnly && status.gpsEvaluation.strong) {
      // Primary GPS is strong (< 10m) — keep using GPS and hold BLE on standby
      return { emit: null, status };
    }

    return {
      emit: {
        ...payload,
        metadata: {
          ...payload.metadata,
          signalSource: 'bluetooth_le_fallback',
          fallbackReason: status.gpsEvaluation.reason,
        },
      },
      status,
    };
  }
}
