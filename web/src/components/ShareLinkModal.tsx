import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SHARE_LINK_EXPIRY_MINUTES,
  type SessionShareLink,
  type ShareLinkAccessMode,
  type TrackingSession,
} from '@tracking/shared';
import {
  buildLocalKioskShareUrl,
  buildLocalScoreboardShareUrl,
  buildLocalShareUrl,
  webApi,
} from '../api';

interface ShareLinkModalProps {
  token: string;
  session: TrackingSession;
  onClose: () => void;
}

const EXPIRY_PRESETS: ReadonlyArray<{ label: string; minutes: number }> = [
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours (Default)', minutes: DEFAULT_SHARE_LINK_EXPIRY_MINUTES },
  { label: '4 hours', minutes: 240 },
  { label: '8 hours', minutes: 480 },
  { label: '24 hours', minutes: 1440 },
  { label: '7 days', minutes: 10080 },
];

export function ShareLinkModal({
  token,
  session,
  onClose,
}: ShareLinkModalProps) {
  const [links, setLinks] = useState<SessionShareLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [expiryPreset, setExpiryPreset] = useState<string>(
    String(DEFAULT_SHARE_LINK_EXPIRY_MINUTES),
  );
  const [accessMode, setAccessMode] = useState<ShareLinkAccessMode>('spectator');
  const [customMinutes, setCustomMinutes] = useState<string>('120');
  const [latestLink, setLatestLink] = useState<SessionShareLink | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await webApi.listSessionShareLinks(token, session.id);
      setLinks(res.shareLinks);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load share links',
      );
    } finally {
      setLoading(false);
    }
  }, [token, session.id]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  const resolvedMinutes =
    expiryPreset === 'custom'
      ? Number.parseInt(customMinutes, 10)
      : Number.parseInt(expiryPreset, 10);

  const handleGenerate = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const mins = Number.isFinite(resolvedMinutes)
        ? resolvedMinutes
        : DEFAULT_SHARE_LINK_EXPIRY_MINUTES;
      const res = await webApi.createSessionShareLink(
        token,
        session.id,
        mins,
        accessMode,
      );
      setLatestLink(res.shareLink);
      setLinks((prev) => [res.shareLink, ...prev]);
      const url =
        res.shareLink.accessMode === 'scoreboard'
          ? buildLocalScoreboardShareUrl(res.shareLink.token)
          : buildLocalShareUrl(res.shareLink.token);
      setFeedback(
        res.shareLink.accessMode === 'scoreboard'
          ? `Generated private Collaborative Scoreboard link (${mins} min expiry).`
          : `Generated public & Kiosk share links (${mins} min expiry).`,
      );
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        // clipboard may be blocked in non-secure context
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to generate share link',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (linkId: string) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await webApi.revokeSessionShareLink(token, session.id, linkId);
      setLinks((prev) =>
        prev.map((l) => (l.id === linkId ? res.shareLink : l)),
      );
      if (latestLink?.id === linkId) {
        setLatestLink(res.shareLink);
      }
      setFeedback('Share link revoked.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke share link',
      );
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = (url: string, label: string) => {
    void navigator.clipboard.writeText(url).then(
      () => setFeedback(`Copied ${label}: ${url}`),
      () => setFeedback(`${label} ready: ${url}`),
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-scrollable"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sidebar-header">
          <div>
            <h2>📺 Public Live &amp; Scoreboard Share Link</h2>
            <div className="muted">
              {session.locationName} • Accessible by anyone with the link (no login
              required). Ideal for full-screen tablets, TVs, and projectors.
            </div>
          </div>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="modal-scroll-body">
          {error && <div className="error-box">{error}</div>}
          {feedback && <div className="success-box">{feedback}</div>}

          <div className="device-profile-card">
            <strong>Generate New Expiring Share Link</strong>
            <div className="share-mode-picker" role="radiogroup" aria-label="Share link type">
              <button
                type="button"
                className={`share-mode-btn ${accessMode === 'spectator' ? 'active' : ''}`}
                onClick={() => setAccessMode('spectator')}
              >
                <strong>📺 Public Fan &amp; Kiosk</strong>
                <small className="muted">Read-only map, roster &amp; top charts</small>
              </button>
              <button
                type="button"
                className={`share-mode-btn ${accessMode === 'scoreboard' ? 'active' : ''}`}
                onClick={() => setAccessMode('scoreboard')}
              >
                <strong>🏆 Private Scoreboard</strong>
                <small className="muted">No login • Collaborative score &amp; log editor</small>
              </button>
            </div>

            <div className="form-row-2" style={{ marginTop: 8 }}>
              <label className="field-label">
                Link Expiration
                <select
                  value={expiryPreset}
                  onChange={(e) => setExpiryPreset(e.target.value)}
                >
                  {EXPIRY_PRESETS.map((p) => (
                    <option key={p.minutes} value={String(p.minutes)}>
                      {p.label}
                    </option>
                  ))}
                  <option value="custom">Custom duration (minutes)</option>
                </select>
              </label>

              {expiryPreset === 'custom' ? (
                <label className="field-label">
                  Custom Minutes (5 – 10080)
                  <input
                    type="number"
                    min={5}
                    max={10080}
                    value={customMinutes}
                    onChange={(e) => setCustomMinutes(e.target.value)}
                  />
                </label>
              ) : (
                <div className="field-label" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => void handleGenerate()}
                  >
                    {busy
                      ? 'Generating...'
                      : accessMode === 'scoreboard'
                        ? '+ Generate Scoreboard Link'
                        : '+ Generate Public Share Link'}
                  </button>
                </div>
              )}
            </div>

            {expiryPreset === 'custom' && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void handleGenerate()}
                >
                  {busy
                    ? 'Generating...'
                    : accessMode === 'scoreboard'
                      ? '+ Generate Scoreboard Link'
                      : '+ Generate Public Share Link'}
                </button>
              </div>
            )}
          </div>

          {latestLink && latestLink.active && (() => {
            if (latestLink.accessMode === 'scoreboard') {
              const sbUrl = buildLocalScoreboardShareUrl(latestLink.token);
              return (
                <div className="dat-reveal-box">
                  <strong>🏆 Private Collaborative Scoreboard Link Ready</strong>
                  <span className="muted">
                    Anyone with this private link can collaborate on maintaining the score
                    (no login required). Expires{' '}
                    {new Date(latestLink.expiresAt).toLocaleString()} (
                    {latestLink.expiresInMinutes} min).
                  </span>
                  <input
                    type="text"
                    readOnly
                    value={sbUrl}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <div className="device-profile-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => copyUrl(sbUrl, 'Private Scoreboard URL')}
                    >
                      Copy Scoreboard URL
                    </button>
                    <a
                      href={sbUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary"
                      style={{
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      Open Scoreboard ↗
                    </a>
                  </div>
                </div>
              );
            }
            const fanUrl = buildLocalShareUrl(latestLink.token);
            const kioskUrl = buildLocalKioskShareUrl(latestLink.token);
            return (
              <div className="dat-reveal-box">
                <strong>Share Links Ready</strong>
                <span className="muted">
                  Expires {new Date(latestLink.expiresAt).toLocaleString()} (
                  {latestLink.expiresInMinutes} min)
                </span>

                <label className="field-label" style={{ marginTop: 4 }}>
                  Public Fan / Spectator URL (map &amp; players focus, scrollable charts below)
                  <input
                    type="text"
                    readOnly
                    value={fanUrl}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
                <div className="device-profile-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => copyUrl(fanUrl, 'Public Fan URL')}
                  >
                    Copy Fan URL
                  </button>
                  <a
                    href={fanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary"
                    style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
                  >
                    Open Fan View ↗
                  </a>
                </div>

                <label className="field-label" style={{ marginTop: 8 }}>
                  📺 Kiosk Display URL (no-scroll 3-column TV / projector layout)
                  <input
                    type="text"
                    readOnly
                    value={kioskUrl}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
                <div className="device-profile-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => copyUrl(kioskUrl, 'Kiosk URL')}
                  >
                    Copy Kiosk URL
                  </button>
                  <a
                    href={kioskUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary"
                    style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
                  >
                    Open Kiosk View ↗
                  </a>
                </div>
              </div>
            );
          })()}

          <div>
            <h4 style={{ margin: '8px 0 6px' }}>
              Existing Share Links ({links.length})
            </h4>
            {loading && <div className="muted">Loading share links...</div>}
            {!loading && links.length === 0 && (
              <div className="muted">
                No public share links generated yet for this event.
              </div>
            )}
            <div className="social-list">
              {links.map((link) => {
                const isScoreboard = link.accessMode === 'scoreboard';
                const fanUrl = buildLocalShareUrl(link.token);
                const kioskUrl = buildLocalKioskShareUrl(link.token);
                const sbUrl = buildLocalScoreboardShareUrl(link.token);
                const statusLabel = link.revokedAt
                  ? 'Revoked'
                  : link.active
                    ? 'Active'
                    : 'Expired';
                return (
                  <div key={link.id} className="device-profile-card">
                    <div className="session-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          className={`pill ${link.active ? 'active' : 'stopped'}`}
                        >
                          {statusLabel}
                        </span>
                        <span
                          className={`pill ${isScoreboard ? 'upcoming' : ''}`}
                        >
                          {isScoreboard
                            ? '🏆 Private Scoreboard'
                            : '📺 Fan & Kiosk'}
                        </span>
                      </div>
                      <span className="muted">
                        Expires {new Date(link.expiresAt).toLocaleString()}
                      </span>
                    </div>
                    {isScoreboard ? (
                      <>
                        <label className="field-label">
                          Private Scoreboard URL (Editable)
                          <input
                            type="text"
                            readOnly
                            value={sbUrl}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                        </label>
                        <div className="device-profile-actions" style={{ flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => copyUrl(sbUrl, 'Private Scoreboard URL')}
                          >
                            Copy Scoreboard URL
                          </button>
                          {link.active && (
                            <>
                              <a
                                href={sbUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-secondary"
                                style={{
                                  textDecoration: 'none',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                }}
                              >
                                Open Scoreboard ↗
                              </a>
                              <button
                                type="button"
                                className="btn-danger-outline"
                                disabled={busy}
                                onClick={() => void handleRevoke(link.id)}
                              >
                                Revoke
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <label className="field-label">
                          Fan URL
                          <input
                            type="text"
                            readOnly
                            value={fanUrl}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                        </label>
                        <label className="field-label">
                          Kiosk URL
                          <input
                            type="text"
                            readOnly
                            value={kioskUrl}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                        </label>
                        <div className="device-profile-actions" style={{ flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => copyUrl(fanUrl, 'Public Fan URL')}
                          >
                            Copy Fan URL
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => copyUrl(kioskUrl, 'Kiosk URL')}
                          >
                            Copy Kiosk URL
                          </button>
                          {link.active && (
                            <>
                              <a
                                href={fanUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-secondary"
                                style={{
                                  textDecoration: 'none',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                }}
                              >
                                Fan ↗
                              </a>
                              <a
                                href={kioskUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-secondary"
                                style={{
                                  textDecoration: 'none',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                }}
                              >
                                Kiosk ↗
                              </a>
                              <button
                                type="button"
                                className="btn-danger-outline"
                                disabled={busy}
                                onClick={() => void handleRevoke(link.id)}
                              >
                                Revoke
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
