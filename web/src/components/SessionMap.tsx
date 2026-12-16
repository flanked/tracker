import { useEffect, useMemo, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  buildTrackHeatmapCells,
  formatPointSourceLabel,
  formatSourceLabel,
  getPointSourceBadgeKind,
  getUserInitials,
  hasSampleLocalCoords,
  haversineDistanceMeters,
  heatmapIntensityToColor,
  MAX_LIVE_POSITION_USERS,
  MAX_MAPPED_USERS,
  TRACK_COLORS,
  type MapLayerMode,
  type PositionHistorySample,
  type SessionParticipantTrack,
} from '@tracking/shared';

export { TRACK_COLORS };

export interface MapLocateRequest {
  userId: string;
  nonce: number;
}

interface SessionMapProps {
  sessionId?: string | null;
  tracks: SessionParticipantTrack[];
  allTracksForLocate?: SessionParticipantTrack[];
  trackColorMap: Record<string, string>;
  layerMode: MapLayerMode;
  cursorTimestampMs: number | null;
  isLiveMode?: boolean;
  followLive: boolean;
  isActiveSession: boolean;
  selectedParticipantId: string | null;
  hoveredParticipantId: string | null;
  locateRequest?: MapLocateRequest | null;
  onSelectParticipant: (userId: string) => void;
  onHoverParticipant: (userId: string | null) => void;
}

