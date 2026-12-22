import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ACTIVITY_TYPES,
  EARLY_NOTIFICATION_OPTIONS,
  formatRelativeEventTime,
  formatSourceLabel,
  getSessionEffectiveDate,
  hasActiveScoreboard,
  isSessionEnded,
  type ActivityType,
  type EarlyNotificationMinutes,
  type SessionFeedQuery,
  type SessionFeedResponse,
  type SessionFilterScope,
  type TrackingSession,
} from '@tracking/shared';
import { SessionCalendarMobile } from './SessionCalendarMobile';

const MOBILE_FEED_PAGE_SIZE = 15;
const MOBILE_VIEW_MODE_STORAGE_KEY = 'tracking_mobile_events_view_mode';

interface EventsFeedPanelProps {
  currentUserId: string;
  isCurrentUserSuperuser?: boolean;
  followingUserIds: string[];
  filterScope: SessionFilterScope;
  onChangeFilterScope: (scope: SessionFilterScope) => void;
  autoStartStopEvents: boolean;
  refreshKey: number;
  starOverrides: Record<string, { starred: boolean; tags?: string[] }>;
  onQuerySessions: (query: SessionFeedQuery) => Promise<SessionFeedResponse>;
  onSessionsLoaded?: (sessions: TrackingSession[]) => void;
  onSelectSession: (sessionId: string) => void;
  onToggleStar: (session: TrackingSession) => void;
  onStartScheduledEvent: (session: TrackingSession) => void;
  onCreateScheduledEvent: (opts: {
    locationName: string;
    activityType: ActivityType;
    isPublicEvent: boolean;
    invitedEmails: string[];
    scheduledStartAt: string;
    scheduledEndAt: string;
    earlyNotificationMinutes?: EarlyNotificationMinutes;
    includeCreatorAsParticipant?: boolean;
  }) => void;
  onOpenProfileSettings: () => void;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEventMenu: (session: TrackingSession) => void;
  onRefresh: () => void;
}

