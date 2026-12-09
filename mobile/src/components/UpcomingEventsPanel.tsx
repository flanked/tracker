import React, { useEffect, useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ACTIVITY_TYPES,
  filterSessionsByScope,
  formatRelativeEventTime,
  getUpcomingSessionsOrdered,
  type ActivityType,
  type SessionFilterScope,
  type TrackingSession,
} from '@tracking/shared';

interface UpcomingEventsPanelProps {
  currentUserId: string;
  followingUserIds: string[];
  filterScope: SessionFilterScope;
  onChangeFilterScope: (scope: SessionFilterScope) => void;
  sessions: TrackingSession[];
  autoStartStopEvents: boolean;
  activeSessionId: string | null;
  onStartScheduledEvent: (session: TrackingSession) => void;
  onCreateScheduledEvent: (opts: {
    locationName: string;
    activityType: ActivityType;
    isPublicEvent: boolean;
    invitedEmails: string[];
    scheduledStartAt: string;
    scheduledEndAt: string;
  }) => void;
  onOpenProfileSettings: () => void;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEventMenu: (session: TrackingSession) => void;
  onViewOnMap: (sessionId: string) => void;
  onRefresh: () => void;
}

const START_OFFSET_PRESETS = [
  { label: '+15m', minutes: 15 },
  { label: '+30m', minutes: 30 },
  { label: '+1h', minutes: 60 },
  { label: '+3h', minutes: 180 },
  { label: 'Tomorrow', minutes: 24 * 60 },
];

const DURATION_PRESETS = [30, 60, 90, 120];

