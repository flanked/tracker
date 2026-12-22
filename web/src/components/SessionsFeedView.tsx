import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTIVITY_TYPES,
  EARLY_NOTIFICATION_OPTIONS,
  formatRelativeEventTime,
  getSessionEffectiveDate,
  hasActiveScoreboard,
  isSessionEnded,
  isSuperuser,
  type ActivityType,
  type EarlyNotificationMinutes,
  type SessionFilterScope,
  type TrackingSession,
  type UserProfile,
} from '@tracking/shared';
import { webApi } from '../api';
import { SessionCalendarView } from './SessionCalendarView';
import { ScorebugWidget } from './ScorebugWidget';

const FEED_PAGE_SIZE = 20;
const VIEW_MODE_STORAGE_KEY = 'tracking_web_events_view_mode';

function loadSavedViewMode(): 'feed' | 'calendar' {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'calendar'
      ? 'calendar'
      : 'feed';
  } catch {
    return 'feed';
  }
}

interface SessionsFeedViewProps {
  token: string;
  user: UserProfile;
  scope: SessionFilterScope;
  onChangeScope: (scope: SessionFilterScope) => void;
  followingIdSet: Set<string>;
  refreshKey: number;
  starOverrides: Record<string, { starred: boolean; tags?: string[] }>;
  onSessionsLoaded?: (sessions: TrackingSession[]) => void;
  onSelectSession: (sessionId: string) => void;
  onToggleStar: (session: TrackingSession) => void;
  onRefreshAll: () => void;
  onStartScheduledSession: (sessionId: string) => void;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEditEventModal: (session: TrackingSession, confirmDelete: boolean) => void;
  // Create & Join forms state/handlers
  showEventForm: boolean;
  setShowEventForm: (next: boolean | ((v: boolean) => boolean)) => void;
  showJoinForm: boolean;
  setShowJoinForm: (next: boolean | ((v: boolean) => boolean)) => void;
  joinTokenInput: string;
  setJoinTokenInput: (v: string) => void;
  onJoinByTokenSubmit: (e: React.FormEvent) => void;
  eventLocationName: string;
  setEventLocationName: (v: string) => void;
  eventActivity: ActivityType;
  setEventActivity: (v: ActivityType) => void;
  eventSampleHz: number;
  setEventSampleHz: (v: number) => void;
  eventScheduledStart: string;
  setEventScheduledStart: (v: string) => void;
  eventDurationMinutes: number;
  setEventDurationMinutes: (v: number) => void;
  eventEarlyNotificationMinutes: EarlyNotificationMinutes;
  setEventEarlyNotificationMinutes: (v: EarlyNotificationMinutes) => void;
  eventIncludeCreator: boolean;
  setEventIncludeCreator: (v: boolean) => void;
  eventInvitesText: string;
  setEventInvitesText: (v: string) => void;
  onCreateEvent: (e: React.FormEvent) => void;
}

