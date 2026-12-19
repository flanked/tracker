import {
  computeRetryBackoffMs,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  type ActivityType,
  AdminDeviceProfile,
  AdminSessionCatalogQuery,
  AdminSessionCatalogResponse,
  AdminUserSummary,
  AuthResponse,
  ClaimTrackerResponse,
  CreateDeviceProfileRequest,
  DeleteSessionResponse,
  DeviceProfile,
  DeviceProfileWithTokenResponse,
  EarlyNotificationMinutes,
  EventPreview,
  FollowedUserEventsResponse,
  InviteFriendResponse,
  PositionHistorySample,
  PublicSessionShareResponse,
  PushDeviceConfigResponse,
  RegisterRequest,
  RevokeDeviceTokenResponse,
  ScoreboardMutationRequest,
  SessionDetailResponse,
  SessionFeedQuery,
  SessionFeedResponse,
  SessionScoreboard,
  SessionShareLink,
  ShareLinkAccessMode,
  SocialUserSummary,
  ToggleSessionStarResponse,
  TrackingSession,
  UpdateDeviceProfileRequest,
  UpdateProfileRequest,
  UpdateSessionRequest,
  UserGroupInfo,
  UserProfile,
  WsServerMessage,
} from '@tracking/shared';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export function buildWsUrl(token: string): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured) {
    return `${configured}?token=${encodeURIComponent(token)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
}

export function buildShareWsUrl(shareToken: string): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured) {
    return `${configured}?shareToken=${encodeURIComponent(shareToken)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?shareToken=${encodeURIComponent(shareToken)}`;
}

export function buildLocalShareUrl(shareToken: string): string {
  return `${window.location.origin}/share/${encodeURIComponent(shareToken)}`;
}

export function buildLocalKioskShareUrl(shareToken: string): string {
  return `${window.location.origin}/share/${encodeURIComponent(shareToken)}/kiosk`;
}

export function buildLocalScoreboardShareUrl(shareToken: string): string {
  return `${window.location.origin}/share/${encodeURIComponent(shareToken)}/scoreboard`;
}

export function buildDeviceWsUrl(): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured) {
    const base = configured.replace(/\/ws\/?$/, '');
    return `${base}/mqtt`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/mqtt`;
}

export function buildDeviceMqttTcpUrl(): string {
  const hostname = window.location.hostname || 'localhost';
  return `mqtts://${hostname}:8883`;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? `Request failed (${res.status})`);
  }
  return body;
}

