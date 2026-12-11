import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MapView, { Marker, Polygon } from 'react-native-maps';
import type {
  GeofenceAlertEvent,
  GeofenceDefinition,
  NearbyDeviceResult,
  TrackedDeviceSnapshot,
} from '@tracking/shared';

interface LiveMapPanelProps {
  devices: TrackedDeviceSnapshot[];
  geofences: GeofenceDefinition[];
  alerts: GeofenceAlertEvent[];
  nearbyResults: NearbyDeviceResult[];
  onRefresh: () => void;
  onQueryNearby: (lon: number, lat: number) => void;
}

const DEFAULT_REGION = {
  latitude: 37.7749,
  longitude: -122.4194,
  latitudeDelta: 0.025,
  longitudeDelta: 0.025,
};

export function LiveMapPanel({
  devices,
  geofences,
  alerts,
  nearbyResults,
  onRefresh,
  onQueryNearby,
}: LiveMapPanelProps) {
  const firstGeoDevice = devices.find((d) => Boolean(d.location?.coordinates));
  const initialRegion = firstGeoDevice?.location
    ? {
        latitude: firstGeoDevice.location.coordinates[1],
        longitude: firstGeoDevice.location.coordinates[0],
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
      }
    : DEFAULT_REGION;

  return (
    <View style={styles.container}>
      <View style={styles.mapWrapper}>
        <MapView style={styles.map} initialRegion={initialRegion}>
          {devices.map((device) => {
            if (!device.location?.coordinates) return null;
            const [lon, lat] = device.location.coordinates;
            return (
              <Marker
                key={device.deviceId}
                coordinate={{ latitude: lat, longitude: lon }}
                title={`${device.deviceName} (${device.source ?? device.sourceType})`}
                description={`Entity: ${device.entityId} • Acc: ${device.accuracyMeters ?? '?'}m`}
                pinColor={device.sourceType === 'wear_os' ? '#38bdf8' : '#34d399'}
              />
            );
          })}

          {geofences.map((gf) => {
            const outerRing = gf.geometry.coordinates[0] ?? [];
            const coords = outerRing.map(([lon, lat]) => ({
              latitude: lat,
              longitude: lon,
            }));
            if (coords.length < 3) return null;
            return (
              <Polygon
                key={gf.id}
                coordinates={coords}
                strokeColor="#f59e0b"
                fillColor="rgba(245, 158, 11, 0.16)"
                strokeWidth={2}
              />
            );
          })}
        </MapView>

        <View style={styles.mapActions}>
          <TouchableOpacity style={styles.pillButton} onPress={onRefresh}>
            <Text style={styles.pillButtonText}>Refresh</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.pillButton}
            onPress={() =>
              onQueryNearby(initialRegion.longitude, initialRegion.latitude)
            }
          >
            <Text style={styles.pillButtonText}>GIS Nearby (2km)</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView style={styles.feed} contentContainerStyle={styles.feedContent}>
        {alerts.length > 0 && (
          <View style={styles.alertBanner}>
            <Text style={styles.alertTitle}>Latest Geofence Alert</Text>
            <Text style={styles.alertBody}>
              {alerts[0].deviceId} entered "{alerts[0].geofenceName}" at{' '}
              {new Date(alerts[0].triggeredAt).toLocaleTimeString()}
            </Text>
          </View>
        )}

        <Text style={styles.sectionTitle}>
          Active Devices ({devices.length})
        </Text>

        {devices.length === 0 ? (
          <Text style={styles.emptyText}>
            No devices tracked yet. Open the Devices tab to pair BLE GPS, connect
            Wear OS, or start the simulator.
          </Text>
        ) : (
          devices.map((device) => {
            const coordsText = device.location?.coordinates
              ? `${device.location.coordinates[1].toFixed(6)}, ${device.location.coordinates[0].toFixed(6)}`
              : typeof device.x === 'number' && typeof device.y === 'number' && typeof device.z === 'number'
                ? `X:${device.x.toFixed(2)} Y:${device.y.toFixed(2)} Z:${device.z.toFixed(2)}m`
                : 'No coordinates';
            return (
              <View key={device.deviceId} style={styles.card}>
                <View style={styles.cardRow}>
                  <Text style={styles.cardTitle}>{device.deviceName}</Text>
                  <Text style={styles.badge}>{device.source ?? device.sourceType}</Text>
                </View>
                <Text style={styles.cardMeta}>
                  {coordsText} • {device.entityKind} (
                  {device.entityId})
                </Text>
                <Text style={styles.cardMeta}>
                  Speed:{' '}
                  {device.speedMetersPerSec !== undefined
                    ? `${device.speedMetersPerSec.toFixed(1)} m/s`
                    : 'n/a'}{' '}
                  • Satellites: {device.satellites ?? 'n/a'} • Updated:{' '}
                  {new Date(device.updatedAt).toLocaleTimeString()}
                </Text>
              </View>
            );
          })
        )}

        {nearbyResults.length > 0 && (
          <View style={styles.nearbySection}>
            <Text style={styles.sectionTitle}>
              MongoDB GIS $geoNear Results ({nearbyResults.length})
            </Text>
            {nearbyResults.map((item) => (
              <Text key={item.device.deviceId} style={styles.cardMeta}>
                • {item.device.deviceName}: {Math.round(item.distanceMeters)}m away
              </Text>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a' },
  mapWrapper: { height: 280, position: 'relative' },
  map: { flex: 1 },
  mapActions: {
    position: 'absolute',
    bottom: 12,
    right: 12,
    flexDirection: 'row',
    gap: 8,
  },
  pillButton: {
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderColor: '#38bdf8',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  pillButtonText: { color: '#e2e8f0', fontSize: 12, fontWeight: '600' },
  feed: { flex: 1 },
  feedContent: { padding: 16, gap: 10 },
  sectionTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  emptyText: { color: '#94a3b8', fontSize: 13, lineHeight: 19 },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#334155',
    gap: 4,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '700' },
  badge: {
    color: '#38bdf8',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  cardMeta: { color: '#cbd5e1', fontSize: 12 },
  alertBanner: {
    backgroundColor: 'rgba(245, 158, 11, 0.15)',
    borderColor: '#f59e0b',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  alertTitle: { color: '#fbbf24', fontWeight: '700', fontSize: 13 },
  alertBody: { color: '#fde68a', fontSize: 12, marginTop: 2 },
  nearbySection: {
    marginTop: 8,
    padding: 12,
    backgroundColor: '#1e293b',
    borderRadius: 10,
    gap: 4,
  },
});
