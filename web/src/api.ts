import type {
  ActivityType,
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
  EventPreview,
  FollowedUserEventsResponse,
  InviteFriendResponse,
  PositionHistorySample,
  PublicSessionShareResponse,
  PushDeviceConfigResponse,
  RegisterRequest,
  RevokeDeviceTokenResponse,
  SessionDetailResponse,
  SessionShareLink,
  SocialUserSummary,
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

  listSessions(token: string): Promise<{ sessions: TrackingSession[] }> {
    return requestJson<{ sessions: TrackingSession[] }>('/api/v1/sessions', {}, token);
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
  ): Promise<{ shareLink: SessionShareLink }> {
    return requestJson<{ shareLink: SessionShareLink }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/share-links`,
      {
        method: 'POST',
        body: JSON.stringify(
          expiresInMinutes !== undefined ? { expiresInMinutes } : {},
        ),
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
    onStatusChange: (connected: boolean) => void;
  },
): SessionSocketController {
  const ws = new WebSocket(buildWsUrl(token));
  let desiredLiveSessionId: string | null = handlers.initialSubscribeLive
    ? sessionId
    : null;

  const sendSafe = (payload: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  ws.onopen = () => {
    handlers.onStatusChange(true);
    if (desiredLiveSessionId) {
      sendSafe({
        type: 'session:live:subscribe',
        sessionId: desiredLiveSessionId,
      });
    }
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as WsServerMessage;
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
      }
    } catch {
      // Ignore malformed messages
    }
  };

  ws.onclose = () => {
    handlers.onStatusChange(false);
  };

  return {
    disconnect: () => {
      ws.close();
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
    onStatusChange: (connected: boolean) => void;
    onExpired?: () => void;
  },
): { disconnect: () => void } {
  const ws = new WebSocket(buildShareWsUrl(shareToken));
  ws.onopen = () => {
    handlers.onStatusChange(true);
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as WsServerMessage;
      if (msg.type === 'session:position' && msg.sessionId === sessionId) {
        handlers.onPosition(msg.data);
      } else if (msg.type === 'session:status' && msg.data.id === sessionId) {
        handlers.onSessionStatus(msg.data);
      }
    } catch {
      // Ignore malformed messages
    }
  };
  ws.onclose = (ev) => {
    handlers.onStatusChange(false);
    if (ev.code === 4010) {
      handlers.onExpired?.();
    }
  };
  return {
    disconnect: () => {
      ws.close();
    },
  };
}
