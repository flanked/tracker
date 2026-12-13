import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  computeSpeedWindow,
  formatPointSourceLabel,
  formatSourceLabel,
  getPointSourceBadgeKind,
  hasSampleLocalCoords,
  SPEED_WINDOW_OPTIONS,
  type PointSourceBadgeKind,
  type SessionParticipantTrack,
} from '@tracking/shared';

function badgeColors(kind: PointSourceBadgeKind): { bg: string; border: string; text: string } {
  switch (kind) {
    case 'kf':
      return { bg: 'rgba(192,132,252,0.18)', border: '#c084fc', text: '#e9d5ff' };
    case 'gps':
      return { bg: 'rgba(16,185,129,0.18)', border: '#34d399', text: '#6ee7b7' };
    case 'uwb':
      return { bg: 'rgba(245,158,11,0.18)', border: '#fbbf24', text: '#fde68a' };
    case 'ble':
      return { bg: 'rgba(56,189,248,0.18)', border: '#38bdf8', text: '#bae6fd' };
    default:
      return { bg: 'rgba(148,163,184,0.18)', border: '#64748b', text: '#cbd5e1' };
  }
}

interface SpeedTelemetryPanelProps {
  track: SessionParticipantTrack;
  isHost: boolean;
  isCurrentUser?: boolean;
  isFollowing?: boolean;
  canClaimTracker?: boolean;
  claimDisabledReason?: string;
  claimBusy?: boolean;
  onClaimTracker?: () => void;
  onToggleFollow?: () => void;
  onPressFollowedUser?: () => void;
  cursorMs: number | null;
  windowSeconds: number;
  onChangeWindowSeconds: (seconds: number) => void;
  color: string;
  minimized?: boolean;
  onToggleMinimized?: () => void;
}

