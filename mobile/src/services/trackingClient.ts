import type {
  ActiveDeviceMetadata,
  ActivityType,
  AuthResponse,
  ChecksumVerificationResponse,
  ClaimTrackerResponse,
  CreateDeviceProfileRequest,
  DeleteSessionResponse,
  DeviceProfile,
  DeviceProfileWithTokenResponse,
  EventPreview,
  FollowedUserEventsResponse,
  GeofenceAlertEvent,
  GeofenceDefinition,
  InviteFriendResponse,
  NearbyDeviceResult,
  PositionHistorySample,
  ReconcileTelemetryResponse,
  RegisterRequest,
  RevokeDeviceTokenResponse,
  SessionDetailResponse,
  SessionStatus,
  SessionVisibility,
  SocialUserSummary,
  TelemetryIngestPayload,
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

export class TrackingClient {
  private ws: WebSocket | null = null;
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
    const res = await this.jsonFetch<{ sessions: TrackingSession[] }>(
      '/api/v1/sessions',
    );
    return res.sessions;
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

  async verifySessionChecksum(
    sessionId: string,
    clientChecksum: string,
    sampleCount: number,
  ): Promise<ChecksumVerificationResponse> {
    return this.jsonFetch<ChecksumVerificationResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/verify-checksum`,
      {
        method: 'POST',
        body: JSON.stringify({ clientChecksum, sampleCount }),
      },
    );
  }

  async reconcileSessionTelemetry(
    sessionId: string,
    samples: TelemetryIngestPayload[],
    replaceExisting = true,
  ): Promise<ReconcileTelemetryResponse> {
    return this.jsonFetch<ReconcileTelemetryResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/telemetry/reconcile`,
      {
        method: 'POST',
        body: JSON.stringify({ samples, replaceExisting }),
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

  connectWebSocket(handlers: {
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
  }): void {
    this.disconnectWebSocket();

    const params = new URLSearchParams();
    if (this.authToken) params.set('token', this.authToken);
    if (this.config.apiKey) params.set('apiKey', this.config.apiKey);
    const qs = params.toString();
    const url = qs ? `${this.config.wsUrl}?${qs}` : this.config.wsUrl;

    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onopen = () => {
      handlers.onStatusChange(true);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WsServerMessage;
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

    socket.onerror = () => {
      handlers.onError('WebSocket connection error');
    };

    socket.onclose = () => {
      handlers.onStatusChange(false);
    };
  }

  subscribeSessions(sessionIds: string[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: WsClientMessage = {
      type: 'subscribe',
      sessionIds,
    };
    this.ws.send(JSON.stringify(msg));
  }

  subscribeLiveSession(sessionId: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: WsClientMessage = {
      type: 'session:live:subscribe',
      sessionId,
    };
    this.ws.send(JSON.stringify(msg));
  }

  unsubscribeLiveSession(sessionId?: string): void {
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
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