export function UpcomingEventsPanel({
  currentUserId,
  followingUserIds,
  filterScope,
  onChangeFilterScope,
  sessions,
  autoStartStopEvents,
  activeSessionId,
  onStartScheduledEvent,
  onCreateScheduledEvent,
  onOpenProfileSettings,
  onOpenFollowedUserEvents,
  onOpenEventMenu,
  onViewOnMap,
  onRefresh,
}: UpcomingEventsPanelProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [locationName, setLocationName] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('soccer');
  const [isPublicEvent, setIsPublicEvent] = useState(true);
  const [invitedEmailsText, setInvitedEmailsText] = useState('');
  const [startOffsetMin, setStartOffsetMin] = useState(30);
  const [durationMin, setDurationMin] = useState(60);

  // Tick every 30s so relative countdowns stay fresh
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const upcomingSessions = useMemo(() => {
    const scoped = filterSessionsByScope(
      sessions,
      currentUserId,
      followingUserIds,
      filterScope,
    );
    return getUpcomingSessionsOrdered(scoped, nowMs);
  }, [sessions, currentUserId, followingUserIds, filterScope, nowMs]);

  const handleCreate = () => {
    const startMs = Date.now() + startOffsetMin * 60 * 1000;
    const endMs = startMs + durationMin * 60 * 1000;
    const invitedEmails = invitedEmailsText
      .split(/[,\s]+/)
      .map((e) => e.trim())
      .filter((e) => e.includes('@'));

    onCreateScheduledEvent({
      locationName: locationName.trim() || `Scheduled ${activityType} event`,
      activityType,
      isPublicEvent,
      invitedEmails,
      scheduledStartAt: new Date(startMs).toISOString(),
      scheduledEndAt: new Date(endMs).toISOString(),
    });
    setLocationName('');
    setInvitedEmailsText('');
    setShowCreateForm(false);
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.topBanner}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Upcoming Events ({upcomingSessions.length})</Text>
          <Text style={styles.subtitle}>
            Ordered chronologically forward starting with the nearest event
          </Text>
        </View>
        <View style={styles.topBannerRight}>
          <View style={styles.scopePillGroup}>
            <TouchableOpacity
              accessibilityLabel="Filter upcoming all"
              style={[
                styles.scopePillBtn,
                filterScope === 'all' && styles.scopePillBtnActive,
              ]}
              onPress={() => onChangeFilterScope('all')}
            >
              <Text
                style={[
                  styles.scopePillText,
                  filterScope === 'all' && styles.scopePillTextActive,
                ]}
              >
                All
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="Filter upcoming mine"
              style={[
                styles.scopePillBtn,
                filterScope === 'mine' && styles.scopePillBtnActive,
              ]}
              onPress={() => onChangeFilterScope('mine')}
            >
              <Text
                style={[
                  styles.scopePillText,
                  filterScope === 'mine' && styles.scopePillTextActive,
                ]}
              >
                Mine
              </Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={styles.refreshBtn} onPress={onRefresh}>
            <Text style={styles.refreshBtnText}>↻</Text>
          </TouchableOpacity>
        </View>
      </View>

      <TouchableOpacity
        style={styles.autoSettingBar}
        onPress={onOpenProfileSettings}
      >
        <View style={{ flex: 1 }}>
          <Text style={styles.autoSettingTitle}>
            Auto-Start / Auto-Stop Events:{' '}
            <Text
              style={{
                color: autoStartStopEvents ? '#34d399' : '#fbbf24',
              }}
            >
              {autoStartStopEvents ? 'ENABLED' : 'OFF'}
            </Text>
          </Text>
          <Text style={styles.autoSettingDesc}>
            {autoStartStopEvents
              ? 'Events automatically switch to high-frequency tracking at start and stop at end time.'
              : 'Tap to enable auto-start/stop in Profile Settings, or start events manually below.'}
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.scheduleToggleBtn}
        onPress={() => setShowCreateForm((v) => !v)}
      >
        <Text style={styles.scheduleToggleText}>
          {showCreateForm ? 'Cancel Scheduling' : '+ Schedule New Event'}
        </Text>
      </TouchableOpacity>

      {showCreateForm && (
        <View style={styles.formCard}>
          <Text style={styles.label}>Event / Location Name</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g., BMO Field Evening Match"
            placeholderTextColor="#64748b"
            value={locationName}
            onChangeText={setLocationName}
          />

          <Text style={styles.label}>Activity</Text>
          <View style={styles.chipRow}>
            {ACTIVITY_TYPES.map((act) => (
              <TouchableOpacity
                key={act.id}
                style={[styles.chip, activityType === act.id && styles.chipActive]}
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

          <Text style={styles.label}>Scheduled Start Time</Text>
          <View style={styles.chipRow}>
            {START_OFFSET_PRESETS.map((preset) => (
              <TouchableOpacity
                key={preset.label}
                style={[
                  styles.chip,
                  startOffsetMin === preset.minutes && styles.chipActive,
                ]}
                onPress={() => setStartOffsetMin(preset.minutes)}
              >
                <Text
                  style={[
                    styles.chipText,
                    startOffsetMin === preset.minutes && styles.chipTextActive,
                  ]}
                >
                  {preset.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>Duration (Auto-Stop End Time)</Text>
          <View style={styles.chipRow}>
            {DURATION_PRESETS.map((mins) => (
              <TouchableOpacity
                key={mins}
                style={[styles.chip, durationMin === mins && styles.chipActive]}
                onPress={() => setDurationMin(mins)}
              >
                <Text
                  style={[
                    styles.chipText,
                    durationMin === mins && styles.chipTextActive,
                  ]}
                >
                  {mins} min
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.rowBetween}>
            <Text style={styles.label}>Shared Public Event (Invite-Only)</Text>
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

          <TouchableOpacity style={styles.createBtn} onPress={handleCreate}>
            <Text style={styles.createBtnText}>Save Scheduled Event</Text>
          </TouchableOpacity>
        </View>
      )}

      {upcomingSessions.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No Upcoming Events</Text>
          <Text style={styles.emptyDesc}>
            Schedule an event above or join a teammate&apos;s scheduled event to
            see it listed here chronologically.
          </Text>
        </View>
      ) : (
        upcomingSessions.map((session) => {
          const startIso = session.scheduledStartAt ?? session.startedAt;
          const isOwner = session.ownerUserId === currentUserId;
          const countdown = formatRelativeEventTime(startIso, nowMs);
          const isStartingSoonOrNow =
            new Date(startIso).getTime() <= nowMs + 5 * 60 * 1000;
          const anotherSessionActive = Boolean(
            activeSessionId && activeSessionId !== session.id,
          );

          return (
            <View key={session.id} style={styles.eventCard}>
              <View style={styles.rowBetween}>
                <Text style={styles.eventTitle}>{session.locationName}</Text>
                <View style={styles.cardHeaderRight}>
                  <View
                    style={[
                      styles.statusPill,
                      isStartingSoonOrNow && styles.statusPillSoon,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusPillText,
                        isStartingSoonOrNow && styles.statusPillTextSoon,
                      ]}
                    >
                      {countdown}
                    </Text>
                  </View>
                  {isOwner && (
                    <TouchableOpacity
                      accessibilityLabel={`Event menu for ${session.locationName}`}
                      style={styles.eventMenuBtn}
                      onPress={() => onOpenEventMenu(session)}
                    >
                      <Text style={styles.eventMenuBtnText}>⋯</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>

              <View style={styles.metaRow}>
                <Text style={styles.eventMeta}>
                  {session.activityType} • Host:{' '}
                </Text>
                {!isOwner && followingUserIds.includes(session.ownerUserId) ? (
                  <TouchableOpacity
                    accessibilityLabel={`View ${session.ownerDisplayName} events`}
                    onPress={() =>
                      onOpenFollowedUserEvents(session.ownerUserId)
                    }
                  >
                    <Text style={[styles.eventMeta, styles.hostLinkText]}>
                      {session.ownerDisplayName}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.eventMeta}>
                    {session.ownerDisplayName}
                  </Text>
                )}
                <Text style={styles.eventMeta}>
                  {session.visibility === 'public_event'
                    ? ` • Shared Event (${session.participantIds.length} joined)`
                    : ' • Personal'}
                </Text>
              </View>

              <Text style={styles.scheduleTime}>
                Start: {new Date(startIso).toLocaleString()}
                {session.scheduledEndAt
                  ? `\nEnd: ${new Date(session.scheduledEndAt).toLocaleString()}`
                  : ''}
              </Text>

              <View style={styles.cardActions}>
                <TouchableOpacity
                  disabled={anotherSessionActive}
                  style={[
                    styles.startNowBtn,
                    anotherSessionActive && styles.disabledBtn,
                  ]}
                  onPress={() => onStartScheduledEvent(session)}
                >
                  <Text style={styles.startNowText}>
                    {isOwner
                      ? 'Start Event & Notify Team'
                      : 'Start Tracking Manually'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.mapBtn}
                  onPress={() => onViewOnMap(session.id)}
                >
                  <Text style={styles.mapBtnText}>Details</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#020617' },
  content: { padding: 14, gap: 12, paddingBottom: 28 },
  topBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  topBannerRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  scopePillGroup: {
    flexDirection: 'row',
    backgroundColor: '#0f172a',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 2,
    gap: 2,
  },
  scopePillBtn: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  scopePillBtnActive: {
    backgroundColor: '#0284c7',
  },
  scopePillText: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  scopePillTextActive: { color: '#ffffff' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  hostLinkText: { color: '#38bdf8', textDecorationLine: 'underline', fontWeight: '700' },
  title: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  refreshBtn: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#38bdf8',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  refreshBtnText: { color: '#38bdf8', fontSize: 12, fontWeight: '700' },
  autoSettingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  autoSettingTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  autoSettingDesc: { color: '#94a3b8', fontSize: 11, marginTop: 3 },
  chevron: { color: '#38bdf8', fontSize: 22, fontWeight: '700' },
  scheduleToggleBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  scheduleToggleText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  formCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#38bdf8',
    padding: 14,
    gap: 10,
  },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  input: {
    backgroundColor: '#020617',
    color: '#f8fafc',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  chipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38bdf8',
  },
  chipText: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: '#38bdf8', fontWeight: '700' },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  createBtn: {
    backgroundColor: '#10b981',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  createBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  emptyCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  emptyDesc: { color: '#94a3b8', fontSize: 12, textAlign: 'center' },
  eventCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 14,
    gap: 8,
  },
  eventTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '800', flex: 1 },
  cardHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eventMenuBtn: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  eventMenuBtnText: { color: '#e2e8f0', fontSize: 15, fontWeight: '800' },
  statusPill: {
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    borderWidth: 1,
    borderColor: '#0284c7',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  statusPillSoon: {
    backgroundColor: 'rgba(251, 191, 36, 0.16)',
    borderColor: '#f59e0b',
  },
  statusPillText: { color: '#38bdf8', fontSize: 11, fontWeight: '700' },
  statusPillTextSoon: { color: '#fbbf24' },
  eventMeta: { color: '#cbd5e1', fontSize: 12 },
  scheduleTime: { color: '#94a3b8', fontSize: 12, lineHeight: 18 },
  cardActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  startNowBtn: {
    flex: 1,
    backgroundColor: '#10b981',
    borderRadius: 9,
    paddingVertical: 10,
    alignItems: 'center',
  },
  disabledBtn: { opacity: 0.45 },
  startNowText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  mapBtn: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 10,
    justifyContent: 'center',
  },
  mapBtnText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
});
