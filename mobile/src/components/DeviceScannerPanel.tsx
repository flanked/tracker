import React from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  formatSourceLabel,
  GPS_ACCURACY_THRESHOLD_METERS,
  type ActiveDeviceMetadata,
  type DeviceSourceType,
} from '@tracking/shared';
import type { DiscoveredBleDevice } from '../services/bleGpsService';
import type { SignalFallbackStatus } from '../services/gpsBleFallbackController';
import { getAppleWatchTransportMode } from '../services/appleWatchBridge';
import { getWearOsTransportMode } from '../services/wearOsBridge';

interface DeviceScannerPanelProps {
  activeDevice: ActiveDeviceMetadata;
  signalStatus?: SignalFallbackStatus;
  scanning: boolean;
  discoveredDevices: DiscoveredBleDevice[];
  connectedBleId: string | null;
  lastError: string | null;
  onSelectSource: (source: DeviceSourceType) => void;
  onToggleScan: () => void;
  onConnectBle: (deviceId: string) => void;
  onDisconnectBle: () => void;
}

export function DeviceScannerPanel({
  activeDevice,
  signalStatus,
  scanning,
  discoveredDevices,
  connectedBleId,
  lastError,
  onSelectSource,
  onToggleScan,
  onConnectBle,
  onDisconnectBle,
}: DeviceScannerPanelProps) {
  const isAndroid = Platform.OS === 'android';

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <Text style={styles.title}>Select Active Tracking Source</Text>
        <Text style={styles.subtitle}>
          Currently selected: {activeDevice.deviceName} (
          {formatSourceLabel(activeDevice.sourceType)})
        </Text>
        <Text style={styles.fallbackRuleNote}>
          Auto signal rule: uses GPS whenever accuracy &lt;{' '}
          {GPS_ACCURACY_THRESHOLD_METERS}m; falls back to Bluetooth LE when GPS
          is weak or lost.
          {signalStatus ? `\nLive status: ${signalStatus.label}` : ''}
        </Text>

        <View style={styles.sourceList}>
          {isAndroid ? (
            <TouchableOpacity
              style={[
                styles.sourceItem,
                activeDevice.sourceType === 'wear_os' && styles.sourceItemActive,
              ]}
              onPress={() => onSelectSource('wear_os')}
            >
              <Text style={styles.sourceName}>Wear OS Watch (Android)</Text>
              <Text style={styles.sourceMeta}>
                {getWearOsTransportMode()} • 1 Hz GPS + 10 Hz Kalman interpolation
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[
                styles.sourceItem,
                activeDevice.sourceType === 'apple_watch' && styles.sourceItemActive,
              ]}
              onPress={() => onSelectSource('apple_watch')}
            >
              <Text style={styles.sourceName}>Apple Watch (iOS)</Text>
              <Text style={styles.sourceMeta}>
                {getAppleWatchTransportMode()} • 1 Hz GPS + 10 Hz Kalman interpolation
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[
              styles.sourceItem,
              activeDevice.sourceType === 'phone' && styles.sourceItemActive,
            ]}
            onPress={() => onSelectSource('phone')}
          >
            <Text style={styles.sourceName}>Phone Internal GPS</Text>
            <Text style={styles.sourceMeta}>
              1 Hz device GPS + 10 Hz Kalman &amp; IMU fusion (with BLE fallback)
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.sourceItem,
              activeDevice.sourceType === 'simulator' && styles.sourceItemActive,
            ]}
            onPress={() => onSelectSource('simulator')}
          >
            <Text style={styles.sourceName}>GPS Simulator</Text>
            <Text style={styles.sourceMeta}>
              Synthetic 1 Hz – 10 Hz circular route for testing without hardware
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.title}>Bluetooth GNSS (Live NMEA)</Text>
          <TouchableOpacity style={styles.actionBtn} onPress={onToggleScan}>
            <Text style={styles.actionBtnText}>
              {scanning ? 'Stop Scan' : 'Scan BLE'}
            </Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.body}>
          Connect to external Bluetooth GNSS receivers streaming native 10 Hz
          NMEA-0183 ($GNGGA / $GNRMC) over Nordic UART Service or Bluetooth SIG
          Location &amp; Navigation (0x1819).
        </Text>

        {lastError && <Text style={styles.errorText}>{lastError}</Text>}

        {connectedBleId && (
          <View style={styles.connectedRow}>
            <Text style={styles.connectedText}>Connected: {connectedBleId}</Text>
            <TouchableOpacity onPress={onDisconnectBle}>
              <Text style={styles.disconnectText}>Disconnect</Text>
            </TouchableOpacity>
          </View>
        )}

        {discoveredDevices.length === 0 ? (
          <Text style={styles.sourceMeta}>
            No Bluetooth GNSS receivers discovered yet. Tap "Scan BLE" on a
            physical device to pair.
          </Text>
        ) : (
          discoveredDevices.map((dev) => (
            <TouchableOpacity
              key={dev.id}
              style={styles.deviceRow}
              onPress={() => onConnectBle(dev.id)}
            >
              <View>
                <Text style={styles.sourceName}>{dev.name}</Text>
                <Text style={styles.sourceMeta}>
                  {dev.id} • RSSI {dev.rssi ?? '?'} dBm
                </Text>
              </View>
              <Text style={styles.connectLabel}>
                {connectedBleId === dev.id ? 'Active' : 'Connect'}
              </Text>
            </TouchableOpacity>
          ))
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#020617' },
  content: { padding: 16, gap: 14 },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 14,
    padding: 15,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: { color: '#f8fafc', fontSize: 15, fontWeight: '800' },
  subtitle: { color: '#38bdf8', fontSize: 12, fontWeight: '600' },
  fallbackRuleNote: {
    color: '#7dd3fc',
    fontSize: 11,
    lineHeight: 16,
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
    borderRadius: 8,
    padding: 8,
  },
  body: { color: '#cbd5e1', fontSize: 12, lineHeight: 18 },
  sourceList: { gap: 8 },
  sourceItem: {
    backgroundColor: '#1e293b',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#334155',
    gap: 3,
  },
  sourceItemActive: {
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
  },
  sourceName: { color: '#f8fafc', fontSize: 14, fontWeight: '700' },
  sourceMeta: { color: '#94a3b8', fontSize: 12 },
  actionBtn: {
    backgroundColor: '#0284c7',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actionBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 12 },
  errorText: { color: '#f87171', fontSize: 12 },
  connectedRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: 'rgba(52, 211, 153, 0.12)',
    padding: 10,
    borderRadius: 8,
  },
  connectedText: { color: '#34d399', fontSize: 12, fontWeight: '600' },
  disconnectText: { color: '#f87171', fontSize: 12, fontWeight: '700' },
  deviceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#334155',
  },
  connectLabel: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
});
