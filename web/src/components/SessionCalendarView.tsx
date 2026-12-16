import { useEffect, useMemo, useState } from 'react';
import {
  buildCalendarMonthGrid,
  formatRelativeEventTime,
  getSessionEffectiveDate,
  isSessionEnded,
  isSuperuser,
  toLocalDateKey,
  type SessionFilterScope,
  type TrackingSession,
  type UserProfile,
} from '@tracking/shared';
import { webApi } from '../api';

interface SessionCalendarViewProps {
  token: string;
  user: UserProfile;
  scope: SessionFilterScope;
  search: string;
  starredOnly: boolean;
  refreshKey: number;
  starOverrides: Record<string, { starred: boolean; tags?: string[] }>;
  followingIdSet: Set<string>;
  onSelectSession: (sessionId: string) => void;
  onToggleStar: (session: TrackingSession) => void;
  onStartScheduledSession: (sessionId: string) => void;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEditEventModal: (session: TrackingSession, confirmDelete: boolean) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getStatusDotClass(status: TrackingSession['status']): string {
  if (status === 'active') return 'cal-dot-active';
  if (status === 'scheduled') return 'cal-dot-future';
  return 'cal-dot-completed';
}

export function SessionCalendarView({
  token,
  user,
  scope,
  search,
  starredOnly,
  refreshKey,
  starOverrides,
  followingIdSet,
  onSelectSession,
  onToggleStar,
  onStartScheduledSession,
  onOpenFollowedUserEvents,
  onOpenEditEventModal,
}: SessionCalendarViewProps) {
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(() => today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => today.getMonth());
  const [selectedDateKey, setSelectedDateKey] = useState(() => toLocalDateKey(today));
  const [monthSessions, setMonthSessions] = useState<TrackingSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const gridDays = useMemo(
    () => buildCalendarMonthGrid(viewYear, viewMonth, new Date()),
    [viewYear, viewMonth],
  );

  const rangeStartIso = useMemo(() => {
    const first = gridDays[0]?.date ?? new Date(viewYear, viewMonth, 1);
    const d = new Date(first.getFullYear(), first.getMonth(), first.getDate(), 0, 0, 0, 0);
    return d.toISOString();
  }, [gridDays, viewYear, viewMonth]);

  const rangeEndIso = useMemo(() => {
    const last = gridDays[gridDays.length - 1]?.date ?? new Date(viewYear, viewMonth + 1, 0);
    const d = new Date(last.getFullYear(), last.getMonth(), last.getDate(), 23, 59, 59, 999);
    return d.toISOString();
  }, [gridDays, viewYear, viewMonth]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void webApi
      .querySessions(token, {
        scope,
        search: search.trim() || undefined,
        starredOnly,
        dateFrom: rangeStartIso,
        dateTo: rangeEndIso,
        tzOffsetMinutes: new Date().getTimezoneOffset(),
        limit: 200,
        offset: 0,
      })
      .then((res) => {
        if (!cancelled) {
          setMonthSessions(res.sessions);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load calendar events');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, scope, search, starredOnly, rangeStartIso, rangeEndIso, refreshKey]);

  const mergedMonthSessions = useMemo(() => {
    return monthSessions
      .map((s) => {
        const override = starOverrides[s.id];
        if (!override) return s;
        return { ...s, starred: override.starred, tags: override.tags ?? s.tags };
      })
      .filter((s) => (!starredOnly ? true : Boolean(s.starred)));
  }, [monthSessions, starOverrides, starredOnly]);

  const sessionsByDay = useMemo(() => {
    const map = new Map<string, TrackingSession[]>();
    for (const s of mergedMonthSessions) {
      const key = toLocalDateKey(getSessionEffectiveDate(s));
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(s);
      map.set(key, list);
    }
    for (const [, list] of map) {
      list.sort(
        (a, b) =>
          getSessionEffectiveDate(a).getTime() - getSessionEffectiveDate(b).getTime(),
      );
    }
    return map;
  }, [mergedMonthSessions]);

  const selectedDaySessions = useMemo(
    () => sessionsByDay.get(selectedDateKey) ?? [],
    [sessionsByDay, selectedDateKey],
  );

  const monthTitle = useMemo(() => {
    return new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });
  }, [viewYear, viewMonth]);

  const selectedDateLabel = useMemo(() => {
    const parts = selectedDateKey.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
      return selectedDateKey;
    }
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }, [selectedDateKey]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const goToday = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
    setSelectedDateKey(toLocalDateKey(now));
  };

  return (
    <div className="calendar-layout">
      <div className="calendar-panel">
        <div className="calendar-nav">
          <div className="calendar-nav-left">
            <button type="button" className="btn-secondary btn-compact" onClick={goPrevMonth}>
              ← Prev
            </button>
            <button type="button" className="btn-secondary btn-compact" onClick={goToday}>
              Today
            </button>
            <button type="button" className="btn-secondary btn-compact" onClick={goNextMonth}>
              Next →
            </button>
          </div>
          <h3>{monthTitle}</h3>
          <div className="calendar-legend">
            <span>
              <i className="cal-dot cal-dot-active" /> Active
            </span>
            <span>
              <i className="cal-dot cal-dot-future" /> Future
            </span>
            <span>
              <i className="cal-dot cal-dot-completed" /> Completed
            </span>
          </div>
        </div>

        {error && <div className="error-box">{error}</div>}

        <div className="calendar-weekdays">
          {WEEKDAYS.map((day) => (
            <div key={day} className="calendar-weekday">
              {day}
            </div>
          ))}
        </div>

        <div className="calendar-grid">
          {gridDays.map((cell) => {
            const daySessions = sessionsByDay.get(cell.dateKey) ?? [];
            const isSelected = cell.dateKey === selectedDateKey;
            return (
              <button
                key={cell.dateKey}
                type="button"
                className={`calendar-cell ${cell.inCurrentMonth ? '' : 'outside'} ${
                  cell.isToday ? 'today' : ''
                } ${isSelected ? 'selected' : ''} ${daySessions.length > 0 ? 'has-events' : ''}`}
                onClick={() => setSelectedDateKey(cell.dateKey)}
              >
                <div className="calendar-cell-top">
                  <span className="calendar-day-num">{cell.dayNumber}</span>
                  {daySessions.length > 0 && (
                    <span className="calendar-count-badge">{daySessions.length}</span>
                  )}
                </div>
                <div className="calendar-cell-events">
                  {daySessions.slice(0, 2).map((s) => (
                    <div
                      key={s.id}
                      className={`calendar-mini-pill ${getStatusDotClass(s.status)}`}
                      title={`${s.locationName} (${s.status})`}
                    >
                      {s.starred ? '★ ' : ''}
                      {s.locationName}
                    </div>
                  ))}
                  {daySessions.length > 2 && (
                    <div className="calendar-more-label">+{daySessions.length - 2} more</div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
        {loading && <div className="muted calendar-loading">Loading month events…</div>}
      </div>

      <div className="calendar-day-panel">
        <div className="calendar-day-header">
          <div>
            <h3>{selectedDateLabel}</h3>
            <span className="muted">
              {selectedDaySessions.length}{' '}
              {selectedDaySessions.length === 1 ? 'session' : 'sessions'}
              {starredOnly ? ' (starred)' : ''}
            </span>
          </div>
        </div>

        {selectedDaySessions.length === 0 ? (
          <div className="empty-feed-card">
            <p className="muted">
              No {starredOnly ? 'starred ' : ''}sessions scheduled or recorded on this date.
            </p>
          </div>
        ) : (
          <div className="calendar-day-list">
            {selectedDaySessions.map((s) => {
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
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          title="Edit or delete event"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenEditEventModal(s, false);
                          }}
                        >
                          ⋯
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="session-meta">
                    {effDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{' '}
                    • {s.activityType} • Host:{' '}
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
                    )}
                    {s.status === 'scheduled' && s.scheduledStartAt
                      ? ` • ${formatRelativeEventTime(s.scheduledStartAt)}`
                      : ''}
                  </div>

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
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
