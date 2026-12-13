import React, { useEffect, useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  canUserClaimTracker,
  DEFAULT_SPEED_WINDOW_SECONDS,
  filterSessionsByScope,
  formatSourceLabel,
  getUserInitials,
  isSessionEnded,
  MAX_LIVE_POSITION_USERS,
  selectPrioritizedLiveParticipants,
  TRACK_COLORS,
  type MapLayerMode,
  type SessionDetailResponse,
  type SessionFilterScope,
  type TrackingSession,
} from '@tracking/shared';
import { OsmTrackMap } from './OsmTrackMap';
import { TimelineSlider } from './TimelineSlider';
import { SpeedTelemetryPanel } from './SpeedTelemetryPanel';

interface SessionMapPanelProps {
  currentUserId: string;
  isCurrentUserSuperuser?: boolean;
  followingUserIds: string[];
  filterScope: SessionFilterScope;
  onChangeFilterScope: (scope: SessionFilterScope) => void;
  sessions: TrackingSession[];
  selectedSessionId: string | null;
  sessionDetail: SessionDetailResponse | null;
  activeSessionId?: string | null;
  locallyStoppedSessionIds?: Set<string>;
  userWidgetMinimized: boolean;
  onToggleUserWidgetMinimized: () => void;
  onStopLocalTracking?: () => void;
  onResumeLocalTracking?: (session: TrackingSession) => void;
  onEndEvent?: (session: TrackingSession) => void;
  isLiveMode: boolean;
  onActivateLive: () => void;
  onScrubAwayFromLive: () => void;
  onSelectSession: (sessionId: string) => void;
  onToggleFollow: (targetUserId: string) => void;
  onClaimTracker?: (sessionId: string, trackerId: string) => Promise<void>;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEventMenu: (session: TrackingSession) => void;
  onRefresh: () => void;
}

