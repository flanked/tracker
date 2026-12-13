import React, { useState } from 'react';
import {
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ACTIVITY_TYPES,
  formatSourceLabel,
  GPS_ACCURACY_THRESHOLD_METERS,
  NORMAL_LOW_FREQUENCY_RATE_HZ,
  type ActiveDeviceMetadata,
  type ActivityType,
  type TelemetryIngestPayload,
  type TrackingRateMode,
  type TrackingSession,
} from '@tracking/shared';
import type { SignalFallbackStatus } from '../services/gpsBleFallbackController';
import type { TrackingFifoState } from '../services/trackingFifoManager';

interface TrackControlPanelProps {
  currentUserId: string;
  isCurrentUserSuperuser?: boolean;
  activeDevice: ActiveDeviceMetadata;
  deviceResolutionNote?: string;
  rateResolutionNote?: string;
  signalStatus: SignalFallbackStatus;
  trackingRateMode: TrackingRateMode;
  pendingUploadCount: number;
  syncStatusMessage?: string | null;
  fifoState?: TrackingFifoState;
  mqttConnected?: boolean;
  activeSession: TrackingSession | null;
  locallyStoppedSessions?: TrackingSession[];
  localSampleCount: number;
  lastSample: TelemetryIngestPayload | null;
  sampleRateHz: number;
  sensorRateHz?: number;
  kalmanInterpolationEnabled?: boolean;
  onStartTracking: (opts: {
    locationName: string;
    activityType: ActivityType;
    isPublicEvent: boolean;
    invitedEmails: string[];
    scheduledStartAt?: string;
    scheduledEndAt?: string;
  }) => void;
  onStopTracking: () => void;
  onResumeTracking?: (session: TrackingSession) => void;
  onEndEvent?: (session: TrackingSession) => void;
  onSyncPendingUploads: () => void;
  onResyncAllCached?: () => void;
  onJoinInviteToken: (tokenOrUrl: string) => void;
  onInviteEmailToActive: (email: string) => void;
  onOpenDevicesTab: () => void;
}

