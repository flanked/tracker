import {
  computeRetryBackoffMs,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  type ActiveDeviceMetadata,
  ActivityType,
  AuthResponse,
  ClaimTrackerResponse,
  CreateDeviceProfileRequest,
  DeleteSessionResponse,
  DeviceProfile,
  DeviceProfileWithTokenResponse,
  EarlyNotificationMinutes,
  EventPreview,
  FollowedUserEventsResponse,
  GeofenceAlertEvent,
  GeofenceDefinition,
  InviteFriendResponse,
  NearbyDeviceResult,
  PositionHistorySample,
  RegisterRequest,
  RevokeDeviceTokenResponse,
  SessionDetailResponse,
  SessionFeedQuery,
  SessionFeedResponse,
  SessionStatus,
  SessionVisibility,
  SocialUserSummary,
  TelemetryIngestPayload,
  ToggleSessionStarResponse,
  TrackedDeviceSnapshot,
  TrackingSession,
  UpdateProfileRequest,
  UpdateSessionRequest,
  UserProfile,
  WsClientMessage,
  WsServerMessage,
} from '@tracking/shared';
import type { EndpointConfig } from '../config/env';

export interface HealthResponse {
  status: string;
  database: string;
  wsConnections: number;
  timestamp: string;
}

export interface TrackingWsHandlers {
  onStatusChange: (connected: boolean) => void;
  onPositionUpdate: (snapshot: TrackedDeviceSnapshot) => void;
  onSessionPosition: (sessionId: string, sample: PositionHistorySample) => void;
  onLiveSnapshot?: (payload: {
    sessionId: string;
    positions: PositionHistorySample[];
    orderedUserIds: string[];
  }) => void;
  onSessionStatus: (session: TrackingSession) => void;
  onSessionStarted?: (payload: {
    session: TrackingSession;
    triggeredByUserId: string;
    triggeredByName: string;
  }) => void;
  onSessionStopped?: (payload: {
    session: TrackingSession;
    reason: 'manual' | 'scheduled_end';
    triggeredByName?: string;
  }) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onGeofenceAlert: (alert: GeofenceAlertEvent) => void;
  onError: (msg: string) => void;
}

export class TrackingClient {
  private ws: WebSocket | null = null;
  private wsHandlers: TrackingWsHandlers | null = null;
  private wsStopped = true;
  private wsConnecting = false;
  private wsReconnectAttempt = 0;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsPingTimer: ReturnType<typeof setInterval> | null = null;
  private wsAwaitingPong = false;
  private desiredSessionIds: string[] = [];
  private desiredLiveSessionId: string | null = null;
  private config: EndpointConfig;
  private authToken: string | null = null;

  constructor(config: EndpointConfig) {
    this.config = config;
  }

  updateConfig(config: EndpointConfig): void {
    this.config = config;
  }

  setAuthToken(token: string | null): void {
    this.authToken = token;
  }

  private headers(hasBody: boolean): Record<string, string> {
    const base: Record<string, string> = {};
    if (hasBody) {
      base['Content-Type'] = 'application/json';
    }
    if (this.authToken) {
      base.Authorization = `Bearer ${this.authToken}`;
    }
    if (this.config.apiKey) {
      base['x-api-key'] = this.config.apiKey;
    }
    return base;
  }

