import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  buildTrackHeatmapCells,
  formatSourceLabel,
  getUserInitials,
  heatmapIntensityToColor,
  MAX_LIVE_POSITION_USERS,
  MAX_MAPPED_USERS,
  TRACK_COLORS,
  type MapLayerMode,
  type PositionHistorySample,
  type SessionParticipantTrack,
} from '@tracking/shared';

export { TRACK_COLORS };

interface SessionMapProps {
  sessionId?: string | null;
  tracks: SessionParticipantTrack[];
  trackColorMap: Record<string, string>;
  layerMode: MapLayerMode;
  cursorTimestampMs: number | null;
  isLiveMode?: boolean;
  followLive: boolean;
  isActiveSession: boolean;
  selectedParticipantId: string | null;
  hoveredParticipantId: string | null;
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

export function SessionMap({
  sessionId,
  tracks,
  trackColorMap,
  layerMode,
  cursorTimestampMs,
  isLiveMode = false,
  followLive,
  isActiveSession,
  selectedParticipantId,
  hoveredParticipantId,
  onSelectParticipant,
  onHoverParticipant,
}: SessionMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const hasFitBoundsRef = useRef(false);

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
    mapRef.current = map;
    layerGroupRef.current = group;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize();
          })
        : null;
    resizeObserver?.observe(el);

    return () => {
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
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
        if (track.samples.length === 0) return;
        const color =
          trackColorMap[track.userId] ?? TRACK_COLORS[idx % TRACK_COLORS.length];
        const sample =
          isLiveMode || cursorTimestampMs === null
            ? track.samples[track.samples.length - 1]
            : findSampleAtTimestamp(track.samples, cursorTimestampMs);
        if (!sample) return;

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
        const speedText = `${sample.speedMetersPerSec?.toFixed(1) ?? '0.0'} m/s`;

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
          .bindTooltip(
            `<strong>${fullNameSafe}</strong><br/>${speedText} • ${new Date(sample.recordedAt).toLocaleTimeString()}`,
          )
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

      const latLngs: L.LatLngExpression[] = track.samples.map((s) => [
        s.location.coordinates[1],
        s.location.coordinates[0],
      ]);
      allLatLngs.push(...latLngs);

      if (layerMode === 'track' && latLngs.length >= 2) {
        const line = L.polyline(latLngs, {
          color,
          weight: isHighlighted ? 6 : 4,
          opacity: isHighlighted ? 1 : 0.85,
        });
        line.bindTooltip(
          `<strong>${safeName}</strong><br/>${deviceText} (${track.samples.length} pts)`,
          { sticky: true },
        );
        line.bindPopup(
          `<strong>${safeName}</strong><br/>Device: ${deviceText}<br/>Points: ${track.samples.length}`,
        );
        line.on('mouseover', () => onHoverParticipant(track.userId));
        line.on('mouseout', () => onHoverParticipant(null));
        line.on('click', () => onSelectParticipant(track.userId));
        line.addTo(group);
      }

      if (layerMode === 'track' && latLngs.length >= 1) {
        const start = latLngs[0];
        const startMarker = L.circleMarker(start, {
          radius: isHighlighted ? 7 : 5,
          color: '#ffffff',
          fillColor: color,
          fillOpacity: 1,
          weight: 2,
        })
          .bindTooltip(`${safeName} (Start)`)
          .on('mouseover', () => onHoverParticipant(track.userId))
          .on('mouseout', () => onHoverParticipant(null))
          .on('click', () => onSelectParticipant(track.userId));
        startMarker.addTo(group);
      }

      // Live position marker when active
      if (isActiveSession && track.samples.length > 0) {
        const latest = track.samples[track.samples.length - 1];
        const latestLatLng: L.LatLngExpression = [
          latest.location.coordinates[1],
          latest.location.coordinates[0],
        ];
        if (
          selectedParticipantId === track.userId ||
          (!selectedParticipantId && idx === 0)
        ) {
          liveFollowTarget = latestLatLng;
        }

        L.circleMarker(latestLatLng, {
          radius: isHighlighted ? 11 : 9,
          color: '#ffffff',
          fillColor: color,
          fillOpacity: 0.95,
          weight: 3,
        })
          .bindTooltip(`${safeName} (LIVE)`)
          .bindPopup(
            `<strong>${safeName} (LIVE)</strong><br/>Device: ${deviceText}<br/>Speed: ${latest.speedMetersPerSec?.toFixed(1) ?? '0.0'} m/s`,
          )
          .on('mouseover', () => onHoverParticipant(track.userId))
          .on('mouseout', () => onHoverParticipant(null))
          .on('click', () => onSelectParticipant(track.userId))
          .addTo(group);
      }

      // Timeline scrubber marker along the path
      if (cursorTimestampMs !== null && track.samples.length > 0) {
        const atTime = findSampleAtTimestamp(track.samples, cursorTimestampMs);
        if (atTime) {
          const icon = L.divIcon({
            className: 'timeline-marker-wrapper',
            html: `<div class="timeline-marker-pin${isHighlighted ? ' highlighted' : ''}" style="background:${color}"><span>●</span></div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          });

          L.marker([atTime.location.coordinates[1], atTime.location.coordinates[0]], {
            icon,
          })
            .bindTooltip(
              `${safeName} @ ${new Date(atTime.recordedAt).toLocaleTimeString()}`,
            )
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

  return <div ref={containerRef} className="leaflet-map" />;
}
