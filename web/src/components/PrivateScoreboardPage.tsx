import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyLocalScoreboardMutation,
  computePlayerScoreTallies,
  computeSessionLeaderboardMetrics,
  createInitialScoreboard,
  getSportScoreboardPreset,
  getUserInitials,
  isSessionEnded,
  TRACK_COLORS,
  type PositionHistorySample,
  type PublicSessionShareResponse,
  type ScoreboardMutationRequest,
  type ScoreboardTeamSide,
  type SessionParticipantTrack,
  type SessionScoreboard,
} from '@tracking/shared';
import { buildDeviceWsUrl, connectPublicShareSocket, webApi } from '../api';
import { WebMqttSessionStateClient } from '../mqttClient';
import { ScorebugWidget } from './ScorebugWidget';

interface PrivateScoreboardPageProps {
  shareToken: string;
}

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return 'Expired';
  const totalSec = Math.floor(msRemaining / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function ordinalRank(pos: number): string {
  if (pos === 1) return '1st';
  if (pos === 2) return '2nd';
  if (pos === 3) return '3rd';
  return `${pos}th`;
}

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function shiftDatetimeLocalValue(localValue: string, deltaSeconds: number): string {
  const d = new Date(localValue);
  if (Number.isNaN(d.getTime())) return localValue;
  return toDatetimeLocalValue(new Date(d.getTime() + deltaSeconds * 1000).toISOString());
}

export function PrivateScoreboardPage({ shareToken }: PrivateScoreboardPageProps) {
  const [data, setData] = useState<PublicSessionShareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState<{
    message: string;
    reason?: 'not_found' | 'expired' | 'revoked' | 'read_only';
    expiresAt?: string;
  } | null>(null);

  const [wsConnected, setWsConnected] = useState(false);
  const [mqttConnected, setMqttConnected] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Selected log entries for attribution / editing
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [selectedRaceLogId, setSelectedRaceLogId] = useState<string | null>(null);

  // Scoring / Race log filters
  const [filterPeriod, setFilterPeriod] = useState<string>('all');
  const [filterTeam, setFilterTeam] = useState<'all' | ScoreboardTeamSide>('all');
  const [filterParticipant, setFilterParticipant] = useState<string>('all');

  // Confirmation modal before deleting a log entry
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'point' | 'race';
    eventId: string;
    summary: string;
  } | null>(null);

  // Advanced popup to edit a logged entry's timestamp (and optionally period)
  const [advancedEdit, setAdvancedEdit] = useState<{
    kind: 'point' | 'race';
    eventId: string;
    summary: string;
    timestampLocal: string;
    period?: string;
  } | null>(null);

  // Editable team names
  const [editingTeams, setEditingTeams] = useState(false);
  const [homeNameDraft, setHomeNameDraft] = useState('Home');
  const [awayNameDraft, setAwayNameDraft] = useState('Away');

  const socketRef = useRef<{ disconnect: () => void } | null>(null);
  const mqttClientRef = useRef<WebMqttSessionStateClient>(
    new WebMqttSessionStateClient(),
  );

  const fetchSnapshot = useCallback(
    async (isInitial = false) => {
      if (isInitial) setLoading(true);
      const res = await webApi.getPublicSharedSession(shareToken);
      if (!res.ok) {
        setErrorState({
          message: res.error,
          reason: res.reason,
          expiresAt: res.expiresAt,
        });
        setData(null);
        setLoading(false);
        return;
      }
      if (res.data.shareLink.accessMode !== 'scoreboard') {
        setErrorState({
          message:
            'This share link is read-only. Ask the event creator for the private Collaborative Scoreboard link.',
          reason: 'read_only',
        });
        setData(null);
        setLoading(false);
        return;
      }
      setErrorState(null);
      setData(res.data);
      setLoading(false);
    },
    [shareToken],
  );

  useEffect(() => {
    void fetchSnapshot(true);
  }, [fetchSnapshot]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const sessionId = data?.session.id ?? null;
  const expiresAtMs = data?.shareLink.expiresAt
    ? new Date(data.shareLink.expiresAt).getTime()
    : null;
  const isLocallyExpired = expiresAtMs !== null && nowMs >= expiresAtMs;

  useEffect(() => {
    if (isLocallyExpired && data && !errorState) {
      socketRef.current?.disconnect();
      mqttClientRef.current.disconnect();
      setErrorState({
        message: 'This private scoreboard link has expired.',
        reason: 'expired',
        expiresAt: data.shareLink.expiresAt,
      });
    }
  }, [isLocallyExpired, data, errorState]);

  // Subscribe to `session/<sessionId>/scoreboard` over MQTT so scorebug updates
  // publish directly to the broker (persisted by mqtt-router) and sync live across clients.
  useEffect(() => {
    if (!sessionId || errorState) {
      mqttClientRef.current.disconnect();
      setMqttConnected(false);
      return;
    }

    const client = mqttClientRef.current;
    client.connect({
      url: buildDeviceWsUrl(),
      onStatusChange: setMqttConnected,
      onSessionScoreboard: (incomingSessionId, incomingScoreboard) => {
        if (incomingSessionId !== sessionId) return;
        setData((prev) => {
          if (!prev) return prev;
          const prevRev = prev.session.scoreboard?.revision ?? -1;
          const nextRev = incomingScoreboard.revision ?? 0;
          if (nextRev < prevRev) return prev;
          return {
            ...prev,
            session: {
              ...prev.session,
              scoreboard: incomingScoreboard,
              updatedAt: incomingScoreboard.updatedAt ?? prev.session.updatedAt,
            },
          };
        });
      },
    });
    client.syncScoreboardSubscriptions([sessionId]);

    return () => {
      client.disconnect();
    };
  }, [sessionId, errorState]);

  // Real-time WebSocket stream so multiple scorekeepers collaborate seamlessly
  useEffect(() => {
    if (!sessionId || errorState) return;
    socketRef.current?.disconnect();
    const ctrl = connectPublicShareSocket(shareToken, sessionId, {
      onStatusChange: setWsConnected,
      onExpired: () => {
        setErrorState({
          message: 'This private scoreboard link has expired or been revoked.',
          reason: 'expired',
          expiresAt: data?.shareLink.expiresAt,
        });
      },
      onSessionStatus: (updatedSession) => {
        setData((prev) =>
          prev
            ? {
                ...prev,
                session: {
                  ...prev.session,
                  locationName: updatedSession.locationName,
                  status: updatedSession.status,
                  scoreboard: updatedSession.scoreboard ?? prev.session.scoreboard,
                  updatedAt: updatedSession.updatedAt,
                },
              }
            : prev,
        );
      },
      onScoreboard: (scoreboard: SessionScoreboard) => {
        setData((prev) =>
          prev
            ? {
                ...prev,
                session: {
                  ...prev.session,
                  scoreboard,
                  updatedAt: scoreboard.updatedAt ?? prev.session.updatedAt,
                },
              }
            : prev,
        );
      },
      onPosition: (sample: PositionHistorySample) => {
        setData((prev) => {
          if (!prev) return prev;
          const key = sample.userId || sample.deviceId;
          const idx = prev.tracks.findIndex((t) => t.userId === key);
          if (idx >= 0) {
            const nextTracks = [...prev.tracks];
            const existing = nextTracks[idx];
            if (existing.samples.some((s) => s.id === sample.id)) return prev;
            nextTracks[idx] = {
              ...existing,
              samples: [...existing.samples, sample],
            };
            return { ...prev, tracks: nextTracks };
          }
          const name = sample.userDisplayName || sample.deviceName || key;
          const parts = name.trim().split(/\s+/);
          const newTrack: SessionParticipantTrack = {
            userId: key,
            firstName: parts[0] || name,
            lastName: parts.slice(1).join(' '),
            displayName: name,
            deviceName: sample.deviceName,
            sourceType: sample.sourceType,
            samples: [sample],
          };
          return { ...prev, tracks: [...prev.tracks, newTrack] };
        });
      },
    });
    socketRef.current = ctrl;
    return () => ctrl.disconnect();
  }, [shareToken, sessionId, errorState, data?.shareLink.expiresAt]);

  // Periodic background resync (15s) as safety net for any dropped frames
  useEffect(() => {
    if (!sessionId || errorState) return;
    const poll = window.setInterval(() => {
      void fetchSnapshot(false);
    }, 15_000);
    return () => window.clearInterval(poll);
  }, [sessionId, errorState, fetchSnapshot]);

  const tracks = useMemo(() => data?.tracks ?? [], [data?.tracks]);
  const preset = useMemo(
    () => getSportScoreboardPreset(data?.session.activityType ?? 'other'),
    [data?.session.activityType],
  );

  const trackColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    tracks.forEach((t, idx) => {
      map[t.userId] = TRACK_COLORS[idx % TRACK_COLORS.length];
    });
    return map;
  }, [tracks]);

  const leaderboard = useMemo(
    () =>
      computeSessionLeaderboardMetrics(tracks, data?.session.ownerUserId, {
        sprintIntervalSeconds: 3,
        movingSpeedThresholdMps: 0.5,
        topN: 3,
      }),
    [tracks, data?.session.ownerUserId],
  );

  const participantMap = useMemo(() => {
    const map: Record<string, { userId: string; name: string; firstName: string; lastName: string; isTracker: boolean; distanceMeters: number; currentSpeedMps: number }> = {};
    for (const t of tracks) {
      const stats = leaderboard.participants[t.userId];
      const name = t.isAnonymousTracker
        ? `Tracker ${t.trackerId ?? t.displayName}`
        : t.displayName;
      map[t.userId] = {
        userId: t.userId,
        name,
        firstName: t.firstName,
        lastName: t.lastName,
        isTracker: Boolean(t.isAnonymousTracker),
        distanceMeters: stats?.distanceMeters ?? 0,
        currentSpeedMps: stats?.currentSpeedMps ?? 0,
      };
    }
    return map;
  }, [tracks, leaderboard.participants]);

  const participantList = useMemo(
    () => Object.values(participantMap).sort((a, b) => a.name.localeCompare(b.name)),
    [participantMap],
  );

  const participantNames = useMemo(() => {
    const out: Record<string, string> = {};
    for (const p of participantList) out[p.userId] = p.name;
    return out;
  }, [participantList]);

  const distanceOrderedIds = useMemo(() => {
    return [...participantList]
      .sort((a, b) => b.distanceMeters - a.distanceMeters || a.name.localeCompare(b.name))
      .map((p) => p.userId);
  }, [participantList]);

  const scoreboard: SessionScoreboard = useMemo(() => {
    if (!data) return createInitialScoreboard('other');
    if (data.session.scoreboard) return data.session.scoreboard;
    return createInitialScoreboard(data.session.activityType, distanceOrderedIds);
  }, [data, distanceOrderedIds]);

  // Effective ordered racer IDs (persisted order + any newly joined participants appended)
  const effectiveRaceOrder = useMemo(() => {
    const base = scoreboard.raceOrder.length > 0 ? scoreboard.raceOrder : distanceOrderedIds;
    const seen = new Set(base);
    const extras = distanceOrderedIds.filter((id) => !seen.has(id));
    return [...base, ...extras];
  }, [scoreboard.raceOrder, distanceOrderedIds]);

  const playerTallies = useMemo(
    () => computePlayerScoreTallies(scoreboard.pointLog),
    [scoreboard.pointLog],
  );

  const selectedPoint = useMemo(
    () => scoreboard.pointLog.find((e) => e.id === selectedPointId) ?? null,
    [scoreboard.pointLog, selectedPointId],
  );

  const selectedRaceLog = useMemo(
    () => scoreboard.racePositionLog.find((e) => e.id === selectedRaceLogId) ?? null,
    [scoreboard.racePositionLog, selectedRaceLogId],
  );

  // Distinct period options for log filtering (preset periods + any period present in pointLog)
  const periodFilterOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of preset.periods) {
      if (p && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
    for (const ev of scoreboard.pointLog) {
      if (ev.period && !seen.has(ev.period)) {
        seen.add(ev.period);
        out.push(ev.period);
      }
    }
    return out;
  }, [preset.periods, scoreboard.pointLog]);

  // Distinct participant options for log filtering (session participants + any ID in logs)
  const participantFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of participantList) {
      map.set(p.userId, p.name);
    }
    for (const ev of scoreboard.pointLog) {
      for (const uid of ev.participantIds ?? []) {
        if (!map.has(uid)) map.set(uid, participantNames[uid] ?? uid);
      }
    }
    for (const ev of scoreboard.racePositionLog) {
      if (ev.participantId && !map.has(ev.participantId)) {
        map.set(ev.participantId, ev.participantName || ev.participantId);
      }
      if (ev.overtakenParticipantId && !map.has(ev.overtakenParticipantId)) {
        map.set(
          ev.overtakenParticipantId,
          ev.overtakenParticipantName || ev.overtakenParticipantId,
        );
      }
    }
    return Array.from(map.entries())
      .map(([userId, name]) => ({ userId, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [participantList, participantNames, scoreboard.pointLog, scoreboard.racePositionLog]);

  const hasActiveLogFilter =
    filterPeriod !== 'all' || filterTeam !== 'all' || filterParticipant !== 'all';

  const filteredPointLog = useMemo(() => {
    return scoreboard.pointLog.filter((ev) => {
      if (filterPeriod !== 'all' && ev.period !== filterPeriod) return false;
      if (filterTeam !== 'all' && ev.team !== filterTeam) return false;
      if (filterParticipant === 'unassigned') {
        if ((ev.participantIds ?? []).length > 0) return false;
      } else if (filterParticipant !== 'all') {
        if (!(ev.participantIds ?? []).includes(filterParticipant)) return false;
      }
      return true;
    });
  }, [scoreboard.pointLog, filterPeriod, filterTeam, filterParticipant]);

  const filteredRacePositionLog = useMemo(() => {
    if (filterParticipant === 'all') return scoreboard.racePositionLog;
    return scoreboard.racePositionLog.filter(
      (ev) =>
        ev.participantId === filterParticipant ||
        ev.overtakenParticipantId === filterParticipant,
    );
  }, [scoreboard.racePositionLog, filterParticipant]);

  const applyMutation = useCallback(
    async (
      mutation: ScoreboardMutationRequest,
      opts?: { selectNewestPoint?: boolean },
    ) => {
      setBusy(true);
      setActionError(null);
      try {
        const nextScoreboard = applyLocalScoreboardMutation(scoreboard, mutation);

        // Primary path: publish directly over MQTT to `session/<sessionId>/scoreboard`
        // so mqtt-router saves the update to MongoDB and Mosquitto fans it out live.
        if (
          sessionId &&
          mqttClientRef.current.isConnected &&
          mqttClientRef.current.publishSessionScoreboard(sessionId, nextScoreboard)
        ) {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  session: {
                    ...prev.session,
                    scoreboard: nextScoreboard,
                    updatedAt: nextScoreboard.updatedAt ?? prev.session.updatedAt,
                  },
                }
              : prev,
          );
          if (opts?.selectNewestPoint && nextScoreboard.pointLog.length > 0) {
            const newest = nextScoreboard.pointLog[nextScoreboard.pointLog.length - 1];
            setSelectedPointId(newest.id);
          }
          return;
        }

        // Fallback when MQTT socket is temporarily disconnected: persist via HTTP API
        // (backend also publishes the update to `session/<sessionId>/scoreboard`).
        const res = await webApi.mutateSharedScoreboard(shareToken, mutation);
        setData((prev) =>
          prev
            ? {
                ...prev,
                session: {
                  ...prev.session,
                  scoreboard: res.scoreboard,
                  updatedAt: res.scoreboard.updatedAt ?? prev.session.updatedAt,
                },
              }
            : prev,
        );
        if (opts?.selectNewestPoint && res.scoreboard.pointLog.length > 0) {
          const newest = res.scoreboard.pointLog[res.scoreboard.pointLog.length - 1];
          setSelectedPointId(newest.id);
        }
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'Unable to update scoreboard',
        );
      } finally {
        setBusy(false);
      }
    },
    [shareToken, sessionId, scoreboard],
  );

  const handleAddPoint = (team: ScoreboardTeamSide, points: number, label: string) => {
    void applyMutation(
      {
        action: 'add_point',
        team,
        points,
        label,
        period: scoreboard.period,
        participantIds: [],
      },
      { selectNewestPoint: true },
    );
  };

  const handleToggleParticipantOnPoint = (eventId: string, userId: string) => {
    const ev = scoreboard.pointLog.find((e) => e.id === eventId);
    if (!ev) return;
    const existing = ev.participantIds ?? [];
    const next = existing.includes(userId)
      ? existing.filter((id) => id !== userId)
      : [...existing, userId];
    void applyMutation({
      action: 'update_point_participants',
      eventId,
      participantIds: next,
    });
  };

  const handleResetPointParticipants = (eventId: string) => {
    void applyMutation({
      action: 'update_point_participants',
      eventId,
      participantIds: [],
    });
  };

  const handleRemovePoint = (eventId: string) => {
    if (selectedPointId === eventId) setSelectedPointId(null);
    void applyMutation({ action: 'remove_point', eventId });
  };

  const handleConfirmDelete = () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    if (target.kind === 'point') {
      handleRemovePoint(target.eventId);
    } else {
      if (selectedRaceLogId === target.eventId) setSelectedRaceLogId(null);
      void applyMutation({
        action: 'remove_race_log',
        eventId: target.eventId,
      });
    }
  };

  const handleSaveAdvancedEdit = () => {
    if (!advancedEdit) return;
    const parsed = new Date(advancedEdit.timestampLocal);
    if (Number.isNaN(parsed.getTime())) {
      setActionError('Please enter a valid date and time.');
      return;
    }
    const iso = parsed.toISOString();
    const target = advancedEdit;
    setAdvancedEdit(null);
    if (target.kind === 'point') {
      void applyMutation({
        action: 'update_point_timestamp',
        eventId: target.eventId,
        timestamp: iso,
        period: target.period,
      });
    } else {
      void applyMutation({
        action: 'update_race_log_timestamp',
        eventId: target.eventId,
        timestamp: iso,
      });
    }
  };

  const handleMoveRacer = (fromIdx: number, toIdx: number) => {
    if (
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= effectiveRaceOrder.length ||
      toIdx >= effectiveRaceOrder.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const nextOrder = [...effectiveRaceOrder];
    const [movedId] = nextOrder.splice(fromIdx, 1);
    const displacedId = effectiveRaceOrder[toIdx];
    nextOrder.splice(toIdx, 0, movedId);

    void applyMutation({
      action: 'set_race_order',
      raceOrder: nextOrder,
      movedParticipantId: movedId,
      movedParticipantName: participantNames[movedId] ?? movedId,
      fromPosition: fromIdx + 1,
      toPosition: toIdx + 1,
      overtakenParticipantId: toIdx < fromIdx ? displacedId : undefined,
      overtakenParticipantName:
        toIdx < fromIdx ? (participantNames[displacedId] ?? displacedId) : undefined,
    });
  };

  const handleSaveTeamNames = () => {
    setEditingTeams(false);
    void applyMutation({
      action: 'update_meta',
      homeTeamName: homeNameDraft.trim() || 'Home',
      awayTeamName: awayNameDraft.trim() || 'Away',
    });
  };

  if (loading) {
    return (
      <div className="kiosk-state-screen">
        <div className="kiosk-state-card">
          <h1>Loading Collaborative Scoreboard...</h1>
          <p className="muted">Connecting to live session stream.</p>
        </div>
      </div>
    );
  }

  if (errorState || !data) {
    return (
      <div className="kiosk-state-screen">
        <div className="kiosk-state-card">
          <div className="kiosk-state-icon">
            {errorState?.reason === 'read_only'
              ? '🔒'
              : errorState?.reason === 'expired'
                ? '⏱️'
                : '🚫'}
          </div>
          <h1>
            {errorState?.reason === 'read_only'
              ? 'Scoreboard Editing Restricted'
              : errorState?.reason === 'expired'
                ? 'Scoreboard Link Expired'
                : 'Scoreboard Unavailable'}
          </h1>
          <p className="muted">
            {errorState?.message ?? 'This private scoreboard link is not active.'}
          </p>
          <a href="/" className="btn-primary" style={{ textDecoration: 'none' }}>
            Go to Tracking Portal
          </a>
        </div>
      </div>
    );
  }

  const isActive = data.session.status === 'active';
  const isEnded = isSessionEnded(data.session.status);
  const msRemaining =
    expiresAtMs !== null ? Math.max(0, expiresAtMs - nowMs) : 0;

  return (
    <div className="kiosk-shell fan-view-mode scoreboard-collab-shell">
      <header className="kiosk-topbar">
        <div className="kiosk-brand-block">
          <div className="kiosk-title-row">
            <h1>{data.session.locationName}</h1>
            <span
              className={`kiosk-status-pill ${
                isActive ? 'live' : isEnded ? 'scoreboard' : 'upcoming'
              }`}
            >
              {isActive ? '● LIVE' : isEnded ? '🏁 FINAL' : '⏳ UPCOMING'}
            </span>
            <span className="scoreboard-collab-badge">🏆 COLLAB SCOREBOARD</span>
            <ScorebugWidget
              scoreboard={data.session.scoreboard}
              participantNames={participantNames}
            />
          </div>
          <div className="kiosk-meta-row">
            <span className="kiosk-meta-chip">{preset.sportLabel}</span>
            <span>Host: {data.session.ownerDisplayName}</span>
            <span>• {participantList.length} Participants</span>
            <span>• Rev #{scoreboard.revision}</span>
          </div>
        </div>

        <div className="kiosk-controls">
          <span
            className="kiosk-expiry-pill"
            title={`Link expires at ${new Date(data.shareLink.expiresAt).toLocaleString()}`}
          >
            ⏱ {formatCountdown(msRemaining)}
          </span>
          <span className={mqttConnected || wsConnected ? 'badge live' : 'badge'}>
            {mqttConnected ? '● MQTT LIVE' : wsConnected ? '● LIVE SYNC' : '↻ RECONNECTING'}
          </span>
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => {
              void navigator.clipboard.writeText(window.location.href).catch(() => {});
            }}
          >
            Copy Scoreboard URL
          </button>
        </div>
      </header>

      {actionError && (
        <div className="scoreboard-error-wrap">
          <div className="error-box">{actionError}</div>
        </div>
      )}

      {preset.mode === 'racing' ? (
        /* ==================== RACING SPORT SCOREBOARD ==================== */
        <div className="scoreboard-workspace-grid">
          <section className="scoreboard-main-card">
            <div className="scoreboard-section-header">
              <div>
                <h2>🏁 {preset.sportLabel} Order</h2>
                <span className="muted">
                  Move racers up/down or pick a position — every change is logged live for all collaborators.
                </span>
              </div>
              <div className="scoreboard-period-row">
                {preset.periods.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={busy}
                    className={
                      scoreboard.period === p
                        ? 'btn-primary btn-compact'
                        : 'btn-secondary btn-compact'
                    }
                    onClick={() => void applyMutation({ action: 'update_meta', period: p })}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="race-actions-bar">
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy || distanceOrderedIds.length === 0}
                onClick={() =>
                  void applyMutation({
                    action: 'reset_race_order',
                    raceOrder: distanceOrderedIds,
                  })
                }
              >
                ↻ Auto-Order by Distance
              </button>
              <span className="muted">
                {effectiveRaceOrder.length} racers tracked
              </span>
            </div>

            {effectiveRaceOrder.length === 0 ? (
              <div className="empty-feed-card">
                <p className="muted">Waiting for participants to appear in this race.</p>
              </div>
            ) : (
              <div className="race-order-list">
                {effectiveRaceOrder.map((uid, idx) => {
                  const p = participantMap[uid];
                  const color = trackColorMap[uid] ?? TRACK_COLORS[idx % TRACK_COLORS.length];
                  const name = p?.name ?? uid;
                  return (
                    <div key={uid} className={`race-order-row rank-pos-${idx + 1}`}>
                      <div className="race-pos-badge">
                        {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                      </div>
                      <span
                        className="kiosk-avatar-dot"
                        style={{ backgroundColor: color }}
                      >
                        {p?.isTracker
                          ? 'TR'
                          : getUserInitials(p?.firstName ?? name, p?.lastName ?? '')}
                      </span>
                      <div className="race-racer-meta">
                        <strong>{name}</strong>
                        <small className="muted">
                          {p
                            ? `${
                                p.distanceMeters >= 1000
                                  ? `${(p.distanceMeters / 1000).toFixed(2)} km`
                                  : `${p.distanceMeters.toFixed(1)} m`
                              } • ${p.currentSpeedMps.toFixed(2)} m/s`
                            : 'Participant'}
                        </small>
                      </div>

                      <div className="race-move-controls">
                        <select
                          aria-label={`Set position for ${name}`}
                          className="race-rank-select"
                          value={idx + 1}
                          disabled={busy}
                          onChange={(e) =>
                            handleMoveRacer(idx, Number(e.target.value) - 1)
                          }
                        >
                          {effectiveRaceOrder.map((_, posIdx) => (
                            <option key={posIdx + 1} value={posIdx + 1}>
                              {ordinalRank(posIdx + 1)}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          disabled={busy || idx === 0}
                          title="Move up one position"
                          onClick={() => handleMoveRacer(idx, idx - 1)}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          disabled={busy || idx === effectiveRaceOrder.length - 1}
                          title="Move down one position"
                          onClick={() => handleMoveRacer(idx, idx + 1)}
                        >
                          ▼
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedRaceLog && (
              <div className="attribution-panel">
                <div className="attribution-header">
                  <div>
                    <strong>
                      Edit Position Change ({new Date(selectedRaceLog.timestamp).toLocaleTimeString()})
                    </strong>
                    <div className="muted">
                      {ordinalRank(selectedRaceLog.fromPosition)} →{' '}
                      {ordinalRank(selectedRaceLog.toPosition)} • Select racer to reassign:
                    </div>
                  </div>
                  <div className="attribution-header-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-compact"
                      disabled={busy}
                      title="Edit timestamp for this logged position change"
                      onClick={() =>
                        setAdvancedEdit({
                          kind: 'race',
                          eventId: selectedRaceLog.id,
                          summary: `${selectedRaceLog.participantName} (${ordinalRank(selectedRaceLog.fromPosition)} → ${ordinalRank(selectedRaceLog.toPosition)})`,
                          timestampLocal: toDatetimeLocalValue(selectedRaceLog.timestamp),
                        })
                      }
                    >
                      ⚙ Advanced
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-compact"
                      onClick={() => setSelectedRaceLogId(null)}
                    >
                      Done
                    </button>
                  </div>
                </div>
                <div className="attribution-chips">
                  {participantList.map((p) => {
                    const active = selectedRaceLog.participantId === p.userId;
                    return (
                      <button
                        key={p.userId}
                        type="button"
                        disabled={busy}
                        className={`attribution-chip ${active ? 'is-scorer' : ''}`}
                        onClick={() =>
                          void applyMutation({
                            action: 'update_race_log_participant',
                            eventId: selectedRaceLog.id,
                            participantId: p.userId,
                            participantName: p.name,
                          })
                        }
                      >
                        <span
                          className="dot"
                          style={{
                            backgroundColor: trackColorMap[p.userId] ?? TRACK_COLORS[0],
                          }}
                        />
                        <span>{p.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          <aside className="scoreboard-log-card">
            <div className="scoreboard-section-header">
              <div>
                <h3>
                  📋 Position Change Log (
                  {filterParticipant !== 'all'
                    ? `${filteredRacePositionLog.length} / ${scoreboard.racePositionLog.length}`
                    : scoreboard.racePositionLog.length}
                  )
                </h3>
                <span className="muted">
                  Click an entry to reassign racer, edit time, or remove it
                </span>
              </div>
            </div>

            {scoreboard.racePositionLog.length > 0 && (
              <div className="scoreboard-log-filters">
                <select
                  aria-label="Filter race log by participant"
                  value={filterParticipant}
                  onChange={(e) => setFilterParticipant(e.target.value)}
                >
                  <option value="all">All Participants</option>
                  {participantFilterOptions.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {filterParticipant !== 'all' && (
                  <button
                    type="button"
                    className="btn-secondary btn-compact"
                    onClick={() => setFilterParticipant('all')}
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {scoreboard.racePositionLog.length === 0 ? (
              <div className="empty-feed-card">
                <p className="muted">
                  No position changes recorded yet. Use ▲ / ▼ on the race order to log overtakes.
                </p>
              </div>
            ) : filteredRacePositionLog.length === 0 ? (
              <div className="empty-feed-card">
                <p className="muted">No position changes match the selected filter.</p>
              </div>
            ) : (
              <div className="scoreboard-log-list">
                {[...filteredRacePositionLog].reverse().map((ev) => {
                  const isSelected = selectedRaceLogId === ev.id;
                  const movedUp = ev.toPosition < ev.fromPosition;
                  return (
                    <div
                      key={ev.id}
                      className={`scoreboard-log-item ${isSelected ? 'selected' : ''}`}
                      onClick={() =>
                        setSelectedRaceLogId((curr) => (curr === ev.id ? null : ev.id))
                      }
                    >
                      <div className="scoreboard-log-top">
                        <span className="scoreboard-log-time">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                        <span
                          className={`pill ${movedUp ? 'active' : 'upcoming'}`}
                        >
                          {movedUp ? '▲' : '▼'} {ordinalRank(ev.fromPosition)} →{' '}
                          {ordinalRank(ev.toPosition)}
                        </span>
                        <button
                          type="button"
                          className="btn-danger-outline btn-compact"
                          title="Remove log entry"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDelete({
                              kind: 'race',
                              eventId: ev.id,
                              summary: `${ev.participantName} (${ordinalRank(ev.fromPosition)} → ${ordinalRank(ev.toPosition)}) @ ${new Date(ev.timestamp).toLocaleTimeString()}`,
                            });
                          }}
                        >
                          ✕
                        </button>
                      </div>
                      <div className="scoreboard-log-body">
                        <strong>{ev.participantName}</strong>
                        {ev.overtakenParticipantName && (
                          <span className="muted">
                            {' '}
                            passed {ev.overtakenParticipantName}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        </div>
      ) : (
        /* ==================== TEAM SPORT SCOREBOARD ==================== */
        <div className="scoreboard-workspace-grid">
          <section className="scoreboard-main-card">
            <div className="scoreboard-section-header">
              <div>
                <h2>🏟️ {preset.sportLabel} Scoreboard</h2>
                <span className="muted">
                  Add points for Home or Away, then click a log entry to assign Scorer &amp; Assists.
                </span>
              </div>
              <div className="scoreboard-period-row">
                {preset.periods.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={busy}
                    className={
                      scoreboard.period === p
                        ? 'btn-primary btn-compact'
                        : 'btn-secondary btn-compact'
                    }
                    onClick={() => void applyMutation({ action: 'update_meta', period: p })}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  onClick={() => {
                    setHomeNameDraft(scoreboard.homeTeamName);
                    setAwayNameDraft(scoreboard.awayTeamName);
                    setEditingTeams((v) => !v);
                  }}
                >
                  {editingTeams ? 'Cancel' : '✎ Teams'}
                </button>
              </div>
            </div>

            {editingTeams && (
              <div className="scoreboard-team-editor">
                <input
                  type="text"
                  value={homeNameDraft}
                  maxLength={40}
                  placeholder="Home team name"
                  onChange={(e) => setHomeNameDraft(e.target.value)}
                />
                <input
                  type="text"
                  value={awayNameDraft}
                  maxLength={40}
                  placeholder="Away team name"
                  onChange={(e) => setAwayNameDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={busy}
                  onClick={handleSaveTeamNames}
                >
                  Save Names
                </button>
              </div>
            )}

            {/* Main Home vs Away Board + Sport-Specific Point Buttons */}
            <div className="scoreboard-teams-grid">
              <div className="scoreboard-team-box team-home">
                <span className="scoreboard-side-tag">HOME</span>
                <h3>{scoreboard.homeTeamName}</h3>
                <div className="scoreboard-big-score">{scoreboard.homeScore}</div>
                <div className="scoreboard-add-buttons">
                  {preset.actions.map((act) => (
                    <button
                      key={`home-${act.label}`}
                      type="button"
                      className="btn-primary scoreboard-add-btn"
                      disabled={busy}
                      onClick={() => handleAddPoint('home', act.points, act.label)}
                    >
                      {act.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <div className="scoreboard-center-divider">
                <span className="scoreboard-period-pill">{scoreboard.period}</span>
                <span className="scoreboard-vs">VS</span>
              </div>

              <div className="scoreboard-team-box team-away">
                <span className="scoreboard-side-tag">AWAY</span>
                <h3>{scoreboard.awayTeamName}</h3>
                <div className="scoreboard-big-score">{scoreboard.awayScore}</div>
                <div className="scoreboard-add-buttons">
                  {preset.actions.map((act) => (
                    <button
                      key={`away-${act.label}`}
                      type="button"
                      className="btn-primary scoreboard-add-btn away-btn"
                      disabled={busy}
                      onClick={() => handleAddPoint('away', act.points, act.label)}
                    >
                      {act.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Selected Point Participant Attribution (1st = Scorer, 2nd+ = Assists) */}
            <div className={`attribution-panel ${selectedPoint ? 'active' : ''}`}>
              {selectedPoint ? (
                <>
                  <div className="attribution-header">
                    <div>
                      <strong>
                        Assign Players:{' '}
                        {selectedPoint.team === 'home'
                          ? scoreboard.homeTeamName
                          : scoreboard.awayTeamName}{' '}
                        +{selectedPoint.points} ({selectedPoint.label})
                        {selectedPoint.period ? ` • ${selectedPoint.period}` : ''} @{' '}
                        {new Date(selectedPoint.timestamp).toLocaleTimeString()}
                      </strong>
                      <div className="muted">
                        1st selected receives the points (<strong>★ Scorer</strong>); additional
                        selected players receive an <strong>🤝 Assist</strong>.
                      </div>
                    </div>
                    <div className="attribution-header-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        disabled={busy}
                        title="Edit timestamp and period for this logged point"
                        onClick={() => {
                          const teamName =
                            selectedPoint.team === 'home'
                              ? scoreboard.homeTeamName
                              : scoreboard.awayTeamName;
                          setAdvancedEdit({
                            kind: 'point',
                            eventId: selectedPoint.id,
                            summary: `${teamName} +${selectedPoint.points} (${selectedPoint.label})`,
                            timestampLocal: toDatetimeLocalValue(selectedPoint.timestamp),
                            period: selectedPoint.period || scoreboard.period,
                          });
                        }}
                      >
                        ⚙ Advanced
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        disabled={busy || selectedPoint.participantIds.length === 0}
                        onClick={() => handleResetPointParticipants(selectedPoint.id)}
                      >
                        Reset Participants
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        onClick={() => setSelectedPointId(null)}
                      >
                        Done
                      </button>
                    </div>
                  </div>

                  {participantList.length === 0 ? (
                    <div className="muted">No participants registered in this session yet.</div>
                  ) : (
                    <div className="attribution-chips">
                      {participantList.map((p) => {
                        const orderIdx = selectedPoint.participantIds.indexOf(p.userId);
                        const isScorer = orderIdx === 0;
                        const isAssist = orderIdx > 0;
                        return (
                          <button
                            key={p.userId}
                            type="button"
                            disabled={busy}
                            className={`attribution-chip ${
                              isScorer ? 'is-scorer' : isAssist ? 'is-assist' : ''
                            }`}
                            onClick={() =>
                              handleToggleParticipantOnPoint(selectedPoint.id, p.userId)
                            }
                          >
                            <span
                              className="dot"
                              style={{
                                backgroundColor:
                                  trackColorMap[p.userId] ?? TRACK_COLORS[0],
                              }}
                            />
                            <span>{p.name}</span>
                            {isScorer && (
                              <span className="chip-role-badge scorer">
                                ★ Scorer (+{selectedPoint.points})
                              </span>
                            )}
                            {isAssist && (
                              <span className="chip-role-badge assist">
                                🤝 Assist #{orderIdx}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className="muted">
                  Tip: Click any point in the Scoring Log on the right to associate a{' '}
                  <strong>Scorer</strong> and optional <strong>Assists</strong>.
                </div>
              )}
            </div>

            {/* Live Player Scoring & Assists Tally */}
            {Object.keys(playerTallies).length > 0 && (
              <div className="scoreboard-player-tallies">
                <h4>Player Points &amp; Assists</h4>
                <div className="tally-chips-row">
                  {Object.values(playerTallies)
                    .sort((a, b) => b.points - a.points || b.assists - a.assists)
                    .map((t) => (
                      <div key={t.userId} className="tally-chip">
                        <span
                          className="dot"
                          style={{
                            backgroundColor: trackColorMap[t.userId] ?? TRACK_COLORS[0],
                          }}
                        />
                        <strong>{participantNames[t.userId] ?? t.userId}</strong>
                        <span className="tally-stat">{t.points} pts</span>
                        {t.assists > 0 && (
                          <span className="tally-assist">{t.assists} ast</span>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}
          </section>

          {/* Adjacent Points Log */}
          <aside className="scoreboard-log-card">
            <div className="scoreboard-section-header">
              <div>
                <h3>
                  📋 Scoring Log (
                  {hasActiveLogFilter
                    ? `${filteredPointLog.length} / ${scoreboard.pointLog.length}`
                    : scoreboard.pointLog.length}
                  )
                </h3>
                <span className="muted">
                  Select a point to assign scorer/assists, edit time, or remove
                </span>
              </div>
            </div>

            {scoreboard.pointLog.length > 0 && (
              <div className="scoreboard-log-filters">
                <select
                  aria-label="Filter log by period"
                  value={filterPeriod}
                  onChange={(e) => setFilterPeriod(e.target.value)}
                >
                  <option value="all">All Periods</option>
                  {periodFilterOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter log by team"
                  value={filterTeam}
                  onChange={(e) =>
                    setFilterTeam(e.target.value as 'all' | ScoreboardTeamSide)
                  }
                >
                  <option value="all">All Teams</option>
                  <option value="home">{scoreboard.homeTeamName} (Home)</option>
                  <option value="away">{scoreboard.awayTeamName} (Away)</option>
                </select>
                <select
                  aria-label="Filter log by participant"
                  value={filterParticipant}
                  onChange={(e) => setFilterParticipant(e.target.value)}
                >
                  <option value="all">All Participants</option>
                  <option value="unassigned">Unassigned</option>
                  {participantFilterOptions.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {hasActiveLogFilter && (
                  <button
                    type="button"
                    className="btn-secondary btn-compact"
                    onClick={() => {
                      setFilterPeriod('all');
                      setFilterTeam('all');
                      setFilterParticipant('all');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {scoreboard.pointLog.length === 0 ? (
              <div className="empty-feed-card">
                <p className="muted">
                  No points scored yet. Use the Home or Away buttons to log a score.
                </p>
              </div>
            ) : filteredPointLog.length === 0 ? (
              <div className="empty-feed-card">
                <p className="muted">No points match the selected filters.</p>
              </div>
            ) : (
              <div className="scoreboard-log-list">
                {[...filteredPointLog].reverse().map((ev) => {
                  const isSelected = selectedPointId === ev.id;
                  const teamName =
                    ev.team === 'home'
                      ? scoreboard.homeTeamName
                      : scoreboard.awayTeamName;
                  const scorerId = ev.participantIds[0];
                  const assistIds = ev.participantIds.slice(1);
                  return (
                    <div
                      key={ev.id}
                      className={`scoreboard-log-item ${isSelected ? 'selected' : ''} side-${ev.team}`}
                      onClick={() =>
                        setSelectedPointId((curr) => (curr === ev.id ? null : ev.id))
                      }
                    >
                      <div className="scoreboard-log-top">
                        <span className="scoreboard-log-time">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                        {ev.period && (
                          <span className="scoreboard-log-period">{ev.period}</span>
                        )}
                        <span className={`scoreboard-log-team side-${ev.team}`}>
                          {teamName} +{ev.points} ({ev.label})
                        </span>
                        <div className="scoreboard-log-actions">
                          {ev.participantIds.length > 0 && (
                            <button
                              type="button"
                              className="btn-secondary btn-compact"
                              title="Reset selected participants"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleResetPointParticipants(ev.id);
                              }}
                            >
                              Reset
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-danger-outline btn-compact"
                            title="Remove point and update scoreboard"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDelete({
                                kind: 'point',
                                eventId: ev.id,
                                summary: `${teamName} +${ev.points} (${ev.label})${ev.period ? ` • ${ev.period}` : ''} @ ${new Date(ev.timestamp).toLocaleTimeString()}`,
                              });
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>

                      <div className="scoreboard-log-attribution">
                        {scorerId ? (
                          <>
                            <span className="log-scorer-badge">
                              ★ {participantNames[scorerId] ?? scorerId}
                            </span>
                            {assistIds.map((aid) => (
                              <span key={aid} className="log-assist-badge">
                                🤝 {participantNames[aid] ?? aid}
                              </span>
                            ))}
                          </>
                        ) : (
                          <span className="muted">
                            Click to associate participant(s)…
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Confirm Delete Log Entry Modal */}
      {confirmDelete && (
        <div
          className="modal-backdrop"
          onClick={() => setConfirmDelete(null)}
        >
          <div
            className="modal-card scoreboard-popup-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>Confirm Delete</h3>
            <p className="muted" style={{ marginTop: 6 }}>
              {confirmDelete.kind === 'point'
                ? 'Are you sure you want to remove this point entry? The scoreboard total will be adjusted.'
                : 'Are you sure you want to remove this position change log entry?'}
            </p>
            <div className="scoreboard-popup-summary">{confirmDelete.summary}</div>
            <div className="scoreboard-popup-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={busy}
                onClick={handleConfirmDelete}
              >
                Delete Entry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Advanced Edit Timestamp Popup */}
      {advancedEdit && (
        <div
          className="modal-backdrop"
          onClick={() => setAdvancedEdit(null)}
        >
          <div
            className="modal-card scoreboard-popup-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>⚙ Advanced: Edit Entry Timestamp</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              Adjust when this event occurred (helpful for points that were missed in real time).
            </p>
            <div className="scoreboard-popup-summary">{advancedEdit.summary}</div>

            <label className="scoreboard-popup-field">
              <span>Timestamp</span>
              <input
                type="datetime-local"
                step="1"
                value={advancedEdit.timestampLocal}
                onChange={(e) =>
                  setAdvancedEdit((prev) =>
                    prev ? { ...prev, timestampLocal: e.target.value } : prev,
                  )
                }
              />
            </label>

            <div className="scoreboard-quick-offsets">
              {[
                { label: '-5m', sec: -300 },
                { label: '-1m', sec: -60 },
                { label: '-30s', sec: -30 },
                { label: '+30s', sec: 30 },
                { label: '+1m', sec: 60 },
              ].map((off) => (
                <button
                  key={off.label}
                  type="button"
                  className="btn-secondary btn-compact"
                  onClick={() =>
                    setAdvancedEdit((prev) =>
                      prev
                        ? {
                            ...prev,
                            timestampLocal: shiftDatetimeLocalValue(
                              prev.timestampLocal,
                              off.sec,
                            ),
                          }
                        : prev,
                    )
                  }
                >
                  {off.label}
                </button>
              ))}
            </div>

            {advancedEdit.kind === 'point' && (
              <label className="scoreboard-popup-field">
                <span>Period</span>
                <select
                  value={advancedEdit.period ?? scoreboard.period}
                  onChange={(e) =>
                    setAdvancedEdit((prev) =>
                      prev ? { ...prev, period: e.target.value } : prev,
                    )
                  }
                >
                  {periodFilterOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="scoreboard-popup-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setAdvancedEdit(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={handleSaveAdvancedEdit}
              >
                Save Timestamp
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
