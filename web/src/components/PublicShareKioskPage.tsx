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
} from '@tracking/shared';
import { connectPublicShareSocket, webApi } from '../api';
import { SessionMap } from './SessionMap';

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
                Awaiting participant telemetry...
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
                    <span>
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
  const [kioskMode, setKioskMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(
    null,
  );
  const [hoveredParticipantId, setHoveredParticipantId] = useState<string | null>(
    null,
  );
  const [userCardParticipantId, setUserCardParticipantId] = useState<string | null>(
    null,
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const socketRef = useRef<{ disconnect: () => void } | null>(null);

  const fetchSnapshot = useCallback(async (isInitial = false) => {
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
  }, [shareToken]);

  useEffect(() => {
    void fetchSnapshot(true);
  }, [fetchSnapshot]);

  // Default layer mode: Live Positions for active events, Track replay for post-event scoreboards
  useEffect(() => {
    if (!data || layerInitialized) return;
    setLayerMode(data.session.status === 'active' ? 'positions' : 'track');
    setLayerInitialized(true);
  }, [data, layerInitialized]);

  // Tick 1s clock for countdown timer & automatic expiration enforcement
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

  // Enforce local expiration screen immediately when timer hits 0
  useEffect(() => {
    if (isLocallyExpired && data && !errorState) {
      socketRef.current?.disconnect();
      setErrorState({
        message: 'This share link has expired.',
        reason: 'expired',
        expiresAt: data.shareLink.expiresAt,
      });
    }
  }, [isLocallyExpired, data, errorState]);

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
                  updatedAt: updatedSession.updatedAt,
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

  // Periodic background sync (8s when active, 30s when ended) so MQTT-router points written directly to MongoDB always appear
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

  const isActive = data.session.status === 'active';
  const isEnded = isSessionEnded(data.session.status);
  const msRemaining =
    expiresAtMs !== null ? Math.max(0, expiresAtMs - nowMs) : 0;

  return (
    <div className={`kiosk-shell ${kioskMode ? 'kiosk-mode-on' : ''}`}>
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
            ⏱ Expires in {formatCountdown(msRemaining)}
          </span>
          <span className={wsConnected ? 'badge live' : 'badge'}>
            {wsConnected ? '● STREAM LIVE' : '↻ SYNCING'}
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
            className={kioskMode ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setKioskMode((v) => !v)}
            title="Optimize typography and spacing for TV / projector kiosk display"
          >
            {kioskMode ? 'Exit Kiosk' : '📺 Kiosk Layout'}
          </button>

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

      <div className="kiosk-main-grid">
        {/* Live Map Stage */}
        <section className="kiosk-map-card">
          <SessionMap
            sessionId={data.session.id}
            tracks={tracks}
            trackColorMap={trackColorMap}
            layerMode={layerMode}
            cursorTimestampMs={null}
            isLiveMode={isActive}
            followLive={followLive}
            isActiveSession={isActive}
            selectedParticipantId={selectedParticipantId}
            hoveredParticipantId={hoveredParticipantId}
            onSelectParticipant={(uid) => {
              setSelectedParticipantId(uid);
              setUserCardParticipantId(uid);
            }}
            onHoverParticipant={setHoveredParticipantId}
          />
        </section>

        {/* Right / Bottom Gamified Leaderboards + Participants */}
        <aside className="kiosk-dashboard-panel">
          <div className="kiosk-widgets-stack">
            <LeaderboardWidget
              title="⚡ Fastest Sprint (3s Interval)"
              subtitle="Top peak speed over a 3-second interval"
              accentClass="accent-sprint"
              metricHeader="Speed (m/s)"
              entries={leaderboard.fastestSprint3s}
              trackColorMap={trackColorMap}
              onSelectUserCard={(uid) => {
                setSelectedParticipantId(uid);
                setUserCardParticipantId(uid);
              }}
            />

            <LeaderboardWidget
              title="🏁 Longest Distance Travelled"
              subtitle="Cumulative tracked distance during event"
              accentClass="accent-distance"
              metricHeader={
                leaderboard.longestDistance[0]?.unit === 'km'
                  ? 'Distance (km)'
                  : 'Distance (m)'
              }
              entries={leaderboard.longestDistance}
              trackColorMap={trackColorMap}
              onSelectUserCard={(uid) => {
                setSelectedParticipantId(uid);
                setUserCardParticipantId(uid);
              }}
            />

            <LeaderboardWidget
              title="🔥 Fastest Pace (Moving)"
              subtitle="Average active speed (idle periods excluded)"
              accentClass="accent-pace"
              metricHeader="Pace (m/s)"
              entries={leaderboard.fastestMovingPace}
              trackColorMap={trackColorMap}
              onSelectUserCard={(uid) => {
                setSelectedParticipantId(uid);
                setUserCardParticipantId(uid);
              }}
            />
          </div>

          {/* Complete Participants Roster */}
          <section className="kiosk-participants-card">
            <header className="kiosk-widget-header">
              <div>
                <h3>👥 Participants ({orderedParticipants.length})</h3>
                <div className="muted">
                  Click any name for detailed user card &amp; map focus
                </div>
              </div>
            </header>

            <div className="kiosk-participants-list">
              {orderedParticipants.length === 0 ? (
                <div className="muted">No participants have joined yet.</div>
              ) : (
                orderedParticipants.map((p) => {
                  const color = trackColorMap[p.userId] ?? TRACK_COLORS[0];
                  const focused = selectedParticipantId === p.userId;
                  return (
                    <div
                      key={p.userId}
                      className={`kiosk-participant-row ${focused ? 'focused' : ''}`}
                      onMouseEnter={() => setHoveredParticipantId(p.userId)}
                      onMouseLeave={() => setHoveredParticipantId(null)}
                    >
                      <button
                        type="button"
                        className="kiosk-participant-identity"
                        onClick={() => {
                          setSelectedParticipantId(p.userId);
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
                                ? 'MQTT Tracker'
                                : 'Participant'}
                            {' • '}
                            {p.sampleCount} pts
                            {p.latestSourceLabel ? ` • ${p.latestSourceLabel}` : ''}
                          </small>
                        </span>
                      </button>

                      <div className="kiosk-participant-right">
                        <span className="kiosk-speed-chip">
                          {p.currentSpeedMps.toFixed(2)} m/s
                        </span>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          title="Highlight on map"
                          onClick={() => setSelectedParticipantId(p.userId)}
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
        </aside>
      </div>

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
                  setSelectedParticipantId(activeUserCard.userId);
                  setUserCardParticipantId(null);
                }}
              >
                Focus Participant on Map
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