export function EventsFeedPanel({
  currentUserId,
  isCurrentUserSuperuser = false,
  followingUserIds,
  filterScope,
  onChangeFilterScope,
  autoStartStopEvents,
  refreshKey,
  starOverrides,
  onQuerySessions,
  onSessionsLoaded,
  onSelectSession,
  onToggleStar,
  onStartScheduledEvent,
  onCreateScheduledEvent,
  onOpenProfileSettings,
  onOpenFollowedUserEvents,
  onOpenEventMenu,
  onRefresh,
}: EventsFeedPanelProps) {
  const [viewMode, setViewMode] = useState<'feed' | 'calendar'>('feed');
  const [searchInput, setSearchInput] = useState('');

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(MOBILE_VIEW_MODE_STORAGE_KEY)
      .then((saved) => {
        if (active && (saved === 'feed' || saved === 'calendar')) {
          setViewMode(saved);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleChangeViewMode = useCallback((next: 'feed' | 'calendar') => {
    setViewMode(next);
    void AsyncStorage.setItem(MOBILE_VIEW_MODE_STORAGE_KEY, next).catch(() => {});
  }, []);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);

  const [feedSessions, setFeedSessions] = useState<TrackingSession[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  // Schedule new event form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [locationName, setLocationName] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('soccer');
  const [startsInMinutes, setStartsInMinutes] = useState('15');
  const [durationMinutes, setDurationMinutes] = useState('60');
  const [isPublicEvent, setIsPublicEvent] = useState(true);
  const [earlyNotificationMinutes, setEarlyNotificationMinutes] =
    useState<EarlyNotificationMinutes>(0);
  const [includeCreatorAsParticipant, setIncludeCreatorAsParticipant] =
    useState(true);
  const [invitesText, setInvitesText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const onQuerySessionsRef = useRef(onQuerySessions);
  onQuerySessionsRef.current = onQuerySessions;
  const onSessionsLoadedRef = useRef(onSessionsLoaded);
  onSessionsLoadedRef.current = onSessionsLoaded;

  const fetchFeedPage = useCallback(
    async (offset: number, append: boolean, isPullRefresh = false) => {
      const seq = ++requestSeqRef.current;
      if (isPullRefresh) {
        setRefreshing(true);
      } else if (append) {
        setLoadingMore(true);
      } else {
        setLoadingInitial(true);
      }
      setFeedError(null);

      try {
        const res = await onQuerySessionsRef.current({
          scope: filterScope,
          search: debouncedSearch || undefined,
          starredOnly,
          tzOffsetMinutes: new Date().getTimezoneOffset(),
          limit: MOBILE_FEED_PAGE_SIZE,
          offset,
        });
        if (seq !== requestSeqRef.current) return;

        setTotalCount(res.total);
        setHasMore(res.hasMore);
        setNextOffset(res.nextOffset);
        setFeedSessions((prev) => {
          if (!append) return res.sessions;
          const seen = new Set(prev.map((s) => s.id));
          const merged = [...prev];
          for (const item of res.sessions) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        onSessionsLoadedRef.current?.(res.sessions);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setFeedError(
          err instanceof Error ? err.message : 'Unable to load events feed',
        );
      } finally {
        if (seq === requestSeqRef.current) {
          setLoadingInitial(false);
          setLoadingMore(false);
          setRefreshing(false);
        }
      }
    },
    [filterScope, debouncedSearch, starredOnly],
  );

  useEffect(() => {
    if (viewMode !== 'feed') return;
    void fetchFeedPage(0, false);
  }, [viewMode, fetchFeedPage, refreshKey]);

  const displayedSessions = useMemo(() => {
    return feedSessions
      .map((s) => {
        const override = starOverrides[s.id];
        if (!override) return s;
        return { ...s, starred: override.starred, tags: override.tags ?? s.tags };
      })
      .filter((s) => (!starredOnly ? true : Boolean(s.starred)));
  }, [feedSessions, starOverrides, starredOnly]);

  const handleLoadMore = () => {
    if (!hasMore || loadingInitial || loadingMore || refreshing) return;
    void fetchFeedPage(nextOffset, true);
  };

  const handlePullRefresh = () => {
    onRefresh();
    void fetchFeedPage(0, false, true);
  };

  const handleSubmitSchedule = () => {
    setFormError(null);
    const trimmed = locationName.trim();
    if (!trimmed) {
      setFormError('Event / Location name is required.');
      return;
    }
    const startOffsetMin = Math.max(0, Number(startsInMinutes) || 0);
    const durMin = Math.max(5, Math.min(480, Number(durationMinutes) || 60));
    const startDate = new Date(Date.now() + startOffsetMin * 60_000);
    const endDate = new Date(startDate.getTime() + durMin * 60_000);
    const invitedEmails = invitesText
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    onCreateScheduledEvent({
      locationName: trimmed,
      activityType,
      isPublicEvent,
      invitedEmails,
      scheduledStartAt: startDate.toISOString(),
      scheduledEndAt: endDate.toISOString(),
      earlyNotificationMinutes,
      includeCreatorAsParticipant,
    });
    setLocationName('');
    setInvitesText('');
    setEarlyNotificationMinutes(0);
    setIncludeCreatorAsParticipant(true);
    setShowCreateForm(false);
  };

  const renderSessionCard = ({ item: s }: { item: TrackingSession }) => {
    const effDate = getSessionEffectiveDate(s);
    const canManage =
      (s.ownerUserId === currentUserId || isCurrentUserSuperuser) &&
      (isSessionEnded(s.status) || s.status === 'scheduled');
    const statusColor =
      s.status === 'active'
        ? '#34d399'
        : s.status === 'completed'
          ? '#38bdf8'
          : s.status === 'finished'
            ? '#fb923c'
            : s.status === 'scheduled'
              ? '#fbbf24'
              : '#94a3b8';

    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.85}
        onPress={() => onSelectSession(s.id)}
      >
        <View style={styles.cardTopRow}>
          <Text style={styles.cardTitle} numberOfLines={1}>
            {s.locationName}
          </Text>
          <View style={styles.cardTopActions}>
            <Text style={[styles.statusBadge, { color: statusColor }]}>
              {s.status === 'scheduled'
                ? 'UPCOMING'
                : s.status === 'completed'
                  ? 'COMPLETED ✓'
                  : s.status.toUpperCase()}
            </Text>
            <TouchableOpacity
              accessibilityLabel={
                s.starred ? `Unstar ${s.locationName}` : `Star ${s.locationName}`
              }
              style={[styles.starBtn, s.starred && styles.starBtnActive]}
              onPress={() => onToggleStar(s)}
            >
              <Text
                style={[styles.starBtnText, s.starred && styles.starBtnTextActive]}
              >
                {s.starred ? '★' : '☆'}
              </Text>
            </TouchableOpacity>
            {canManage && (
              <TouchableOpacity
                accessibilityLabel={`Event menu for ${s.locationName}`}
                style={styles.menuBtn}
                onPress={() => onOpenEventMenu(s)}
              >
                <Text style={styles.menuBtnText}>⋯</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.cardMeta}>{s.activityType} • Host: </Text>
          {s.ownerUserId !== currentUserId &&
          followingUserIds.includes(s.ownerUserId) ? (
            <TouchableOpacity
              onPress={() => onOpenFollowedUserEvents(s.ownerUserId)}
            >
              <Text style={[styles.cardMeta, styles.hostLink]}>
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
            ? `${formatRelativeEventTime(s.scheduledStartAt)} • ${effDate.toLocaleString()}`
            : effDate.toLocaleString()}
          {s.earlyNotificationMinutes && s.earlyNotificationMinutes > 0
            ? ` • 🔔 ${s.earlyNotificationMinutes}m early`
            : ''}
          {s.visibility === 'public_event'
            ? ` • Event (${s.participantIds.length} joined)`
            : ''}
        </Text>

        {hasActiveScoreboard(s.scoreboard) && s.scoreboard && (
          <View style={styles.scorePill}>
            {s.scoreboard.mode === 'racing' ? (
              <Text style={styles.scorePillText} numberOfLines={1}>
                🏁 {s.scoreboard.period || 'Race'} • {s.scoreboard.raceOrder.length} ranked
              </Text>
            ) : (
              <Text style={styles.scorePillText} numberOfLines={1}>
                {s.scoreboard.homeTeamName}{' '}
                <Text style={styles.scorePillNum}>{s.scoreboard.homeScore}</Text>
                {' – '}
                <Text style={styles.scorePillNum}>{s.scoreboard.awayScore}</Text>{' '}
                {s.scoreboard.awayTeamName}
                {s.scoreboard.period ? `  •  ${s.scoreboard.period}` : ''}
              </Text>
            )}
          </View>
        )}

        {s.tags && s.tags.length > 0 && (
          <View style={styles.tagsRow}>
            {s.tags.map((tag) => (
              <View
                key={tag}
                style={[
                  styles.tagChip,
                  tag === 'starred' && styles.tagChipStarred,
                ]}
              >
                <Text
                  style={[
                    styles.tagChipText,
                    tag === 'starred' && styles.tagChipTextStarred,
                  ]}
                >
                  {tag === 'starred' ? '★ starred' : `#${tag}`}
                </Text>
              </View>
            ))}
          </View>
        )}

        <View style={styles.cardFooter}>
          {s.status === 'scheduled' &&
          (s.ownerUserId === currentUserId ||
            s.participantIds.includes(currentUserId)) ? (
            <TouchableOpacity
              style={styles.startInlineBtn}
              onPress={() => onStartScheduledEvent(s)}
            >
              <Text style={styles.startInlineText}>
                {s.ownerUserId === currentUserId
                  ? 'Start Event & Notify'
                  : 'Start Tracking'}
              </Text>
            </TouchableOpacity>
          ) : (
            <View />
          )}
          <Text style={styles.openHint}>Open Map →</Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.root}>
      {/* Top Search & Filter Controls */}
      <View style={styles.controlsBox}>
        <View style={styles.searchRow}>
          <TextInput
            style={styles.searchInput}
            placeholder="Search by event name or date (e.g. Soccer, 2026-12-16)..."
            placeholderTextColor="#64748b"
            value={searchInput}
            onChangeText={setSearchInput}
            returnKeyType="search"
            autoCapitalize="none"
          />
          {searchInput.length > 0 && (
            <TouchableOpacity
              style={styles.clearBtn}
              onPress={() => {
                setSearchInput('');
                setDebouncedSearch('');
              }}
            >
              <Text style={styles.clearBtnText}>✕</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.filterRow}>
          <TouchableOpacity
            accessibilityLabel="Filter starred sessions"
            style={[styles.starFilterPill, starredOnly && styles.starFilterPillActive]}
            onPress={() => setStarredOnly((v) => !v)}
          >
            <Text
              style={[
                styles.starFilterText,
                starredOnly && styles.starFilterTextActive,
              ]}
            >
              {starredOnly ? '★ Starred' : '☆ Starred'}
            </Text>
          </TouchableOpacity>

          <View style={styles.segmented}>
            <TouchableOpacity
              style={[styles.segBtn, filterScope === 'all' && styles.segBtnActive]}
              onPress={() => onChangeFilterScope('all')}
            >
              <Text
                style={[styles.segText, filterScope === 'all' && styles.segTextActive]}
              >
                All
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.segBtn, filterScope === 'mine' && styles.segBtnActive]}
              onPress={() => onChangeFilterScope('mine')}
            >
              <Text
                style={[styles.segText, filterScope === 'mine' && styles.segTextActive]}
              >
                Mine
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.segmented}>
            <TouchableOpacity
              style={[styles.segBtn, viewMode === 'feed' && styles.segBtnActive]}
              onPress={() => handleChangeViewMode('feed')}
            >
              <Text
                style={[styles.segText, viewMode === 'feed' && styles.segTextActive]}
              >
                Feed
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.segBtn, viewMode === 'calendar' && styles.segBtnActive]}
              onPress={() => handleChangeViewMode('calendar')}
            >
              <Text
                style={[
                  styles.segText,
                  viewMode === 'calendar' && styles.segTextActive,
                ]}
              >
                Calendar
              </Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.createBtn}
            onPress={() => setShowCreateForm((v) => !v)}
          >
            <Text style={styles.createBtnText}>
              {showCreateForm ? 'Close' : '+ Event'}
            </Text>
          </TouchableOpacity>
        </View>

        {showCreateForm && (
          <View style={styles.createForm}>
            <Text style={styles.formHeading}>Schedule Upcoming Event</Text>
            <TextInput
              style={styles.formInput}
              placeholder="Event / Location name"
              placeholderTextColor="#64748b"
              value={locationName}
              onChangeText={setLocationName}
            />
            <View style={styles.activityRow}>
              {ACTIVITY_TYPES.map((a) => (
                <TouchableOpacity
                  key={a.id}
                  style={[
                    styles.activityChip,
                    activityType === a.id && styles.activityChipActive,
                  ]}
                  onPress={() => setActivityType(a.id)}
                >
                  <Text
                    style={[
                      styles.activityChipText,
                      activityType === a.id && styles.activityChipTextActive,
                    ]}
                  >
                    {a.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.inlineInputs}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Starts in (min)</Text>
                <TextInput
                  style={styles.formInput}
                  keyboardType="numeric"
                  value={startsInMinutes}
                  onChangeText={setStartsInMinutes}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Duration (min)</Text>
                <TextInput
                  style={styles.formInput}
                  keyboardType="numeric"
                  value={durationMinutes}
                  onChangeText={setDurationMinutes}
                />
              </View>
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.fieldLabel}>Public Event (invite teammates)</Text>
              <Switch value={isPublicEvent} onValueChange={setIsPublicEvent} />
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.fieldLabel}>Include me as participant (auto-start)</Text>
              <Switch
                value={includeCreatorAsParticipant}
                onValueChange={setIncludeCreatorAsParticipant}
              />
            </View>
            <Text style={styles.fieldLabel}>Early Notification &amp; Tracking Window</Text>
            <View style={styles.activityRow}>
              {EARLY_NOTIFICATION_OPTIONS.map((mins) => (
                <TouchableOpacity
                  key={mins}
                  style={[
                    styles.activityChip,
                    earlyNotificationMinutes === mins && styles.activityChipActive,
                  ]}
                  onPress={() => setEarlyNotificationMinutes(mins)}
                >
                  <Text
                    style={[
                      styles.activityChipText,
                      earlyNotificationMinutes === mins && styles.activityChipTextActive,
                    ]}
                  >
                    {mins === 0 ? 'Off' : `${mins}m early`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            {isPublicEvent && (
              <TextInput
                style={styles.formInput}
                placeholder="Invite emails (comma-separated)"
                placeholderTextColor="#64748b"
                value={invitesText}
                onChangeText={setInvitesText}
                autoCapitalize="none"
              />
            )}
            {formError && <Text style={styles.errorText}>{formError}</Text>}
            <TouchableOpacity style={styles.submitBtn} onPress={handleSubmitSchedule}>
              <Text style={styles.submitBtnText}>Schedule Event</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {viewMode === 'calendar' ? (
        <SessionCalendarMobile
          currentUserId={currentUserId}
          isCurrentUserSuperuser={isCurrentUserSuperuser}
          followingUserIds={followingUserIds}
          scope={filterScope}
          search={debouncedSearch}
          starredOnly={starredOnly}
          refreshKey={refreshKey}
          starOverrides={starOverrides}
          onQuerySessions={onQuerySessions}
          onSelectSession={onSelectSession}
          onToggleStar={onToggleStar}
          onStartScheduledEvent={onStartScheduledEvent}
          onOpenFollowedUserEvents={onOpenFollowedUserEvents}
          onOpenEventMenu={onOpenEventMenu}
        />
      ) : (
        <FlatList
          data={displayedSessions}
          keyExtractor={(item) => item.id}
          renderItem={renderSessionCard}
          contentContainerStyle={styles.listContent}
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.4}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handlePullRefresh}
              tintColor="#38bdf8"
            />
          }
          ListHeaderComponent={
            <View style={styles.listHeader}>
              <Text style={styles.summaryText}>
                {loadingInitial
                  ? 'Loading events…'
                  : `Showing ${displayedSessions.length} of ${totalCount} ${
                      totalCount === 1 ? 'event' : 'events'
                    }`}
                {starredOnly ? ' • ★ Starred' : ''}
              </Text>
              <TouchableOpacity onPress={onOpenProfileSettings}>
                <Text style={styles.autoStartBadge}>
                  Auto-Start: {autoStartStopEvents ? 'ON' : 'OFF'}
                </Text>
              </TouchableOpacity>
            </View>
          }
          ListEmptyComponent={
            loadingInitial ? (
              <View style={styles.emptyBox}>
                <ActivityIndicator size="small" color="#38bdf8" />
              </View>
            ) : (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>No matching events</Text>
                <Text style={styles.emptyText}>
                  {feedError ??
                    (starredOnly
                      ? 'Tap ☆ on any event card to star it.'
                      : 'Try another search or schedule a new event.')}
                </Text>
              </View>
            )
          }
          ListFooterComponent={
            loadingMore ? (
              <View style={styles.footerLoader}>
                <ActivityIndicator size="small" color="#38bdf8" />
                <Text style={styles.footerText}>Loading more events…</Text>
              </View>
            ) : hasMore ? (
              <TouchableOpacity style={styles.loadMoreBtn} onPress={handleLoadMore}>
                <Text style={styles.loadMoreText}>Load More Events</Text>
              </TouchableOpacity>
            ) : displayedSessions.length > 0 ? (
              <Text style={styles.endText}>End of events feed</Text>
            ) : null
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#020617' },
  controlsBox: {
    backgroundColor: '#0f172a',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
    padding: 12,
    gap: 10,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: '#f8fafc',
    fontSize: 13,
  },
  clearBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: { color: '#cbd5e1', fontWeight: '700' },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  starFilterPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  starFilterPillActive: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: '#f59e0b',
  },
  starFilterText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  starFilterTextActive: { color: '#fbbf24' },
  segmented: {
    flexDirection: 'row',
    backgroundColor: '#020617',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 2,
  },
  segBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  segBtnActive: {
    backgroundColor: '#0284c7',
  },
  segText: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  segTextActive: { color: '#ffffff' },
  createBtn: {
    marginLeft: 'auto',
    backgroundColor: '#0284c7',
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  createBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  createForm: {
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
    paddingTop: 10,
    gap: 8,
  },
  formHeading: { color: '#f8fafc', fontSize: 14, fontWeight: '700' },
  formInput: {
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: '#f8fafc',
    fontSize: 13,
  },
  activityRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  activityChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  activityChipActive: {
    backgroundColor: '#0284c7',
    borderColor: '#38bdf8',
  },
  activityChipText: { color: '#cbd5e1', fontSize: 11, fontWeight: '600' },
  activityChipTextActive: { color: '#ffffff' },
  inlineInputs: { flexDirection: 'row', gap: 10 },
  fieldLabel: { color: '#94a3b8', fontSize: 11, marginBottom: 4 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  submitBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  submitBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  errorText: { color: '#f87171', fontSize: 12 },
  listContent: { padding: 12, paddingBottom: 28, gap: 10 },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  summaryText: { color: '#94a3b8', fontSize: 12 },
  autoStartBadge: { color: '#38bdf8', fontSize: 11, fontWeight: '700' },
  card: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 12,
    padding: 13,
    gap: 6,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '700', flex: 1 },
  cardTopActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusBadge: { fontSize: 10, fontWeight: '800' },
  starBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#020617',
    alignItems: 'center',
    justifyContent: 'center',
  },
  starBtnActive: {
    borderColor: '#f59e0b',
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
  },
  starBtnText: { color: '#94a3b8', fontSize: 15 },
  starBtnTextActive: { color: '#fbbf24' },
  menuBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#1e293b',
  },
  menuBtnText: { color: '#cbd5e1', fontWeight: '800' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  cardMeta: { color: '#94a3b8', fontSize: 12 },
  hostLink: { color: '#38bdf8', textDecorationLine: 'underline' },
  tagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tagChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  tagChipStarred: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderColor: 'rgba(245, 158, 11, 0.55)',
  },
  tagChipText: { color: '#cbd5e1', fontSize: 10, fontWeight: '700' },
  tagChipTextStarred: { color: '#fbbf24' },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  startInlineBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  startInlineText: { color: '#ffffff', fontSize: 11, fontWeight: '700' },
  openHint: { color: '#38bdf8', fontSize: 12, fontWeight: '700' },
  scorePill: {
    alignSelf: 'flex-start',
    marginTop: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  scorePillText: {
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: '600',
  },
  scorePillNum: {
    color: '#38bdf8',
    fontWeight: '800',
  },
  emptyBox: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '700' },
  emptyText: { color: '#94a3b8', fontSize: 12, textAlign: 'center' },
  footerLoader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  footerText: { color: '#94a3b8', fontSize: 12 },
  loadMoreBtn: {
    marginTop: 6,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  loadMoreText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  endText: {
    color: '#64748b',
    fontSize: 11,
    textAlign: 'center',
    paddingVertical: 12,
  },
});