export function SessionsFeedView({
  token,
  user,
  scope,
  onChangeScope,
  followingIdSet,
  refreshKey,
  starOverrides,
  onSessionsLoaded,
  onSelectSession,
  onToggleStar,
  onRefreshAll,
  onStartScheduledSession,
  onOpenFollowedUserEvents,
  onOpenEditEventModal,
  showEventForm,
  setShowEventForm,
  showJoinForm,
  setShowJoinForm,
  joinTokenInput,
  setJoinTokenInput,
  onJoinByTokenSubmit,
  eventLocationName,
  setEventLocationName,
  eventActivity,
  setEventActivity,
  eventSampleHz,
  setEventSampleHz,
  eventScheduledStart,
  setEventScheduledStart,
  eventDurationMinutes,
  setEventDurationMinutes,
  eventEarlyNotificationMinutes,
  setEventEarlyNotificationMinutes,
  eventIncludeCreator,
  setEventIncludeCreator,
  eventInvitesText,
  setEventInvitesText,
  onCreateEvent,
}: SessionsFeedViewProps) {
  const [viewMode, setViewMode] = useState<'feed' | 'calendar'>(loadSavedViewMode);
  const [searchInput, setSearchInput] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // ignore storage errors
    }
  }, [viewMode]);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);

  const [feedSessions, setFeedSessions] = useState<TrackingSession[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [openMenuSessionId, setOpenMenuSessionId] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);

  // Debounce free-text search by 250ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Close open popover menu when clicking outside
  useEffect(() => {
    if (!openMenuSessionId) return;
    const onDocClick = () => setOpenMenuSessionId(null);
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [openMenuSessionId]);

  const onSessionsLoadedRef = useRef(onSessionsLoaded);
  onSessionsLoadedRef.current = onSessionsLoaded;

  const fetchFeedPage = useCallback(
    async (offset: number, append: boolean) => {
      const seq = ++requestSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoadingInitial(true);
      }
      setFeedError(null);

      try {
        const res = await webApi.querySessions(token, {
          scope,
          search: debouncedSearch || undefined,
          date: dateFilter || undefined,
          starredOnly,
          tzOffsetMinutes: new Date().getTimezoneOffset(),
          limit: FEED_PAGE_SIZE,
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
          err instanceof Error ? err.message : 'Unable to load sessions feed',
        );
      } finally {
        if (seq === requestSeqRef.current) {
          setLoadingInitial(false);
          setLoadingMore(false);
        }
      }
    },
    [token, scope, debouncedSearch, dateFilter, starredOnly],
  );

  // Load page 0 whenever filters or refreshKey change
  useEffect(() => {
    if (viewMode !== 'feed') return;
    void fetchFeedPage(0, false);
  }, [viewMode, fetchFeedPage, refreshKey]);

  // Infinite scrolling via IntersectionObserver
  useEffect(() => {
    if (viewMode !== 'feed' || !hasMore || loadingInitial || loadingMore) return;
    const target = sentinelRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchFeedPage(nextOffset, true);
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [viewMode, hasMore, loadingInitial, loadingMore, nextOffset, fetchFeedPage]);

  // Apply optimistic / latest star overrides to feed items
  const displayedSessions = useMemo(() => {
    return feedSessions
      .map((s) => {
        const override = starOverrides[s.id];
        if (!override) return s;
        return { ...s, starred: override.starred, tags: override.tags ?? s.tags };
      })
      .filter((s) => (!starredOnly ? true : Boolean(s.starred)));
  }, [feedSessions, starOverrides, starredOnly]);

  const hasActiveFilters = Boolean(
    searchInput.trim() || dateFilter || starredOnly || scope === 'mine',
  );

  return (
    <div className="feed-shell">
      <div className="feed-toolbar">
        <div className="feed-toolbar-top">
          <div>
            <h2>Events &amp; Sessions</h2>
            <span className="muted">
              Select any event to open its map, participants, and replay telemetry.
            </span>
          </div>

          <div className="feed-toolbar-actions">
            <div className="scope-pill-toggle" role="tablist" aria-label="View mode">
              <button
                type="button"
                className={viewMode === 'feed' ? 'active' : ''}
                onClick={() => setViewMode('feed')}
              >
                Feed
              </button>
              <button
                type="button"
                className={viewMode === 'calendar' ? 'active' : ''}
                onClick={() => setViewMode('calendar')}
              >
                Calendar
              </button>
            </div>

            <button
              type="button"
              className="btn-secondary btn-compact"
              title="Refresh sessions"
              onClick={onRefreshAll}
            >
              ↻ Refresh
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                setShowJoinForm((v) => !v);
                setShowEventForm(false);
              }}
            >
              {showJoinForm ? 'Close Join' : 'Join'}
            </button>
            <button
              type="button"
              className="btn-primary btn-compact"
              onClick={() => {
                setShowEventForm((v) => !v);
                setShowJoinForm(false);
              }}
            >
              {showEventForm ? 'Close Form' : '+ Event'}
            </button>
          </div>
        </div>

        <div className="feed-search-bar">
          <div className="feed-search-input-wrap">
            <input
              type="search"
              className="feed-search-input"
              placeholder="Search events by name or date (e.g. Soccer, 2026-12-16, Dec 16)..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search events by name or date"
            />
          </div>

          {viewMode === 'feed' && (
            <input
              type="date"
              className="feed-date-input"
              title="Filter by specific date"
              aria-label="Filter events by date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
          )}

          <button
            type="button"
            className={`star-filter-btn ${starredOnly ? 'active' : ''}`}
            onClick={() => setStarredOnly((v) => !v)}
            title="Show only sessions you have starred"
          >
            {starredOnly ? '★ Starred' : '☆ Starred'}
          </button>

          <div className="scope-pill-toggle">
            <button
              type="button"
              className={scope === 'all' ? 'active' : ''}
              onClick={() => onChangeScope('all')}
            >
              All
            </button>
            <button
              type="button"
              className={scope === 'mine' ? 'active' : ''}
              onClick={() => onChangeScope('mine')}
            >
              Mine
            </button>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                setSearchInput('');
                setDebouncedSearch('');
                setDateFilter('');
                setStarredOnly(false);
                onChangeScope('all');
              }}
            >
              Clear
            </button>
          )}
        </div>

        {showJoinForm && (
          <form className="event-form feed-inline-form" onSubmit={onJoinByTokenSubmit}>
            <input
              type="text"
              required
              placeholder="Paste invite link or token..."
              value={joinTokenInput}
              onChange={(e) => setJoinTokenInput(e.target.value)}
            />
            <button type="submit" className="btn-primary">
              Join Public Event
            </button>
          </form>
        )}

        {showEventForm && (
          <form className="event-form feed-inline-form" onSubmit={onCreateEvent}>
            <div className="feed-form-grid">
              <input
                type="text"
                required
                placeholder="Event / Location name"
                value={eventLocationName}
                onChange={(e) => setEventLocationName(e.target.value)}
              />
              <select
                value={eventActivity}
                onChange={(e) => setEventActivity(e.target.value as ActivityType)}
              >
                {ACTIVITY_TYPES.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              <select
                value={eventSampleHz}
                onChange={(e) => setEventSampleHz(Number(e.target.value))}
              >
                <option value={1}>1 Hz (default)</option>
                <option value={5}>5 Hz</option>
                <option value={10}>10 Hz (high precision)</option>
              </select>
              <label className="field-label">
                Scheduled Start Time (optional)
                <input
                  type="datetime-local"
                  value={eventScheduledStart}
                  onChange={(e) => setEventScheduledStart(e.target.value)}
                />
              </label>
              {eventScheduledStart && (
                <label className="field-label">
                  Duration (minutes)
                  <input
                    type="number"
                    min={5}
                    max={480}
                    value={eventDurationMinutes}
                    onChange={(e) =>
                      setEventDurationMinutes(Number(e.target.value) || 60)
                    }
                  />
                </label>
              )}
              <label className="field-label">
                Early Notification &amp; Tracking Window
                <select
                  value={eventEarlyNotificationMinutes}
                  onChange={(e) =>
                    setEventEarlyNotificationMinutes(
                      Number(e.target.value) as EarlyNotificationMinutes,
                    )
                  }
                >
                  {EARLY_NOTIFICATION_OPTIONS.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins === 0 ? 'Off (at game start)' : `${mins} min early`}
                    </option>
                  ))}
                </select>
              </label>
              <label
                className="field-label"
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              >
                <input
                  type="checkbox"
                  checked={eventIncludeCreator}
                  onChange={(e) => setEventIncludeCreator(e.target.checked)}
                />
                <span>Include me as a participant (auto-start tracker)</span>
              </label>
              <textarea
                rows={2}
                placeholder="Invite emails (comma-separated)"
                value={eventInvitesText}
                onChange={(e) => setEventInvitesText(e.target.value)}
              />
            </div>
            <button type="submit" className="btn-primary">
              {eventScheduledStart
                ? 'Schedule Upcoming Event'
                : 'Create & Start Event'}
            </button>
          </form>
        )}
      </div>

      {viewMode === 'calendar' ? (
        <SessionCalendarView
          token={token}
          user={user}
          scope={scope}
          search={debouncedSearch}
          starredOnly={starredOnly}
          refreshKey={refreshKey}
          starOverrides={starOverrides}
          followingIdSet={followingIdSet}
          onSelectSession={onSelectSession}
          onToggleStar={onToggleStar}
          onStartScheduledSession={onStartScheduledSession}
          onOpenFollowedUserEvents={onOpenFollowedUserEvents}
          onOpenEditEventModal={onOpenEditEventModal}
        />
      ) : (
        <div className="feed-scroll-region">
          {feedError && <div className="error-box">{feedError}</div>}

          <div className="feed-summary-row muted">
            <span>
              {loadingInitial
                ? 'Loading events…'
                : `Showing ${displayedSessions.length} of ${totalCount} ${
                    totalCount === 1 ? 'event' : 'events'
                  }`}
              {starredOnly ? ' • ★ Starred only' : ''}
              {dateFilter ? ` • Date: ${dateFilter}` : ''}
            </span>
          </div>

          {!loadingInitial && displayedSessions.length === 0 ? (
            <div className="empty-feed-card">
              <strong>No matching events found</strong>
              <p className="muted">
                {starredOnly
                  ? 'You have not starred any matching events yet. Click the ☆ icon on any event card to star it.'
                  : 'Try adjusting your search or create a new event.'}
              </p>
            </div>
          ) : (
            <div className="feed-cards-grid">
              {displayedSessions.map((s) => {
                const effDate = getSessionEffectiveDate(s);
                const canManage =
                  (s.ownerUserId === user.id || isSuperuser(user)) &&
                  (isSessionEnded(s.status) || s.status === 'scheduled');
                return (
                  <div
                    key={s.id}
                    className="feed-card"
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectSession(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') onSelectSession(s.id);
                    }}
                  >
                    <div className="feed-card-top">
                      <div className="feed-card-title-wrap">
                        <strong>{s.locationName}</strong>
                        <span
                          className={
                            s.status === 'active'
                              ? 'pill active'
                              : s.status === 'completed'
                                ? 'pill active'
                                : s.status === 'finished' || s.status === 'scheduled'
                                  ? 'pill upcoming'
                                  : 'pill'
                          }
                        >
                          {s.status === 'scheduled'
                            ? 'upcoming'
                            : s.status === 'completed'
                              ? 'completed ✓'
                              : s.status}
                        </span>
                      </div>

                      <div className="feed-card-actions">
                        <button
                          type="button"
                          className={`star-btn ${s.starred ? 'starred' : ''}`}
                          title={s.starred ? 'Remove star' : 'Star session'}
                          aria-label={
                            s.starred
                              ? `Unstar ${s.locationName}`
                              : `Star ${s.locationName}`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleStar(s);
                          }}
                        >
                          {s.starred ? '★' : '☆'}
                        </button>

                        {canManage && (
                          <div className="event-menu-wrap">
                            <button
                              type="button"
                              className="event-menu-trigger"
                              title="Manage event"
                              aria-label={`Event menu for ${s.locationName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenuSessionId((prev) =>
                                  prev === s.id ? null : s.id,
                                );
                              }}
                            >
                              ⋯
                            </button>
                            {openMenuSessionId === s.id && (
                              <div
                                className="event-menu-popover"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuSessionId(null);
                                    onOpenEditEventModal(s, false);
                                  }}
                                >
                                  Edit Event
                                </button>
                                <button
                                  type="button"
                                  className="danger-menu-item"
                                  onClick={() => {
                                    setOpenMenuSessionId(null);
                                    onOpenEditEventModal(s, true);
                                  }}
                                >
                                  Delete Event
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="session-meta">
                      {s.activityType} • Host:{' '}
                      {s.ownerUserId !== user.id && followingIdSet.has(s.ownerUserId) ? (
                        <button
                          type="button"
                          className="inline-host-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenFollowedUserEvents(s.ownerUserId);
                          }}
                        >
                          {s.ownerDisplayName}
                        </button>
                      ) : (
                        s.ownerDisplayName
                      )}{' '}
                      • {s.sampleRateHz}Hz
                    </div>

                    <div className="session-meta">
                      {s.status === 'scheduled' && s.scheduledStartAt
                        ? `${formatRelativeEventTime(s.scheduledStartAt)} • ${effDate.toLocaleString()}`
                        : effDate.toLocaleString()}
                      {s.earlyNotificationMinutes && s.earlyNotificationMinutes > 0
                        ? ` • 🔔 ${s.earlyNotificationMinutes}m early tracking`
                        : ''}
                      {s.visibility === 'public_event'
                        ? ` • Event (${s.participantIds.length} joined)`
                        : ''}
                      {s.ownerUserId !== user.id &&
                      !s.participantIds.includes(user.id)
                        ? ' • Following'
                        : ''}
                    </div>

                    {hasActiveScoreboard(s.scoreboard) && s.scoreboard && (
                      <div className="feed-card-score">
                        <ScorebugWidget
                          scoreboard={s.scoreboard}
                          participantNames={Object.fromEntries(
                            (s.scoreboard.racePositionLog ?? []).flatMap((ev) => {
                              const entries: Array<[string, string]> = [];
                              if (ev.participantId && ev.participantName) {
                                entries.push([ev.participantId, ev.participantName]);
                              }
                              if (
                                ev.overtakenParticipantId &&
                                ev.overtakenParticipantName
                              ) {
                                entries.push([
                                  ev.overtakenParticipantId,
                                  ev.overtakenParticipantName,
                                ]);
                              }
                              return entries;
                            }),
                          )}
                        />
                      </div>
                    )}

                    {s.tags && s.tags.length > 0 && (
                      <div className="session-tags-row">
                        {s.tags.map((tag) => (
                          <span
                            key={tag}
                            className={`tag-chip ${tag === 'starred' ? 'tag-chip-starred' : ''}`}
                          >
                            {tag === 'starred' ? '★ starred' : `#${tag}`}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="feed-card-footer">
                      {s.status === 'scheduled' &&
                        (s.ownerUserId === user.id ||
                          s.participantIds.includes(user.id)) && (
                          <button
                            type="button"
                            className="btn-start-inline"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartScheduledSession(s.id);
                            }}
                          >
                            {s.ownerUserId === user.id
                              ? 'Start Event & Notify Team'
                              : 'Start Tracking Manually'}
                          </button>
                        )}
                      <span className="open-map-hint">Open Map →</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div ref={sentinelRef} className="feed-sentinel">
            {loadingMore && <span className="muted">Loading more events…</span>}
            {!loadingMore && hasMore && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void fetchFeedPage(nextOffset, true)}
              >
                Load More Events
              </button>
            )}
            {!loadingInitial && !loadingMore && !hasMore && displayedSessions.length > 0 && (
              <span className="muted">You&apos;ve reached the end of the feed.</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
