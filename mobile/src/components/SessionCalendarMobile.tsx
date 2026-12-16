import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  buildCalendarMonthGrid,
  formatRelativeEventTime,
  getSessionEffectiveDate,
  isSessionEnded,
  toLocalDateKey,
  type SessionFeedQuery,
  type SessionFeedResponse,
  type SessionFilterScope,
  type TrackingSession,
} from '@tracking/shared';

interface SessionCalendarMobileProps {
  currentUserId: string;
  isCurrentUserSuperuser?: boolean;
  followingUserIds: string[];
  scope: SessionFilterScope;
  search: string;
  starredOnly: boolean;
  refreshKey: number;
  starOverrides: Record<string, { starred: boolean; tags?: string[] }>;
  onQuerySessions: (query: SessionFeedQuery) => Promise<SessionFeedResponse>;
  onSelectSession: (sessionId: string) => void;
  onToggleStar: (session: TrackingSession) => void;
  onStartScheduledEvent: (session: TrackingSession) => void;
  onOpenFollowedUserEvents: (userId: string) => void;
  onOpenEventMenu: (session: TrackingSession) => void;
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function statusDotColor(status: TrackingSession['status']): string {
  if (status === 'active') return '#34d399';
  if (status === 'scheduled') return '#fbbf24';
  return '#38bdf8';
}

export function SessionCalendarMobile({
  currentUserId,
  isCurrentUserSuperuser = false,
  followingUserIds,
  scope,
  search,
  starredOnly,
  refreshKey,
  starOverrides,
  onQuerySessions,
  onSelectSession,
  onToggleStar,
  onStartScheduledEvent,
  onOpenFollowedUserEvents,
  onOpenEventMenu,
}: SessionCalendarMobileProps) {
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
    return new Date(
      first.getFullYear(),
      first.getMonth(),
      first.getDate(),
      0,
      0,
      0,
      0,
    ).toISOString();
  }, [gridDays, viewYear, viewMonth]);

  const rangeEndIso = useMemo(() => {
    const last =
      gridDays[gridDays.length - 1]?.date ?? new Date(viewYear, viewMonth + 1, 0);
    return new Date(
      last.getFullYear(),
      last.getMonth(),
      last.getDate(),
      23,
      59,
      59,
      999,
    ).toISOString();
  }, [gridDays, viewYear, viewMonth]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void onQuerySessions({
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
        if (!cancelled) setMonthSessions(res.sessions);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load calendar');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    onQuerySessions,
    scope,
    search,
    starredOnly,
    rangeStartIso,
    rangeEndIso,
    refreshKey,
  ]);

  const mergedSessions = useMemo(() => {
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
    for (const s of mergedSessions) {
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
  }, [mergedSessions]);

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
      weekday: 'short',
      month: 'short',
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
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.calendarBox}>
        <View style={styles.navRow}>
          <TouchableOpacity style={styles.navBtn} onPress={goPrevMonth}>
            <Text style={styles.navBtnText}>‹</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={goToday}>
            <Text style={styles.monthTitle}>{monthTitle}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.navBtn} onPress={goNextMonth}>
            <Text style={styles.navBtnText}>›</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.legendRow}>
          <View style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: '#34d399' }]} />
            <Text style={styles.legendText}>Active</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: '#fbbf24' }]} />
            <Text style={styles.legendText}>Future</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: '#38bdf8' }]} />
            <Text style={styles.legendText}>Completed</Text>
          </View>
        </View>

        {error && <Text style={styles.errorText}>{error}</Text>}

        <View style={styles.weekdayRow}>
          {WEEKDAYS.map((w, idx) => (
            <Text key={`${w}-${idx}`} style={styles.weekdayLabel}>
              {w}
            </Text>
          ))}
        </View>

        <View style={styles.grid}>
          {gridDays.map((cell) => {
            const list = sessionsByDay.get(cell.dateKey) ?? [];
            const isSelected = cell.dateKey === selectedDateKey;
            return (
              <TouchableOpacity
                key={cell.dateKey}
                style={[
                  styles.dayCell,
                  !cell.inCurrentMonth && styles.dayCellOutside,
                  cell.isToday && styles.dayCellToday,
                  isSelected && styles.dayCellSelected,
                ]}
                onPress={() => setSelectedDateKey(cell.dateKey)}
              >
                <Text
                  style={[
                    styles.dayNum,
                    !cell.inCurrentMonth && styles.dayNumOutside,
                    isSelected && styles.dayNumSelected,
                  ]}
                >
                  {cell.dayNumber}
                </Text>
                <View style={styles.dotsRow}>
                  {list.slice(0, 3).map((s) => (
                    <View
                      key={s.id}
                      style={[styles.dot, { backgroundColor: statusDotColor(s.status) }]}
                    />
                  ))}
                  {list.length > 3 && <Text style={styles.moreDots}>+</Text>}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        {loading && (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color="#38bdf8" />
            <Text style={styles.loadingText}>Loading month sessions…</Text>
          </View>
        )}
      </View>

      <View style={styles.dayHeaderRow}>
        <Text style={styles.dayHeaderTitle}>{selectedDateLabel}</Text>
        <Text style={styles.dayHeaderCount}>
          {selectedDaySessions.length}{' '}
          {selectedDaySessions.length === 1 ? 'session' : 'sessions'}
        </Text>
      </View>

      {selectedDaySessions.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>
            No {starredOnly ? 'starred ' : ''}sessions on this date.
          </Text>
        </View>
      ) : (
        selectedDaySessions.map((s) => {
          const effDate = getSessionEffectiveDate(s);
          const canManage =
            (s.ownerUserId === currentUserId || isCurrentUserSuperuser) &&
            (isSessionEnded(s.status) || s.status === 'scheduled');
          return (
            <TouchableOpacity
              key={s.id}
              style={styles.sessionCard}
              onPress={() => onSelectSession(s.id)}
            >
              <View style={styles.cardTopRow}>
                <Text style={styles.cardTitle} numberOfLines={1}>
                  {s.locationName}
                </Text>
                <View style={styles.cardTopActions}>
                  <Text
                    style={[
                      styles.statusPill,
                      { color: statusDotColor(s.status) },
                    ]}
                  >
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
                      style={[
                        styles.starBtnText,
                        s.starred && styles.starBtnTextActive,
                      ]}
                    >
                      {s.starred ? '★' : '☆'}
                    </Text>
                  </TouchableOpacity>
                  {canManage && (
                    <TouchableOpacity
                      style={styles.menuBtn}
                      onPress={() => onOpenEventMenu(s)}
                    >
                      <Text style={styles.menuBtnText}>⋯</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>

              <View style={styles.metaRow}>
                <Text style={styles.cardMeta}>
                  {effDate.toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  • {s.activityType} • Host:{' '}
                </Text>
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
                {s.status === 'scheduled' && s.scheduledStartAt && (
                  <Text style={styles.cardMeta}>
                    {' '}
                    • {formatRelativeEventTime(s.scheduledStartAt)}
                  </Text>
                )}
              </View>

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

              {s.status === 'scheduled' &&
                (s.ownerUserId === currentUserId ||
                  s.participantIds.includes(currentUserId)) && (
                  <TouchableOpacity
                    style={styles.startBtn}
                    onPress={() => onStartScheduledEvent(s)}
                  >
                    <Text style={styles.startBtnText}>
                      {s.ownerUserId === currentUserId
                        ? 'Start Event & Notify'
                        : 'Start Tracking'}
                    </Text>
                  </TouchableOpacity>
                )}
            </TouchableOpacity>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 12, paddingBottom: 28, gap: 12 },
  calendarBox: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navBtnText: { color: '#f8fafc', fontSize: 20, fontWeight: '700' },
  monthTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  legendRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 14,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendText: { color: '#94a3b8', fontSize: 11 },
  weekdayRow: {
    flexDirection: 'row',
  },
  weekdayLabel: {
    flex: 1,
    textAlign: 'center',
    color: '#64748b',
    fontSize: 11,
    fontWeight: '700',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.2857%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
    paddingVertical: 2,
  },
  dayCellOutside: { opacity: 0.35 },
  dayCellToday: {
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
  },
  dayCellSelected: {
    borderColor: '#fbbf24',
    backgroundColor: 'rgba(251, 191, 36, 0.18)',
  },
  dayNum: { color: '#e2e8f0', fontSize: 13, fontWeight: '700' },
  dayNumOutside: { color: '#64748b' },
  dayNumSelected: { color: '#fde68a' },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginTop: 2,
    minHeight: 8,
  },
  dot: { width: 5, height: 5, borderRadius: 3 },
  moreDots: { color: '#94a3b8', fontSize: 9, fontWeight: '700' },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingTop: 4,
  },
  loadingText: { color: '#94a3b8', fontSize: 12 },
  errorText: { color: '#f87171', fontSize: 12 },
  dayHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  dayHeaderTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '800' },
  dayHeaderCount: { color: '#94a3b8', fontSize: 12 },
  emptyBox: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: 20,
    alignItems: 'center',
  },
  emptyText: { color: '#94a3b8', fontSize: 13 },
  sessionCard: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 12,
    padding: 12,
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
  statusPill: { fontSize: 10, fontWeight: '800' },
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
  startBtn: {
    marginTop: 4,
    backgroundColor: '#0284c7',
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  startBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
});
