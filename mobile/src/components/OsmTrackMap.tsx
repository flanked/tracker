import React, { useMemo, useState } from 'react';
import {
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  buildTrackHeatmapCells,
  getUserInitials,
  heatmapIntensityToColor,
  MAX_LIVE_POSITION_USERS,
  MAX_MAPPED_USERS,
  TRACK_COLORS,
  type MapLayerMode,
  type PositionHistorySample,
  type SessionParticipantTrack,
} from '@tracking/shared';

interface OsmTrackMapProps {
  tracks: SessionParticipantTrack[];
  trackColorMap: Record<string, string>;
  layerMode: MapLayerMode;
  cursorMs: number | null;
  isLiveMode?: boolean;
  isActiveSession: boolean;
  selectedParticipantId: string | null;
  onSelectParticipant: (userId: string) => void;
}

const TILE_SIZE = 256;

function latLonToWorldPx(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const scale = Math.pow(2, zoom) * TILE_SIZE;
  const x = ((lon + 180) / 360) * scale;
  const latRad = (clampedLat * Math.PI) / 180;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  return { x, y };
}

function findSampleAtTimestamp(
  samples: PositionHistorySample[],
  targetMs: number,
): PositionHistorySample | null {
  if (samples.length === 0) return null;
  let chosen = samples[0];
  for (const s of samples) {
    if (new Date(s.recordedAt).getTime() <= targetMs) {
      chosen = s;
    } else {
      break;
    }
  }
  return chosen;
}

function downsampleSamples(
  samples: PositionHistorySample[],
  maxPoints: number,
): PositionHistorySample[] {
  if (samples.length <= maxPoints) return samples;
  const step = (samples.length - 1) / (maxPoints - 1);
  const out: PositionHistorySample[] = [];
  for (let i = 0; i < maxPoints; i += 1) {
    out.push(samples[Math.round(i * step)]);
  }
  return out;
}

/**
 * Cross-platform OpenStreetMap tile + GeoJSON overlay map renderer (zero Google Maps API key needed).
 * Renders real OSM tiles, track polylines, thermal heat graph cells, and timeline markers.
 */
