import { BleManager, type Device, type Subscription } from 'react-native-ble-plx';
import { toByteArray } from 'base64-js';
import {
  clampSampleRateHz,
  computeRetryBackoffMs,
  type TelemetryIngestPayload,
} from '@tracking/shared';
import { parseBleLocationAndSpeed, parseNmeaSentence } from './nmeaParser';

export const BLE_LNS_SERVICE_UUID = '00001819-0000-1000-8000-00805f9b34fb';
export const BLE_LNS_LOCATION_SPEED_UUID = '00002a67-0000-1000-8000-00805f9b34fb';

// Nordic UART Service (NUS) used by external BLE GNSS receivers streaming live NMEA-0183
export const BLE_NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const BLE_NUS_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export interface DiscoveredBleDevice {
  id: string;
  name: string;
  rssi: number | null;
}

export class BleGpsService {
  private manager: BleManager | null = null;
  private activeSub: Subscription | null = null;
  private disconnectSub: Subscription | null = null;
  private connectedDevice: Device | null = null;
  private simulatorTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manualDisconnect = false;
  private lastTarget: {
    deviceId: string;
    onTelemetry: (payload: TelemetryIngestPayload) => void;
    onError: (msg: string) => void;
  } | null = null;
  private nmeaBuffer = '';

  private getManager(): BleManager {
    if (!this.manager) {
      this.manager = new BleManager();
    }
    return this.manager;
  }

