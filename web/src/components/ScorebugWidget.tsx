import {
  hasActiveScoreboard,
  type SessionScoreboard,
} from '@tracking/shared';

interface ScorebugWidgetProps {
  scoreboard?: SessionScoreboard | null;
  /** Map of userId -> display name (used for Racing top-3 order display) */
  participantNames?: Record<string, string>;
}

const PODIUM_ICONS = ['🥇', '🥈', '🥉'];

/**
 * Compact single-line broadcast scorebug meant to sit inline inside the session
 * header alongside the event title/details without adding an extra vertical row.
 */
export function ScorebugWidget({
  scoreboard,
  participantNames = {},
}: ScorebugWidgetProps) {
  if (!scoreboard || !hasActiveScoreboard(scoreboard)) {
    return null;
  }

  if (scoreboard.mode === 'racing') {
    const topRacers = scoreboard.raceOrder.slice(0, 3);
    if (topRacers.length === 0) return null;
    return (
      <div
        className="scorebug-pill scorebug-racing"
        title="Live race standings from collaborative scoreboard"
        aria-label="Live race standings"
      >
        <span className="scorebug-period">{scoreboard.period || 'RACE'}</span>
        <span className="scorebug-sep" />
        <div className="scorebug-racers">
          {topRacers.map((uid, idx) => {
            const fullName = participantNames[uid] ?? uid;
            const shortName = fullName.split(/\s+/)[0] || fullName;
            return (
              <span key={uid} className="scorebug-racer-chip">
                <span>{PODIUM_ICONS[idx] ?? `#${idx + 1}`}</span>
                <strong>{shortName}</strong>
              </span>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      className="scorebug-pill scorebug-team"
      title={`${scoreboard.homeTeamName} ${scoreboard.homeScore} – ${scoreboard.awayScore} ${scoreboard.awayTeamName} (${scoreboard.period})`}
      aria-label="Live match score"
    >
      <span className="scorebug-team-side">
        <span className="scorebug-team-name">{scoreboard.homeTeamName}</span>
        <strong className="scorebug-score">{scoreboard.homeScore}</strong>
      </span>
      <span className="scorebug-dash">–</span>
      <span className="scorebug-team-side">
        <strong className="scorebug-score">{scoreboard.awayScore}</strong>
        <span className="scorebug-team-name">{scoreboard.awayTeamName}</span>
      </span>
      {scoreboard.period && (
        <>
          <span className="scorebug-sep" />
          <span className="scorebug-period">{scoreboard.period}</span>
        </>
      )}
    </div>
  );
}