export function OsmTrackMap({
  tracks,
  trackColorMap,
  layerMode,
  cursorMs,
  isLiveMode = false,
  isActiveSession,
  selectedParticipantId,
  onSelectParticipant,
}: OsmTrackMapProps) {
  const [size, setSize] = useState({ width: 380, height: 260 });
  const [zoomOffset, setZoomOffset] = useState(0);

  const mappedTracks = useMemo(
    () =>
      tracks.slice(
        0,
        layerMode === 'positions' ? MAX_LIVE_POSITION_USERS : MAX_MAPPED_USERS,
      ),
    [tracks, layerMode],
  );

  const viewport = useMemo(() => {
    const allCoords: Array<[number, number]> = [];
    for (const track of mappedTracks) {
      for (const s of track.samples) {
        if (!s.location?.coordinates) continue;
        allCoords.push([s.location.coordinates[1], s.location.coordinates[0]]);
      }
    }

    if (allCoords.length === 0) {
      const zoom = Math.max(2, Math.min(18, 13 + zoomOffset));
      return { centerLat: 43.6386, centerLon: -79.3822, zoom };
    }

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const [lat, lon] of allCoords) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }

    const centerLat = (minLat + maxLat) / 2;
    const centerLon = (minLon + maxLon) / 2;

    let bestZoom = 17;
    const padW = Math.max(80, size.width - 72);
    const padH = Math.max(80, size.height - 72);

    for (let z = 18; z >= 4; z -= 1) {
      const nw = latLonToWorldPx(maxLat, minLon, z);
      const se = latLonToWorldPx(minLat, maxLon, z);
      const spanX = Math.abs(se.x - nw.x);
      const spanY = Math.abs(se.y - nw.y);
      if (spanX <= padW && spanY <= padH) {
        bestZoom = z;
        break;
      }
    }

    const zoom = Math.max(3, Math.min(18, bestZoom + zoomOffset));
    return { centerLat, centerLon, zoom };
  }, [mappedTracks, size.width, size.height, zoomOffset]);

  const centerPx = useMemo(
    () => latLonToWorldPx(viewport.centerLat, viewport.centerLon, viewport.zoom),
    [viewport],
  );

  const originX = centerPx.x - size.width / 2;
  const originY = centerPx.y - size.height / 2;

  const project = (lat: number, lon: number) => {
    const p = latLonToWorldPx(lat, lon, viewport.zoom);
    return { x: p.x - originX, y: p.y - originY };
  };

  const tiles = useMemo(() => {
    const maxTile = Math.pow(2, viewport.zoom);
    const startX = Math.floor(originX / TILE_SIZE);
    const endX = Math.floor((originX + size.width) / TILE_SIZE);
    const startY = Math.floor(originY / TILE_SIZE);
    const endY = Math.floor((originY + size.height) / TILE_SIZE);

    const list: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let tx = startX; tx <= endX; tx += 1) {
      for (let ty = startY; ty <= endY; ty += 1) {
        if (ty < 0 || ty >= maxTile) continue;
        const wrappedX = ((tx % maxTile) + maxTile) % maxTile;
        list.push({
          key: `${viewport.zoom}-${tx}-${ty}`,
          url: `https://tile.openstreetmap.org/${viewport.zoom}/${wrappedX}/${ty}.png`,
          left: tx * TILE_SIZE - originX,
          top: ty * TILE_SIZE - originY,
        });
      }
    }
    return list;
  }, [viewport.zoom, originX, originY, size.width, size.height]);

  const heatmapCells = useMemo(() => {
    if (layerMode !== 'heatmap') return [];
    return buildTrackHeatmapCells(mappedTracks, 10);
  }, [layerMode, mappedTracks]);

  return (
    <View
      style={styles.canvas}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) setSize({ width, height });
      }}
    >
      {/* OpenStreetMap Base Tiles */}
      {tiles.map((tile) => (
        <Image
          key={tile.key}
          source={{
            uri: tile.url,
            headers: { 'User-Agent': 'TrackingMobileApp/0.1 (dev)' },
          }}
          style={[
            styles.tile,
            { left: tile.left, top: tile.top, width: TILE_SIZE, height: TILE_SIZE },
          ]}
        />
      ))}

      {/* Subtle dark tint so neon tracks & heatmap glow cleanly */}
      <View pointerEvents="none" style={styles.mapTint} />

      {/* Heat Graph Layer */}
      {layerMode === 'heatmap' &&
        heatmapCells.map((cell, idx) => {
          const pt = project(cell.latitude, cell.longitude);
          const colors = heatmapIntensityToColor(cell.intensity);
          const outerSize = 18 + cell.intensity * 26;
          const innerSize = 8 + cell.intensity * 12;
          return (
            <React.Fragment key={`heat-${idx}`}>
              <View
                pointerEvents="none"
                style={[
                  styles.heatBlob,
                  {
                    left: pt.x - outerSize / 2,
                    top: pt.y - outerSize / 2,
                    width: outerSize,
                    height: outerSize,
                    borderRadius: outerSize / 2,
                    backgroundColor: colors.fill,
                  },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.heatBlob,
                  {
                    left: pt.x - innerSize / 2,
                    top: pt.y - innerSize / 2,
                    width: innerSize,
                    height: innerSize,
                    borderRadius: innerSize / 2,
                    backgroundColor: colors.core,
                    borderWidth: 1,
                    borderColor: colors.stroke,
                  },
                ]}
              />
            </React.Fragment>
          );
        })}

      {/* Default Track Overlay Polylines */}
      {layerMode === 'track' &&
        mappedTracks.map((track, tIdx) => {
          const color =
            trackColorMap[track.userId] ?? TRACK_COLORS[tIdx % TRACK_COLORS.length];
          const isSelected = selectedParticipantId === track.userId;
          const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
          const sampled = downsampleSamples(geoSamples, 140);
          const thickness = isSelected ? 4 : 3;

          return (
            <React.Fragment key={`line-${track.userId}`}>
              {sampled.slice(1).map((sample, i) => {
                const prev = sampled[i];
                const p1 = project(
                  prev.location!.coordinates[1],
                  prev.location!.coordinates[0],
                );
                const p2 = project(
                  sample.location!.coordinates[1],
                  sample.location!.coordinates[0],
                );
                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                const length = Math.hypot(dx, dy);
                if (length < 0.8) return null;
                const angleRad = Math.atan2(dy, dx);
                const midX = (p1.x + p2.x) / 2;
                const midY = (p1.y + p2.y) / 2;
                return (
                  <View
                    key={`seg-${track.userId}-${i}`}
                    pointerEvents="none"
                    style={[
                      styles.segment,
                      {
                        left: midX - length / 2,
                        top: midY - thickness / 2,
                        width: length + 1,
                        height: thickness,
                        backgroundColor: color,
                        opacity: isSelected ? 0.96 : 0.78,
                        transform: [{ rotate: `${angleRad}rad` }],
                      },
                    ]}
                  />
                );
              })}
            </React.Fragment>
          );
        })}

      {/* Live Positions Layer: up to 20 moving player markers at cursorMs (or latest in Live mode) */}
      {layerMode === 'positions' &&
        mappedTracks.map((track, tIdx) => {
          const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
          if (geoSamples.length === 0) return null;
          const color =
            trackColorMap[track.userId] ??
            TRACK_COLORS[tIdx % TRACK_COLORS.length];
          const isSelected = selectedParticipantId === track.userId;
          const sample =
            isLiveMode || cursorMs === null
              ? geoSamples[geoSamples.length - 1]
              : findSampleAtTimestamp(geoSamples, cursorMs);
          if (!sample?.location?.coordinates) return null;
          const pt = project(
            sample.location.coordinates[1],
            sample.location.coordinates[0],
          );

          return (
            <TouchableOpacity
              key={`pos-${track.userId}`}
              accessibilityLabel={`Player ${track.firstName} on map`}
              style={[
                styles.playerMarkerWrap,
                {
                  left: pt.x - 28,
                  top: pt.y - 16,
                  zIndex: isSelected ? 20 : 10,
                },
              ]}
              onPress={() => onSelectParticipant(track.userId)}
            >
              <View
                style={[
                  styles.playerMarkerCircle,
                  {
                    backgroundColor: color,
                    borderColor: isSelected ? '#fde047' : '#ffffff',
                  },
                ]}
              >
                <Text style={styles.playerMarkerInitials}>
                  {getUserInitials(track.firstName, track.lastName)}
                </Text>
              </View>
              <View style={styles.playerMarkerLabel}>
                <Text numberOfLines={1} style={styles.playerMarkerName}>
                  {track.firstName}
                </Text>
              </View>
            </TouchableOpacity>
          );
        })}

      {/* Start, Live & Timeline Scrubber Markers (for Track & Heat Graph layers) */}
      {layerMode !== 'positions' &&
        mappedTracks.map((track, tIdx) => {
        const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
        if (geoSamples.length === 0) return null;
        const color =
          trackColorMap[track.userId] ?? TRACK_COLORS[tIdx % TRACK_COLORS.length];
        const isSelected = selectedParticipantId === track.userId;
        const startSample = geoSamples[0];
        const timelineSample =
          cursorMs !== null
            ? findSampleAtTimestamp(geoSamples, cursorMs)
            : geoSamples[geoSamples.length - 1];
        const liveSample = isActiveSession
          ? geoSamples[geoSamples.length - 1]
          : null;

        const startPt = project(
          startSample.location!.coordinates[1],
          startSample.location!.coordinates[0],
        );
        const timelinePt = timelineSample?.location?.coordinates
          ? project(
              timelineSample.location.coordinates[1],
              timelineSample.location.coordinates[0],
            )
          : null;
        const livePt = liveSample?.location?.coordinates
          ? project(
              liveSample.location.coordinates[1],
              liveSample.location.coordinates[0],
            )
          : null;

        return (
          <React.Fragment key={`pins-${track.userId}`}>
            {layerMode === 'track' && (
              <TouchableOpacity
                style={[
                  styles.startDot,
                  {
                    left: startPt.x - 6,
                    top: startPt.y - 6,
                    backgroundColor: color,
                  },
                ]}
                onPress={() => onSelectParticipant(track.userId)}
              />
            )}

            {livePt && (
              <TouchableOpacity
                style={[
                  styles.livePin,
                  {
                    left: livePt.x - 10,
                    top: livePt.y - 10,
                    backgroundColor: color,
                  },
                ]}
                onPress={() => onSelectParticipant(track.userId)}
              />
            )}

            {timelinePt && (
              <TouchableOpacity
                style={[
                  styles.timelinePin,
                  {
                    left: timelinePt.x - 12,
                    top: timelinePt.y - 12,
                    backgroundColor: color,
                    borderColor: isSelected ? '#fde047' : '#ffffff',
                  },
                ]}
                onPress={() => onSelectParticipant(track.userId)}
              >
                <Text style={styles.timelinePinIcon}>●</Text>
              </TouchableOpacity>
            )}
          </React.Fragment>
        );
      })}

      {/* Zoom Controls + Attribution */}
      <View style={styles.zoomControls}>
        <TouchableOpacity
          style={styles.zoomBtn}
          onPress={() => setZoomOffset((z) => Math.min(3, z + 1))}
        >
          <Text style={styles.zoomText}>+</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.zoomBtn}
          onPress={() => setZoomOffset((z) => Math.max(-3, z - 1))}
        >
          <Text style={styles.zoomText}>−</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.attribution}>© OpenStreetMap</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    flex: 1,
    backgroundColor: '#0b1324',
    overflow: 'hidden',
    position: 'relative',
  },
  tile: {
    position: 'absolute',
  },
  mapTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(2, 6, 23, 0.22)',
  },
  heatBlob: {
    position: 'absolute',
  },
  segment: {
    position: 'absolute',
    borderRadius: 2,
  },
  startDot: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#ffffff',
  },
  livePin: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 3,
    borderColor: '#ffffff',
  },
  timelinePin: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelinePinIcon: {
    color: '#ffffff',
    fontSize: 9,
  },
  playerMarkerWrap: {
    position: 'absolute',
    width: 56,
    alignItems: 'center',
    gap: 2,
  },
  playerMarkerCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playerMarkerInitials: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
  playerMarkerLabel: {
    backgroundColor: 'rgba(2, 6, 23, 0.88)',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 999,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  playerMarkerName: {
    color: '#f8fafc',
    fontSize: 9,
    fontWeight: '700',
  },
  zoomControls: {
    position: 'absolute',
    bottom: 24,
    right: 10,
    gap: 6,
  },
  zoomBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomText: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  attribution: {
    position: 'absolute',
    bottom: 4,
    right: 8,
    color: '#cbd5e1',
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    fontSize: 9,
  },
});
