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

function resolveLinkUrl(link: SessionShareLink): string {
  if (link.accessMode === 'scoreboard') {
    return buildLocalScoreboardShareUrl(link.token);
  }
  if (link.accessMode === 'kiosk') {
    return buildLocalKioskShareUrl(link.token);
  }
  return buildLocalShareUrl(link.token);
}

function getLinkModeMeta(mode: ShareLinkAccessMode): {
  badge: string;
  label: string;
  description: string;
  pillClass: string;
} {
  if (mode === 'kiosk') {
    return {
      badge: '📺 Kiosk Display',
      label: 'Kiosk Display URL',
      description: 'Reactive zero-scroll 3-column TV / tablet / projector display (read-only).',
      pillClass: 'active',
    };
  }
  if (mode === 'scoreboard') {
    return {
      badge: '🏆 Private Scoreboard',
      label: 'Private Scoreboard URL',
      description: 'No login required • Collaborative sport scoreboard & log editor.',
      pillClass: 'upcoming',
    };
  }
  return {
    badge: '👥 Fan View',
    label: 'Public Fan URL',
    description: 'Scrollable map & participants view with top charts below (read-only).',
    pillClass: '',
  };
}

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
  const [accessMode, setAccessMode] = useState<'fan' | 'kiosk' | 'scoreboard'>('fan');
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
      const url = resolveLinkUrl(res.shareLink);
      const meta = getLinkModeMeta(res.shareLink.accessMode);
      setFeedback(`Generated ${meta.badge} link (${mins} min expiry).`);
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

  const handleDelete = async (linkId: string) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await webApi.deleteSessionShareLink(token, session.id, linkId);
      setLinks((prev) => prev.filter((l) => l.id !== linkId));
      if (latestLink?.id === linkId) {
        setLatestLink(null);
      }
      setFeedback('Expired/revoked share link deleted.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to delete share link',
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

  const generateButtonLabel =
    accessMode === 'kiosk'
      ? '+ Generate Kiosk Link'
      : accessMode === 'scoreboard'
        ? '+ Generate Scoreboard Link'
        : '+ Generate Fan Link';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-scrollable"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sidebar-header">
          <div>
            <h2>📺 Share Links</h2>
            <div className="muted">
              {session.locationName} • Generate separate expiring links for Fan
              spectators, zero-scroll Kiosk displays, or private Scoreboard
              collaborators.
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
            <div
              className="share-mode-picker share-mode-picker-3"
              role="radiogroup"
              aria-label="Share link type"
            >
              <button
                type="button"
                className={`share-mode-btn ${accessMode === 'fan' ? 'active' : ''}`}
                onClick={() => setAccessMode('fan')}
              >
                <strong>👥 Fan View</strong>
                <small className="muted">Map &amp; roster focus, charts below</small>
              </button>
              <button
                type="button"
                className={`share-mode-btn ${accessMode === 'kiosk' ? 'active' : ''}`}
                onClick={() => setAccessMode('kiosk')}
              >
                <strong>📺 Kiosk Display</strong>
                <small className="muted">No-scroll 3-col TV / projector</small>
              </button>
              <button
                type="button"
                className={`share-mode-btn ${accessMode === 'scoreboard' ? 'active' : ''}`}
                onClick={() => setAccessMode('scoreboard')}
              >
                <strong>🏆 Scoreboard</strong>
                <small className="muted">Private collaborative editor</small>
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
                    {busy ? 'Generating...' : generateButtonLabel}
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
                  {busy ? 'Generating...' : generateButtonLabel}
                </button>
              </div>
            )}
          </div>

          {latestLink && latestLink.active && (() => {
            const url = resolveLinkUrl(latestLink);
            const meta = getLinkModeMeta(latestLink.accessMode);
            return (
              <div className="dat-reveal-box">
                <strong>{meta.badge} Link Ready</strong>
                <span className="muted">
                  {meta.description} Expires{' '}
                  {new Date(latestLink.expiresAt).toLocaleString()} (
                  {latestLink.expiresInMinutes} min).
                </span>
                <input
                  type="text"
                  readOnly
                  value={url}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <div className="device-profile-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => copyUrl(url, meta.label)}
                  >
                    Copy URL
                  </button>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary"
                    style={{
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    Open ↗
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
                No share links generated yet for this event.
              </div>
            )}
            <div className="social-list">
              {links.map((link) => {
                const url = resolveLinkUrl(link);
                const meta = getLinkModeMeta(link.accessMode);
                const statusLabel = link.revokedAt
                  ? 'Revoked'
                  : link.active
                    ? 'Active'
                    : 'Expired';
                return (
                  <div key={link.id} className="device-profile-card">
                    <div className="session-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`pill ${link.active ? 'active' : 'stopped'}`}
                        >
                          {statusLabel}
                        </span>
                        <span className={`pill ${meta.pillClass}`}>
                          {meta.badge}
                        </span>
                      </div>
                      <span className="muted">
                        Expires {new Date(link.expiresAt).toLocaleString()}
                      </span>
                    </div>

                    <label className="field-label">
                      {meta.label}
                      <input
                        type="text"
                        readOnly
                        value={url}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    </label>

                    <div
                      className="device-profile-actions"
                      style={{ flexWrap: 'wrap' }}
                    >
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => copyUrl(url, meta.label)}
                      >
                        Copy URL
                      </button>
                      {link.active ? (
                        <>
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-secondary"
                            style={{
                              textDecoration: 'none',
                              display: 'inline-flex',
                              alignItems: 'center',
                            }}
                          >
                            Open ↗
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
                      ) : (
                        <button
                          type="button"
                          className="btn-danger-outline"
                          disabled={busy}
                          title="Permanently delete this expired or revoked link"
                          onClick={() => void handleDelete(link.id)}
                        >
                          🗑 Delete
                        </button>
                      )}
                    </div>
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