export const webApi = {
  register(input: RegisterRequest): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  login(email: string, password: string): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  me(token: string): Promise<{ user: UserProfile }> {
    return requestJson<{ user: UserProfile }>('/api/v1/auth/me', {}, token);
  },

  updateProfile(token: string, input: UpdateProfileRequest): Promise<AuthResponse> {
    return requestJson<AuthResponse>(
      '/api/v1/auth/profile',
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  listSessions(token: string): Promise<SessionFeedResponse> {
    return requestJson<SessionFeedResponse>('/api/v1/sessions', {}, token);
  },

  querySessions(
    token: string,
    query: SessionFeedQuery = {},
  ): Promise<SessionFeedResponse> {
    const params = new URLSearchParams();
    if (query.scope) params.set('scope', query.scope);
    if (query.search && query.search.trim()) params.set('search', query.search.trim());
    if (query.starredOnly) params.set('starredOnly', 'true');
    if (query.date) params.set('date', query.date);
    if (typeof query.tzOffsetMinutes === 'number') {
      params.set('tzOffsetMinutes', String(query.tzOffsetMinutes));
    }
    if (query.dateFrom) params.set('dateFrom', query.dateFrom);
    if (query.dateTo) params.set('dateTo', query.dateTo);
    if (typeof query.limit === 'number') params.set('limit', String(query.limit));
    if (typeof query.offset === 'number') params.set('offset', String(query.offset));
    const qs = params.toString();
    return requestJson<SessionFeedResponse>(
      `/api/v1/sessions${qs ? `?${qs}` : ''}`,
      {},
      token,
    );
  },

  toggleSessionStar(
    token: string,
    sessionId: string,
    starred?: boolean,
  ): Promise<ToggleSessionStarResponse> {
    return requestJson<ToggleSessionStarResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/star`,
      {
        method: 'POST',
        body: JSON.stringify(starred === undefined ? {} : { starred }),
      },
      token,
    );
  },

  getSessionDetail(token: string, sessionId: string): Promise<SessionDetailResponse> {
    return requestJson<SessionDetailResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {},
      token,
    );
  },

  createPublicEvent(
    token: string,
    input: {
      locationName: string;
      activityType: ActivityType;
      sampleRateHz: number;
      invitedEmails: string[];
      scheduledStartAt?: string;
      scheduledEndAt?: string;
      earlyNotificationMinutes?: EarlyNotificationMinutes;
      includeCreatorAsParticipant?: boolean;
    },
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      '/api/v1/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          locationName: input.locationName,
          activityType: input.activityType,
          visibility: 'public_event',
          inviteOnly: true,
          sampleRateHz: input.sampleRateHz,
          invitedEmails: input.invitedEmails,
          scheduledStartAt: input.scheduledStartAt,
          scheduledEndAt: input.scheduledEndAt,
          earlyNotificationMinutes: input.earlyNotificationMinutes,
          includeCreatorAsParticipant: input.includeCreatorAsParticipant,
          status: input.scheduledStartAt ? 'scheduled' : 'active',
          deviceMetadata: {
            deviceId: 'web-event-host',
            deviceName: 'Web Event Console',
            sourceType: 'phone',
            protocol: 'direct_api',
            sampleRateHz: input.sampleRateHz,
          },
        }),
      },
      token,
    );
  },

  startSession(token: string, sessionId: string): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/start`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  stopSession(token: string, sessionId: string): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/stop`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  removeSessionParticipant(
    token: string,
    sessionId: string,
    participantUserId: string,
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantUserId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  joinSessionAsParticipant(
    token: string,
    sessionId: string,
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/participants/self`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  updateSession(
    token: string,
    sessionId: string,
    input: UpdateSessionRequest,
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  deleteSession(
    token: string,
    sessionId: string,
  ): Promise<DeleteSessionResponse> {
    return requestJson<DeleteSessionResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  inviteEmails(
    token: string,
    sessionId: string,
    emails: string[],
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/invite`,
      {
        method: 'POST',
        body: JSON.stringify({ emails }),
      },
      token,
    );
  },

  previewEvent(inviteToken: string): Promise<{ event: EventPreview }> {
    return requestJson<{ event: EventPreview }>(
      `/api/v1/events/preview/${encodeURIComponent(inviteToken)}`,
    );
  },

  joinEvent(
    token: string,
    input: { sessionId?: string; inviteToken?: string },
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      '/api/v1/events/join',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  listFollowing(token: string): Promise<{ following: SocialUserSummary[] }> {
    return requestJson<{ following: SocialUserSummary[] }>(
      '/api/v1/social/following',
      {},
      token,
    );
  },

  listFollowers(token: string): Promise<{ followers: SocialUserSummary[] }> {
    return requestJson<{ followers: SocialUserSummary[] }>(
      '/api/v1/social/followers',
      {},
      token,
    );
  },

  followUser(
    token: string,
    targetUserId: string,
  ): Promise<{ followedUser: SocialUserSummary; alreadyFollowing: boolean }> {
    return requestJson<{
      followedUser: SocialUserSummary;
      alreadyFollowing: boolean;
    }>(
      '/api/v1/social/follow',
      {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      },
      token,
    );
  },

  unfollowUser(
    token: string,
    targetUserId: string,
  ): Promise<{ unfollowed: boolean; targetUserId: string }> {
    return requestJson<{ unfollowed: boolean; targetUserId: string }>(
      `/api/v1/social/following/${encodeURIComponent(targetUserId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  removeFollower(
    token: string,
    followerUserId: string,
  ): Promise<{ removed: boolean; followerUserId: string }> {
    return requestJson<{ removed: boolean; followerUserId: string }>(
      `/api/v1/social/followers/${encodeURIComponent(followerUserId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  inviteFriend(token: string, email: string): Promise<InviteFriendResponse> {
    return requestJson<InviteFriendResponse>(
      '/api/v1/social/invite-friend',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      },
      token,
    );
  },

  getFollowedUserEvents(
    token: string,
    targetUserId: string,
  ): Promise<FollowedUserEventsResponse> {
    return requestJson<FollowedUserEventsResponse>(
      `/api/v1/social/users/${encodeURIComponent(targetUserId)}/sessions`,
      {},
      token,
    );
  },

  listDeviceProfiles(
    token: string,
  ): Promise<{ profiles: DeviceProfile[]; wsPath: string }> {
    return requestJson<{ profiles: DeviceProfile[]; wsPath: string }>(
      '/api/v1/device-profiles',
      {},
      token,
    );
  },

  createDeviceProfile(
    token: string,
    input: CreateDeviceProfileRequest,
  ): Promise<DeviceProfileWithTokenResponse> {
    return requestJson<DeviceProfileWithTokenResponse>(
      '/api/v1/device-profiles',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  updateDeviceProfile(
    token: string,
    profileId: string,
    input: UpdateDeviceProfileRequest,
  ): Promise<{ profile: DeviceProfile }> {
    return requestJson<{ profile: DeviceProfile }>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  regenerateDeviceProfileToken(
    token: string,
    profileId: string,
  ): Promise<DeviceProfileWithTokenResponse> {
    return requestJson<DeviceProfileWithTokenResponse>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}/regenerate-token`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  revokeDeviceProfileToken(
    token: string,
    profileId: string,
  ): Promise<RevokeDeviceTokenResponse> {
    return requestJson<RevokeDeviceTokenResponse>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}/revoke-token`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  pushDeviceProfileConfig(
    token: string,
    profileId: string,
    config: Record<string, unknown>,
    retain = true,
  ): Promise<PushDeviceConfigResponse> {
    return requestJson<PushDeviceConfigResponse>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}/config`,
      {
        method: 'POST',
        body: JSON.stringify({ config, retain }),
      },
      token,
    );
  },

  attachSessionDeviceProfile(
    token: string,
    sessionId: string,
    deviceProfileId: string,
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/device-profiles`,
      {
        method: 'POST',
        body: JSON.stringify({ deviceProfileId }),
      },
      token,
    );
  },

  detachSessionDeviceProfile(
    token: string,
    sessionId: string,
    profileId: string,
  ): Promise<{ session: TrackingSession }> {
    return requestJson<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/device-profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  deleteDeviceProfile(
    token: string,
    profileId: string,
  ): Promise<{ deleted: boolean; profileId: string }> {
    return requestJson<{ deleted: boolean; profileId: string }>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  claimSessionTracker(
    token: string,
    sessionId: string,
    trackerId: string,
  ): Promise<ClaimTrackerResponse> {
    return requestJson<ClaimTrackerResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/trackers/${encodeURIComponent(trackerId)}/claim`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  // --- Superuser Group & Global Catalog Admin APIs ---

  adminSearchSessions(
    token: string,
    query: AdminSessionCatalogQuery = {},
  ): Promise<AdminSessionCatalogResponse> {
    const params = new URLSearchParams();
    if (query.name?.trim()) params.set('name', query.name.trim());
    if (query.creator?.trim()) params.set('creator', query.creator.trim());
    if (query.startFrom?.trim()) params.set('startFrom', query.startFrom.trim());
    if (query.startTo?.trim()) params.set('startTo', query.startTo.trim());
    if (query.status && query.status !== 'all') params.set('status', query.status);
    if (query.activityType && query.activityType !== 'all') {
      params.set('activityType', query.activityType);
    }
    const qs = params.toString();
    return requestJson<AdminSessionCatalogResponse>(
      qs ? `/api/v1/admin/sessions?${qs}` : '/api/v1/admin/sessions',
      {},
      token,
    );
  },

  adminListUsers(
    token: string,
    q?: string,
  ): Promise<{ users: AdminUserSummary[]; superuserGroup: UserGroupInfo }> {
    const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return requestJson<{ users: AdminUserSummary[]; superuserGroup: UserGroupInfo }>(
      `/api/v1/admin/users${qs}`,
      {},
      token,
    );
  },

  adminGrantSuperuser(
    token: string,
    target: { userId?: string; email?: string },
  ): Promise<{ user: UserProfile; group: UserGroupInfo }> {
    return requestJson<{ user: UserProfile; group: UserGroupInfo }>(
      '/api/v1/admin/groups/superuser/members',
      {
        method: 'POST',
        body: JSON.stringify(target),
      },
      token,
    );
  },

  adminRevokeSuperuser(
    token: string,
    userId: string,
  ): Promise<{ user: UserProfile; group: UserGroupInfo }> {
    return requestJson<{ user: UserProfile; group: UserGroupInfo }>(
      `/api/v1/admin/groups/superuser/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  adminListDeviceProfiles(
    token: string,
    userId?: string,
  ): Promise<{ profiles: AdminDeviceProfile[]; wsPath: string }> {
    const qs = userId?.trim() ? `?userId=${encodeURIComponent(userId.trim())}` : '';
    return requestJson<{ profiles: AdminDeviceProfile[]; wsPath: string }>(
      `/api/v1/admin/device-profiles${qs}`,
      {},
      token,
    );
  },

  adminCreateDeviceProfileForUser(
    token: string,
    userId: string,
    input: { name: string; description?: string; attachToSessionId?: string },
  ): Promise<
    DeviceProfileWithTokenResponse & {
      targetUser: { id: string; email: string; displayName: string };
      session?: TrackingSession;
    }
  > {
    return requestJson(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/device-profiles`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      token,
    );
  },

  adminRegenerateDeviceTokenForUser(
    token: string,
    userId: string,
    profileId: string,
  ): Promise<DeviceProfileWithTokenResponse> {
    return requestJson<DeviceProfileWithTokenResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/device-profiles/${encodeURIComponent(profileId)}/regenerate-token`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  adminRevokeDeviceTokenForUser(
    token: string,
    userId: string,
    profileId: string,
  ): Promise<RevokeDeviceTokenResponse> {
    return requestJson<RevokeDeviceTokenResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/device-profiles/${encodeURIComponent(profileId)}/revoke-token`,
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
  },

  createSessionShareLink(
    token: string,
    sessionId: string,
    expiresInMinutes?: number,
    accessMode: ShareLinkAccessMode = 'fan',
  ): Promise<{ shareLink: SessionShareLink }> {
    return requestJson<{ shareLink: SessionShareLink }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/share-links`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(expiresInMinutes !== undefined ? { expiresInMinutes } : {}),
          accessMode,
        }),
      },
      token,
    );
  },

  listSessionShareLinks(
    token: string,
    sessionId: string,
  ): Promise<{ shareLinks: SessionShareLink[] }> {
    return requestJson<{ shareLinks: SessionShareLink[] }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/share-links`,
      {},
      token,
    );
  },

  revokeSessionShareLink(
    token: string,
    sessionId: string,
    linkId: string,
  ): Promise<{ shareLink: SessionShareLink }> {
    return requestJson<{ shareLink: SessionShareLink }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/share-links/${encodeURIComponent(linkId)}`,
      { method: 'DELETE' },
      token,
    );
  },

  deleteSessionShareLink(
    token: string,
    sessionId: string,
    linkId: string,
  ): Promise<{ deleted: boolean; linkId: string }> {
    return requestJson<{ deleted: boolean; linkId: string }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/share-links/${encodeURIComponent(linkId)}?permanent=true`,
      { method: 'DELETE' },
      token,
    );
  },

  async getPublicSharedSession(shareToken: string): Promise<
    | { ok: true; data: PublicSessionShareResponse }
    | {
        ok: false;
        status: number;
        error: string;
        reason?: 'not_found' | 'expired' | 'revoked';
        expiresAt?: string;
        revokedAt?: string;
      }
  > {
    const res = await fetch(
      `${API_BASE}/api/v1/public/share/${encodeURIComponent(shareToken)}`,
    );
    const body = (await res.json().catch(() => ({}))) as Partial<
      PublicSessionShareResponse
    > & {
      error?: string;
      reason?: 'not_found' | 'expired' | 'revoked';
      expiresAt?: string;
      revokedAt?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: body.error ?? `Unable to open share link (${res.status})`,
        reason: body.reason,
        expiresAt: body.expiresAt,
        revokedAt: body.revokedAt,
      };
    }
    return { ok: true, data: body as PublicSessionShareResponse };
  },

  mutateSharedScoreboard(
    shareToken: string,
    mutation: ScoreboardMutationRequest,
  ): Promise<{ scoreboard: SessionScoreboard }> {
    return requestJson<{ scoreboard: SessionScoreboard }>(
      `/api/v1/public/share/${encodeURIComponent(shareToken)}/scoreboard`,
      {
        method: 'POST',
        body: JSON.stringify(mutation),
      },
    );
  },
};

export interface SessionSocketController {
  disconnect: () => void;
  subscribeLive: (sessionId: string) => void;
  unsubscribeLive: (sessionId?: string) => void;
}

export function connectSessionSocket(
  token: string,
  sessionId: string,
  handlers: {
    initialSubscribeLive?: boolean;
    onPosition: (sample: PositionHistorySample) => void;
    onLiveSnapshot?: (payload: {
      sessionId: string;
      positions: PositionHistorySample[];
      orderedUserIds: string[];
    }) => void;
    onSessionStatus: (session: TrackingSession) => void;
    onSessionStarted?: (payload: {
      session: TrackingSession;
      triggeredByName: string;
    }) => void;
    onSessionStopped?: (payload: {
      session: TrackingSession;
      reason: 'manual' | 'scheduled_end';
    }) => void;
    onSessionDeleted?: (sessionId: string) => void;
    onScoreboard?: (scoreboard: SessionScoreboard) => void;
    onStatusChange: (connected: boolean) => void;
  },
): SessionSocketController {
  let ws: WebSocket | null = null;
  let stopped = false;
  let connecting = false;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let awaitingPong = false;
  let desiredLiveSessionId: string | null = handlers.initialSubscribeLive
    ? sessionId
    : null;

  const sendSafe = (payload: Record<string, unknown>) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const clearTimers = () => {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer !== null) return;
    reconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      reconnectAttempt,
      MQTT_RETRY_INITIAL_MS,
      MQTT_RETRY_MAX_MS,
    );
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delayMs);
  };

  const openSocket = () => {
    if (stopped || connecting) return;
    if (ws && ws.readyState === WebSocket.OPEN) return;
    connecting = true;
    let sock: WebSocket;
    try {
      sock = new WebSocket(buildWsUrl(token));
    } catch {
      connecting = false;
      handlers.onStatusChange(false);
      scheduleReconnect();
      return;
    }
    ws = sock;

    sock.onopen = () => {
      if (ws !== sock) return;
      connecting = false;
      reconnectAttempt = 0;
      awaitingPong = false;
      handlers.onStatusChange(true);
      if (desiredLiveSessionId) {
        sendSafe({
          type: 'session:live:subscribe',
          sessionId: desiredLiveSessionId,
        });
      }
      if (pingTimer !== null) window.clearInterval(pingTimer);
      pingTimer = window.setInterval(() => {
        if (ws !== sock || sock.readyState !== WebSocket.OPEN) return;
        if (awaitingPong) {
          try {
            sock.close();
          } catch {
            // ignore
          }
          return;
        }
        awaitingPong = true;
        sendSafe({ type: 'ping' });
      }, 25_000);
    };

    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === 'pong' || msg.type === 'ready') {
          awaitingPong = false;
          return;
        }
        if (msg.type === 'session:position' && msg.sessionId === sessionId) {
          handlers.onPosition(msg.data);
        } else if (
          msg.type === 'session:live:snapshot' &&
          msg.sessionId === sessionId
        ) {
          handlers.onLiveSnapshot?.({
            sessionId: msg.sessionId,
            positions: msg.positions,
            orderedUserIds: msg.orderedUserIds,
          });
        } else if (msg.type === 'session:status') {
          handlers.onSessionStatus(msg.data);
        } else if (msg.type === 'session:started') {
          handlers.onSessionStarted?.({
            session: msg.session,
            triggeredByName: msg.triggeredByName,
          });
        } else if (msg.type === 'session:stopped') {
          handlers.onSessionStopped?.({
            session: msg.session,
            reason: msg.reason,
          });
        } else if (msg.type === 'session:deleted') {
          handlers.onSessionDeleted?.(msg.sessionId);
        } else if (
          msg.type === 'session:scoreboard' &&
          msg.sessionId === sessionId
        ) {
          handlers.onScoreboard?.(msg.scoreboard);
        }
      } catch {
        // Ignore malformed messages
      }
    };

    const handleDrop = () => {
      if (ws === sock) {
        ws = null;
      }
      connecting = false;
      awaitingPong = false;
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      handlers.onStatusChange(false);
      scheduleReconnect();
    };

    sock.onerror = handleDrop;
    sock.onclose = handleDrop;
  };

  const handleOnline = () => {
    if (stopped) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    openSocket();
  };
  window.addEventListener('online', handleOnline);
  openSocket();

  return {
    disconnect: () => {
      stopped = true;
      connecting = false;
      window.removeEventListener('online', handleOnline);
      clearTimers();
      if (ws) {
        const old = ws;
        ws = null;
        try {
          old.close();
        } catch {
          // ignore
        }
      }
    },
    subscribeLive: (targetSessionId: string) => {
      desiredLiveSessionId = targetSessionId;
      sendSafe({
        type: 'session:live:subscribe',
        sessionId: targetSessionId,
      });
    },
    unsubscribeLive: (targetSessionId?: string) => {
      desiredLiveSessionId = null;
      sendSafe({
        type: 'session:live:unsubscribe',
        sessionId: targetSessionId ?? sessionId,
      });
    },
  };
}