export function SessionMapPanel({
  currentUserId,
  isCurrentUserSuperuser = false,
  followingUserIds,
  filterScope,
  onChangeFilterScope,
  sessions,
  selectedSessionId,
  sessionDetail,
  activeSessionId = null,
  locallyStoppedSessionIds,
  userWidgetMinimized,
  onToggleUserWidgetMinimized,
  onStopLocalTracking,
  onResumeLocalTracking,
  onEndEvent,
  isLiveMode,
  onActivateLive,
  onScrubAwayFromLive,
  onSelectSession,
  onToggleFollow,
  onClaimTracker,
  onOpenFollowedUserEvents,
  onOpenEventMenu,
  onRefresh,
}: SessionMapPanelProps) {
  const [followLive, setFollowLive] = useState(true);
  const [sliderValue, setSliderValue] = useState(1000);
  const [playing, setPlaying] = useState(false);
  const [layerMode, setLayerMode] = useState<MapLayerMode>('track');
  const [liveClockMs, setLiveClockMs] = useState(() => Date.now());
  const [speedWindowSeconds, setSpeedWindowSeconds] = useState<number>(
    DEFAULT_SPEED_WINDOW_SECONDS,
  );
  const [claimBusy, setClaimBusy] = useState(false);
  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(
    null,
  );

  const sortedSessions = useMemo(
    () =>
      filterSessionsByScope(
        sessions,
        currentUserId,
        followingUserIds,
        filterScope,
      ).sort(
        (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      ),
    [sessions, currentUserId, followingUserIds, filterScope],
  );

  const allTracks = sessionDetail?.tracks ?? [];
  const isActive = sessionDetail?.session.status === 'active';

  // Default layer: 'positions' (Players) when session is active; 'track' otherwise
  useEffect(() => {
    setLayerMode(isActive ? 'positions' : 'track');
  }, [selectedSessionId, sessionDetail?.session.id, isActive]);

  // Grow timeline end time as active event progresses
  useEffect(() => {
    if (!isActive) return;
    setLiveClockMs(Date.now());
    const timer = setInterval(() => setLiveClockMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isActive, selectedSessionId]);

  // Default to selecting the active user if they are part of this session; otherwise first participant
  useEffect(() => {
    const activeUserInSession = allTracks.some((t) => t.userId === currentUserId);
    if (activeUserInSession) {
      setSelectedParticipantId(currentUserId);
    } else {
      setSelectedParticipantId(allTracks[0]?.userId ?? null);
    }
  }, [selectedSessionId, sessionDetail?.session.id, currentUserId, allTracks.length]);

  const trackColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    allTracks.forEach((t, idx) => {
      map[t.userId] = TRACK_COLORS[idx % TRACK_COLORS.length];
    });
    return map;
  }, [allTracks]);

  const selectedTrack = useMemo(
    () =>
      allTracks.find((t) => t.userId === selectedParticipantId) ??
      allTracks[0] ??
      null,
    [allTracks, selectedParticipantId],
  );

  const prioritizedLiveTracks = useMemo(
    () =>
      selectPrioritizedLiveParticipants(
        allTracks,
        followingUserIds,
        MAX_LIVE_POSITION_USERS,
      ),
    [allTracks, followingUserIds],
  );

  // In 'positions' layer show up to 20 prioritized players; otherwise only the selected user's track
  const visibleMapTracks = useMemo(() => {
    if (layerMode === 'positions') return prioritizedLiveTracks;
    return selectedTrack ? [selectedTrack] : [];
  }, [layerMode, prioritizedLiveTracks, selectedTrack]);

  const activeUserTrack = useMemo(
    () => allTracks.find((t) => t.userId === currentUserId) ?? null,
    [allTracks, currentUserId],
  );

  const otherParticipantTracks = useMemo(
    () => allTracks.filter((t) => t.userId !== currentUserId),
    [allTracks, currentUserId],
  );

  const timeBounds = useMemo(() => {
    const all = allTracks.flatMap((t) => t.samples);
    if (all.length === 0) {
      if (isActive && sessionDetail?.session.startedAt) {
        const startMs = new Date(sessionDetail.session.startedAt).getTime();
        return { minMs: startMs, maxMs: Math.max(liveClockMs, startMs + 1000) };
      }
      return null;
    }
    let minMs = Infinity;
    let maxMs = -Infinity;
    for (const s of all) {
      const ms = new Date(s.recordedAt).getTime();
      if (ms < minMs) minMs = ms;
      if (ms > maxMs) maxMs = ms;
    }
    if (isActive) {
      maxMs = Math.max(maxMs, liveClockMs);
    }
    return { minMs, maxMs: Math.max(maxMs, minMs + 1000) };
  }, [allTracks, isActive, liveClockMs, sessionDetail?.session.startedAt]);

  const cursorMs = useMemo(() => {
    if (!timeBounds) return null;
    if (isLiveMode) return timeBounds.maxMs;
    return Math.round(
      timeBounds.minMs + (timeBounds.maxMs - timeBounds.minMs) * (sliderValue / 1000),
    );
  }, [timeBounds, sliderValue, isLiveMode]);

  useEffect(() => {
    if (isLiveMode) {
      setSliderValue(1000);
      setPlaying(false);
    }
  }, [isLiveMode]);

  useEffect(() => {
    setSliderValue(1000);
    setPlaying(false);
  }, [selectedSessionId]);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      setSliderValue((prev) => {
        if (prev >= 1000) {
          setPlaying(false);
          return 1000;
        }
        return Math.min(1000, prev + 20);
      });
    }, 150);
    return () => clearInterval(timer);
  }, [playing]);

  return (
    <View style={styles.container}>
      <View style={styles.mapWrapper}>
        <OsmTrackMap
          tracks={visibleMapTracks}
          trackColorMap={trackColorMap}
          layerMode={layerMode}
          cursorMs={cursorMs}
          isLiveMode={isLiveMode}
          isActiveSession={isActive}
          selectedParticipantId={selectedTrack?.userId ?? null}
          onSelectParticipant={setSelectedParticipantId}
        />

        <View style={styles.layerBar}>
          <TouchableOpacity
            accessibilityLabel="Map layer Players"
            style={[
              styles.layerBtn,
              layerMode === 'positions' && styles.layerBtnActive,
            ]}
            onPress={() => setLayerMode('positions')}
          >
            <Text style={styles.layerBtnText}>Players</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityLabel="Map layer Track"
            style={[styles.layerBtn, layerMode === 'track' && styles.layerBtnActive]}
            onPress={() => setLayerMode('track')}
          >
            <Text style={styles.layerBtnText}>Track</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityLabel="Map layer Heat Graph"
            style={[
              styles.layerBtn,
              layerMode === 'heatmap' && styles.layerBtnActive,
            ]}
            onPress={() => setLayerMode('heatmap')}
          >
            <Text style={styles.layerBtnText}>Heat</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.overlayTop}>
          <TouchableOpacity style={styles.pillBtn} onPress={onRefresh}>
            <Text style={styles.pillBtnText}>Refresh</Text>
          </TouchableOpacity>
          {isActive && (
            <View style={styles.followPill}>
              <Text style={styles.pillBtnText}>Follow</Text>
              <Switch value={followLive} onValueChange={setFollowLive} />
            </View>
          )}
        </View>
      </View>

      {timeBounds && (
        <TimelineSlider
          value={isLiveMode ? 1000 : sliderValue}
          playing={playing}
          isLiveMode={isLiveMode}
          timestampLabel={
            cursorMs ? new Date(cursorMs).toLocaleTimeString() : '--:--:--'
          }
          onChange={(v) => {
            setPlaying(false);
            setSliderValue(v);
            if (isLiveMode) {
              onScrubAwayFromLive();
            }
          }}
          onTogglePlay={() => {
            if (isLiveMode) {
              onScrubAwayFromLive();
            }
            if (sliderValue >= 1000) setSliderValue(0);
            setPlaying((p) => !p);
          }}
          onPressLive={() => {
            setPlaying(false);
            setSliderValue(1000);
            onActivateLive();
          }}
        />
      )}

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {allTracks.length > 0 && (
          <View style={styles.participantsSection}>
            <View style={styles.rowBetween}>
              <Text style={styles.sectionTitle}>
                Participants ({allTracks.length})
              </Text>
              {selectedTrack && (
                <Text style={styles.viewingBadge}>
                  Viewing: {selectedTrack.firstName}
                </Text>
              )}
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.avatarStrip}
            >
              {activeUserTrack && (
                <TouchableOpacity
                  key={activeUserTrack.userId}
                  accessibilityLabel={`Select ${activeUserTrack.firstName}`}
                  style={styles.avatarItem}
                  onPress={() => setSelectedParticipantId(activeUserTrack.userId)}
                >
                  <View
                    style={[
                      styles.participantAvatar,
                      {
                        backgroundColor:
                          trackColorMap[activeUserTrack.userId] ?? TRACK_COLORS[0],
                        borderColor:
                          selectedTrack?.userId === activeUserTrack.userId
                            ? '#ffffff'
                            : '#334155',
                        borderWidth:
                          selectedTrack?.userId === activeUserTrack.userId ? 3 : 2,
                      },
                    ]}
                  >
                    <Text style={styles.participantAvatarText}>
                      {getUserInitials(
                        activeUserTrack.firstName,
                        activeUserTrack.lastName,
                      )}
                    </Text>
                    <View style={styles.youTag}>
                      <Text style={styles.youTagText}>YOU</Text>
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.avatarFirstName,
                      selectedTrack?.userId === activeUserTrack.userId &&
                        styles.avatarFirstNameActive,
                    ]}
                  >
                    {activeUserTrack.firstName}
                  </Text>
                </TouchableOpacity>
              )}

              {activeUserTrack && otherParticipantTracks.length > 0 && (
                <View style={styles.avatarDivider} />
              )}

              {otherParticipantTracks.map((track) => {
                const color = trackColorMap[track.userId] ?? TRACK_COLORS[0];
                const isSelected = selectedTrack?.userId === track.userId;
                const isTracker = Boolean(track.isAnonymousTracker);
                const isFollowingUser =
                  !isTracker && followingUserIds.includes(track.userId);
                return (
                  <View key={track.userId} style={styles.avatarItem}>
                    <TouchableOpacity
                      accessibilityLabel={`Select ${track.firstName}`}
                      onPress={() => setSelectedParticipantId(track.userId)}
                    >
                      <View
                        style={[
                          styles.participantAvatar,
                          {
                            backgroundColor: color,
                            borderColor: isSelected
                              ? '#ffffff'
                              : isTracker
                                ? '#fbbf24'
                                : '#334155',
                            borderWidth: isSelected ? 3 : 2,
                          },
                        ]}
                      >
                        <Text style={styles.participantAvatarText}>
                          {isTracker
                            ? (track.trackerId ?? track.firstName)
                                .slice(0, 3)
                                .toUpperCase()
                            : getUserInitials(track.firstName, track.lastName)}
                        </Text>
                        {isTracker && (
                          <View style={[styles.youTag, { backgroundColor: '#f59e0b' }]}>
                            <Text style={[styles.youTagText, { color: '#020617' }]}>
                              TRK
                            </Text>
                          </View>
                        )}
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityLabel={
                        isFollowingUser
                          ? `View ${track.firstName} events`
                          : `Select ${track.firstName}`
                      }
                      onPress={() =>
                        isFollowingUser
                          ? onOpenFollowedUserEvents(track.userId)
                          : setSelectedParticipantId(track.userId)
                      }
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.avatarFirstName,
                          isSelected && styles.avatarFirstNameActive,
                          isFollowingUser && styles.followedNameLink,
                        ]}
                      >
                        {track.firstName}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        )}

        {sessionDetail &&
          sessionDetail.session.status === 'active' &&
          (() => {
            const sess = sessionDetail.session;
            const isRecordingThis = activeSessionId === sess.id;
            const isLocallyStoppedThis = Boolean(
              locallyStoppedSessionIds?.has(sess.id),
            );
            const isCreator =
              sess.ownerUserId === currentUserId || isCurrentUserSuperuser;
            if (!isRecordingThis && !isLocallyStoppedThis && !isCreator) {
              return null;
            }
            return (
              <View style={styles.activeEventControlBar}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.activeEventBarTitle}>
                    {isRecordingThis
                      ? '● Recording Active'
                      : isLocallyStoppedThis
                        ? '⏸ Stopped Locally'
                        : '● Active Event'}
                  </Text>
                  <Text style={styles.activeEventBarSub} numberOfLines={1}>
                    {sess.locationName}
                  </Text>
                </View>
                <View style={styles.activeEventBarBtns}>
                  {isRecordingThis && onStopLocalTracking && (
                    <TouchableOpacity
                      style={styles.barStopLocalBtn}
                      onPress={onStopLocalTracking}
                    >
                      <Text style={styles.barBtnText}>Stop</Text>
                    </TouchableOpacity>
                  )}
                  {isLocallyStoppedThis && !isRecordingThis && onResumeLocalTracking && (
                    <TouchableOpacity
                      style={styles.barResumeBtn}
                      onPress={() => onResumeLocalTracking(sess)}
                    >
                      <Text style={styles.barBtnText}>▶ Resume</Text>
                    </TouchableOpacity>
                  )}
                  {isCreator && onEndEvent && (
                    <TouchableOpacity
                      style={styles.barEndEventBtn}
                      onPress={() => onEndEvent(sess)}
                    >
                      <Text style={styles.barBtnText}>End Event</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })()}

        {selectedTrack && sessionDetail && (() => {
          const claimCheck =
            selectedTrack.isAnonymousTracker && selectedTrack.trackerId
              ? canUserClaimTracker(
                  sessionDetail.session,
                  currentUserId,
                  selectedTrack.trackerId,
                )
              : null;
          return (
            <SpeedTelemetryPanel
              track={selectedTrack}
              isHost={selectedTrack.userId === sessionDetail.session.ownerUserId}
              isCurrentUser={selectedTrack.userId === currentUserId}
              isFollowing={
                !selectedTrack.isAnonymousTracker &&
                followingUserIds.includes(selectedTrack.userId)
              }
              canClaimTracker={claimCheck?.allowed ?? false}
              claimDisabledReason={claimCheck?.reason}
              claimBusy={claimBusy}
              onClaimTracker={
                selectedTrack.isAnonymousTracker &&
                selectedTrack.trackerId &&
                onClaimTracker
                  ? () => {
                      const tId = selectedTrack.trackerId!;
                      setClaimBusy(true);
                      void onClaimTracker(sessionDetail.session.id, tId)
                        .then(() => setSelectedParticipantId(currentUserId))
                        .finally(() => setClaimBusy(false));
                    }
                  : undefined
              }
              onToggleFollow={() => onToggleFollow(selectedTrack.userId)}
              onPressFollowedUser={() =>
                onOpenFollowedUserEvents(selectedTrack.userId)
              }
              cursorMs={cursorMs}
              windowSeconds={speedWindowSeconds}
              onChangeWindowSeconds={setSpeedWindowSeconds}
              color={trackColorMap[selectedTrack.userId] ?? TRACK_COLORS[0]}
              minimized={userWidgetMinimized}
              onToggleMinimized={onToggleUserWidgetMinimized}
            />
          );
        })()}

        <View style={styles.rowBetween}>
          <Text style={styles.sectionTitle}>
            Sessions &amp; Events ({sortedSessions.length})
          </Text>
          <View style={styles.scopePillGroup}>
            <TouchableOpacity
              accessibilityLabel="Filter sessions all"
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
              accessibilityLabel="Filter sessions mine"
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
        </View>

        {sortedSessions.length === 0 ? (
          <Text style={styles.emptyText}>
            No sessions yet. Open the Track tab to start recording a session.
          </Text>
        ) : (
          sortedSessions.map((s) => (
            <TouchableOpacity
              key={s.id}
              style={[
                styles.sessionCard,
                selectedSessionId === s.id && styles.sessionCardSelected,
              ]}
              onPress={() => onSelectSession(s.id)}
            >
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>{s.locationName}</Text>
                <View style={styles.cardHeaderRight}>
                  <Text
                    style={[
                      styles.statusBadge,
                      {
                        color:
                          s.status === 'active'
                            ? '#38bdf8'
                            : s.status === 'completed'
                              ? '#34d399'
                              : s.status === 'finished'
                                ? '#fb923c'
                                : s.status === 'scheduled'
                                  ? '#fbbf24'
                                  : '#94a3b8',
                      },
                    ]}
                  >
                    {s.status === 'scheduled'
                      ? 'UPCOMING'
                      : s.status === 'completed'
                        ? 'COMPLETED ✓'
                        : s.status.toUpperCase()}
                  </Text>
                  {s.ownerUserId === currentUserId &&
                    (isSessionEnded(s.status) || s.status === 'scheduled') && (
                      <TouchableOpacity
                        accessibilityLabel={`Event menu for ${s.locationName}`}
                        style={styles.eventMenuBtn}
                        onPress={() => onOpenEventMenu(s)}
                      >
                        <Text style={styles.eventMenuBtnText}>⋯</Text>
                      </TouchableOpacity>
                    )}
                </View>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.cardMeta}>{s.activityType} • Host: </Text>
                {s.ownerUserId !== currentUserId &&
                followingUserIds.includes(s.ownerUserId) ? (
                  <TouchableOpacity
                    accessibilityLabel={`View ${s.ownerDisplayName} events`}
                    onPress={() => onOpenFollowedUserEvents(s.ownerUserId)}
                  >
                    <Text style={[styles.cardMeta, styles.hostLinkText]}>
                      {s.ownerDisplayName}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.cardMeta}>{s.ownerDisplayName}</Text>
                )}
                <Text style={styles.cardMeta}>
                  {' '}
                  • {formatSourceLabel(s.deviceMetadata.sourceType)}
                </Text>
              </View>
              <Text style={styles.cardMeta}>
                {s.status === 'scheduled' && s.scheduledStartAt
                  ? `Scheduled: ${new Date(s.scheduledStartAt).toLocaleString()}`
                  : new Date(s.startedAt).toLocaleString()}
                {s.visibility === 'public_event'
                  ? ` • Public Event (${s.participantIds.length} joined)`
                  : ''}
                {s.ownerUserId !== currentUserId &&
                !s.participantIds.includes(currentUserId)
                  ? ' • Following'
                  : ''}
              </Text>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#020617' },
  mapWrapper: { height: 270, position: 'relative' },
  layerBar: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 3,
    gap: 4,
  },
  layerBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  layerBtnActive: {
    backgroundColor: '#0284c7',
  },
  layerBtnText: { color: '#f8fafc', fontSize: 11, fontWeight: '700' },
  overlayTop: {
    position: 'absolute',
    top: 10,
    right: 10,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  pillBtn: {
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderColor: '#38bdf8',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  followPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderColor: '#334155',
    borderWidth: 1,
    paddingLeft: 10,
    paddingRight: 4,
    borderRadius: 999,
  },
  pillBtnText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  list: { flex: 1 },
  listContent: { padding: 14, gap: 12 },
  participantsSection: { gap: 8 },
  viewingBadge: { color: '#38bdf8', fontSize: 12, fontWeight: '700' },
  avatarStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  avatarItem: {
    alignItems: 'center',
    width: 62,
    gap: 5,
  },
  participantAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  participantAvatarText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  youTag: {
    position: 'absolute',
    bottom: -4,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#34d399',
    borderRadius: 999,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  youTagText: {
    color: '#34d399',
    fontSize: 8,
    fontWeight: '800',
  },
  avatarFirstName: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  avatarFirstNameActive: {
    color: '#38bdf8',
    fontWeight: '800',
  },
  followedNameLink: {
    textDecorationLine: 'underline',
  },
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
    paddingHorizontal: 12,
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
  avatarDivider: {
    width: 1,
    height: 36,
    backgroundColor: '#334155',
    marginBottom: 14,
  },
  sectionTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '800' },
  emptyText: { color: '#94a3b8', fontSize: 13 },
  sessionCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 4,
  },
  sessionCardSelected: {
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '700', flex: 1 },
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
  statusBadge: { fontSize: 11, fontWeight: '800' },
  cardMeta: { color: '#cbd5e1', fontSize: 12 },
  activeEventControlBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#10b981',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  activeEventBarTitle: { color: '#34d399', fontSize: 11, fontWeight: '800' },
  activeEventBarSub: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  activeEventBarBtns: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  barStopLocalBtn: {
    backgroundColor: '#d97706',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  barResumeBtn: {
    backgroundColor: '#10b981',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  barEndEventBtn: {
    backgroundColor: '#ef4444',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  barBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
});
