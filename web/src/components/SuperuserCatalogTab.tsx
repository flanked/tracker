import { useCallback, useEffect, useState } from 'react';
import {
  ACTIVITY_TYPES,
  type ActivityType,
  type AdminDeviceProfile,
  type AdminUserSummary,
  type SessionStatus,
  type SessionVisibility,
  type TrackingSession,
  type UserGroupInfo,
  type UserProfile,
} from '@tracking/shared';
import { buildDeviceMqttTcpUrl, buildDeviceWsUrl, webApi } from '../api';
import { ShareLinkModal } from './ShareLinkModal';

interface SuperuserCatalogTabProps {
  token: string;
  currentUser: UserProfile;
  onOpenSessionOnMap: (session: TrackingSession) => void;
  onSessionMutated?: (session: TrackingSession) => void;
  onSessionDeleted?: (sessionId: string) => void;
}

function toDatetimeLocalInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalInput(val: string): string | undefined {
  if (!val.trim()) return undefined;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function SuperuserCatalogTab({
  token,
  currentUser,
  onOpenSessionOnMap,
  onSessionMutated,
  onSessionDeleted,
}: SuperuserCatalogTabProps) {
  const [subTab, setSubTab] = useState<'sessions' | 'users'>('sessions');

  // --- Session Catalog Search State ---
  const [searchName, setSearchName] = useState('');
  const [searchCreator, setSearchCreator] = useState('');
  const [searchStartFrom, setSearchStartFrom] = useState('');
  const [searchStartTo, setSearchStartTo] = useState('');
  const [searchStatus, setSearchStatus] = useState<SessionStatus | 'all'>('all');
  const [searchActivity, setSearchActivity] = useState<ActivityType | 'all'>('all');

  const [catalogSessions, setCatalogSessions] = useState<TrackingSession[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogLoading, setCatalogLoading] = useState(false);

  // --- Users, Groups, and Device Profiles State ---
  const [userQuery, setUserQuery] = useState('');
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [suGroup, setSuGroup] = useState<UserGroupInfo | null>(null);
  const [allDeviceProfiles, setAllDeviceProfiles] = useState<AdminDeviceProfile[]>([]);
  const [selectedUserForDevices, setSelectedUserForDevices] = useState<AdminUserSummary | null>(
    null,
  );
  const [grantEmailInput, setGrantEmailInput] = useState('');

  // --- Selected Session Card Editor State ---
  const [selectedSession, setSelectedSession] = useState<TrackingSession | null>(null);
  const [shareModalSession, setShareModalSession] = useState<TrackingSession | null>(null);
  const [editLocationName, setEditLocationName] = useState('');
  const [editActivityType, setEditActivityType] = useState<ActivityType>('running');
  const [editVisibility, setEditVisibility] = useState<SessionVisibility>('private');
  const [editInviteOnly, setEditInviteOnly] = useState(true);
  const [editStatus, setEditStatus] = useState<SessionStatus>('active');
  const [editSampleRateHz, setEditSampleRateHz] = useState('1');
  const [editScheduledStart, setEditScheduledStart] = useState('');
  const [editScheduledEnd, setEditScheduledEnd] = useState('');
  const [editStartedAt, setEditStartedAt] = useState('');
  const [editEndedAt, setEditEndedAt] = useState('');
  const [attachProfileId, setAttachProfileId] = useState('');

  // --- Delegated Device Creation & Token Reveal State ---
  const [delegateOwnerUserId, setDelegateOwnerUserId] = useState('');
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceDesc, setNewDeviceDesc] = useState('');
  const [attachNewToSession, setAttachNewToSession] = useState(true);
  const [revealedToken, setRevealedToken] = useState<{
    token: string;
    profileName: string;
    ownerUid: string;
    ownerLabel: string;
    trackingTopic?: string;
    configTopic?: string;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError(null);
    try {
      const res = await webApi.adminSearchSessions(token, {
        name: searchName,
        creator: searchCreator,
        startFrom: fromDatetimeLocalInput(searchStartFrom),
        startTo: fromDatetimeLocalInput(searchStartTo),
        status: searchStatus,
        activityType: searchActivity,
      });
      setCatalogSessions(res.sessions);
      setCatalogTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load session catalog');
    } finally {
      setCatalogLoading(false);
    }
  }, [
    token,
    searchName,
    searchCreator,
    searchStartFrom,
    searchStartTo,
    searchStatus,
    searchActivity,
  ]);

  const loadUsersAndDevices = useCallback(async () => {
    try {
      const [usersRes, profilesRes] = await Promise.all([
        webApi.adminListUsers(token, userQuery),
        webApi.adminListDeviceProfiles(token),
      ]);
      setUsers(usersRes.users);
      setSuGroup(usersRes.superuserGroup);
      setAllDeviceProfiles(profilesRes.profiles);
      setSelectedUserForDevices((prev) =>
        prev ? usersRes.users.find((u) => u.id === prev.id) ?? prev : null,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load users & devices');
    }
  }, [token, userQuery]);

  useEffect(() => {
    void loadCatalog();
    void loadUsersAndDevices();
  }, [loadCatalog, loadUsersAndDevices]);

  const selectSessionForCard = (sess: TrackingSession) => {
    setSelectedSession(sess);
    setEditLocationName(sess.locationName);
    setEditActivityType(sess.activityType);
    setEditVisibility(sess.visibility);
    setEditInviteOnly(sess.inviteOnly);
    setEditStatus(sess.status);
    setEditSampleRateHz(String(sess.sampleRateHz));
    setEditScheduledStart(toDatetimeLocalInput(sess.scheduledStartAt));
    setEditScheduledEnd(toDatetimeLocalInput(sess.scheduledEndAt));
    setEditStartedAt(toDatetimeLocalInput(sess.startedAt));
    setEditEndedAt(toDatetimeLocalInput(sess.endedAt));
    setDelegateOwnerUserId(sess.ownerUserId);
    setAttachProfileId('');
    setFeedback(null);
    setError(null);
  };

  const handleSaveSessionEdits = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await webApi.updateSession(token, selectedSession.id, {
        locationName: editLocationName.trim(),
        activityType: editActivityType,
        visibility: editVisibility,
        inviteOnly: editInviteOnly,
        status: editStatus,
        sampleRateHz: Number.parseFloat(editSampleRateHz) || selectedSession.sampleRateHz,
        scheduledStartAt: editScheduledStart
          ? fromDatetimeLocalInput(editScheduledStart) ?? null
          : null,
        scheduledEndAt: editScheduledEnd
          ? fromDatetimeLocalInput(editScheduledEnd) ?? null
          : null,
        startedAt: fromDatetimeLocalInput(editStartedAt),
        endedAt: editEndedAt ? fromDatetimeLocalInput(editEndedAt) ?? null : null,
      });
      setSelectedSession(res.session);
      setCatalogSessions((prev) =>
        prev.map((s) => (s.id === res.session.id ? res.session : s)),
      );
      onSessionMutated?.(res.session);
      setFeedback(`Saved changes to "${res.session.locationName}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update session');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelectedSession = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const deletedId = selectedSession.id;
      await webApi.deleteSession(token, deletedId);
      setCatalogSessions((prev) => prev.filter((s) => s.id !== deletedId));
      setCatalogTotal((t) => Math.max(0, t - 1));
      setSelectedSession(null);
      onSessionDeleted?.(deletedId);
      setFeedback('Session permanently deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete session');
    } finally {
      setBusy(false);
    }
  };

  const handleAttachExistingDevice = async () => {
    if (!selectedSession || !attachProfileId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await webApi.attachSessionDeviceProfile(
        token,
        selectedSession.id,
        attachProfileId,
      );
      setSelectedSession(res.session);
      setCatalogSessions((prev) =>
        prev.map((s) => (s.id === res.session.id ? res.session : s)),
      );
      onSessionMutated?.(res.session);
      setAttachProfileId('');
      setFeedback('Attached MQTT device profile to session.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to attach device profile');
    } finally {
      setBusy(false);
    }
  };

  const handleDetachDevice = async (profileId: string) => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await webApi.detachSessionDeviceProfile(
        token,
        selectedSession.id,
        profileId,
      );
      setSelectedSession(res.session);
      setCatalogSessions((prev) =>
        prev.map((s) => (s.id === res.session.id ? res.session : s)),
      );
      onSessionMutated?.(res.session);
      setFeedback('Detached MQTT device profile from session.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to detach device profile');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDeviceOnBehalf = async (
    targetUserId: string,
    attachSessionId?: string,
  ) => {
    if (!targetUserId || !newDeviceName.trim()) {
      setError('Select a user and enter a device name.');
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await webApi.adminCreateDeviceProfileForUser(token, targetUserId, {
        name: newDeviceName.trim(),
        description: newDeviceDesc.trim(),
        attachToSessionId: attachSessionId,
      });
      setRevealedToken({
        token: res.deviceAccessToken,
        profileName: res.profile.name,
        ownerUid: res.targetUser.id,
        ownerLabel: `${res.targetUser.displayName} (${res.targetUser.email})`,
        trackingTopic: res.profile.trackingTopic,
        configTopic: res.profile.configTopic,
      });
      setNewDeviceName('');
      setNewDeviceDesc('');
      if (res.session) {
        setSelectedSession(res.session);
        setCatalogSessions((prev) =>
          prev.map((s) => (s.id === res.session!.id ? res.session! : s)),
        );
        onSessionMutated?.(res.session);
      }
      await loadUsersAndDevices();
      setFeedback(
        `Created device "${res.profile.name}" & generated DAT for ${res.targetUser.displayName}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create device for user');
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateTokenForUser = async (
    prof: AdminDeviceProfile,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await webApi.adminRegenerateDeviceTokenForUser(
        token,
        prof.userId,
        prof.id,
      );
      setRevealedToken({
        token: res.deviceAccessToken,
        profileName: res.profile.name,
        ownerUid: prof.userId,
        ownerLabel: `${prof.ownerDisplayName ?? prof.userId} (${prof.ownerEmail ?? ''})`,
        trackingTopic: res.profile.trackingTopic,
        configTopic: res.profile.configTopic,
      });
      await loadUsersAndDevices();
      setFeedback(`Regenerated Device Access Token for "${res.profile.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to regenerate token');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeTokenForUser = async (prof: AdminDeviceProfile) => {
    setBusy(true);
    setError(null);
    try {
      await webApi.adminRevokeDeviceTokenForUser(token, prof.userId, prof.id);
      await loadUsersAndDevices();
      setFeedback(`Revoked Device Access Token for "${prof.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke token');
    } finally {
      setBusy(false);
    }
  };

  const handleGrantSuperuser = async (target: { userId?: string; email?: string }) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await webApi.adminGrantSuperuser(token, target);
      setSuGroup(res.group);
      setGrantEmailInput('');
      await loadUsersAndDevices();
      setFeedback(
        `Granted "${res.group.name}" group privilege to ${res.user.displayName} (${res.user.email}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to grant superuser privilege');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSuperuser = async (targetUser: AdminUserSummary) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await webApi.adminRevokeSuperuser(token, targetUser.id);
      setSuGroup(res.group);
      await loadUsersAndDevices();
      setFeedback(
        `Revoked "${res.group.name}" group privilege from ${res.user.displayName}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke superuser privilege');
    } finally {
      setBusy(false);
    }
  };

  const profileById = new Map(allDeviceProfiles.map((p) => [p.id, p]));

  return (
    <div className="superuser-shell">
      <div className="superuser-header">
        <div>
          <h2>★ Superuser Console</h2>
          <p className="muted">
            Group: <strong>{suGroup?.name ?? 'superuser'}</strong> (
            {suGroup?.memberUserIds.length ?? 1} member
            {(suGroup?.memberUserIds.length ?? 1) === 1 ? '' : 's'}) • Search all event
            sessions, inspect &amp; edit any session card, delegate devices/tokens, and
            manage superuser group membership.
          </p>
        </div>
        <div className="superuser-subtabs">
          <button
            type="button"
            className={subTab === 'sessions' ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setSubTab('sessions')}
          >
            Session Catalog ({catalogTotal})
          </button>
          <button
            type="button"
            className={subTab === 'users' ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setSubTab('users')}
          >
            Users, Groups &amp; Devices ({users.length})
          </button>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}
      {feedback && <div className="success-box">{feedback}</div>}

      {revealedToken && (
        <div className="dat-reveal-box">
          <div className="sidebar-header">
            <strong>
              Generated Device Access Token — {revealedToken.profileName} ({revealedToken.ownerLabel})
            </strong>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setRevealedToken(null)}
            >
              Dismiss
            </button>
          </div>
          <span className="muted">
            Save this token now — it is hashed in MongoDB and cannot be shown again.
            MQTT Endpoints: <code>{buildDeviceMqttTcpUrl()}</code> /{' '}
            <code>{buildDeviceWsUrl()}</code>
          </span>
          <div className="form-row-2">
            <label className="field-label">
              MQTT Username (Target User UID)
              <input type="text" readOnly value={revealedToken.ownerUid} />
            </label>
            <label className="field-label">
              MQTT Password (Device Access Token)
              <input type="text" readOnly value={revealedToken.token} />
            </label>
          </div>
          {revealedToken.trackingTopic && (
            <div className="muted">
              Publish Topic: <code>{revealedToken.trackingTopic}</code> • Config Topic:{' '}
              <code>{revealedToken.configTopic}</code>
            </div>
          )}
          <div className="device-profile-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                void navigator.clipboard.writeText(revealedToken.token);
                setFeedback('Copied Device Access Token to clipboard.');
              }}
            >
              Copy DAT
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                void navigator.clipboard.writeText(revealedToken.ownerUid);
                setFeedback('Copied Target User UID to clipboard.');
              }}
            >
              Copy User UID
            </button>
          </div>
        </div>
      )}

      {subTab === 'sessions' && (
        <div className="superuser-catalog-layout">
          <div className="superuser-catalog-main">
            <form
              className="superuser-filter-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void loadCatalog();
              }}
            >
              <label className="field-label">
                Session Name
                <input
                  type="text"
                  placeholder="Search by event name..."
                  value={searchName}
                  onChange={(e) => setSearchName(e.target.value)}
                />
              </label>
              <label className="field-label">
                Creator (Name or Email)
                <input
                  type="text"
                  placeholder="e.g. Test User or nate@..."
                  value={searchCreator}
                  onChange={(e) => setSearchCreator(e.target.value)}
                />
              </label>
              <label className="field-label">
                Start Time From
                <input
                  type="datetime-local"
                  value={searchStartFrom}
                  onChange={(e) => setSearchStartFrom(e.target.value)}
                />
              </label>
              <label className="field-label">
                Start Time To
                <input
                  type="datetime-local"
                  value={searchStartTo}
                  onChange={(e) => setSearchStartTo(e.target.value)}
                />
              </label>
              <label className="field-label">
                Status
                <select
                  value={searchStatus}
                  onChange={(e) => setSearchStatus(e.target.value as SessionStatus | 'all')}
                >
                  <option value="all">All Statuses</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="active">Active</option>
                  <option value="finished">Finished</option>
                  <option value="completed">Completed</option>
                </select>
              </label>
              <label className="field-label">
                Activity
                <select
                  value={searchActivity}
                  onChange={(e) => setSearchActivity(e.target.value as ActivityType | 'all')}
                >
                  <option value="all">All Activities</option>
                  {ACTIVITY_TYPES.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="superuser-filter-actions">
                <button type="submit" className="btn-primary" disabled={catalogLoading}>
                  {catalogLoading ? 'Searching...' : 'Search'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setSearchName('');
                    setSearchCreator('');
                    setSearchStartFrom('');
                    setSearchStartTo('');
                    setSearchStatus('all');
                    setSearchActivity('all');
                  }}
                >
                  Reset
                </button>
              </div>
            </form>

            <div className="superuser-cards-grid">
              {catalogSessions.length === 0 && !catalogLoading && (
                <div className="muted">No event sessions match the current search filters.</div>
              )}
              {catalogSessions.map((s) => {
                const isSelected = selectedSession?.id === s.id;
                const startLabel = new Date(
                  s.scheduledStartAt ?? s.startedAt,
                ).toLocaleString();
                return (
                  <div
                    key={s.id}
                    className={`superuser-session-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => selectSessionForCard(s)}
                  >
                    <div className="session-card-top">
                      <strong>{s.locationName}</strong>
                      <span className={`pill ${s.status}`}>{s.status}</span>
                    </div>
                    <div className="muted">
                      Creator: <strong>{s.ownerDisplayName}</strong> ({s.ownerEmail})
                    </div>
                    <div className="muted">
                      Activity: {s.activityType} •{' '}
                      {s.visibility === 'public_event' ? 'Public Event' : 'Private'} •{' '}
                      {s.sampleRateHz} Hz
                    </div>
                    <div className="muted">Start: {startLabel}</div>
                    <div className="muted">
                      Participants: {s.participantIds.length} • MQTT Devices:{' '}
                      {(s.deviceProfileIds ?? []).length}
                    </div>
                    <div
                      className="device-profile-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => selectSessionForCard(s)}
                      >
                        Inspect &amp; Edit Card
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => onOpenSessionOnMap(s)}
                      >
                        Open on Map
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {selectedSession && (
            <aside className="superuser-session-inspector">
              <div className="sidebar-header">
                <h3>Session Card Editor</h3>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShareModalSession(selectedSession)}
                  >
                    📺 Share Link
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setSelectedSession(null)}
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="muted">
                ID: <code>{selectedSession.id}</code>
                <br />
                Creator: <strong>{selectedSession.ownerDisplayName}</strong> (
                {selectedSession.ownerEmail})
              </div>

              <div className="event-form">
                <label className="field-label">
                  Event Name
                  <input
                    type="text"
                    value={editLocationName}
                    onChange={(e) => setEditLocationName(e.target.value)}
                  />
                </label>

                <div className="form-row-2">
                  <label className="field-label">
                    Activity Type
                    <select
                      value={editActivityType}
                      onChange={(e) => setEditActivityType(e.target.value as ActivityType)}
                    >
                      {ACTIVITY_TYPES.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field-label">
                    Status
                    <select
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value as SessionStatus)}
                    >
                      <option value="scheduled">scheduled</option>
                      <option value="active">active</option>
                      <option value="finished">finished</option>
                      <option value="completed">completed</option>
                    </select>
                  </label>
                </div>

                <div className="form-row-2">
                  <label className="field-label">
                    Visibility
                    <select
                      value={editVisibility}
                      onChange={(e) =>
                        setEditVisibility(e.target.value as SessionVisibility)
                      }
                    >
                      <option value="private">Private</option>
                      <option value="public_event">Public Event</option>
                    </select>
                  </label>
                  <label className="field-label">
                    Sample Rate (Hz)
                    <input
                      type="number"
                      min="0.1"
                      max="10"
                      step="0.5"
                      value={editSampleRateHz}
                      onChange={(e) => setEditSampleRateHz(e.target.value)}
                    />
                  </label>
                </div>

                <label className="field-label" style={{ flexDirection: 'row', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={editInviteOnly}
                    onChange={(e) => setEditInviteOnly(e.target.checked)}
                  />
                  Invite-only access
                </label>

                <div className="form-row-2">
                  <label className="field-label">
                    Scheduled Start
                    <input
                      type="datetime-local"
                      value={editScheduledStart}
                      onChange={(e) => setEditScheduledStart(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    Scheduled End
                    <input
                      type="datetime-local"
                      value={editScheduledEnd}
                      onChange={(e) => setEditScheduledEnd(e.target.value)}
                    />
                  </label>
                </div>

                <div className="form-row-2">
                  <label className="field-label">
                    Actual Start Time
                    <input
                      type="datetime-local"
                      value={editStartedAt}
                      onChange={(e) => setEditStartedAt(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    Actual End Time
                    <input
                      type="datetime-local"
                      value={editEndedAt}
                      onChange={(e) => setEditEndedAt(e.target.value)}
                    />
                  </label>
                </div>

                <div className="device-profile-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => void handleSaveSessionEdits()}
                  >
                    Save Session Details
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onOpenSessionOnMap(selectedSession)}
                  >
                    View on Map
                  </button>
                  <button
                    type="button"
                    className="btn-danger-outline"
                    disabled={busy}
                    onClick={() => void handleDeleteSelectedSession()}
                  >
                    Delete
                  </button>
                </div>
              </div>

              <hr className="superuser-divider" />

              <h4>Attached MQTT Devices ({(selectedSession.deviceProfileIds ?? []).length})</h4>
              <div className="social-list">
                {(selectedSession.deviceProfileIds ?? []).length === 0 ? (
                  <div className="muted">No MQTT device profiles attached yet.</div>
                ) : (
                  (selectedSession.deviceProfileIds ?? []).map((pid) => {
                    const prof = profileById.get(pid);
                    return (
                      <div key={pid} className="social-user-row">
                        <div className="social-user-info">
                          <strong>{prof?.name ?? pid}</strong>
                          <span className="muted">
                            Owner: {prof?.ownerDisplayName ?? prof?.userId ?? 'Unknown'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn-danger-outline"
                          disabled={busy}
                          onClick={() => void handleDetachDevice(pid)}
                        >
                          Detach
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="invite-friend-row" style={{ marginTop: 8 }}>
                <select
                  value={attachProfileId}
                  onChange={(e) => setAttachProfileId(e.target.value)}
                  style={{ flex: 1 }}
                >
                  <option value="">Attach any user&apos;s existing device...</option>
                  {allDeviceProfiles
                    .filter((p) => !(selectedSession.deviceProfileIds ?? []).includes(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {p.ownerDisplayName ?? p.ownerEmail ?? p.userId}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy || !attachProfileId}
                  onClick={() => void handleAttachExistingDevice()}
                >
                  Attach
                </button>
              </div>

              <hr className="superuser-divider" />

              <h4>Add Device &amp; Generate Token on Behalf of User</h4>
              <div className="event-form">
                <label className="field-label">
                  Target User
                  <select
                    value={delegateOwnerUserId}
                    onChange={(e) => setDelegateOwnerUserId(e.target.value)}
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.displayName} ({u.email})
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  type="text"
                  placeholder="New device name (e.g. Field Gateway #2)"
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Description (optional)"
                  value={newDeviceDesc}
                  onChange={(e) => setNewDeviceDesc(e.target.value)}
                />
                <label className="field-label" style={{ flexDirection: 'row', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={attachNewToSession}
                    onChange={(e) => setAttachNewToSession(e.target.checked)}
                  />
                  Attach newly created device to this session
                </label>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !newDeviceName.trim() || !delegateOwnerUserId}
                  onClick={() =>
                    void handleCreateDeviceOnBehalf(
                      delegateOwnerUserId,
                      attachNewToSession ? selectedSession.id : undefined,
                    )
                  }
                >
                  Add Device &amp; Generate DAT
                </button>
              </div>
            </aside>
          )}
        </div>
      )}

      {subTab === 'users' && (
        <div className="superuser-catalog-layout">
          <div className="superuser-catalog-main">
            <div className="invite-friend-box">
              <strong>Grant Superuser Group Privilege</strong>
              <span className="muted">
                Assign another user into the <code>superuser</code> group by email or using
                the buttons below.
              </span>
              <div className="invite-friend-row">
                <input
                  type="email"
                  placeholder="user@example.com"
                  value={grantEmailInput}
                  onChange={(e) => setGrantEmailInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !grantEmailInput.trim()}
                  onClick={() =>
                    void handleGrantSuperuser({ email: grantEmailInput.trim() })
                  }
                >
                  Grant Superuser
                </button>
              </div>
            </div>

            <div className="invite-friend-row" style={{ marginTop: 10 }}>
              <input
                type="text"
                placeholder="Search users by name or email..."
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void loadUsersAndDevices()}
              >
                Refresh
              </button>
            </div>

            <div className="social-list" style={{ marginTop: 10 }}>
              {users.map((u) => (
                <div key={u.id} className="social-user-row">
                  <div className="social-user-info">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong>{u.displayName}</strong>
                      {u.isSuperuser && (
                        <span className="superuser-pill">★ superuser</span>
                      )}
                      {u.id === currentUser.id && <span className="muted">(You)</span>}
                    </div>
                    <span className="muted">
                      {u.email} • UID: <code>{u.id}</code> • Devices: {u.deviceProfileCount}
                    </span>
                  </div>
                  <div className="device-profile-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setSelectedUserForDevices(u);
                        setNewDeviceName('');
                        setNewDeviceDesc('');
                      }}
                    >
                      Devices &amp; Tokens ({u.deviceProfileCount})
                    </button>
                    {u.isSuperuser ? (
                      <button
                        type="button"
                        className="btn-danger-outline"
                        disabled={busy || u.id === currentUser.id}
                        title={
                          u.id === currentUser.id
                            ? 'Cannot revoke your own superuser privilege'
                            : 'Remove user from superuser group'
                        }
                        onClick={() => void handleRevokeSuperuser(u)}
                      >
                        Revoke Superuser
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy}
                        onClick={() => void handleGrantSuperuser({ userId: u.id })}
                      >
                        + Grant Superuser
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {selectedUserForDevices && (
            <aside className="superuser-session-inspector">
              <div className="sidebar-header">
                <h3>Devices for {selectedUserForDevices.displayName}</h3>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setSelectedUserForDevices(null)}
                >
                  Close
                </button>
              </div>
              <div className="muted">
                {selectedUserForDevices.email} • UID:{' '}
                <code>{selectedUserForDevices.id}</code>
              </div>

              <div className="event-form">
                <input
                  type="text"
                  placeholder="Device name..."
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Description (optional)"
                  value={newDeviceDesc}
                  onChange={(e) => setNewDeviceDesc(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !newDeviceName.trim()}
                  onClick={() =>
                    void handleCreateDeviceOnBehalf(selectedUserForDevices.id)
                  }
                >
                  Add Device &amp; Generate DAT
                </button>
              </div>

              <hr className="superuser-divider" />

              <div className="social-list">
                {allDeviceProfiles
                  .filter((p) => p.userId === selectedUserForDevices.id)
                  .map((prof) => (
                    <div key={prof.id} className="device-profile-card">
                      <strong>{prof.name}</strong>
                      {prof.description && (
                        <span className="muted">{prof.description}</span>
                      )}
                      <span className="muted">
                        Token:{' '}
                        {prof.hasActiveToken
                          ? `Active (${prof.tokenPreview})`
                          : 'Revoked'}
                      </span>
                      <span className="muted">
                        Topic: <code>{prof.trackingTopic}</code>
                      </span>
                      <div className="device-profile-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={busy}
                          onClick={() => void handleRegenerateTokenForUser(prof)}
                        >
                          {prof.hasActiveToken ? 'Regenerate Token' : 'Generate Token'}
                        </button>
                        {prof.hasActiveToken && (
                          <button
                            type="button"
                            className="btn-danger-outline"
                            disabled={busy}
                            onClick={() => void handleRevokeTokenForUser(prof)}
                          >
                            Revoke Token
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                {allDeviceProfiles.filter((p) => p.userId === selectedUserForDevices.id)
                  .length === 0 && (
                  <div className="muted">This user has no device profiles yet.</div>
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {shareModalSession && (
        <ShareLinkModal
          token={token}
          session={shareModalSession}
          onClose={() => setShareModalSession(null)}
        />
      )}
    </div>
  );
}