export function SpeedTelemetryPanel({
  track,
  isHost,
  isCurrentUser = false,
  isFollowing = false,
  canClaimTracker = false,
  claimDisabledReason,
  claimBusy = false,
  onClaimTracker,
  onToggleFollow,
  onPressFollowedUser,
  cursorMs,
  windowSeconds,
  onChangeWindowSeconds,
  color,
  minimized = false,
  onToggleMinimized,
}: SpeedTelemetryPanelProps) {
  const summary = computeSpeedWindow(track.samples, cursorMs, windowSeconds);
  const maxForScale = Math.max(summary.maxSpeedMetersPerSec, 1);
  const rows = summary.rows.slice(-10);
  const activeSample = (() => {
    if (track.samples.length === 0) return null;
    if (cursorMs === null) return track.samples[track.samples.length - 1];
    let chosen = track.samples[0];
    for (const s of track.samples) {
      if (new Date(s.recordedAt).getTime() <= cursorMs) {
        chosen = s;
      } else {
        break;
      }
    }
    return chosen;
  })();

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={styles.identityRow}>
          <View style={[styles.dot, { backgroundColor: color }]} />
          {!track.isAnonymousTracker &&
          isFollowing &&
          !isCurrentUser &&
          onPressFollowedUser ? (
            <TouchableOpacity
              accessibilityLabel={`View events for ${track.displayName}`}
              onPress={onPressFollowedUser}
            >
              <Text style={[styles.name, styles.clickableName]}>
                {track.firstName} {track.lastName} ›
              </Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.name}>
              {track.isAnonymousTracker
                ? `Tracker ${track.trackerId ?? track.displayName}`
                : `${track.firstName} ${track.lastName}`}
              {isCurrentUser ? ' (You)' : ''}
            </Text>
          )}
        </View>
        <View style={styles.headerBadges}>
          {!track.isAnonymousTracker && !isCurrentUser && onToggleFollow && (
            <TouchableOpacity
              style={[
                styles.followBtn,
                isFollowing && styles.followBtnActive,
              ]}
              onPress={onToggleFollow}
            >
              <Text
                style={[
                  styles.followBtnText,
                  isFollowing && styles.followBtnTextActive,
                ]}
              >
                {isFollowing ? 'Following' : '+ Follow'}
              </Text>
            </TouchableOpacity>
          )}
          <Text style={styles.role}>
            {track.isAnonymousTracker ? 'TRACKER' : isHost ? 'HOST' : 'PLAYER'}
          </Text>
          {onToggleMinimized && (
            <TouchableOpacity
              accessibilityLabel={
                minimized
                  ? 'Expand selected user telemetry widget'
                  : 'Minimize selected user telemetry widget'
              }
              style={styles.minimizeBtn}
              onPress={onToggleMinimized}
            >
              <Text style={styles.minimizeBtnText}>
                {minimized ? 'Expand ▸' : 'Minimize ▾'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {minimized ? (
        <TouchableOpacity
          style={styles.minimizedSummaryRow}
          onPress={onToggleMinimized}
        >
          <Text style={styles.minimizedSpeed}>
            {summary.currentSpeedMetersPerSec.toFixed(2)} m/s
          </Text>
          <Text style={styles.meta}>
            • {summary.currentCompassCardinal} • {track.samples.length} pts (tap to expand)
          </Text>
        </TouchableOpacity>
      ) : (
        <>

      {track.isAnonymousTracker && (
        <View style={styles.claimBox}>
          <View style={{ flex: 1 }}>
            <Text style={styles.claimTitle}>
              Unclaimed Tracker ({track.trackerId ?? track.displayName})
            </Text>
            <Text style={styles.claimDesc}>
              {canClaimTracker
                ? 'Claim this tracker to attach your profile to its datapoints for this event.'
                : claimDisabledReason ?? 'Not eligible to claim this tracker.'}
            </Text>
          </View>
          {onClaimTracker && (
            <TouchableOpacity
              style={[
                styles.claimBtn,
                (!canClaimTracker || claimBusy) && styles.claimBtnDisabled,
              ]}
              disabled={!canClaimTracker || claimBusy}
              onPress={onClaimTracker}
            >
              <Text style={styles.claimBtnText}>
                {claimBusy ? '...' : 'Claim'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <Text style={styles.meta}>
        {track.deviceName ??
          (track.sourceType
            ? formatSourceLabel(track.sourceType)
            : 'Joined — awaiting GPS')}{' '}
        • {track.samples.length} pts
        {activeSample
          ? ` • @ ${new Date(activeSample.recordedAt).toLocaleTimeString()}`
          : ''}
      </Text>
      {activeSample && (() => {
        const hasLocal = hasSampleLocalCoords(activeSample);
        const srcLabel = formatPointSourceLabel(
          activeSample.source,
          activeSample.sourceType,
          hasLocal,
        );
        const srcColors = badgeColors(
          getPointSourceBadgeKind(activeSample.source, activeSample.sourceType, hasLocal),
        );
        return (
          <View style={styles.coordBlock}>
            <View style={styles.sourceBadgeRow}>
              <View
                style={[
                  styles.sourceBadge,
                  { backgroundColor: srcColors.bg, borderColor: srcColors.border },
                ]}
              >
                <Text style={[styles.sourceBadgeText, { color: srcColors.text }]}>
                  Source: {srcLabel}
                </Text>
              </View>
              {typeof activeSample.accuracyMeters === 'number' && (
                <Text style={styles.coordMeta}>
                  ±{activeSample.accuracyMeters.toFixed(1)}m
                </Text>
              )}
            </View>
            {activeSample.location?.coordinates && (
              <Text style={styles.coordMeta}>
                Pos: {activeSample.location.coordinates[1].toFixed(5)},{' '}
                {activeSample.location.coordinates[0].toFixed(5)}
                {typeof activeSample.altitudeMeters === 'number'
                  ? ` • Alt ${activeSample.altitudeMeters.toFixed(1)}m`
                  : ''}
              </Text>
            )}
            {hasLocal && (
              <Text style={styles.coordMeta}>
                XYZ: {activeSample.x!.toFixed(2)}, {activeSample.y!.toFixed(2)},{' '}
                {activeSample.z!.toFixed(2)}m
              </Text>
            )}
          </View>
        );
      })()}

      <View style={styles.heroRow}>
        <View style={styles.compassBox}>
          <View style={styles.compassRing}>
            <Text style={[styles.cardinal, styles.cardinalN]}>N</Text>
            <Text style={[styles.cardinal, styles.cardinalE]}>E</Text>
            <Text style={[styles.cardinal, styles.cardinalS]}>S</Text>
            <Text style={[styles.cardinal, styles.cardinalW]}>W</Text>
            {summary.currentHeadingDegrees !== null ? (
              <Text
                style={[
                  styles.compassArrow,
                  {
                    color,
                    transform: [{ rotate: `${summary.currentHeadingDegrees}deg` }],
                  },
                ]}
              >
                ↑
              </Text>
            ) : (
              <Text style={styles.compassIdle}>•</Text>
            )}
          </View>
          <Text style={styles.compassText}>
            {summary.currentCompassCardinal}{' '}
            {summary.currentHeadingDegrees !== null
              ? `${summary.currentHeadingDegrees}°`
              : '--'}
          </Text>
        </View>

        <View style={styles.statsCol}>
          <Text style={styles.bigSpeed}>
            {summary.currentSpeedMetersPerSec.toFixed(2)}{' '}
            <Text style={styles.unit}>m/s</Text>
          </Text>
          <Text style={styles.meta}>
            {(summary.currentSpeedMetersPerSec * 3.6).toFixed(1)} km/h
          </Text>
          <Text style={styles.meta}>
            Avg {summary.averageSpeedMetersPerSec.toFixed(1)} • Max{' '}
            {summary.maxSpeedMetersPerSec.toFixed(1)} m/s
          </Text>
        </View>
      </View>

      <View style={styles.windowRow}>
        <Text style={styles.meta}>Duration:</Text>
        {SPEED_WINDOW_OPTIONS.map((sec) => (
          <TouchableOpacity
            key={sec}
            style={[
              styles.windowChip,
              windowSeconds === sec && styles.windowChipActive,
            ]}
            onPress={() => onChangeWindowSeconds(sec)}
          >
            <Text
              style={[
                styles.windowText,
                windowSeconds === sec && styles.windowTextActive,
              ]}
            >
              {sec}s
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {rows.length === 0 ? (
        <Text style={styles.meta}>No GPS points in the last {windowSeconds}s.</Text>
      ) : (
        <View style={styles.table}>
          <View style={styles.tableHeader}>
            <Text style={[styles.th, { width: 42 }]}>Time</Text>
            <Text style={[styles.th, { width: 38 }]}>Src</Text>
            <Text style={[styles.th, { width: 40 }]}>m/s</Text>
            <Text style={[styles.th, { flex: 1 }]}>Speed ({windowSeconds}s)</Text>
            <Text style={[styles.th, { width: 48, textAlign: 'right' }]}>Dir</Text>
          </View>
          {rows.map((row) => {
            const pct = Math.min(
              100,
              Math.max(4, Math.round((row.speedMetersPerSec / maxForScale) * 100)),
            );
            const rowColors = badgeColors(row.sourceBadge);
            return (
              <View
                key={`${row.recordedAt}-${row.offsetSeconds}`}
                style={styles.tableRow}
              >
                <Text style={[styles.td, { width: 42 }]}>
                  {row.offsetSeconds === 0
                    ? '0.0s'
                    : `${row.offsetSeconds.toFixed(1)}s`}
                </Text>
                <View style={{ width: 38 }}>
                  <Text
                    style={[
                      styles.srcChipText,
                      {
                        backgroundColor: rowColors.bg,
                        borderColor: rowColors.border,
                        color: rowColors.text,
                      },
                    ]}
                  >
                    {row.sourceShortTag}
                  </Text>
                </View>
                <Text style={[styles.td, { width: 40 }]}>
                  {row.speedMetersPerSec.toFixed(1)}
                </Text>
                <View style={styles.barWrap}>
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        { width: `${pct}%`, backgroundColor: color },
                      ]}
                    />
                  </View>
                </View>
                <View style={styles.dirCol}>
                  {row.headingDegrees !== null ? (
                    <Text
                      style={[
                        styles.miniArrow,
                        {
                          color,
                          transform: [{ rotate: `${row.headingDegrees}deg` }],
                        },
                      ]}
                    >
                      ↑
                    </Text>
                  ) : (
                    <Text style={styles.td}>·</Text>
                  )}
                  <Text style={styles.td}>{row.compassCardinal}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#38bdf8',
    padding: 12,
    gap: 8,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  headerBadges: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  followBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#0284c7',
    backgroundColor: '#020617',
  },
  followBtnActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38bdf8',
  },
  followBtnText: { color: '#38bdf8', fontSize: 11, fontWeight: '700' },
  followBtnTextActive: { color: '#7dd3fc' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  name: { color: '#f8fafc', fontSize: 15, fontWeight: '800' },
  clickableName: { color: '#38bdf8', textDecorationLine: 'underline' },
  role: { color: '#34d399', fontSize: 10, fontWeight: '800' },
  minimizeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#1e293b',
  },
  minimizeBtnText: {
    color: '#cbd5e1',
    fontSize: 11,
    fontWeight: '700',
  },
  minimizedSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  minimizedSpeed: {
    color: '#38bdf8',
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  meta: { color: '#94a3b8', fontSize: 12 },
  coordBlock: { gap: 4 },
  sourceBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  sourceBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  sourceBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  srcChipText: {
    alignSelf: 'flex-start',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
    fontSize: 9,
    fontWeight: '800',
    overflow: 'hidden',
  },
  coordMeta: {
    color: '#64748b',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#020617',
    borderRadius: 10,
    padding: 10,
  },
  claimBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.45)',
    borderRadius: 10,
    padding: 10,
  },
  claimTitle: { color: '#fbbf24', fontSize: 12, fontWeight: '800' },
  claimDesc: { color: '#cbd5e1', fontSize: 11, marginTop: 2 },
  claimBtn: {
    backgroundColor: '#10b981',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  claimBtnDisabled: {
    backgroundColor: '#334155',
    opacity: 0.65,
  },
  claimBtnText: { color: '#020617', fontSize: 12, fontWeight: '800' },
  compassBox: { alignItems: 'center', gap: 4 },
  compassRing: {
    width: 60,
    height: 60,
    borderRadius: 30,
    borderWidth: 2,
    borderColor: '#475569',
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  cardinal: {
    position: 'absolute',
    color: '#94a3b8',
    fontSize: 9,
    fontWeight: '700',
  },
  cardinalN: { top: 2 },
  cardinalS: { bottom: 2 },
  cardinalE: { right: 4 },
  cardinalW: { left: 4 },
  compassArrow: { fontSize: 22, fontWeight: '900' },
  compassIdle: { color: '#64748b', fontSize: 18 },
  compassText: { color: '#e2e8f0', fontSize: 11, fontWeight: '700' },
  statsCol: { flex: 1, gap: 2 },
  bigSpeed: {
    color: '#f8fafc',
    fontSize: 22,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  unit: { fontSize: 12, color: '#94a3b8', fontWeight: '600' },
  windowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  windowChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  windowChipActive: {
    backgroundColor: '#0284c7',
    borderColor: '#38bdf8',
  },
  windowText: { color: '#cbd5e1', fontSize: 11, fontWeight: '700' },
  windowTextActive: { color: '#ffffff' },
  table: {
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 8,
    backgroundColor: '#020617',
    padding: 6,
    gap: 4,
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  th: { color: '#94a3b8', fontSize: 10, fontWeight: '700' },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
  },
  td: {
    color: '#e2e8f0',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  barWrap: { flex: 1, paddingHorizontal: 6 },
  barTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    overflow: 'hidden',
  },
  barFill: { height: 7, borderRadius: 999 },
  dirCol: {
    width: 52,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 4,
  },
  miniArrow: { fontSize: 13, fontWeight: '900' },
});