  startScan(
    onDiscovered: (device: DiscoveredBleDevice) => void,
    onError: (msg: string) => void,
  ): void {
    try {
      const manager = this.getManager();
      manager.startDeviceScan(
        [BLE_LNS_SERVICE_UUID, BLE_NUS_SERVICE_UUID],
        { allowDuplicates: false },
        (error, device) => {
          if (error) {
            onError(error.message);
            return;
          }
          if (device) {
            onDiscovered({
              id: device.id,
              name: device.name ?? device.localName ?? 'BLE GNSS Receiver',
              rssi: device.rssi,
            });
          }
        },
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to start BLE scan');
    }
  }

  stopScan(): void {
    this.manager?.stopDeviceScan();
  }

  /**
   * Scans briefly for nearby Bluetooth LE location/GNSS devices and automatically
   * connects to the strongest-RSSI match for seamless GPS-weak fallback.
   */
  async autoConnectBestAvailable(
    onTelemetry: (payload: TelemetryIngestPayload) => void,
    onError: (msg: string) => void,
    scanDurationMs = 6000,
  ): Promise<{ deviceId: string; deviceName: string } | null> {
    if (this.connectedDevice) {
      return {
        deviceId: this.connectedDevice.id,
        deviceName: this.connectedDevice.name ?? 'Bluetooth GNSS',
      };
    }

    const candidates = new Map<string, DiscoveredBleDevice>();
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.stopScan();
        resolve();
      };

      const timer = setTimeout(finish, scanDurationMs);
      this.startScan(
        (dev) => {
          const prev = candidates.get(dev.id);
          if (!prev || (dev.rssi ?? -999) > (prev.rssi ?? -999)) {
            candidates.set(dev.id, dev);
          }
        },
        (err) => {
          clearTimeout(timer);
          onError(err);
          finish();
        },
      );
    });

    const sorted = Array.from(candidates.values()).sort(
      (a, b) => (b.rssi ?? -999) - (a.rssi ?? -999),
    );
    const best = sorted[0];
    if (!best) return null;

    return this.connectAndStream(best.id, onTelemetry, onError);
  }

  async connectAndStream(
    deviceId: string,
    onTelemetry: (payload: TelemetryIngestPayload) => void,
    onError: (msg: string) => void,
  ): Promise<{ deviceId: string; deviceName: string }> {
    this.stopScan();
    await this.disconnect();
    this.manualDisconnect = false;
    this.reconnectAttempt = 0;
    this.lastTarget = { deviceId, onTelemetry, onError };
    return this.openBleStream(deviceId, onTelemetry, onError);
  }

  private scheduleBleReconnect(): void {
    if (this.manualDisconnect || !this.lastTarget || this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(this.reconnectAttempt, 2000, 10_000);
    const target = this.lastTarget;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect) return;
      void this.openBleStream(
        target.deviceId,
        target.onTelemetry,
        target.onError,
      ).catch(() => {
        this.scheduleBleReconnect();
      });
    }, delayMs);
  }

  private async openBleStream(
    deviceId: string,
    onTelemetry: (payload: TelemetryIngestPayload) => void,
    onError: (msg: string) => void,
  ): Promise<{ deviceId: string; deviceName: string }> {
    const manager = this.getManager();
    const device = await manager.connectToDevice(deviceId);
    await device.discoverAllServicesAndCharacteristics();
    this.connectedDevice = device;
    this.reconnectAttempt = 0;

    this.disconnectSub?.remove();
    this.disconnectSub = device.onDisconnected(() => {
      this.activeSub?.remove();
      this.activeSub = null;
      this.connectedDevice = null;
      if (!this.manualDisconnect) {
        onError('BLE GNSS disconnected — reconnecting...');
        this.scheduleBleReconnect();
      }
    });

    const deviceName = device.name ?? 'Bluetooth GNSS';
    const services = await device.services();
    const hasLns = services.some((s) => s.uuid.toLowerCase() === BLE_LNS_SERVICE_UUID);

    if (hasLns) {
      this.activeSub = device.monitorCharacteristicForService(
        BLE_LNS_SERVICE_UUID,
        BLE_LNS_LOCATION_SPEED_UUID,
        (err, char) => {
          if (err) {
            onError(err.message);
            return;
          }
          if (!char?.value) return;
          const bytes = toByteArray(char.value);
          const fix = parseBleLocationAndSpeed(bytes);
          if (!fix) return;
          onTelemetry({
            deviceId: device.id,
            deviceName,
            sourceType: 'ble_gnss',
            protocol: 'gatt_lns',
            entityKind: 'person',
            ...fix,
            recordedAt: new Date().toISOString(),
          });
        },
      );
      return { deviceId: device.id, deviceName };
    }

    this.activeSub = device.monitorCharacteristicForService(
      BLE_NUS_SERVICE_UUID,
      BLE_NUS_TX_CHAR_UUID,
      (err, char) => {
        if (err) {
          onError(err.message);
          return;
        }
        if (!char?.value) return;
        const bytes = toByteArray(char.value);
        const chunk = String.fromCharCode(...bytes);
        this.nmeaBuffer += chunk;
        const lines = this.nmeaBuffer.split(/\r?\n/);
        this.nmeaBuffer = lines.pop() ?? '';

        for (const line of lines) {
          const fix = parseNmeaSentence(line);
          if (fix) {
            onTelemetry({
              deviceId: device.id,
              deviceName,
              sourceType: 'ble_gnss',
              protocol: 'nmea_ble',
              entityKind: 'person',
              ...fix,
              recordedAt: new Date().toISOString(),
            });
          }
        }
      },
    );

    return { deviceId: device.id, deviceName };
  }

  /**
   * Simulates live GPS coordinates at the configured sample rate (1Hz - 10Hz).
   */
  startSimulator(
    onTelemetry: (payload: TelemetryIngestPayload) => void,
    sampleRateHz = 1,
    baseLat = 37.7749,
    baseLon = -122.4194,
  ): void {
    this.stopSimulator();
    const clampedHz = clampSampleRateHz(sampleRateHz);
    const intervalMs = Math.max(100, Math.round(1000 / clampedHz));
    let step = 0;

    this.simulatorTimer = setInterval(() => {
      step += 1;
      const angle = ((step * 6) / clampedHz) * (Math.PI / 180);
      const radius = 0.0018;
      onTelemetry({
        deviceId: 'sim-ble-gnss-01',
        deviceName: 'Sim BLE GNSS (NMEA)',
        sourceType: 'simulator',
        protocol: 'simulator',
        entityKind: 'person',
        latitude: baseLat + Math.sin(angle) * radius,
        longitude: baseLon + Math.cos(angle) * radius,
        speedMetersPerSec: 3.6,
        headingDegrees: Math.round(((step * 6) / clampedHz) % 360),
        satellites: 12,
        hdop: 0.7,
        accuracyMeters: 1.5,
        batteryPercent: 92,
        recordedAt: new Date().toISOString(),
      });
    }, intervalMs);
  }

  stopSimulator(): void {
    if (this.simulatorTimer) {
      clearInterval(this.simulatorTimer);
      this.simulatorTimer = null;
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.lastTarget = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.disconnectSub?.remove();
    this.disconnectSub = null;
    this.activeSub?.remove();
    this.activeSub = null;
    this.nmeaBuffer = '';
    if (this.connectedDevice) {
      try {
        await this.connectedDevice.cancelConnection();
      } catch {
        // Ignore already disconnected errors
      }
      this.connectedDevice = null;
    }
  }
}