export function findSampleAtTimestamp(
  samples: PositionHistorySample[],
  targetMs: number,
): PositionHistorySample | null {
  if (samples.length === 0) return null;
  let chosen = samples[0];
  for (const sample of samples) {
    const t = new Date(sample.recordedAt).getTime();
    if (t <= targetMs) {
      chosen = sample;
    } else {
      break;
    }
  }
  return chosen;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function downsampleForMarkers(
  samples: PositionHistorySample[],
  maxMarkers: number,
): PositionHistorySample[] {
  if (samples.length <= maxMarkers) return samples;
  const step = (samples.length - 1) / (maxMarkers - 1);
  const result: PositionHistorySample[] = [];
  for (let i = 0; i < maxMarkers; i += 1) {
    result.push(samples[Math.round(i * step)]);
  }
  return result;
}

function sourceRingColor(sample: PositionHistorySample, fallback: string): string {
  const kind = getPointSourceBadgeKind(
    sample.source,
    sample.sourceType,
    hasSampleLocalCoords(sample),
  );
  if (kind === 'kf') return '#c084fc';
  if (kind === 'uwb') return '#fbbf24';
  if (kind === 'gps') return '#34d399';
  if (kind === 'ble') return '#38bdf8';
  return fallback;
}

function resolveSampleSpeedMps(
  sample: PositionHistorySample,
  geoSamples?: PositionHistorySample[],
): number | null {
  if (
    typeof sample.speedMetersPerSec === 'number' &&
    Number.isFinite(sample.speedMetersPerSec)
  ) {
    return Math.max(0, sample.speedMetersPerSec);
  }
  if (!geoSamples || geoSamples.length < 2 || !sample.location?.coordinates) {
    return null;
  }
  const idx = geoSamples.findIndex((s) => s.id === sample.id);
  const prevIdx = idx > 0 ? idx - 1 : idx === 0 ? 1 : -1;
  if (prevIdx < 0 || prevIdx >= geoSamples.length) return null;
  const other = geoSamples[prevIdx];
  if (!other?.location?.coordinates) return null;
  const dtSec =
    Math.abs(
      new Date(sample.recordedAt).getTime() - new Date(other.recordedAt).getTime(),
    ) / 1000;
  if (dtSec <= 0.05 || dtSec > 60) return null;
  const dist = haversineDistanceMeters(
    other.location.coordinates[1],
    other.location.coordinates[0],
    sample.location.coordinates[1],
    sample.location.coordinates[0],
  );
  return Math.max(0, dist / dtSec);
}

/**
 * Concise hover tooltip showing only participant name, signal source, and speed.
 */
function buildCompactHoverTooltipHtml(
  title: string,
  sample: PositionHistorySample,
  geoSamples?: PositionHistorySample[],
): string {
  const hasLocal = hasSampleLocalCoords(sample);
  const srcLabel = escapeHtml(
    formatPointSourceLabel(sample.source, sample.sourceType, hasLocal),
  );
  const badgeKind = getPointSourceBadgeKind(
    sample.source,
    sample.sourceType,
    hasLocal,
  );
  const speed = resolveSampleSpeedMps(sample, geoSamples);
  const speedText = speed !== null ? `${speed.toFixed(2)} m/s` : '—';
  return [
    `<div class="map-hover-card">`,
    `<div class="map-hover-name"><strong>${title}</strong></div>`,
    `<div class="map-hover-row"><span class="point-source-badge source-${badgeKind}">${srcLabel}</span><span class="map-hover-speed">${speedText}</span></div>`,
    `</div>`,
  ].join('');
}

function buildPointTooltipHtml(
  title: string,
  sample: PositionHistorySample,
  deviceText?: string,
): string {
  const hasLocal = hasSampleLocalCoords(sample);
  const srcLabel = escapeHtml(
    formatPointSourceLabel(sample.source, sample.sourceType, hasLocal),
  );
  const badgeKind = getPointSourceBadgeKind(sample.source, sample.sourceType, hasLocal);
  const parts: string[] = [
    `<strong>${title}</strong>`,
    `Source: <span class="point-source-badge source-${badgeKind}">${srcLabel}</span>`,
  ];
  if (deviceText) {
    parts.push(`Device: ${deviceText}`);
  }
  if (sample.location?.coordinates) {
    const lat = sample.location.coordinates[1].toFixed(6);
    const lon = sample.location.coordinates[0].toFixed(6);
    const alt =
      typeof sample.altitudeMeters === 'number'
        ? ` • Alt ${sample.altitudeMeters.toFixed(1)} m`
        : '';
    parts.push(`Pos: ${lat}, ${lon}${alt}`);
  }
  if (hasLocal) {
    parts.push(
      `XYZ: ${sample.x!.toFixed(2)}, ${sample.y!.toFixed(2)}, ${sample.z!.toFixed(2)} m`,
    );
  }
  const metrics: string[] = [];
  if (typeof sample.speedMetersPerSec === 'number') {
    metrics.push(`${sample.speedMetersPerSec.toFixed(1)} m/s`);
  }
  if (typeof sample.accuracyMeters === 'number') {
    metrics.push(`±${sample.accuracyMeters.toFixed(1)} m`);
  }
  if (typeof sample.satellites === 'number' && sample.satellites > 0) {
    metrics.push(`${sample.satellites} sats`);
  }
  if (typeof sample.rssi === 'number') {
    metrics.push(`RSSI ${sample.rssi} dBm`);
  }
  if (sample.receiverId) {
    metrics.push(`RX ${escapeHtml(sample.receiverId)}`);
  }
  if (metrics.length > 0) {
    parts.push(metrics.join(' • '));
  }
  parts.push(escapeHtml(new Date(sample.recordedAt).toLocaleTimeString()));
  return parts.join('<br/>');
}

export function SessionMap({
  sessionId,
  tracks,
  allTracksForLocate,
  trackColorMap,
  layerMode,
  cursorTimestampMs,
  isLiveMode = false,
  followLive,
  isActiveSession,
  selectedParticipantId,
  hoveredParticipantId,
  locateRequest = null,
  onSelectParticipant,
  onHoverParticipant,
}: SessionMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const beaconGroupRef = useRef<L.LayerGroup | null>(null);
  const beaconTimerRef = useRef<number | null>(null);
  const hasFitBoundsRef = useRef(false);

  // Local 3D (X/Y/Z) tracks for points that carry Cartesian coordinates without lat/lon
  const localOnlyTracks = useMemo(() => {
    const out: Array<{
      track: SessionParticipantTrack;
      color: string;
      samples: PositionHistorySample[];
    }> = [];
    tracks.slice(0, MAX_MAPPED_USERS).forEach((track, idx) => {
      const localSamples = track.samples.filter(
        (s) => hasSampleLocalCoords(s) && !s.location?.coordinates,
      );
      if (localSamples.length > 0) {
        out.push({
          track,
          color: trackColorMap[track.userId] ?? TRACK_COLORS[idx % TRACK_COLORS.length],
          samples: localSamples,
        });
      }
    });
    return out;
  }, [tracks, trackColorMap]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [43.633223, -79.418562],
      zoom: 15,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    const beaconGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;
    beaconGroupRef.current = beaconGroup;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize();
          })
        : null;
    resizeObserver?.observe(el);

    return () => {
      if (beaconTimerRef.current !== null) {
        window.clearTimeout(beaconTimerRef.current);
        beaconTimerRef.current = null;
      }
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
      beaconGroupRef.current = null;
    };
  }, []);

  const tracksSignature = tracks.map((t) => t.userId).join(',');
  useEffect(() => {
    hasFitBoundsRef.current = false;
  }, [sessionId, tracksSignature]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    const maxVisible =
      layerMode === 'positions' ? MAX_LIVE_POSITION_USERS : MAX_MAPPED_USERS;
    const mappedTracks = tracks.slice(0, maxVisible);
    const allLatLngs: L.LatLngExpression[] = [];
    let liveFollowTarget: L.LatLngExpression | null = null;

    // Live Positions layer: shows the current position of up to 20 participants at the timeline cursor (or latest in Live mode)
    if (layerMode === 'positions') {
      mappedTracks.forEach((track, idx) => {
        const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
        if (geoSamples.length === 0) return;
        const color =
          trackColorMap[track.userId] ?? TRACK_COLORS[idx % TRACK_COLORS.length];
        const sample =
          isLiveMode || cursorTimestampMs === null
            ? geoSamples[geoSamples.length - 1]
            : findSampleAtTimestamp(geoSamples, cursorTimestampMs);
        if (!sample?.location?.coordinates) return;

        const latLng: L.LatLngExpression = [
          sample.location.coordinates[1],
          sample.location.coordinates[0],
        ];
        allLatLngs.push(latLng);

        const isHighlighted =
          selectedParticipantId === track.userId ||
          hoveredParticipantId === track.userId;
        if (
          selectedParticipantId === track.userId ||
          (!selectedParticipantId && idx === 0)
        ) {
          liveFollowTarget = latLng;
        }

        const initials = escapeHtml(
          getUserInitials(track.firstName, track.lastName),
        );
        const firstNameSafe = escapeHtml(track.firstName);
        const fullNameSafe = escapeHtml(track.displayName);
        const deviceText = escapeHtml(
          track.deviceName ??
            (track.sourceType ? formatSourceLabel(track.sourceType) : 'Pending GPS'),
        );
        const hoverHtml = buildCompactHoverTooltipHtml(
          fullNameSafe,
          sample,
          geoSamples,
        );
        const detailHtml = buildPointTooltipHtml(fullNameSafe, sample, deviceText);

        const icon = L.divIcon({
          className: 'player-position-wrapper',
          html: `<div class="player-pos-pin${isHighlighted ? ' highlighted' : ''}${isLiveMode && isActiveSession ? ' live-pulse' : ''}">
            <div class="player-pos-circle" style="background:${color}">${initials}</div>
            <div class="player-pos-label">${firstNameSafe}</div>
          </div>`,
          iconSize: [56, 48],
          iconAnchor: [28, 18],
        });

        L.marker(latLng, { icon })
          .bindTooltip(hoverHtml, { direction: 'top', offset: [0, -14] })
          .bindPopup(detailHtml)
          .on('mouseover', () => onHoverParticipant(track.userId))
          .on('mouseout', () => onHoverParticipant(null))
          .on('click', () => onSelectParticipant(track.userId))
          .addTo(group);
      });

      if (followLive && isLiveMode && liveFollowTarget) {
        map.panTo(liveFollowTarget, { animate: true });
      } else if (!hasFitBoundsRef.current && allLatLngs.length > 0) {
        const bounds = L.latLngBounds(allLatLngs);
        map.fitBounds(bounds, { padding: [44, 44], maxZoom: 17 });
        hasFitBoundsRef.current = true;
      }
      return;
    }

    if (layerMode === 'heatmap') {
      const cells = buildTrackHeatmapCells(mappedTracks, 10);
      for (const cell of cells) {
        const colors = heatmapIntensityToColor(cell.intensity);
        const outerRadius = 10 + cell.intensity * 18;
        const innerRadius = 4 + cell.intensity * 8;

        // Outer soft thermal halo
        L.circle([cell.latitude, cell.longitude], {
          radius: outerRadius,
          stroke: false,
          fillColor: colors.fill,
          fillOpacity: 0.22 + cell.intensity * 0.45,
          interactive: false,
        }).addTo(group);

        // Bright inner core that intensifies with point frequency
        L.circle([cell.latitude, cell.longitude], {
          radius: innerRadius,
          color: colors.stroke,
          weight: 1,
          fillColor: colors.core,
          fillOpacity: 0.45 + cell.intensity * 0.5,
        })
          .bindTooltip(
            `Heat density: <strong>${cell.count}</strong> fix${cell.count === 1 ? '' : 'es'} (${cell.userIds.length} user${cell.userIds.length === 1 ? '' : 's'})`,
          )
          .addTo(group);

        allLatLngs.push([cell.latitude, cell.longitude]);
      }
    }

    mappedTracks.forEach((track, idx) => {
      const color = trackColorMap[track.userId] ?? TRACK_COLORS[idx % TRACK_COLORS.length];
      const fullName = track.displayName;
      const safeName = escapeHtml(fullName);
      const deviceText = escapeHtml(
        track.deviceName ??
          (track.sourceType ? formatSourceLabel(track.sourceType) : 'Pending GPS'),
      );
      const isHighlighted =
        selectedParticipantId === track.userId || hoveredParticipantId === track.userId;

      const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
      const latLngs: L.LatLngExpression[] = geoSamples.map((s) => [
        s.location!.coordinates[1],
        s.location!.coordinates[0],
      ]);
      allLatLngs.push(...latLngs);

      if (layerMode === 'track' && latLngs.length >= 2) {
        const line = L.polyline(latLngs, {
          color,
          weight: isHighlighted ? 5 : 3.5,
          opacity: isHighlighted ? 0.95 : 0.78,
        });
        line.bindTooltip(
          `<strong>${safeName}</strong><br/>${deviceText} (${geoSamples.length} pts)`,
          { sticky: true },
        );
        line.on('mouseover', () => onHoverParticipant(track.userId));
        line.on('mouseout', () => onHoverParticipant(null));
        line.on('click', () => onSelectParticipant(track.userId));
        line.addTo(group);
      }

      // Inspectable point markers along the track so hovering/clicking any point reveals its Source (GPS, UWB, Kalman Filtered, etc.)
      if (layerMode === 'track' && geoSamples.length >= 1) {
        const markerSamples = downsampleForMarkers(geoSamples, 160);
        for (const pt of markerSamples) {
          if (!pt.location?.coordinates) continue;
          const ptHover = buildCompactHoverTooltipHtml(safeName, pt, geoSamples);
          const ptDetail = buildPointTooltipHtml(safeName, pt, deviceText);
          const ring = sourceRingColor(pt, color);
          L.circleMarker([pt.location.coordinates[1], pt.location.coordinates[0]], {
            radius: isHighlighted ? 4.5 : 3.5,
            color: ring,
            fillColor: color,
            fillOpacity: 0.9,
            weight: 1.8,
          })
            .bindTooltip(ptHover, { direction: 'top', offset: [0, -6] })
            .bindPopup(ptDetail)
            .on('mouseover', () => onHoverParticipant(track.userId))
            .on('mouseout', () => onHoverParticipant(null))
            .on('click', () => onSelectParticipant(track.userId))
            .addTo(group);
        }

        const startSample = geoSamples[0];
        const startHover = buildCompactHoverTooltipHtml(
          `${safeName} (Start)`,
          startSample,
          geoSamples,
        );
        const startDetail = buildPointTooltipHtml(
          `${safeName} (Start)`,
          startSample,
          deviceText,
        );
        const startMarker = L.circleMarker(latLngs[0], {
          radius: isHighlighted ? 7 : 5.5,
          color: '#ffffff',
          fillColor: color,
          fillOpacity: 1,
          weight: 2,
        })
          .bindTooltip(startHover, { direction: 'top', offset: [0, -8] })
          .bindPopup(startDetail)
          .on('mouseover', () => onHoverParticipant(track.userId))
          .on('mouseout', () => onHoverParticipant(null))
          .on('click', () => onSelectParticipant(track.userId));
        startMarker.addTo(group);
      }

      // Live position marker when active
      if (isActiveSession && geoSamples.length > 0) {
        const latest = geoSamples[geoSamples.length - 1];
        const latestLatLng: L.LatLngExpression = [
          latest.location!.coordinates[1],
          latest.location!.coordinates[0],
        ];
        if (
          selectedParticipantId === track.userId ||
          (!selectedParticipantId && idx === 0)
        ) {
          liveFollowTarget = latestLatLng;
        }
        const liveHover = buildCompactHoverTooltipHtml(
          safeName,
          latest,
          geoSamples,
        );
        const liveDetail = buildPointTooltipHtml(
          `${safeName} (LIVE)`,
          latest,
          deviceText,
        );

        L.circleMarker(latestLatLng, {
          radius: isHighlighted ? 11 : 9,
          color: '#ffffff',
          fillColor: color,
          fillOpacity: 0.95,
          weight: 3,
        })
          .bindTooltip(liveHover, { direction: 'top', offset: [0, -10] })
          .bindPopup(liveDetail)
          .on('mouseover', () => onHoverParticipant(track.userId))
          .on('mouseout', () => onHoverParticipant(null))
          .on('click', () => onSelectParticipant(track.userId))
          .addTo(group);
      }

      // Timeline scrubber marker along the path
      if (cursorTimestampMs !== null && geoSamples.length > 0) {
        const atTime = findSampleAtTimestamp(geoSamples, cursorTimestampMs);
        if (atTime?.location?.coordinates) {
          const cursorHover = buildCompactHoverTooltipHtml(
            safeName,
            atTime,
            geoSamples,
          );
          const cursorDetail = buildPointTooltipHtml(
            `${safeName} @ ${new Date(atTime.recordedAt).toLocaleTimeString()}`,
            atTime,
            deviceText,
          );
          const icon = L.divIcon({
            className: 'timeline-marker-wrapper',
            html: `<div class="timeline-marker-pin${isHighlighted ? ' highlighted' : ''}" style="background:${color}"><span>●</span></div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          });

          L.marker([atTime.location.coordinates[1], atTime.location.coordinates[0]], {
            icon,
          })
            .bindTooltip(cursorHover, { direction: 'top', offset: [0, -12] })
            .bindPopup(cursorDetail)
            .on('mouseover', () => onHoverParticipant(track.userId))
            .on('mouseout', () => onHoverParticipant(null))
            .on('click', () => onSelectParticipant(track.userId))
            .addTo(group);
        }
      }
    });

    if (followLive && liveFollowTarget) {
      map.panTo(liveFollowTarget, { animate: true });
    } else if (!hasFitBoundsRef.current && allLatLngs.length > 0) {
      const bounds = L.latLngBounds(allLatLngs);
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
      hasFitBoundsRef.current = true;
    }
  }, [
    tracks,
    trackColorMap,
    layerMode,
    cursorTimestampMs,
    isLiveMode,
    followLive,
    isActiveSession,
    selectedParticipantId,
    hoveredParticipantId,
    onSelectParticipant,
    onHoverParticipant,
  ]);

  // Triggered when the user clicks "Locate" on a participant: pans smoothly to them
  // and pulses concentric beacon rings around their marker for visual lock-on.
  useEffect(() => {
    if (!locateRequest) return;
    const map = mapRef.current;
    const beaconGroup = beaconGroupRef.current;
    if (!map || !beaconGroup) return;

    const searchPool =
      allTracksForLocate && allTracksForLocate.length > 0
        ? allTracksForLocate
        : tracks;
    const track = searchPool.find((t) => t.userId === locateRequest.userId);
    if (!track) return;

    const geoSamples = track.samples.filter((s) => Boolean(s.location?.coordinates));
    if (geoSamples.length === 0) return;

    const targetSample =
      isLiveMode || cursorTimestampMs === null
        ? geoSamples[geoSamples.length - 1]
        : findSampleAtTimestamp(geoSamples, cursorTimestampMs);
    if (!targetSample?.location?.coordinates) return;

    const latLng: L.LatLngExpression = [
      targetSample.location.coordinates[1],
      targetSample.location.coordinates[0],
    ];
    const color = trackColorMap[track.userId] ?? TRACK_COLORS[0];

    beaconGroup.clearLayers();
    if (beaconTimerRef.current !== null) {
      window.clearTimeout(beaconTimerRef.current);
      beaconTimerRef.current = null;
    }

    const beaconIcon = L.divIcon({
      className: 'locate-beacon-wrapper',
      html: `<div class="locate-beacon" style="--beacon-color:${color}">
        <span class="locate-beacon-ring"></span>
        <span class="locate-beacon-ring locate-beacon-ring-delay"></span>
        <span class="locate-beacon-core"></span>
      </div>`,
      iconSize: [84, 84],
      iconAnchor: [42, 42],
    });

    L.marker(latLng, {
      icon: beaconIcon,
      interactive: false,
      zIndexOffset: 900,
    }).addTo(beaconGroup);

    map.flyTo(latLng, Math.max(map.getZoom(), 16), {
      animate: true,
      duration: 0.65,
    });

    beaconTimerRef.current = window.setTimeout(() => {
      beaconGroup.clearLayers();
      beaconTimerRef.current = null;
    }, 4500);
  }, [locateRequest]);

  return (
    <div className="leaflet-map-host">
      <div ref={containerRef} className="leaflet-map" />
      {localOnlyTracks.length > 0 && (() => {
        const allLocal = localOnlyTracks.flatMap((t) => t.samples);
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const s of allLocal) {
          if (s.x! < minX) minX = s.x!;
          if (s.x! > maxX) maxX = s.x!;
          if (s.y! < minY) minY = s.y!;
          if (s.y! > maxY) maxY = s.y!;
        }
        const spanX = Math.max(1, maxX - minX);
        const spanY = Math.max(1, maxY - minY);
        const pad = 16;
        const w = 220;
        const h = 150;
        const toSvgX = (x: number) => pad + ((x - minX) / spanX) * (w - pad * 2);
        const toSvgY = (y: number) => h - pad - ((y - minY) / spanY) * (h - pad * 2);

        return (
          <div className="local-xyz-overlay">
            <div className="local-xyz-header">
              <strong>Local 3D (X/Y/Z) Plot</strong>
              <span className="point-source-badge source-uwb">UWB / Local</span>
            </div>
            <svg viewBox={`0 0 ${w} ${h}`} className="local-xyz-svg">
              <rect x="0" y="0" width={w} height={h} fill="#020617" rx="6" />
              <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="#334155" strokeWidth="1" />
              <line x1={pad} y1={pad} x2={pad} y2={h - pad} stroke="#334155" strokeWidth="1" />
              {localOnlyTracks.map(({ track, color, samples }) => {
                const polyPts = samples
                  .map((s) => `${toSvgX(s.x!).toFixed(1)},${toSvgY(s.y!).toFixed(1)}`)
                  .join(' ');
                const active =
                  cursorTimestampMs !== null
                    ? findSampleAtTimestamp(samples, cursorTimestampMs)
                    : samples[samples.length - 1];
                return (
                  <g key={track.userId} onClick={() => onSelectParticipant(track.userId)}>
                    {samples.length >= 2 && (
                      <polyline
                        points={polyPts}
                        fill="none"
                        stroke={color}
                        strokeWidth="2"
                        strokeOpacity="0.85"
                      />
                    )}
                    {samples.map((s) => {
                      const srcLabel = formatPointSourceLabel(s.source, s.sourceType, true);
                      return (
                        <circle
                          key={s.id}
                          cx={toSvgX(s.x!)}
                          cy={toSvgY(s.y!)}
                          r={active?.id === s.id ? 5 : 3}
                          fill={color}
                          stroke={active?.id === s.id ? '#ffffff' : sourceRingColor(s, color)}
                          strokeWidth={active?.id === s.id ? 2 : 1}
                        >
                          <title>
                            {`${track.displayName} • Source: ${srcLabel} • X:${s.x!.toFixed(2)}m Y:${s.y!.toFixed(2)}m Z:${s.z!.toFixed(2)}m @ ${new Date(s.recordedAt).toLocaleTimeString()}`}
                          </title>
                        </circle>
                      );
                    })}
                  </g>
                );
              })}
            </svg>
            <div className="muted">
              X: {minX.toFixed(1)}..{maxX.toFixed(1)}m • Y: {minY.toFixed(1)}..{maxY.toFixed(1)}m
            </div>
          </div>
        );
      })()}
    </div>
  );
}
