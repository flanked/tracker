import {
  computeSpeedWindow,
  formatPointSourceLabel,
  formatSourceLabel,
  getPointSourceBadgeKind,
  hasSampleLocalCoords,
  SPEED_WINDOW_OPTIONS,
  type SessionParticipantTrack,
} from '@tracking/shared';

interface SpeedTelemetryCardProps {
  track: SessionParticipantTrack;
  isHost: boolean;
  isCurrentUser?: boolean;
  isFollowing?: boolean;
  canClaimTracker?: boolean;
  claimDisabledReason?: string;
  claimBusy?: boolean;
  onClaimTracker?: () => void;
  onToggleFollow?: () => void;
  onClickFollowedUser?: () => void;
  cursorTimestampMs: number | null;
  windowSeconds: number;
  onChangeWindowSeconds: (seconds: number) => void;
  color: string;
  minimized?: boolean;
  onToggleMinimized?: () => void;
}

export function SpeedTelemetryCard({
  track,
  isHost,
  isCurrentUser = false,
  isFollowing = false,
  canClaimTracker = false,
  claimDisabledReason,
  claimBusy = false,
  onClaimTracker,
  onToggleFollow,
  onClickFollowedUser,
  cursorTimestampMs,
  windowSeconds,
  onChangeWindowSeconds,
  color,
  minimized = false,
  onToggleMinimized,
}: SpeedTelemetryCardProps) {
  const summary = computeSpeedWindow(
    track.samples,
    cursorTimestampMs,
    windowSeconds,
  );
  const maxForScale = Math.max(summary.maxSpeedMetersPerSec, 1);
  const displayRows = summary.rows.slice(-10); // show 10 latest telemetry metrics
  const activeSample = (() => {
    if (track.samples.length === 0) return null;
    if (cursorTimestampMs === null) return track.samples[track.samples.length - 1];
    let chosen = track.samples[0];
    for (const s of track.samples) {
      if (new Date(s.recordedAt).getTime() <= cursorTimestampMs) {
        chosen = s;
      } else {
        break;
      }
    }
    return chosen;
  })();

  return (
    <div className="stats-panel-card">
      <div className="trail-card-header">
        <div className="trail-card-identity">
          <span className="dot" style={{ backgroundColor: color }} />
          {!track.isAnonymousTracker &&
          isFollowing &&
          !isCurrentUser &&
          onClickFollowedUser ? (
            <button
              type="button"
              className="user-name-link-btn"
              title={`View ${track.displayName}'s upcoming and past events`}
              onClick={onClickFollowedUser}
            >
              {track.firstName} {track.lastName} ›
            </button>
          ) : (
            <strong>
              {track.isAnonymousTracker
                ? `Tracker ${track.trackerId ?? track.displayName}`
                : `${track.firstName} ${track.lastName}`}
              {isCurrentUser ? ' (You)' : ''}
            </strong>
          )}
        </div>
        <div className="trail-card-badges">
          {!track.isAnonymousTracker && !isCurrentUser && onToggleFollow && (
            <button
              type="button"
              className={`follow-user-btn ${isFollowing ? 'following' : ''}`}
              onClick={onToggleFollow}
            >
              {isFollowing ? 'Following' : '+ Follow'}
            </button>
          )}
          <span className={`pill ${track.isAnonymousTracker ? 'upcoming' : 'active'}`}>
            {track.isAnonymousTracker ? 'MQTT Tracker' : isHost ? 'Host' : 'Player'}
          </span>
          {onToggleMinimized && (
            <button
              type="button"
              className="widget-minimize-btn"
              title={
                minimized
                  ? 'Expand selected user details'
                  : 'Minimize selected user details'
              }
              onClick={onToggleMinimized}
            >
              {minimized ? 'Expand ▸' : 'Minimize ▾'}
            </button>
          )}
        </div>
      </div>

      {minimized ? (
        <button
          type="button"
          className="widget-minimized-summary"
          onClick={onToggleMinimized}
        >
          <strong>{summary.currentSpeedMetersPerSec.toFixed(2)} m/s</strong>
          <span className="muted">
            • {summary.currentCompassCardinal} • {track.samples.length} pts (click to
            expand)
          </span>
        </button>
      ) : (
        <>

      {track.isAnonymousTracker && (
        <div className="claim-tracker-banner">
          <div className="claim-tracker-copy">
            <strong>Unclaimed Tracker ({track.trackerId ?? track.displayName})</strong>
            <span className="muted">
              {canClaimTracker
                ? 'Attach your account to this tracker for this event and assume all of its datapoints as your own.'
                : claimDisabledReason ??
                  'You cannot claim this tracker for this event.'}
            </span>
          </div>
          {onClaimTracker && (
            <button
              type="button"
              className="btn-primary"
              disabled={!canClaimTracker || claimBusy}
              onClick={onClaimTracker}
            >
              {claimBusy ? 'Claiming...' : 'Claim Tracker'}
            </button>
          )}
        </div>
      )}

      <div className="muted">
        Device:{' '}
        {track.deviceName ??
          (track.sourceType
            ? formatSourceLabel(track.sourceType)
            : 'Joined — awaiting GPS')}{' '}
        • {track.samples.length} pts
        {activeSample
          ? ` • @ ${new Date(activeSample.recordedAt).toLocaleTimeString()}`
          : ''}
      </div>

      {activeSample && (() => {
        const hasLocal = hasSampleLocalCoords(activeSample);
        const pointSourceLabel = formatPointSourceLabel(
          activeSample.source,
          activeSample.sourceType,
          hasLocal,
        );
        const pointSourceBadge = getPointSourceBadgeKind(
          activeSample.source,
          activeSample.sourceType,
          hasLocal,
        );
        return (
          <div className="coord-readout">
            <div className="coord-meta-row">
              <span className={`point-source-badge source-${pointSourceBadge}`}>
                Source: {pointSourceLabel}
              </span>
              {typeof activeSample.accuracyMeters === 'number' && (
                <span className="muted">±{activeSample.accuracyMeters.toFixed(1)} m</span>
              )}
              {typeof activeSample.satellites === 'number' && activeSample.satellites > 0 && (
                <span className="muted">{activeSample.satellites} sats</span>
              )}
              {activeSample.receiverId && (
                <span className="muted">RX {activeSample.receiverId}</span>
              )}
            </div>
            {activeSample.location?.coordinates && (
              <div>
                Position: {activeSample.location.coordinates[1].toFixed(5)},{' '}
                {activeSample.location.coordinates[0].toFixed(5)}
                {typeof activeSample.altitudeMeters === 'number'
                  ? ` • Alt ${activeSample.altitudeMeters.toFixed(1)} m`
                  : ''}
              </div>
            )}
            {hasLocal && (
              <div>
                Local XYZ: X {activeSample.x!.toFixed(2)} m, Y {activeSample.y!.toFixed(2)} m, Z{' '}
                {activeSample.z!.toFixed(2)} m
              </div>
            )}
          </div>
        );
      })()}

      <div className="telemetry-hero">
        <div className="compass-widget" title="Movement compass direction">
          <svg viewBox="0 0 80 80" className="compass-svg">
            <circle cx="40" cy="40" r="35" className="compass-ring" />
            <text x="40" y="13" textAnchor="middle" className="compass-label">
              N
            </text>
            <text x="69" y="43" textAnchor="middle" className="compass-label">
              E
            </text>
            <text x="40" y="73" textAnchor="middle" className="compass-label">
              S
            </text>
            <text x="11" y="43" textAnchor="middle" className="compass-label">
              W
            </text>
            {summary.currentHeadingDegrees !== null ? (
              <g
                transform={`rotate(${summary.currentHeadingDegrees} 40 40)`}
              >
                <line
                  x1="40"
                  y1="56"
                  x2="40"
                  y2="20"
                  stroke={color}
                  strokeWidth="3.5"
                  strokeLinecap="round"
                />
                <polygon points="40,14 33,27 47,27" fill={color} />
              </g>
            ) : (
              <circle cx="40" cy="40" r="4" fill="#64748b" />
            )}
          </svg>
          <div className="compass-readout">
            <strong>{summary.currentCompassCardinal}</strong>
            <span className="muted">
              {summary.currentHeadingDegrees !== null
                ? `${summary.currentHeadingDegrees}°`
                : '--'}
            </span>
          </div>
        </div>

        <div className="speed-stats">
          <div className="speed-stat-main">
            <strong>{summary.currentSpeedMetersPerSec.toFixed(2)}</strong>
            <span className="muted">m/s</span>
          </div>
          <div className="muted">
            {(summary.currentSpeedMetersPerSec * 3.6).toFixed(1)} km/h
          </div>
          <div className="muted">
            Avg {summary.averageSpeedMetersPerSec.toFixed(1)} • Max{' '}
            {summary.maxSpeedMetersPerSec.toFixed(1)} m/s
          </div>
        </div>
      </div>

      <div className="window-selector">
        <span className="muted">Window:</span>
        {SPEED_WINDOW_OPTIONS.map((sec) => (
          <button
            key={sec}
            type="button"
            className={`window-pill ${windowSeconds === sec ? 'active' : ''}`}
            onClick={() => onChangeWindowSeconds(sec)}
          >
            {sec}s
          </button>
        ))}
        <input
          type="number"
          min={1}
          max={300}
          value={windowSeconds}
          aria-label="Custom speed window seconds"
          className="window-custom-input"
          onChange={(e) => {
            const val = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(val) && val >= 1 && val <= 300) {
              onChangeWindowSeconds(val);
            }
          }}
        />
      </div>

      {displayRows.length === 0 ? (
        <div className="muted">No GPS samples in the last {windowSeconds}s.</div>
      ) : (
        <div className="speed-table-wrap">
          <table className="speed-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Src</th>
                <th>Speed</th>
                <th>Graph ({windowSeconds}s)</th>
                <th>Dir</th>
              </tr>
            </thead>
            <tbody>
              {displayRows.map((row) => {
                const widthPct = Math.min(
                  100,
                  Math.max(4, Math.round((row.speedMetersPerSec / maxForScale) * 100)),
                );
                return (
                  <tr key={`${row.recordedAt}-${row.offsetSeconds}`}>
                    <td className="num">
                      {row.offsetSeconds === 0
                        ? '0.0s'
                        : `${row.offsetSeconds.toFixed(1)}s`}
                    </td>
                    <td>
                      <span
                        className={`point-source-badge compact source-${row.sourceBadge}`}
                        title={`Point source: ${row.sourceLabel}`}
                      >
                        {row.sourceShortTag}
                      </span>
                    </td>
                    <td className="num">{row.speedMetersPerSec.toFixed(1)}</td>
                    <td className="bar-cell">
                      <div className="speed-bar-bg">
                        <div
                          className="speed-bar-fill"
                          style={{ width: `${widthPct}%`, backgroundColor: color }}
                        />
                      </div>
                    </td>
                    <td className="dir-cell">
                      {row.headingDegrees !== null ? (
                        <span
                          className="mini-arrow"
                          style={{
                            transform: `rotate(${row.headingDegrees}deg)`,
                          }}
                          title={`${row.headingDegrees}° ${row.compassCardinal}`}
                        >
                          ↑
                        </span>
                      ) : (
                        '·'
                      )}{' '}
                      <span>{row.compassCardinal}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
        </>
      )}
    </div>
  );
}
