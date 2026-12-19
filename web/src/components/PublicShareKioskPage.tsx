import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSessionLeaderboardMetrics,
  formatSourceLabel,
  getUserInitials,
  isSessionEnded,
  TRACK_COLORS,
  type LeaderboardEntry,
  type MapLayerMode,
  type PositionHistorySample,
  type PublicSessionShareResponse,
  type PublicShareParticipantSummary,
  type SessionParticipantTrack,
  type SessionScoreboard,
} from '@tracking/shared';
import { buildDeviceWsUrl, connectPublicShareSocket, webApi } from '../api';
import { WebMqttSessionStateClient } from '../mqttClient';
import { SessionMap, type MapLocateRequest } from './SessionMap';
import { ScorebugWidget } from './ScorebugWidget';
import { PrivateScoreboardPage } from './PrivateScoreboardPage';

interface PublicShareKioskPageProps {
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

function formatDurationSeconds(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function rankBadge(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `#${rank}`;
}

interface LeaderboardWidgetProps {
  title: string;
  subtitle: string;
  accentClass: string;
  metricHeader: string;
  entries: LeaderboardEntry[];
  trackColorMap: Record<string, string>;
  onSelectUserCard: (userId: string) => void;
}

function LeaderboardWidget({
  title,
  subtitle,
  accentClass,
  metricHeader,
  entries,
  trackColorMap,
  onSelectUserCard,
}: LeaderboardWidgetProps) {
  return (
    <section className={`kiosk-widget ${accentClass}`}>
      <header className="kiosk-widget-header">
        <div>
          <h3>{title}</h3>
          <div className="muted">{subtitle}</div>
        </div>
        <span className="kiosk-top3-badge">TOP 3</span>
      </header>

      <table className="kiosk-leaderboard-table">
        <thead>
          <tr>
            <th className="col-rank">#</th>
            <th>Participant</th>
            <th className="col-metric">{metricHeader}</th>
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 ? (
            <tr>
              <td colSpan={3} className="kiosk-empty-row">
                Awaiting telemetry...
              </td>
            </tr>
          ) : (
            entries.map((entry) => (
              <tr key={entry.userId} className={`rank-row rank-${entry.rank}`}>
                <td className="col-rank">{rankBadge(entry.rank)}</td>
                <td>
                  <button
                    type="button"
                    className="kiosk-user-link"
                    onClick={() => onSelectUserCard(entry.userId)}
                    title={`View ${entry.displayName}'s profile & stats card`}
                  >
                    <span
                      className="dot"
                      style={{
                        backgroundColor:
                          trackColorMap[entry.userId] ?? TRACK_COLORS[0],
                      }}
                    />
                    <span className="kiosk-user-link-name">
                      {entry.isAnonymousTracker
                        ? `Tracker ${entry.trackerId ?? entry.displayName}`
                        : entry.displayName}
                    </span>
                  </button>
                </td>
                <td className="col-metric">
                  <strong>{entry.formattedValue}</strong>{' '}
                  <span className="kiosk-metric-unit">{entry.unit}</span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

export function PublicShareKioskPage({
  shareToken,
}: PublicShareKioskPageProps) {
  const [data, setData] = useState<PublicSessionShareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState<{
    message: string;
    reason?: 'not_found' | 'expired' | 'revoked';
    expiresAt?: string;
    revokedAt?: string;
  } | null>(null);

  const [wsConnected, setWsConnected] = useState(false);
  const [layerMode, setLayerMode] = useState<MapLayerMode>('positions');
  const [layerInitialized, setLayerInitialized] = useState(false);
  const [followLive, setFollowLive] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Participant focus, single/multi-select track & heatmap selection, and Locate beacon
  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(
    null,
  );
  const [multiSelectTracks, setMultiSelectTracks] = useState(false);
  const [selectedTrackUserIds, setSelectedTrackUserIds] = useState<string[]>([]);
  const [hoveredParticipantId, setHoveredParticipantId] = useState<string | null>(
    null,
  );
  const [userCardParticipantId, setUserCardParticipantId] = useState<string | null>(
    null,
  );
  const [locateRequest, setLocateRequest] = useState<MapLocateRequest | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  // Timeline replay scrollbar state (0..1000 normalized range)
  const [sliderValue, setSliderValue] = useState(1000);
  const [playing, setPlaying] = useState(false);
  const [isLiveReplay, setIsLiveReplay] = useState(true);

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
          revokedAt: res.revokedAt,
        });
        setData(null);
        setLoading(false);
        return;
      }
      setErrorState(null);
      setData(res.data);
      setLastSyncedAt(res.data.serverTime);
      setLoading(false);
    },
    [shareToken],
  );

  useEffect(() => {
    void fetchSnapshot(true);
  }, [fetchSnapshot]);

  // Default layer mode: Live participant positions for all sessions
  useEffect(() => {
    if (!data || layerInitialized) return;
    setLayerMode('positions');
    setIsLiveReplay(data.session.status === 'active');
    setSliderValue(1000);
    setLayerInitialized(true);
  }, [data, layerInitialized]);

  // Tick 1s clock for countdown timer & growing live replay end bound
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Watch browser fullscreen changes
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const sessionId = data?.session.id ?? null;
  const sessionStatus = data?.session.status ?? null;
  const expiresAtMs = data?.shareLink.expiresAt
    ? new Date(data.shareLink.expiresAt).getTime()
    : null;
  const isLocallyExpired = expiresAtMs !== null && nowMs >= expiresAtMs;

  useEffect(() => {
    if (isLocallyExpired && data && !errorState) {
      socketRef.current?.disconnect();
      mqttClientRef.current.disconnect();
      setErrorState({
        message: 'This share link has expired.',
        reason: 'expired',
        expiresAt: data.shareLink.expiresAt,
      });
    }
  }, [isLocallyExpired, data, errorState]);

  // Subscribe to `session/<sessionId>/scoreboard` over MQTT for live scorebug updates
  useEffect(() => {
    if (!sessionId || errorState) {
      mqttClientRef.current.disconnect();
      return;
    }

    const client = mqttClientRef.current;
    client.connect({
      url: buildDeviceWsUrl(),
      onSessionScoreboard: (incomingSessionId, scoreboard) => {
        if (incomingSessionId !== sessionId) return;
        setLastSyncedAt(new Date().toISOString());
        setData((prev) => {
          if (!prev) return prev;
          const prevRev = prev.session.scoreboard?.revision ?? -1;
          const nextRev = scoreboard.revision ?? 0;
          if (nextRev < prevRev) return prev;
          return {
            ...prev,
            session: {
              ...prev.session,
              scoreboard,
              updatedAt: scoreboard.updatedAt ?? prev.session.updatedAt,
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

  // Live WebSocket stream for instant position & status updates
  useEffect(() => {
    if (!sessionId || errorState) return;
    socketRef.current?.disconnect();

    const ctrl = connectPublicShareSocket(shareToken, sessionId, {
      onStatusChange: setWsConnected,
      onExpired: () => {
        setErrorState({
          message: 'This share link has expired or been revoked.',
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
                  activityType: updatedSession.activityType,
                  status: updatedSession.status,
                  sampleRateHz: updatedSession.sampleRateHz,
                  participantIds: updatedSession.participantIds,
                  startedAt: updatedSession.startedAt,
                  endedAt: updatedSession.endedAt,
                  scoreboard: updatedSession.scoreboard ?? prev.session.scoreboard,
                  updatedAt: updatedSession.updatedAt,
                },
              }
            : prev,
        );
      },
      onScoreboard: (scoreboard: SessionScoreboard) => {
        setLastSyncedAt(new Date().toISOString());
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
        setLastSyncedAt(new Date().toISOString());
        setData((prev) => {
          if (!prev) return prev;
          const key = sample.userId || sample.deviceId;
          const idx = prev.tracks.findIndex((t) => t.userId === key);
          if (idx >= 0) {
            const nextTracks = [...prev.tracks];
            const existing = nextTracks[idx];
            if (existing.samples.some((s) => s.id === sample.id)) {
              return prev;
            }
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

    return () => {
      ctrl.disconnect();
    };
  }, [shareToken, sessionId, errorState, data?.shareLink.expiresAt]);

  // Background poll sync (8s active, 30s ended)
  useEffect(() => {
    if (!sessionId || errorState) return;
    const intervalMs = sessionStatus === 'active' ? 8_000 : 30_000;
    const poll = window.setInterval(() => {
      void fetchSnapshot(false);
    }, intervalMs);
    return () => window.clearInterval(poll);
  }, [sessionId, sessionStatus, errorState, fetchSnapshot]);

  const tracks = useMemo(() => data?.tracks ?? [], [data?.tracks]);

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

  const orderedParticipants = useMemo<PublicShareParticipantSummary[]>(() => {
    return Object.values(leaderboard.participants).sort((a, b) => {
      if (b.bestSprint3sSpeedMps !== a.bestSprint3sSpeedMps) {
        return b.bestSprint3sSpeedMps - a.bestSprint3sSpeedMps;
      }
      if (b.distanceMeters !== a.distanceMeters) {
        return b.distanceMeters - a.distanceMeters;
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }, [leaderboard.participants]);

  const participantNames = useMemo(() => {
    const out: Record<string, string> = {};
    for (const t of tracks) {
      out[t.userId] = t.isAnonymousTracker
        ? `Tracker ${t.trackerId ?? t.displayName}`
        : t.displayName;
    }
    return out;
  }, [tracks]);

  // Default single participant selection for Track & Heatmap layers
  useEffect(() => {
    if (orderedParticipants.length === 0) return;
    const validIds = new Set(orderedParticipants.map((p) => p.userId));
    setSelectedParticipantId((prev) =>
      prev && validIds.has(prev) ? prev : orderedParticipants[0].userId,
    );
    setSelectedTrackUserIds((prev) => {
      const filtered = prev.filter((id) => validIds.has(id));
      if (filtered.length > 0) return filtered;
      return [orderedParticipants[0].userId];
    });
  }, [orderedParticipants]);

  // Timeline bounds across all participant samples
  const isActive = data?.session.status === 'active';
  const timeBounds = useMemo(() => {
    let minMs = Infinity;
    let maxMs = -Infinity;
    for (const track of tracks) {
      for (const s of track.samples) {
        const ms = new Date(s.recordedAt).getTime();
        if (Number.isFinite(ms)) {
          if (ms < minMs) minMs = ms;
          if (ms > maxMs) maxMs = ms;
        }
      }
    }
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
      if (isActive && data?.session.startedAt) {
        const startMs = new Date(data.session.startedAt).getTime();
        if (Number.isFinite(startMs)) {
          return { minMs: startMs, maxMs: Math.max(nowMs, startMs + 1000) };
        }
      }
      return null;
    }
    if (isActive) {
      maxMs = Math.max(maxMs, nowMs);
    }
    return { minMs, maxMs: Math.max(maxMs, minMs + 1000) };
  }, [tracks, isActive, nowMs, data?.session.startedAt]);

  const cursorTimestampMs = useMemo(() => {
    if (!timeBounds) return null;
    if (isActive && isLiveReplay) return timeBounds.maxMs;
    return Math.round(
      timeBounds.minMs +
        (timeBounds.maxMs - timeBounds.minMs) * (sliderValue / 1000),
    );
  }, [timeBounds, isActive, isLiveReplay, sliderValue]);

  // Auto-advance timeline while playing replay
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setSliderValue((prev) => {
        if (prev >= 1000) {
          setPlaying(false);
          return 1000;
        }
        return Math.min(1000, prev + 12);
      });
    }, 150);
    return () => window.clearInterval(timer);
  }, [playing]);

  // Keep slider pinned to 1000 while in live edge mode
  useEffect(() => {
    if (isActive && isLiveReplay) {
      setSliderValue(1000);
      setPlaying(false);
    }
  }, [isActive, isLiveReplay]);

  // Visible tracks for SessionMap:
  // - Live Pins ('positions') shows all players
  // - Tracks & Heatmap default to single selected participant unless Multi-select is enabled
  const visibleMapTracks = useMemo(() => {
    if (layerMode === 'positions') return tracks;
    const activeIds =
      selectedTrackUserIds.length > 0
        ? new Set(selectedTrackUserIds)
        : selectedParticipantId
          ? new Set([selectedParticipantId])
          : tracks[0]
            ? new Set([tracks[0].userId])
            : new Set<string>();
    return tracks.filter((t) => activeIds.has(t.userId));
  }, [layerMode, tracks, selectedTrackUserIds, selectedParticipantId]);

  const handleToggleMultiSelect = () => {
    setMultiSelectTracks((prev) => {
      const next = !prev;
      if (!next) {
        // Collapsing back to single-participant mode
        const single =
          selectedParticipantId ??
          selectedTrackUserIds[0] ??
          orderedParticipants[0]?.userId;
        setSelectedTrackUserIds(single ? [single] : []);
      }
      return next;
    });
  };

  const handleToggleTrackMembership = (userId: string) => {
    setSelectedParticipantId(userId);
    if (!multiSelectTracks) {
      setSelectedTrackUserIds([userId]);
      return;
    }
    setSelectedTrackUserIds((prev) => {
      if (prev.includes(userId)) {
        // Keep at least 1 selected so track/heatmap never goes completely blank accidentally
        return prev.length > 1 ? prev.filter((id) => id !== userId) : prev;
      }
      return [...prev, userId];
    });
  };

  const handleLocateParticipant = (userId: string) => {
    setSelectedParticipantId(userId);
    if (layerMode === 'track' || layerMode === 'heatmap') {
      if (multiSelectTracks) {
        setSelectedTrackUserIds((prev) =>
          prev.includes(userId) ? prev : [...prev, userId],
        );
      } else {
        setSelectedTrackUserIds([userId]);
      }
    }
    setLocateRequest({ userId, nonce: Date.now() });
  };

  const activeUserCard = userCardParticipantId
    ? leaderboard.participants[userCardParticipantId] ?? null
    : null;

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen().catch(() => {
        // Fullscreen may be blocked by browser policy
      });
    }
  };

  if (loading) {
    return (
      <div className="kiosk-state-screen">
        <div className="kiosk-state-card">
          <h1>Loading Live Event Scoreboard...</h1>
          <p className="muted">Connecting to tracking session stream.</p>
        </div>
      </div>
    );
  }

  if (errorState || !data) {
    const isExpired = errorState?.reason === 'expired';
    const isRevoked = errorState?.reason === 'revoked';
    return (
      <div className="kiosk-state-screen">
        <div className="kiosk-state-card">
          <div className="kiosk-state-icon">
            {isExpired ? '⏱️' : isRevoked ? '🚫' : '🔍'}
          </div>
          <h1>
            {isExpired
              ? 'Share Link Expired'
              : isRevoked
                ? 'Share Link Revoked'
                : 'Event Link Unavailable'}
          </h1>
          <p className="muted">
            {errorState?.message ?? 'This public event link is no longer active.'}
          </p>
          {errorState?.expiresAt && (
            <p className="muted">
              Expired at {new Date(errorState.expiresAt).toLocaleString()}
            </p>
          )}
          <a href="/" className="btn-primary" style={{ textDecoration: 'none' }}>
            Go to Tracking Portal
          </a>
        </div>
      </div>
    );
  }

  if (data.shareLink.accessMode === 'scoreboard') {
    return <PrivateScoreboardPage shareToken={shareToken} />;
  }

  // Strictly honor the generated link's own mode ('kiosk' vs 'fan') with no view toggle.
  const effectiveIsKiosk = data.shareLink.accessMode === 'kiosk';
  const isEnded = isSessionEnded(data.session.status);
  const msRemaining =
    expiresAtMs !== null ? Math.max(0, expiresAtMs - nowMs) : 0;

  const mapSection = (
    <section className="kiosk-map-column">
      <div className="kiosk-map-card">
        <SessionMap
          sessionId={data.session.id}
          tracks={visibleMapTracks}
          allTracksForLocate={tracks}
          trackColorMap={trackColorMap}
          layerMode={layerMode}
          cursorTimestampMs={isActive && isLiveReplay ? null : cursorTimestampMs}
          isLiveMode={Boolean(isActive && isLiveReplay)}
          followLive={followLive && Boolean(isActive && isLiveReplay)}
          isActiveSession={Boolean(isActive)}
          selectedParticipantId={selectedParticipantId}
          hoveredParticipantId={hoveredParticipantId}
          locateRequest={locateRequest}
          onSelectParticipant={(uid) => {
            setSelectedParticipantId(uid);
          }}
          onHoverParticipant={setHoveredParticipantId}
        />

        {(layerMode === 'track' || layerMode === 'heatmap') && (
          <div className="kiosk-map-overlay-pill">
            <span>
              {layerMode === 'track' ? 'Trail' : 'Heatmap'}:{' '}
              <strong>
                {visibleMapTracks.length === 1
                  ? visibleMapTracks[0].displayName
                  : `${visibleMapTracks.length} players`}
              </strong>
            </span>
          </div>
        )}
      </div>

      {timeBounds && (
        <div className="kiosk-replay-bar" role="region" aria-label="Event replay timeline">
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => {
              if (isActive && isLiveReplay) {
                setIsLiveReplay(false);
                setSliderValue(0);
                setPlaying(true);
                return;
              }
              if (sliderValue >= 1000) {
                setSliderValue(0);
              }
              setIsLiveReplay(false);
              setPlaying((p) => !p);
            }}
          >
            {playing ? '⏸ Pause' : '▶ Replay'}
          </button>

          <input
            type="range"
            className="kiosk-replay-slider"
            aria-label="Replay event timeline"
            min={0}
            max={1000}
            value={isActive && isLiveReplay ? 1000 : sliderValue}
            onChange={(e) => {
              const nextVal = Number(e.target.value);
              setPlaying(false);
              setIsLiveReplay(false);
              setSliderValue(nextVal);
            }}
          />

          {isActive && (
            <button
              type="button"
              className={`btn-compact ${isLiveReplay ? 'btn-live-active' : 'btn-secondary'}`}
              title="Jump back to live positions"
              onClick={() => {
                setPlaying(false);
                setIsLiveReplay(true);
                setSliderValue(1000);
              }}
            >
              {isLiveReplay ? '● Live' : 'Live'}
            </button>
          )}

          <span className="kiosk-replay-time">
            {isActive && isLiveReplay
              ? 'LIVE'
              : cursorTimestampMs
                ? new Date(cursorTimestampMs).toLocaleTimeString()
                : '--:--:--'}
          </span>
        </div>
      )}
    </section>
  );

  const participantsSection = (
    <section className="kiosk-participants-card">
      <header className="kiosk-widget-header">
        <div>
          <h3>👥 Participants ({orderedParticipants.length})</h3>
          <div className="muted">
            {layerMode === 'positions'
              ? 'Locate pulses on map • Click name for card'
              : multiSelectTracks
                ? `Multi-select (${selectedTrackUserIds.length} shown)`
                : 'Single track/heat view • Toggle multi-select'}
          </div>
        </div>

        <div className="kiosk-multiselect-controls">
          <label
            className={`kiosk-multiselect-toggle ${multiSelectTracks ? 'active' : ''}`}
            title="Enable multi-select to overlay multiple players' trails or heatmaps at once"
          >
            <input
              type="checkbox"
              checked={multiSelectTracks}
              onChange={handleToggleMultiSelect}
            />
            <span>Multi-select</span>
          </label>
          {multiSelectTracks && orderedParticipants.length > 1 && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                if (selectedTrackUserIds.length === orderedParticipants.length) {
                  setSelectedTrackUserIds([orderedParticipants[0].userId]);
                } else {
                  setSelectedTrackUserIds(orderedParticipants.map((p) => p.userId));
                }
              }}
            >
              {selectedTrackUserIds.length === orderedParticipants.length
                ? '1 Only'
                : 'All'}
            </button>
          )}
        </div>
      </header>

      <div className="kiosk-participants-list">
        {orderedParticipants.length === 0 ? (
          <div className="muted">No participants have joined yet.</div>
        ) : (
          orderedParticipants.map((p) => {
            const color = trackColorMap[p.userId] ?? TRACK_COLORS[0];
            const focused = selectedParticipantId === p.userId;
            const inTrackSelection = selectedTrackUserIds.includes(p.userId);
            return (
              <div
                key={p.userId}
                className={`kiosk-participant-row ${focused ? 'focused' : ''} ${
                  inTrackSelection && layerMode !== 'positions' ? 'track-selected' : ''
                }`}
                onMouseEnter={() => setHoveredParticipantId(p.userId)}
                onMouseLeave={() => setHoveredParticipantId(null)}
              >
                {multiSelectTracks && (
                  <input
                    type="checkbox"
                    className="kiosk-track-checkbox"
                    checked={inTrackSelection}
                    aria-label={`Include ${p.displayName} in trail and heatmap`}
                    onChange={() => handleToggleTrackMembership(p.userId)}
                  />
                )}

                <button
                  type="button"
                  className="kiosk-participant-identity"
                  onClick={() => {
                    handleToggleTrackMembership(p.userId);
                    setUserCardParticipantId(p.userId);
                  }}
                >
                  <span
                    className="kiosk-avatar-dot"
                    style={{ backgroundColor: color }}
                  >
                    {p.isAnonymousTracker
                      ? 'TR'
                      : getUserInitials(p.firstName, p.lastName)}
                  </span>
                  <span className="kiosk-participant-text">
                    <strong>
                      {p.isAnonymousTracker
                        ? `Tracker ${p.trackerId ?? p.displayName}`
                        : p.displayName}
                    </strong>
                    <small className="muted">
                      {p.isHost
                        ? 'Host'
                        : p.isAnonymousTracker
                          ? 'Tracker'
                          : 'Player'}
                      {p.latestSourceLabel ? ` • ${p.latestSourceLabel}` : ''}
                    </small>
                  </span>
                </button>

                <div className="kiosk-participant-right">
                  <span className="kiosk-speed-chip">
                    {p.currentSpeedMps.toFixed(1)} m/s
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-compact"
                    title={`Center map and pulse beacon on ${p.displayName}`}
                    onClick={() => handleLocateParticipant(p.userId)}
                  >
                    Locate
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );

  const leaderboardsSection = (
    <div className={effectiveIsKiosk ? 'kiosk-charts-column' : 'fan-charts-grid'}>
      <LeaderboardWidget
        title="⚡ Fastest Sprint (3s)"
        subtitle="Peak speed over 3s interval"
        accentClass="accent-sprint"
        metricHeader="m/s"
        entries={leaderboard.fastestSprint3s}
        trackColorMap={trackColorMap}
        onSelectUserCard={(uid) => {
          setSelectedParticipantId(uid);
          setUserCardParticipantId(uid);
        }}
      />

      <LeaderboardWidget
        title="🏁 Longest Distance"
        subtitle="Cumulative tracked distance"
        accentClass="accent-distance"
        metricHeader={
          leaderboard.longestDistance[0]?.unit === 'km' ? 'km' : 'm'
        }
        entries={leaderboard.longestDistance}
        trackColorMap={trackColorMap}
        onSelectUserCard={(uid) => {
          setSelectedParticipantId(uid);
          setUserCardParticipantId(uid);
        }}
      />

      <LeaderboardWidget
        title="🔥 Fastest Pace"
        subtitle="Moving average (idle excluded)"
        accentClass="accent-pace"
        metricHeader="m/s"
        entries={leaderboard.fastestMovingPace}
        trackColorMap={trackColorMap}
        onSelectUserCard={(uid) => {
          setSelectedParticipantId(uid);
          setUserCardParticipantId(uid);
        }}
      />
    </div>
  );

  return (
    <div className={`kiosk-shell ${effectiveIsKiosk ? 'kiosk-view-mode' : 'fan-view-mode'}`}>
      <header className="kiosk-topbar">
        <div className="kiosk-brand-block">
          <div className="kiosk-title-row">
            <h1>{data.session.locationName}</h1>
            <span
              className={`kiosk-status-pill ${isActive ? 'live' : isEnded ? 'scoreboard' : 'upcoming'}`}
            >
              {isActive
                ? '● LIVE SESSION'
                : isEnded
                  ? '🏁 EVENT SCOREBOARD'
                  : '⏳ UPCOMING EVENT'}
            </span>
            {effectiveIsKiosk && <span className="kiosk-mode-tag">📺 KIOSK</span>}
            <ScorebugWidget
              scoreboard={data.session.scoreboard}
              participantNames={participantNames}
            />
          </div>
          <div className="kiosk-meta-row">
            <span className="kiosk-meta-chip">{data.session.activityType}</span>
            <span>Host: {data.session.ownerDisplayName}</span>
            <span>• {tracks.length} Participants</span>
            <span>• Started {new Date(data.session.startedAt).toLocaleString()}</span>
            {lastSyncedAt && (
              <span>
                • Updated {new Date(lastSyncedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>

        <div className="kiosk-controls">
          <span
            className="kiosk-expiry-pill"
            title={`Link expires at ${new Date(data.shareLink.expiresAt).toLocaleString()}`}
          >
            ⏱ {formatCountdown(msRemaining)}
          </span>
          <span className={wsConnected ? 'badge live' : 'badge'}>
            {wsConnected ? '● LIVE' : '↻ SYNCING'}
          </span>

          <div className="kiosk-layer-group" role="group" aria-label="Map layer mode">
            <button
              type="button"
              className={layerMode === 'positions' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setLayerMode('positions')}
            >
              Live Pins
            </button>
            <button
              type="button"
              className={layerMode === 'track' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setLayerMode('track')}
            >
              Tracks
            </button>
            <button
              type="button"
              className={layerMode === 'heatmap' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setLayerMode('heatmap')}
            >
              Heatmap
            </button>
          </div>

          {isActive && (
            <label className="follow-toggle">
              <input
                type="checkbox"
                checked={followLive}
                onChange={(e) => setFollowLive(e.target.checked)}
              />
              Follow
            </label>
          )}

          <button
            type="button"
            className="btn-secondary"
            onClick={toggleFullscreen}
            title="Toggle browser full-screen mode"
          >
            {isFullscreen ? '⤢ Exit Full Screen' : '⛶ Full Screen'}
          </button>
        </div>
      </header>

      {effectiveIsKiosk ? (
        /* Kiosk link: reactive 3-column zero-scroll layout (50% Map | 25% Participants | 25% Top Charts) */
        <div className="kiosk-three-col-grid">
          {mapSection}
          {participantsSection}
          {leaderboardsSection}
        </div>
      ) : (
        /* Public Fan link: Map + Participants primary hero, Top Charts below (scrollable) */
        <div className="fan-layout-body">
          <div className="fan-hero-grid">
            {mapSection}
            {participantsSection}
          </div>
          {leaderboardsSection}
        </div>
      )}

      {/* User Information Card Modal */}
      {activeUserCard && (
        <div
          className="modal-backdrop"
          onClick={() => setUserCardParticipantId(null)}
        >
          <div
            className="modal-card kiosk-user-card-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="kiosk-user-card-header">
              <div className="kiosk-user-card-title">
                <span
                  className="kiosk-avatar-lg"
                  style={{
                    backgroundColor:
                      trackColorMap[activeUserCard.userId] ?? TRACK_COLORS[0],
                  }}
                >
                  {activeUserCard.isAnonymousTracker
                    ? 'TR'
                    : getUserInitials(
                        activeUserCard.firstName,
                        activeUserCard.lastName,
                      )}
                </span>
                <div>
                  <h2>
                    {activeUserCard.isAnonymousTracker
                      ? `Tracker ${activeUserCard.trackerId ?? activeUserCard.displayName}`
                      : activeUserCard.displayName}
                  </h2>
                  <div className="muted">
                    {activeUserCard.isHost
                      ? 'Event Host'
                      : activeUserCard.isAnonymousTracker
                        ? 'Unclaimed Anonymous MQTT Tracker'
                        : 'Event Participant'}
                    {' • '}
                    {activeUserCard.deviceName ??
                      (activeUserCard.sourceType
                        ? formatSourceLabel(activeUserCard.sourceType)
                        : 'Tracking Device')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setUserCardParticipantId(null)}
              >
                Close
              </button>
            </div>

            <div className="kiosk-user-stats-grid">
              <div className="kiosk-stat-tile accent-sprint">
                <span className="muted">⚡ Best 3s Sprint</span>
                <strong>{activeUserCard.bestSprint3sSpeedMps.toFixed(2)} m/s</strong>
                <small className="muted">
                  {(activeUserCard.bestSprint3sSpeedMps * 3.6).toFixed(2)} km/h
                </small>
              </div>
              <div className="kiosk-stat-tile accent-distance">
                <span className="muted">🏁 Total Distance</span>
                <strong>
                  {activeUserCard.distanceMeters >= 1000
                    ? `${(activeUserCard.distanceMeters / 1000).toFixed(2)} km`
                    : `${activeUserCard.distanceMeters.toFixed(2)} m`}
                </strong>
                <small className="muted">
                  {activeUserCard.distanceMeters.toFixed(2)} meters total
                </small>
              </div>
              <div className="kiosk-stat-tile accent-pace">
                <span className="muted">🔥 Moving Pace</span>
                <strong>{activeUserCard.movingPaceMps.toFixed(2)} m/s</strong>
                <small className="muted">
                  {(activeUserCard.movingPaceMps * 3.6).toFixed(2)} km/h active
                </small>
              </div>
              <div className="kiosk-stat-tile">
                <span className="muted">📍 Current Speed</span>
                <strong>{activeUserCard.currentSpeedMps.toFixed(2)} m/s</strong>
                <small className="muted">
                  {activeUserCard.isCurrentlyMoving ? 'Moving' : 'Idle / Stationary'}
                </small>
              </div>
            </div>

            <div className="kiosk-user-detail-rows">
              <div>
                <span className="muted">Moving Duration</span>
                <strong>{formatDurationSeconds(activeUserCard.movingDurationSec)}</strong>
              </div>
              <div>
                <span className="muted">Idle / Paused Excluded</span>
                <strong>{formatDurationSeconds(activeUserCard.idleDurationSec)}</strong>
              </div>
              <div>
                <span className="muted">Recorded Data Points</span>
                <strong>{activeUserCard.sampleCount}</strong>
              </div>
              <div>
                <span className="muted">Latest Signal Source</span>
                <strong>{activeUserCard.latestSourceLabel ?? '—'}</strong>
              </div>
              {activeUserCard.latestLatitude !== undefined &&
                activeUserCard.latestLongitude !== undefined && (
                  <div>
                    <span className="muted">Latest Coordinates</span>
                    <strong>
                      {activeUserCard.latestLatitude.toFixed(5)},{' '}
                      {activeUserCard.latestLongitude.toFixed(5)}
                    </strong>
                  </div>
                )}
              {activeUserCard.latestRecordedAt && (
                <div>
                  <span className="muted">Last Update</span>
                  <strong>
                    {new Date(activeUserCard.latestRecordedAt).toLocaleTimeString()}
                  </strong>
                </div>
              )}
            </div>

            <div className="device-profile-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  handleLocateParticipant(activeUserCard.userId);
                  setUserCardParticipantId(null);
                }}
              >
                Locate Participant on Map
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