export function connectPublicShareSocket(
  shareToken: string,
  sessionId: string,
  handlers: {
    onPosition: (sample: PositionHistorySample) => void;
    onSessionStatus: (session: TrackingSession) => void;
    onScoreboard?: (scoreboard: SessionScoreboard) => void;
    onStatusChange: (connected: boolean) => void;
    onExpired?: () => void;
  },
): { disconnect: () => void } {
  let ws: WebSocket | null = null;
  let stopped = false;
  let connecting = false;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let awaitingPong = false;

  const clearTimers = () => {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer !== null) return;
    reconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      reconnectAttempt,
      MQTT_RETRY_INITIAL_MS,
      MQTT_RETRY_MAX_MS,
    );
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delayMs);
  };

  const openSocket = () => {
    if (stopped || connecting) return;
    if (ws && ws.readyState === WebSocket.OPEN) return;
    connecting = true;
    let sock: WebSocket;
    try {
      sock = new WebSocket(buildShareWsUrl(shareToken));
    } catch {
      connecting = false;
      handlers.onStatusChange(false);
      scheduleReconnect();
      return;
    }
    ws = sock;

    sock.onopen = () => {
      if (ws !== sock) return;
      connecting = false;
      reconnectAttempt = 0;
      awaitingPong = false;
      handlers.onStatusChange(true);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      pingTimer = window.setInterval(() => {
        if (ws !== sock || sock.readyState !== WebSocket.OPEN) return;
        if (awaitingPong) {
          try {
            sock.close();
          } catch {
            // ignore
          }
          return;
        }
        awaitingPong = true;
        try {
          sock.send(JSON.stringify({ type: 'ping' }));
        } catch {
          try {
            sock.close();
          } catch {
            // ignore
          }
        }
      }, 25_000);
    };

    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === 'pong' || msg.type === 'ready') {
          awaitingPong = false;
          return;
        }
        if (msg.type === 'session:position' && msg.sessionId === sessionId) {
          handlers.onPosition(msg.data);
        } else if (msg.type === 'session:status' && msg.data.id === sessionId) {
          handlers.onSessionStatus(msg.data);
        } else if (
          msg.type === 'session:scoreboard' &&
          msg.sessionId === sessionId
        ) {
          handlers.onScoreboard?.(msg.scoreboard);
        }
      } catch {
        // Ignore malformed messages
      }
    };

    sock.onerror = () => {
      // onclose handles cleanup and reconnect
    };

    sock.onclose = (ev) => {
      if (ws === sock) {
        ws = null;
      }
      connecting = false;
      awaitingPong = false;
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      handlers.onStatusChange(false);
      if (ev.code === 4010) {
        stopped = true;
        clearTimers();
        handlers.onExpired?.();
        return;
      }
      scheduleReconnect();
    };
  };

  const handleOnline = () => {
    if (stopped) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    openSocket();
  };
  window.addEventListener('online', handleOnline);
  openSocket();

  return {
    disconnect: () => {
      stopped = true;
      connecting = false;
      window.removeEventListener('online', handleOnline);
      clearTimers();
      if (ws) {
        const old = ws;
        ws = null;
        try {
          old.close();
        } catch {
          // ignore
        }
      }
    },
  };
}