export function TrackControlPanel({
  currentUserId,
  isCurrentUserSuperuser = false,
  activeDevice,
  deviceResolutionNote,
  rateResolutionNote,
  signalStatus,
  trackingRateMode,
  pendingUploadCount,
  syncStatusMessage,
  fifoState,
  mqttConnected = false,
  activeSession,
  locallyStoppedSessions = [],
  localSampleCount,
  lastSample,
  sampleRateHz,
  sensorRateHz,
  kalmanInterpolationEnabled,
  onStartTracking,
  onStopTracking,
  onResumeTracking,
  onEndEvent,
  onSyncPendingUploads,
  onResyncAllCached,
  onJoinInviteToken,
  onInviteEmailToActive,
  onOpenDevicesTab,
}: TrackControlPanelProps) {
  const [locationName, setLocationName] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('running');
  const [isPublicEvent, setIsPublicEvent] = useState(false);
  const [scheduleForLater, setScheduleForLater] = useState(false);
  const [scheduleOffsetMin, setScheduleOffsetMin] = useState(30);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [invitedEmailsText, setInvitedEmailsText] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [extraInviteEmail, setExtraInviteEmail] = useState('');

  const watchLabel = Platform.OS === 'android' ? 'Wear OS Watch' : 'Apple Watch';

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {pendingUploadCount > 0 && (
        <View style={styles.syncCard}>
          <View style={{ flex: 1 }}>
            <Text style={styles.syncTitle}>
              {pendingUploadCount} Offline Session
              {pendingUploadCount === 1 ? '' : 's'} Pending Upload
            </Text>
            <Text style={styles.helper}>
              {syncStatusMessage ??
                'Saved locally while offline. Will upload automatically when connected.'}
            </Text>
          </View>
          <TouchableOpacity style={styles.smallBtn} onPress={onSyncPendingUploads}>
            <Text style={styles.smallBtnText}>Sync Now</Text>
          </TouchableOpacity>
        </View>
      )}

      {fifoState && (fifoState.sqliteStoredCount > 0 || fifoState.pendingFifoCount > 0) && (
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>LOCAL FIFO &amp; SQLITE CACHE (MQTT QoS 1)</Text>
              <Text style={styles.deviceMeta}>
                MQTT: {mqttConnected ? 'Connected' : 'Reconnecting'} • Pending FIFO:{' '}
                {fifoState.pendingFifoCount} • SQLite cached: {fifoState.sqliteStoredCount} pts
              </Text>
              <Text style={styles.helper}>
                Cursor:{' '}
                {fifoState.ackedCursorMs > 0
                  ? new Date(fifoState.ackedCursorMs).toLocaleTimeString()
                  : 'Not yet acked'}{' '}
                ({fifoState.totalAcked} PUBACKs)
                {fifoState.nextRetryDelayMs
                  ? ` • Retry in ${(fifoState.nextRetryDelayMs / 1000).toFixed(0)}s`
                  : ''}
                {fifoState.resyncingAll ? ' • Re-syncing all cached points...' : ''}
              </Text>
            </View>
            {onResyncAllCached && fifoState.sqliteStoredCount > 0 && (
              <TouchableOpacity
                style={styles.smallBtn}
                disabled={fifoState.resyncingAll}
                onPress={onResyncAllCached}
              >
                <Text style={styles.smallBtnText}>
                  {fifoState.resyncingAll ? 'Syncing…' : 'Re-Sync All'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>ACTIVE TRACKING DEVICE</Text>
            <Text style={styles.deviceTitle}>{activeDevice.deviceName}</Text>
            <Text style={styles.deviceMeta}>
              {formatSourceLabel(activeDevice.sourceType)} •{' '}
              {trackingRateMode === 'high_frequency'
                ? kalmanInterpolationEnabled
                  ? `High-Freq Event Mode: ${sensorRateHz ?? 1} Hz GPS → ${sampleRateHz} Hz Kalman (${Math.round(1000 / sampleRateHz)} ms)`
                  : `High-Freq Event Mode: ${sampleRateHz} Hz (${Math.round(1000 / sampleRateHz)} ms)`
                : `Normal Low-Freq Mode: ${NORMAL_LOW_FREQUENCY_RATE_HZ} Hz standby`}
            </Text>
            {deviceResolutionNote && (
              <Text style={styles.resolvedNote}>{deviceResolutionNote}</Text>
            )}
            {rateResolutionNote && (
              <Text style={styles.resolvedNote}>{rateResolutionNote}</Text>
            )}
            <View
              style={[
                styles.signalBadge,
                signalStatus.mode === 'gps'
                  ? styles.signalBadgeGps
                  : signalStatus.mode === 'ble_fallback'
                    ? styles.signalBadgeBle
                    : styles.signalBadgeWeak,
              ]}
            >
              <Text
                style={[
                  styles.signalBadgeText,
                  signalStatus.mode === 'gps'
                    ? styles.signalTextGps
                    : signalStatus.mode === 'ble_fallback'
                      ? styles.signalTextBle
                      : styles.signalTextWeak,
                ]}
              >
                {signalStatus.label}
              </Text>
            </View>
          </View>
          <TouchableOpacity style={styles.smallBtn} onPress={onOpenDevicesTab}>
            <Text style={styles.smallBtnText}>Switch</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.helper}>
          Uses GPS whenever signal accuracy is better than{' '}
          {GPS_ACCURACY_THRESHOLD_METERS}m; automatically falls back to Bluetooth
          LE when GPS is weak or unavailable. {watchLabel} polls at 1 Hz GPS with
          10 Hz Kalman filter interpolation; external Bluetooth GNSS streams
          natively at up to 10 Hz.
        </Text>
      </View>

      {activeSession ? (
        <View style={styles.liveCard}>
          <Text style={styles.liveBadge}>● RECORDING SESSION</Text>
          <Text style={styles.sessionTitle}>{activeSession.locationName}</Text>
          <Text style={styles.deviceMeta}>
            Activity: {activeSession.activityType} • Started:{' '}
            {new Date(activeSession.startedAt).toLocaleTimeString()}
          </Text>
          <Text style={styles.deviceMeta}>
            Recorded locally: {localSampleCount} samples • Device:{' '}
            {activeSession.deviceMetadata.deviceName}
          </Text>

          {lastSample && (
            <Text style={styles.coordsText}>
              {lastSample.latitude.toFixed(6)}, {lastSample.longitude.toFixed(6)} •{' '}
              {lastSample.speedMetersPerSec?.toFixed(1) ?? '0.0'} m/s
              {lastSample.satellites !== undefined
                ? ` • ${lastSample.satellites} sats`
                : ''}
            </Text>
          )}

          {activeSession.inviteUrl && (
            <View style={styles.eventBox}>
              <Text style={styles.eventTitle}>Public Event (Invite-Only)</Text>
              <Text style={styles.deviceMeta}>
                Participants: {activeSession.participantIds.length}
              </Text>
              <TouchableOpacity
                style={styles.shareBtn}
                onPress={() =>
                  void Share.share({
                    message: `Join my ${activeSession.activityType} tracking event "${activeSession.locationName}": ${activeSession.inviteUrl}`,
                    url: activeSession.inviteUrl,
                  })
                }
              >
                <Text style={styles.smallBtnText}>Share Invite Link</Text>
              </TouchableOpacity>

              <View style={styles.inlineRow}>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  placeholder="Invite by email..."
                  placeholderTextColor="#64748b"
                  autoCapitalize="none"
                  value={extraInviteEmail}
                  onChangeText={setExtraInviteEmail}
                />
                <TouchableOpacity
                  style={styles.smallBtn}
                  onPress={() => {
                    if (extraInviteEmail.trim()) {
                      onInviteEmailToActive(extraInviteEmail.trim());
                      setExtraInviteEmail('');
                    }
                  }}
                >
                  <Text style={styles.smallBtnText}>Invite</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          <View style={styles.eventActionsRow}>
            <TouchableOpacity
              accessibilityLabel="Stop tracking locally"
              style={[styles.stopLocalBtn, { flex: 1 }]}
              onPress={onStopTracking}
            >
              <Text style={styles.actionText}>Stop</Text>
            </TouchableOpacity>
            {(activeSession.ownerUserId === currentUserId ||
              isCurrentUserSuperuser) &&
              onEndEvent && (
                <TouchableOpacity
                  accessibilityLabel="End event for all participants"
                  style={[styles.stopBtn, { flex: 1, marginTop: 0 }]}
                  onPress={() => onEndEvent(activeSession)}
                >
                  <Text style={styles.actionText}>End Event</Text>
                </TouchableOpacity>
              )}
          </View>
          <Text style={styles.helper}>
            Stop pauses tracking locally on your phone (you can resume until the
            event ends).
            {activeSession.ownerUserId === currentUserId || isCurrentUserSuperuser
              ? ' End Event marks the event complete and notifies all participants.'
              : ''}
          </Text>
        </View>
      ) : (
        <>
          {locallyStoppedSessions.length > 0 && (
            <View style={styles.pausedCard}>
              <Text style={styles.pausedBadge}>
                ⏸ STOPPED LOCALLY — EVENT STILL ACTIVE
              </Text>
              {locallyStoppedSessions.map((paused) => {
                const isCreator =
                  paused.ownerUserId === currentUserId || isCurrentUserSuperuser;
                return (
                  <View key={paused.id} style={styles.pausedSessionItem}>
                    <Text style={styles.sessionTitle}>{paused.locationName}</Text>
                    <Text style={styles.deviceMeta}>
                      Activity: {paused.activityType} • Stopped locally until the
                      event completes
                    </Text>
                    <View style={styles.eventActionsRow}>
                      {onResumeTracking && (
                        <TouchableOpacity
                          accessibilityLabel={`Resume tracking ${paused.locationName}`}
                          style={[styles.startBtn, { flex: 1, marginTop: 0 }]}
                          onPress={() => onResumeTracking(paused)}
                        >
                          <Text style={styles.actionText}>▶ Resume</Text>
                        </TouchableOpacity>
                      )}
                      {isCreator && onEndEvent && (
                        <TouchableOpacity
                          accessibilityLabel={`End event ${paused.locationName}`}
                          style={[styles.stopBtn, { flex: 1, marginTop: 0 }]}
                          onPress={() => onEndEvent(paused)}
                        >
                          <Text style={styles.actionText}>End Event</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
          <View style={styles.card}>
          <Text style={styles.sectionTitle}>New Tracking Session</Text>

          <Text style={styles.label}>Location / Session Name</Text>
          <TextInput
            style={styles.input}
            placeholder="Auto-filled from GPS + start time if blank"
            placeholderTextColor="#64748b"
            value={locationName}
            onChangeText={setLocationName}
          />

          <Text style={styles.label}>Activity</Text>
          <View style={styles.chipGrid}>
            {ACTIVITY_TYPES.map((act) => (
              <TouchableOpacity
                key={act.id}
                style={[
                  styles.chip,
                  activityType === act.id && styles.chipActive,
                ]}
                onPress={() => setActivityType(act.id)}
              >
                <Text
                  style={[
                    styles.chipText,
                    activityType === act.id && styles.chipTextActive,
                  ]}
                >
                  {act.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.rowBetween}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.label}>Public Team Event (Invite-Only)</Text>
              <Text style={styles.helper}>
                Allow invited friends/teammates to join via email or link and plot
                everyone live on the same map.
              </Text>
            </View>
            <Switch value={isPublicEvent} onValueChange={setIsPublicEvent} />
          </View>

          {isPublicEvent && (
            <TextInput
              style={styles.input}
              placeholder="Invite emails (comma-separated)"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              value={invitedEmailsText}
              onChangeText={setInvitedEmailsText}
            />
          )}

          <View style={styles.rowBetween}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.label}>Schedule Upcoming Start Time</Text>
              <Text style={styles.helper}>
                Create as an upcoming event with scheduled start &amp; end times.
              </Text>
            </View>
            <Switch
              value={scheduleForLater}
              onValueChange={setScheduleForLater}
            />
          </View>

          {scheduleForLater && (
            <View style={{ gap: 8 }}>
              <Text style={styles.label}>Starts In</Text>
              <View style={styles.chipGrid}>
                {[15, 30, 60, 180].map((mins) => (
                  <TouchableOpacity
                    key={mins}
                    style={[
                      styles.chip,
                      scheduleOffsetMin === mins && styles.chipActive,
                    ]}
                    onPress={() => setScheduleOffsetMin(mins)}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        scheduleOffsetMin === mins && styles.chipTextActive,
                      ]}
                    >
                      +{mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.label}>Duration (Auto-Stop End Time)</Text>
              <View style={styles.chipGrid}>
                {[30, 60, 90, 120].map((mins) => (
                  <TouchableOpacity
                    key={mins}
                    style={[
                      styles.chip,
                      durationMinutes === mins && styles.chipActive,
                    ]}
                    onPress={() => setDurationMinutes(mins)}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        durationMinutes === mins && styles.chipTextActive,
                      ]}
                    >
                      {mins} min
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          <TouchableOpacity
            style={styles.startBtn}
            onPress={() => {
              const invitedEmails = invitedEmailsText
                .split(/[,\s]+/)
                .map((s) => s.trim())
                .filter((s) => s.includes('@'));
              const nowMs = Date.now();
              const scheduledStartAt = scheduleForLater
                ? new Date(nowMs + scheduleOffsetMin * 60 * 1000).toISOString()
                : undefined;
              const scheduledEndAt = scheduleForLater
                ? new Date(
                    nowMs + (scheduleOffsetMin + durationMinutes) * 60 * 1000,
                  ).toISOString()
                : undefined;

              onStartTracking({
                locationName: locationName.trim(),
                activityType,
                isPublicEvent,
                invitedEmails,
                scheduledStartAt,
                scheduledEndAt,
              });
            }}
          >
            <Text style={styles.actionText}>
              {scheduleForLater ? 'Schedule Upcoming Event' : 'Start Tracking'}
            </Text>
          </TouchableOpacity>
        </View>
        </>
      )}

      {!activeSession && (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Join a Public Event</Text>
          <Text style={styles.helper}>
            Paste an event invite link or token sent by a teammate to record and
            stream your position into their shared session.
          </Text>
          <View style={styles.inlineRow}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="Paste invite link or token..."
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              value={joinInput}
              onChangeText={setJoinInput}
            />
            <TouchableOpacity
              style={styles.smallBtn}
              onPress={() => {
                if (joinInput.trim()) {
                  onJoinInviteToken(joinInput.trim());
                  setJoinInput('');
                }
              }}
            >
              <Text style={styles.smallBtnText}>Join</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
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
  syncCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(251, 191, 36, 0.12)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#f59e0b',
    padding: 12,
  },
  syncTitle: { color: '#fbbf24', fontSize: 13, fontWeight: '800' },
  liveCard: {
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#10b981',
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  inlineRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  label: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  sectionTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  deviceTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '800', marginTop: 2 },
  deviceMeta: { color: '#cbd5e1', fontSize: 12 },
  resolvedNote: { color: '#34d399', fontSize: 11, fontWeight: '600', marginTop: 2 },
  signalBadge: {
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  signalBadgeGps: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: '#10b981',
  },
  signalBadgeBle: {
    backgroundColor: 'rgba(56, 189, 248, 0.18)',
    borderColor: '#38bdf8',
  },
  signalBadgeWeak: {
    backgroundColor: 'rgba(251, 191, 36, 0.15)',
    borderColor: '#f59e0b',
  },
  signalBadgeText: { fontSize: 11, fontWeight: '700' },
  signalTextGps: { color: '#34d399' },
  signalTextBle: { color: '#7dd3fc' },
  signalTextWeak: { color: '#fbbf24' },
  helper: { color: '#94a3b8', fontSize: 12, lineHeight: 17 },
  liveBadge: { color: '#34d399', fontSize: 12, fontWeight: '800' },
  sessionTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  coordsText: {
    color: '#38bdf8',
    fontSize: 12,
    fontVariant: ['tabular-nums'],
    fontWeight: '600',
  },
  input: {
    backgroundColor: '#020617',
    color: '#f8fafc',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rateRow: { flexDirection: 'row', gap: 8 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  rateBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38bdf8',
  },
  chipText: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: '#38bdf8', fontWeight: '700' },
  smallBtn: {
    backgroundColor: '#0284c7',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
  },
  shareBtn: {
    backgroundColor: '#0284c7',
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
  },
  smallBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 12 },
  startBtn: {
    backgroundColor: '#10b981',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 4,
  },
  stopBtn: {
    backgroundColor: '#ef4444',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 4,
  },
  stopLocalBtn: {
    backgroundColor: '#d97706',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
  },
  eventActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  pausedCard: {
    backgroundColor: '#1e1b10',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#f59e0b',
    padding: 14,
    gap: 10,
  },
  pausedBadge: {
    color: '#fbbf24',
    fontSize: 12,
    fontWeight: '800',
  },
  pausedSessionItem: {
    gap: 6,
  },
  actionText: { color: '#ffffff', fontSize: 16, fontWeight: '800' },
  eventBox: {
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  eventTitle: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
});
