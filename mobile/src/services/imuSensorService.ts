import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { ImuSample } from '@tracking/shared';

interface ImuNativeModule {
  startImu?: (rateHz: number) => Promise<boolean>;
  stopImu?: () => Promise<void>;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

const ImuModule = NativeModules.ImuSensorBridge as ImuNativeModule | undefined;

/**
 * Streams 10 Hz world-frame (ENU) linear acceleration + compass heading from
 * native device IMU sensors (linear accelerometer + rotation vector) into the
 * 10 Hz Kalman filter interpolator. Gracefully degrades to a no-op if the
 * platform/device has no native IMU bridge.
 */
export class ImuSensorService {
  private sub: { remove: () => void } | null = null;
  private running = false;

  isAvailable(): boolean {
    return Platform.OS === 'android' && Boolean(ImuModule?.startImu);
  }

  async start(
    rateHz: number,
    onSample: (sample: ImuSample) => void,
  ): Promise<boolean> {
    this.stop();
    if (!ImuModule?.startImu) {
      return false;
    }

    try {
      const emitter = new NativeEventEmitter(ImuModule as never);
      this.sub = emitter.addListener('imuSensorSample', (raw: ImuSample) => {
        if (
          typeof raw?.timestampMs === 'number' &&
          typeof raw?.accelEastMps2 === 'number' &&
          typeof raw?.accelNorthMps2 === 'number'
        ) {
          onSample(raw);
        }
      });
      const started = await ImuModule.startImu(Math.max(1, Math.min(20, rateHz)));
      this.running = Boolean(started);
      if (!this.running) {
        this.sub.remove();
        this.sub = null;
      }
      return this.running;
    } catch {
      this.stop();
      return false;
    }
  }

  stop(): void {
    this.sub?.remove();
    this.sub = null;
    if (this.running && ImuModule?.stopImu) {
      void ImuModule.stopImu().catch(() => {});
    }
    this.running = false;
  }
}