  private async jsonFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.config.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        ...this.headers(init.body !== undefined),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      throw new Error(body.error ?? `Request failed (${res.status})`);
    }
    return body;
  }

  async checkHealth(): Promise<HealthResponse> {
    return this.jsonFetch<HealthResponse>('/health');
  }

  async register(input: RegisterRequest): Promise<AuthResponse> {
    return this.jsonFetch<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async login(email: string, password: string): Promise<AuthResponse> {
    return this.jsonFetch<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  async me(): Promise<UserProfile> {
    const res = await this.jsonFetch<{ user: UserProfile }>('/api/v1/auth/me');
    return res.user;
  }

  async updateProfile(input: UpdateProfileRequest): Promise<AuthResponse> {
    return this.jsonFetch<AuthResponse>('/api/v1/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  async createSession(input: {
    locationName: string;
    activityType: ActivityType;
    visibility: SessionVisibility;
    inviteOnly?: boolean;
    sampleRateHz: number;
    deviceMetadata: ActiveDeviceMetadata;
    invitedEmails?: string[];
    startedAt?: string;
    endedAt?: string;
    scheduledStartAt?: string;
    scheduledEndAt?: string;
    earlyNotificationMinutes?: EarlyNotificationMinutes;
    includeCreatorAsParticipant?: boolean;
    status?: SessionStatus;
  }): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      '/api/v1/sessions',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return res.session;
  }

  async startSession(sessionId: string): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/start`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    return res.session;
  }

  async stopSession(sessionId: string): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/stop`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    return res.session;
  }

  async removeSessionParticipant(
    sessionId: string,
    participantUserId: string,
  ): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantUserId)}`,
      { method: 'DELETE' },
    );
    return res.session;
  }

  async joinSessionAsParticipant(sessionId: string): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/participants/self`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    return res.session;
  }

  async updateSession(
    sessionId: string,
    input: UpdateSessionRequest,
  ): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
    return res.session;
  }

  async deleteSession(sessionId: string): Promise<DeleteSessionResponse> {
    return this.jsonFetch<DeleteSessionResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    );
  }

  async listSessions(): Promise<TrackingSession[]> {
    const res = await this.jsonFetch<SessionFeedResponse>('/api/v1/sessions');
    return res.sessions;
  }

  async querySessions(query: SessionFeedQuery = {}): Promise<SessionFeedResponse> {
    const params: string[] = [];
    const addParam = (key: string, val: string) => {
      params.push(`${encodeURIComponent(key)}=${encodeURIComponent(val)}`);
    };
    if (query.scope) addParam('scope', query.scope);
    if (query.search && query.search.trim()) addParam('search', query.search.trim());
    if (query.starredOnly) addParam('starredOnly', 'true');
    if (query.date) addParam('date', query.date);
    if (typeof query.tzOffsetMinutes === 'number') {
      addParam('tzOffsetMinutes', String(query.tzOffsetMinutes));
    }
    if (query.dateFrom) addParam('dateFrom', query.dateFrom);
    if (query.dateTo) addParam('dateTo', query.dateTo);
    if (typeof query.limit === 'number') addParam('limit', String(query.limit));
    if (typeof query.offset === 'number') addParam('offset', String(query.offset));
    const qs = params.length > 0 ? `?${params.join('&')}` : '';
    return this.jsonFetch<SessionFeedResponse>(`/api/v1/sessions${qs}`);
  }

  async toggleSessionStar(
    sessionId: string,
    starred?: boolean,
  ): Promise<ToggleSessionStarResponse> {
    return this.jsonFetch<ToggleSessionStarResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/star`,
      {
        method: 'POST',
        body: JSON.stringify(starred === undefined ? {} : { starred }),
      },
    );
  }

  async getSessionDetail(sessionId: string): Promise<SessionDetailResponse> {
    return this.jsonFetch<SessionDetailResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    );
  }

  async ingestSessionBatch(
    sessionId: string,
    samples: TelemetryIngestPayload[],
  ): Promise<{ inserted: number }> {
    return this.jsonFetch<{ inserted: number }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/telemetry`,
      {
        method: 'POST',
        body: JSON.stringify({ samples }),
      },
    );
  }

  async inviteToEvent(sessionId: string, emails: string[]): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/invite`,
      {
        method: 'POST',
        body: JSON.stringify({ emails }),
      },
    );
    return res.session;
  }

  async previewEvent(inviteToken: string): Promise<EventPreview> {
    const res = await this.jsonFetch<{ event: EventPreview }>(
      `/api/v1/events/preview/${encodeURIComponent(inviteToken)}`,
    );
    return res.event;
  }

  async joinEvent(input: {
    sessionId?: string;
    inviteToken?: string;
  }): Promise<TrackingSession> {
    const res = await this.jsonFetch<{ session: TrackingSession }>(
      '/api/v1/events/join',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return res.session;
  }

  async listFollowing(): Promise<SocialUserSummary[]> {
    const res = await this.jsonFetch<{ following: SocialUserSummary[] }>(
      '/api/v1/social/following',
    );
    return res.following;
  }

  async listFollowers(): Promise<SocialUserSummary[]> {
    const res = await this.jsonFetch<{ followers: SocialUserSummary[] }>(
      '/api/v1/social/followers',
    );
    return res.followers;
  }

  async followUser(
    targetUserId: string,
  ): Promise<{ followedUser: SocialUserSummary; alreadyFollowing: boolean }> {
    return this.jsonFetch<{
      followedUser: SocialUserSummary;
      alreadyFollowing: boolean;
    }>('/api/v1/social/follow', {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    });
  }

  async unfollowUser(
    targetUserId: string,
  ): Promise<{ unfollowed: boolean; targetUserId: string }> {
    return this.jsonFetch<{ unfollowed: boolean; targetUserId: string }>(
      `/api/v1/social/following/${encodeURIComponent(targetUserId)}`,
      { method: 'DELETE' },
    );
  }

  async removeFollower(
    followerUserId: string,
  ): Promise<{ removed: boolean; followerUserId: string }> {
    return this.jsonFetch<{ removed: boolean; followerUserId: string }>(
      `/api/v1/social/followers/${encodeURIComponent(followerUserId)}`,
      { method: 'DELETE' },
    );
  }

  async inviteFriend(email: string): Promise<InviteFriendResponse> {
    return this.jsonFetch<InviteFriendResponse>('/api/v1/social/invite-friend', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  async getFollowedUserEvents(
    targetUserId: string,
  ): Promise<FollowedUserEventsResponse> {
    return this.jsonFetch<FollowedUserEventsResponse>(
      `/api/v1/social/users/${encodeURIComponent(targetUserId)}/sessions`,
    );
  }

  async listDeviceProfiles(): Promise<{ profiles: DeviceProfile[]; wsPath: string }> {
    return this.jsonFetch<{ profiles: DeviceProfile[]; wsPath: string }>(
      '/api/v1/device-profiles',
    );
  }

  async createDeviceProfile(
    input: CreateDeviceProfileRequest,
  ): Promise<DeviceProfileWithTokenResponse> {
    return this.jsonFetch<DeviceProfileWithTokenResponse>('/api/v1/device-profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async regenerateDeviceProfileToken(
    profileId: string,
  ): Promise<DeviceProfileWithTokenResponse> {
    return this.jsonFetch<DeviceProfileWithTokenResponse>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}/regenerate-token`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  }

  async revokeDeviceProfileToken(
    profileId: string,
  ): Promise<RevokeDeviceTokenResponse> {
    return this.jsonFetch<RevokeDeviceTokenResponse>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}/revoke-token`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  }

  async attachSessionDeviceProfile(
    sessionId: string,
    deviceProfileId: string,
  ): Promise<{ session: TrackingSession }> {
    return this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/device-profiles`,
      {
        method: 'POST',
        body: JSON.stringify({ deviceProfileId }),
      },
    );
  }

  async detachSessionDeviceProfile(
    sessionId: string,
    profileId: string,
  ): Promise<{ session: TrackingSession }> {
    return this.jsonFetch<{ session: TrackingSession }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/device-profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
    );
  }

  async deleteDeviceProfile(
    profileId: string,
  ): Promise<{ deleted: boolean; profileId: string }> {
    return this.jsonFetch<{ deleted: boolean; profileId: string }>(
      `/api/v1/device-profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
    );
  }

  async claimSessionTracker(
    sessionId: string,
    trackerId: string,
  ): Promise<ClaimTrackerResponse> {
    return this.jsonFetch<ClaimTrackerResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/trackers/${encodeURIComponent(trackerId)}/claim`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  }

  async listDevices(): Promise<TrackedDeviceSnapshot[]> {
    const res = await this.jsonFetch<{ devices: TrackedDeviceSnapshot[] }>(
      '/api/v1/devices',
    );
    return res.devices;
  }

  async findNearbyDevices(
    lon: number,
    lat: number,
    radiusMeters: number,
  ): Promise<NearbyDeviceResult[]> {
    const params = new URLSearchParams({
      lon: String(lon),
      lat: String(lat),
      radiusMeters: String(radiusMeters),
    });
    const res = await this.jsonFetch<{ results: NearbyDeviceResult[] }>(
      `/api/v1/devices/nearby?${params.toString()}`,
    );
    return res.results;
  }

  async listGeofences(): Promise<GeofenceDefinition[]> {
    const res = await this.jsonFetch<{ geofences: GeofenceDefinition[] }>(
      '/api/v1/geofences',
    );
    return res.geofences;
  }

  async sendTelemetryHttp(payload: TelemetryIngestPayload): Promise<void> {
    await this.jsonFetch('/api/v1/telemetry', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  connectWebSocket(handlers: TrackingWsHandlers): void {
    this.disconnectWebSocket();
    this.wsHandlers = handlers;
    this.wsStopped = false;
    this.wsReconnectAttempt = 0;
    this.openWebSocket();
  }

  /**
   * Immediately attempts to reconnect `/ws` if disconnected (e.g. when returning to foreground).
   */
  reconnectWebSocketNow(): void {
    if (this.wsStopped || !this.wsHandlers || this.wsConnecting) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    this.openWebSocket();
  }

  private scheduleWsReconnect(): void {
    if (this.wsStopped || this.wsReconnectTimer || !this.wsHandlers) return;
    this.wsReconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      this.wsReconnectAttempt,
      MQTT_RETRY_INITIAL_MS,
      MQTT_RETRY_MAX_MS,
    );
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      this.openWebSocket();
    }, delayMs);
  }

  private startWsKeepAlive(socket: WebSocket): void {
    if (this.wsPingTimer) clearInterval(this.wsPingTimer);
    this.wsAwaitingPong = false;
    this.wsPingTimer = setInterval(() => {
      if (this.ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      if (this.wsAwaitingPong) {
        // Missed previous pong -> zombie socket, force reconnect
        try {
          socket.close();
        } catch {
          // ignore
        }
        return;
      }
      this.wsAwaitingPong = true;
      try {
        socket.send(JSON.stringify({ type: 'ping' } satisfies WsClientMessage));
      } catch {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    }, 25_000);
  }

  private openWebSocket(): void {
    const handlers = this.wsHandlers;
    if (this.wsStopped || !handlers || this.wsConnecting) return;
    this.wsConnecting = true;

    const params = new URLSearchParams();
    if (this.authToken) params.set('token', this.authToken);
    if (this.config.apiKey) params.set('apiKey', this.config.apiKey);
    const qs = params.toString();
    const url = qs ? `${this.config.wsUrl}?${qs}` : this.config.wsUrl;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.wsConnecting = false;
      handlers.onStatusChange(false);
      this.scheduleWsReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.wsConnecting = false;
      this.wsReconnectAttempt = 0;
      handlers.onStatusChange(true);
      this.startWsKeepAlive(socket);

      if (this.desiredSessionIds.length > 0) {
        this.subscribeSessions(this.desiredSessionIds);
      }
      if (this.desiredLiveSessionId) {
        this.subscribeLiveSession(this.desiredLiveSessionId);
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try {
        const msg = JSON.parse(String(event.data)) as WsServerMessage;
        if (msg.type === 'pong' || msg.type === 'ready') {
          this.wsAwaitingPong = false;
          return;
        }
        if (msg.type === 'position:update') {
          handlers.onPositionUpdate(msg.data);
        } else if (msg.type === 'session:position') {
          handlers.onSessionPosition(msg.sessionId, msg.data);
        } else if (msg.type === 'session:live:snapshot') {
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
            triggeredByUserId: msg.triggeredByUserId,
            triggeredByName: msg.triggeredByName,
          });
        } else if (msg.type === 'session:stopped') {
          handlers.onSessionStopped?.({
            session: msg.session,
            reason: msg.reason,
            triggeredByName: msg.triggeredByName,
          });
        } else if (msg.type === 'session:deleted') {
          handlers.onSessionDeleted?.(msg.sessionId);
        } else if (msg.type === 'geofence:alert') {
          handlers.onGeofenceAlert(msg.data);
        } else if (msg.type === 'error') {
          handlers.onError(msg.message);
        }
      } catch (err) {
        handlers.onError(err instanceof Error ? err.message : 'Invalid WS payload');
      }
    };

    const handleDrop = (isError: boolean) => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.wsConnecting = false;
      this.wsAwaitingPong = false;
      if (this.wsPingTimer) {
        clearInterval(this.wsPingTimer);
        this.wsPingTimer = null;
      }
      handlers.onStatusChange(false);
      if (isError) {
        handlers.onError('WebSocket connection dropped — reconnecting...');
      }
      this.scheduleWsReconnect();
    };

    socket.onerror = () => handleDrop(true);
    socket.onclose = () => handleDrop(false);
  }

  subscribeSessions(sessionIds: string[]): void {
    this.desiredSessionIds = [...sessionIds];
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: WsClientMessage = {
      type: 'subscribe',
      sessionIds,
    };
    this.ws.send(JSON.stringify(msg));
  }

  subscribeLiveSession(sessionId: string): void {
    this.desiredLiveSessionId = sessionId;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: WsClientMessage = {
      type: 'session:live:subscribe',
      sessionId,
    };
    this.ws.send(JSON.stringify(msg));
  }

  unsubscribeLiveSession(sessionId?: string): void {
    if (!sessionId || this.desiredLiveSessionId === sessionId) {
      this.desiredLiveSessionId = null;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: WsClientMessage = {
      type: 'session:live:unsubscribe',
      sessionId,
    };
    this.ws.send(JSON.stringify(msg));
  }

  sendTelemetryWs(payload: TelemetryIngestPayload): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const msg: WsClientMessage = {
      type: 'telemetry:ingest',
      payload,
    };
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  disconnectWebSocket(): void {
    this.wsStopped = true;
    this.wsConnecting = false;
    this.wsAwaitingPong = false;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.wsPingTimer) {
      clearInterval(this.wsPingTimer);
      this.wsPingTimer = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.wsHandlers?.onStatusChange(false);
  }
}
