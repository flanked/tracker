export type DeviceSourceType =
  | 'wear_os'
  | 'apple_watch'
  | 'ble_gnss'
  | 'ble_gps'
  | 'mqtt_tracker'
  | 'phone'
  | 'simulator';

export type PointLocationSource =
  | 'gps'
  | 'uwb'
  | 'kf'
  | 'ble'
  | 'mqtt'
  | 'phone'
  | 'wear_os'
  | 'apple_watch'
  | 'simulator'
  | (string & {});

export type PointSourceBadgeKind = 'kf' | 'gps' | 'uwb' | 'ble' | 'other';

export type DeviceProtocol =
  | 'wearable_data_layer'
  | 'watch_connectivity'
  | 'nmea_ble'
  | 'gatt_lns'
  | 'mqtt_ws'
  | 'mqtt_tcp'
  | 'device_gps'
  | 'direct_api'
  | 'simulator';

export type TrackedEntityKind = 'person' | 'object' | 'vehicle';

export type ActivityType =
  | 'running'
  | 'walking'
  | 'skiing'
  | 'football'
  | 'soccer'
  | 'hiking'
  | 'cycling'
  | 'other';

export const ACTIVITY_TYPES: ReadonlyArray<{ id: ActivityType; label: string }> = [
  { id: 'running', label: 'Running' },
  { id: 'walking', label: 'Walking' },
  { id: 'skiing', label: 'Skiing' },
  { id: 'football', label: 'Football' },
  { id: 'soccer', label: 'Soccer' },
  { id: 'hiking', label: 'Hiking' },
  { id: 'cycling', label: 'Cycling' },
  { id: 'other', label: 'Other' },
];

export type UserGender = 'male' | 'female' | 'other' | 'not_specified';

export const GENDER_OPTIONS: ReadonlyArray<{ id: UserGender; label: string }> = [
  { id: 'male', label: 'Male' },
  { id: 'female', label: 'Female' },
  { id: 'other', label: 'Other' },
  { id: 'not_specified', label: 'Not Specified' },
];

export type PreferredTrackingDevice =
  | 'auto'
  | 'wear_os'
  | 'apple_watch'
  | 'ble_gnss'
  | 'phone';

export const PREFERRED_TRACKING_DEVICE_OPTIONS: ReadonlyArray<{
  id: PreferredTrackingDevice;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (Recommended)',
    description:
      'Prioritizes attached Wear OS, Apple Watch, or Bluetooth GNSS; otherwise uses Phone GPS',
  },
  {
    id: 'wear_os',
    label: 'Wear OS Watch',
    description: 'Use paired Wear OS watch (1 Hz GPS + 10 Hz Kalman interpolation)',
  },
  {
    id: 'apple_watch',
    label: 'Apple Watch',
    description: 'Use paired Apple Watch (1 Hz GPS + 10 Hz Kalman interpolation)',
  },
  {
    id: 'ble_gnss',
    label: 'Bluetooth GNSS (NMEA)',
    description: 'Use paired external Bluetooth GNSS receiver (native 10 Hz GPS)',
  },
  {
    id: 'phone',
    label: 'Phone GPS',
    description: 'Use phone internal GPS (1 Hz GPS + 10 Hz Kalman & IMU fusion)',
  },
];

export type PreferredUpdateRate = 'auto' | 1 | 2 | 5 | 10;

export const PREFERRED_UPDATE_RATE_OPTIONS: ReadonlyArray<{
  id: PreferredUpdateRate;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (Recommended)',
    description:
      'Watches & Phone: 1 Hz GPS + 10 Hz Kalman & IMU fusion; Bluetooth GNSS: native 10 Hz GPS',
  },
  {
    id: 1,
    label: '1 Hz',
    description: '1 update per second (1000 ms)',
  },
  {
    id: 2,
    label: '2 Hz',
    description: '2 updates per second (500 ms)',
  },
  {
    id: 5,
    label: '5 Hz',
    description: '5 updates per second (200 ms)',
  },
  {
    id: 10,
    label: '10 Hz',
    description: '10 updates per second (100 ms high precision)',
  },
];

export const MINIMUM_USER_AGE_YEARS = 18;
export const SUPERUSER_GROUP = 'superuser' as const;

export function isSuperuser(user?: { groups?: string[] } | null): boolean {
  return Boolean(user?.groups?.includes(SUPERUSER_GROUP));
}

export type SessionVisibility = 'private' | 'public_event';
export type SessionStatus = 'scheduled' | 'active' | 'finished' | 'completed' | 'stopped';
export type SessionFilterScope = 'all' | 'mine';
export type TrackingRateMode = 'high_frequency' | 'normal_low_frequency';

export function isSessionEnded(status: SessionStatus): boolean {
  return status === 'finished' || status === 'completed' || status === 'stopped';
}

export interface SessionChecksumRecord {
  checksum: string;
  sampleCount: number;
  verifiedAt: string;
}

export interface ChecksumVerificationRequest {
  clientChecksum: string;
  sampleCount: number;
}

export interface ChecksumVerificationResponse {
  matched: boolean;
  sessionId: string;
  userId: string;
  clientChecksum: string;
  clientCount: number;
  serverChecksum: string;
  serverCount: number;
  status: SessionStatus;
  session?: TrackingSession;
}

export interface ReconcileTelemetryResponse {
  sessionId: string;
  userId: string;
  replacedCount: number;
  serverChecksum: string;
  serverCount: number;
}

export const NORMAL_LOW_FREQUENCY_RATE_HZ = 0.2; // 1 fix every 5s when idle/standby

/**
 * MongoDB 2dsphere indexes require GeoJSON coordinates in [longitude, latitude] order.
 */
export interface GeoJsonPoint {
  type: 'Point';
  coordinates: [number, number];
}

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface UserProfile {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  gender: UserGender;
  dateOfBirth: string; // YYYY-MM-DD
  preferredTrackingDevice: PreferredTrackingDevice;
  preferredUpdateRate: PreferredUpdateRate;
  autoStartStopEvents: boolean;
  /** Group assignments (e.g. `['superuser']`) */
  groups: string[];
  createdAt: string;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  groups: string[];
  isSuperuser: boolean;
  deviceProfileCount: number;
  createdAt: string;
}

export interface UserGroupInfo {
  id: string;
  name: string;
  description: string;
  memberUserIds: string[];
  updatedAt: string;
}

export interface AdminDeviceProfile extends DeviceProfile {
  ownerEmail?: string;
  ownerDisplayName?: string;
}

export interface AdminSessionCatalogQuery {
  name?: string;
  creator?: string;
  startFrom?: string;
  startTo?: string;
  status?: SessionStatus | 'all';
  activityType?: ActivityType | 'all';
}

export interface AdminSessionCatalogResponse {
  sessions: TrackingSession[];
  total: number;
}

export interface RegisterRequest {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  gender: UserGender;
  dateOfBirth: string; // YYYY-MM-DD
}

export interface UpdateProfileRequest {
  firstName: string;
  lastName: string;
  gender: UserGender;
  dateOfBirth: string; // YYYY-MM-DD
  preferredTrackingDevice?: PreferredTrackingDevice;
  preferredUpdateRate?: PreferredUpdateRate;
  autoStartStopEvents?: boolean;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface ActiveDeviceMetadata {
  deviceId: string;
  deviceName: string;
  sourceType: DeviceSourceType;
  protocol?: DeviceProtocol;
  sampleRateHz: number;
}

export interface TrackingSession {
  id: string;
  ownerUserId: string;
  ownerEmail: string;
  ownerDisplayName: string;
  locationName: string;
  activityType: ActivityType;
  visibility: SessionVisibility;
  inviteOnly: boolean;
  status: SessionStatus;
  sampleRateHz: number;
  deviceMetadata: ActiveDeviceMetadata;
  invitedEmails: string[];
  inviteToken?: string;
  inviteUrl?: string;
  participantIds: string[];
  scheduledStartAt?: string;
  scheduledEndAt?: string;
  /** Optional early notification lead time in minutes (5, 15, 30, or 60) that also extends the tracking window start earlier while keeping scheduledStartAt as the game start time. */
  earlyNotificationMinutes?: EarlyNotificationMinutes;
  startedAt: string;
  endedAt?: string;
  verifiedChecksums?: Record<string, SessionChecksumRecord>;
  trackerClaims?: Record<string, SessionTrackerClaim>;
  /** User Device Profile IDs attached to this session for automatic MQTT tracker routing */
  deviceProfileIds?: string[];
  /**
   * Non-user-entered tags attached to this session (e.g. system tags and 'starred'
   * when starred by the viewing user). Users cannot type custom tags directly.
   */
  tags?: string[];
  /** True when the currently authenticated user has starred this session. */
  starred?: boolean;
  /** Optional sport-specific collaborative scoreboard (team score & log, or racing order & log). */
  scoreboard?: SessionScoreboard;
  updatedAt: string;
}

export const SESSION_TAG_STARRED = 'starred' as const;

export type EarlyNotificationMinutes = 0 | 5 | 15 | 30 | 60;
export const EARLY_NOTIFICATION_OPTIONS: readonly EarlyNotificationMinutes[] = [
  0, 5, 15, 30, 60,
] as const;

export function normalizeEarlyNotificationMinutes(
  raw: unknown,
): EarlyNotificationMinutes {
  const n = Number(raw);
  if (n === 5 || n === 15 || n === 30 || n === 60) return n;
  return 0;
}

/**
 * Returns the epoch ms at which tracking data is allowed to begin for a session.
 * When `earlyNotificationMinutes` is set (5/15/30/60), this extends the tracking
 * window earlier by that duration while preserving `scheduledStartAt` as the game start time.
 */
export function getSessionTrackingWindowStartMs(session: {
  scheduledStartAt?: string;
  startedAt?: string;
  earlyNotificationMinutes?: number;
}): number | null {
  const baseIso = session.scheduledStartAt ?? session.startedAt;
  if (!baseIso) return null;
  const baseMs = Date.parse(baseIso);
  if (!Number.isFinite(baseMs)) return null;
  const earlyMin = normalizeEarlyNotificationMinutes(session.earlyNotificationMinutes);
  return baseMs - earlyMin * 60_000;
}

export interface SessionFeedQuery {
  scope?: SessionFilterScope;
  /** Search by event name, activity, host, or date (e.g. "2026-12-16", "Dec 16", "Soccer") */
  search?: string;
  /** When true, return only sessions starred by the current user */
  starredOnly?: boolean;
  /** Filter to a single local calendar day (YYYY-MM-DD) */
  date?: string;
  /** Timezone offset in minutes from `new Date().getTimezoneOffset()` for local `date` boundaries */
  tzOffsetMinutes?: number;
  /** Inclusive ISO timestamp lower bound (used by Calendar month view) */
  dateFrom?: string;
  /** Inclusive ISO timestamp upper bound (used by Calendar month view) */
  dateTo?: string;
  limit?: number;
  offset?: number;
}

export interface SessionFeedResponse {
  sessions: TrackingSession[];
  total: number;
  hasMore: boolean;
  nextOffset: number;
}

export interface ToggleSessionStarResponse {
  session: TrackingSession;
  starred: boolean;
}

export interface DeviceProfile {
  id: string;
  userId: string;
  name: string;
  description: string;
  /** True when an active Device Access Token exists; false once revoked and cleared from DB */
  hasActiveToken: boolean;
  tokenPreview: string;
  tokenRevokedAt?: string;
  wsPath: string;
  /** MQTT topic where this device publishes tracker telemetry (`devicetracking/<profileId>`) */
  trackingTopic?: string;
  /** MQTT topic this device subscribes to for backend configuration pushes (`deviceconfig/<profileId>`) */
  configTopic?: string;
  lastConfig?: Record<string, unknown>;
  lastConfigPushedAt?: string;
  lastConnectedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PushDeviceConfigRequest {
  config: Record<string, unknown>;
  retain?: boolean;
}

export interface PushDeviceConfigResponse {
  published: boolean;
  topic: string;
  profile: DeviceProfile;
}

export interface CreateDeviceProfileRequest {
  name: string;
  description?: string;
}

export interface UpdateDeviceProfileRequest {
  name: string;
  description?: string;
}

export interface DeviceProfileWithTokenResponse {
  profile: DeviceProfile;
  deviceAccessToken: string;
}

export interface RevokeDeviceTokenResponse {
  profile: DeviceProfile;
  revoked: boolean;
}

export interface SessionTrackerClaim {
  trackerId: string;
  deviceProfileId?: string;
  claimedByUserId?: string;
  claimedByDisplayName?: string;
  claimedAt?: string;
  firstSeenAt: string;
}

export interface ClaimTrackerResponse {
  claimed: boolean;
  sessionId: string;
  trackerId: string;
  reassignedPositionsCount: number;
  session: TrackingSession;
}

export interface UpdateSessionRequest {
  locationName: string;
  activityType: ActivityType;
  visibility?: SessionVisibility;
  inviteOnly?: boolean;
  status?: SessionStatus;
  sampleRateHz?: number;
  scheduledStartAt?: string | null;
  scheduledEndAt?: string | null;
  earlyNotificationMinutes?: EarlyNotificationMinutes | null;
  startedAt?: string;
  endedAt?: string | null;
  deviceProfileIds?: string[];
}

export interface DeleteSessionResponse {
  deleted: boolean;
  sessionId: string;
  deletedPositionsCount: number;
}

export interface TelemetryIngestPayload {
  deviceId: string;
  deviceName?: string;
  sourceType: DeviceSourceType;
  /** Fine-grained point fix origin (`gps`, `uwb`, `kf` for Kalman-filtered, `ble`, etc.) */
  source?: PointLocationSource;
  protocol?: DeviceProtocol;
  sessionId?: string;
  userId?: string;
  userDisplayName?: string;
  activityType?: ActivityType;
  entityId?: string;
  entityKind?: TrackedEntityKind;
  latitude: number;
  longitude: number;
  altitudeMeters?: number;
  /** Optional local 3D Cartesian coordinates (e.g. UWB X/Y/Z in meters) */
  x?: number;
  y?: number;
  z?: number;
  accuracyMeters?: number;
  speedMetersPerSec?: number;
  headingDegrees?: number;
  batteryPercent?: number;
  satellites?: number;
  hdop?: number;
  nmeaSentence?: string;
  recordedAt?: string;
  imuSamples?: Array<{
    timestampMs: number;
    accelEastMps2: number;
    accelNorthMps2: number;
    accelUpMps2?: number;
    headingDegrees?: number;
  }>;
  metadata?: Record<string, string | number | boolean>;
}

export interface TrackedDeviceSnapshot {
  deviceId: string;
  deviceName: string;
  sourceType: DeviceSourceType;
  source?: PointLocationSource;
  protocol?: DeviceProtocol;
  sessionId?: string;
  userId?: string;
  userDisplayName?: string;
  entityId: string;
  entityKind: TrackedEntityKind;
  location?: GeoJsonPoint;
  altitudeMeters?: number;
  x?: number;
  y?: number;
  z?: number;
  accuracyMeters?: number;
  speedMetersPerSec?: number;
  headingDegrees?: number;
  batteryPercent?: number;
  satellites?: number;
  hdop?: number;
  recordedAt: string;
  updatedAt: string;
}

export interface PositionHistorySample {
  id: string;
  sessionId?: string;
  userId?: string;
  userDisplayName?: string;
  deviceId: string;
  deviceName?: string;
  entityId: string;
  sourceType: DeviceSourceType;
  /** Fine-grained point fix origin (`gps`, `uwb`, `kf`, `ble`, etc.) */
  source?: PointLocationSource;
  protocol?: DeviceProtocol;
  location?: GeoJsonPoint;
  altitudeMeters?: number;
  /** Optional local 3D Cartesian coordinates (e.g. UWB X/Y/Z in meters) */
  x?: number;
  y?: number;
  z?: number;
  accuracyMeters?: number;
  speedMetersPerSec?: number;
  headingDegrees?: number;
  satellites?: number;
  hdop?: number;
  fixQuality?: number;
  rssi?: number;
  receiverId?: string;
  seenBy?: string[];
  recordedAt: string;
}

export interface SessionParticipantSummary {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email?: string;
  isAnonymousTracker?: boolean;
  trackerId?: string;
  deviceProfileId?: string;
}

export interface SessionParticipantTrack {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email?: string;
  deviceName?: string;
  sourceType?: DeviceSourceType;
  isAnonymousTracker?: boolean;
  trackerId?: string;
  deviceProfileId?: string;
  samples: PositionHistorySample[];
}

export interface SessionDetailResponse {
  session: TrackingSession;
  participants: SessionParticipantSummary[];
  tracks: SessionParticipantTrack[];
}

export interface EventPreview {
  id: string;
  locationName: string;
  activityType: ActivityType;
  ownerDisplayName: string;
  status: SessionStatus;
  inviteOnly: boolean;
  participantCount: number;
  scheduledStartAt?: string;
  scheduledEndAt?: string;
  /** Optional early notification lead time in minutes (5, 15, 30, or 60) that also extends the tracking window start earlier while keeping scheduledStartAt as the game start time. */
  earlyNotificationMinutes?: EarlyNotificationMinutes;
  startedAt: string;
}

export interface SocialUserSummary {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  followedAt: string;
}

export interface FollowedUserEventsResponse {
  user: {
    userId: string;
    firstName: string;
    lastName: string;
    displayName: string;
    email: string;
  };
  upcoming: TrackingSession[];
  past: TrackingSession[];
}

export type InviteFriendResponse =
  | {
      status: 'followed' | 'already_following';
      followedUser: SocialUserSummary;
      message: string;
    }
  | {
      status: 'invited_mock';
      email: string;
      message: string;
    };

export interface GeofenceDefinition {
  id: string;
  name: string;
  description?: string;
  geometry: GeoJsonPolygon;
  active: boolean;
  createdAt: string;
}

export interface GeofenceAlertEvent {
  geofenceId: string;
  geofenceName: string;
  deviceId: string;
  entityId: string;
  location: GeoJsonPoint;
  triggeredAt: string;
}

export interface NearbyDeviceResult {
  device: TrackedDeviceSnapshot;
  distanceMeters: number;
}

export type WsClientMessage =
  | {
      type: 'subscribe';
      entityIds?: string[];
      deviceIds?: string[];
      sessionIds?: string[];
    }
  | {
      type: 'session:live:subscribe';
      sessionId: string;
    }
  | {
      type: 'session:live:unsubscribe';
      sessionId?: string;
    }
  | { type: 'telemetry:ingest'; payload: TelemetryIngestPayload }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'ready'; serverTime: string }
  | { type: 'pong'; serverTime: string }
  | { type: 'position:update'; data: TrackedDeviceSnapshot }
  | { type: 'session:position'; sessionId: string; data: PositionHistorySample }
  | {
      type: 'session:live:snapshot';
      sessionId: string;
      positions: PositionHistorySample[];
      orderedUserIds: string[];
    }
  | { type: 'session:status'; data: TrackingSession }
  | {
      type: 'session:started';
      session: TrackingSession;
      triggeredByUserId: string;
      triggeredByName: string;
    }
  | {
      type: 'session:stopped';
      session: TrackingSession;
      reason: 'manual' | 'scheduled_end';
      triggeredByName?: string;
    }
  | { type: 'session:deleted'; sessionId: string }
  | {
      type: 'session:scoreboard';
      sessionId: string;
      scoreboard: SessionScoreboard;
    }
  | { type: 'geofence:alert'; data: GeofenceAlertEvent }
  | { type: 'error'; message: string };

/**
 * Returns upcoming (scheduled) events ordered chronologically forward in time,
 * starting with the event nearest to the current time.
 */
export function getUpcomingSessionsOrdered(
  sessions: TrackingSession[],
  nowMs: number = Date.now(),
): TrackingSession[] {
  const upcoming = sessions.filter((s) => {
    if (s.status !== 'scheduled') return false;
    // Keep scheduled events that haven't passed their scheduled end time (or up to 2h after start if no end time)
    const endMs = s.scheduledEndAt
      ? new Date(s.scheduledEndAt).getTime()
      : new Date(s.scheduledStartAt ?? s.startedAt).getTime() + 2 * 60 * 60 * 1000;
    return endMs >= nowMs;
  });

  return upcoming.sort((a, b) => {
    const aMs = new Date(a.scheduledStartAt ?? a.startedAt).getTime();
    const bMs = new Date(b.scheduledStartAt ?? b.startedAt).getTime();
    return aMs - bMs;
  });
}

export function getPastSessionsOrdered(
  sessions: TrackingSession[],
): TrackingSession[] {
  return sessions
    .filter((s) => s.status !== 'scheduled')
    .sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );
}

export function isUserPartOfSession(
  session: TrackingSession,
  userId: string,
): boolean {
  return (
    session.ownerUserId === userId || session.participantIds.includes(userId)
  );
}

/**
 * Strictly restricts sessions to only events of the active user or followed users
 * ('all'), or only the active user's own events ('mine').
 */
export function filterSessionsByScope(
  sessions: TrackingSession[],
  currentUserId: string,
  followingUserIds: string[],
  scope: SessionFilterScope,
): TrackingSession[] {
  if (scope === 'mine') {
    return sessions.filter((s) => isUserPartOfSession(s, currentUserId));
  }
  const allowed = new Set<string>([currentUserId, ...followingUserIds]);
  return sessions.filter(
    (s) =>
      allowed.has(s.ownerUserId) ||
      s.participantIds.some((pid) => allowed.has(pid)),
  );
}

export function formatRelativeEventTime(
  targetIso: string,
  nowMs: number = Date.now(),
): string {
  const diffMs = new Date(targetIso).getTime() - nowMs;
  if (diffMs <= 0) {
    const pastMin = Math.floor(Math.abs(diffMs) / 60000);
    return pastMin <= 1 ? 'Starting now' : `Started ${pastMin}m ago (awaiting start)`;
  }
  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) return `Starts in ${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) return mins > 0 ? `Starts in ${hours}h ${mins}m` : `Starts in ${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `Starts in ${days}d ${remHours}h` : `Starts in ${days}d`;
}

export function toGeoJsonPoint(latitude: number, longitude: number): GeoJsonPoint {
  assertValidCoordinates(latitude, longitude);
  return {
    type: 'Point',
    coordinates: [longitude, latitude],
  };
}

export function assertValidCoordinates(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new Error(`Invalid latitude: ${latitude}. Must be between -90 and 90.`);
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error(`Invalid longitude: ${longitude}. Must be between -180 and 180.`);
  }
}

export function isValidPolygonRing(ring: number[][]): boolean {
  if (ring.length < 4) return false;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) return false;
  return ring.every(
    (pt) =>
      Array.isArray(pt) &&
      pt.length === 2 &&
      Number.isFinite(pt[0]) &&
      pt[0] >= -180 &&
      pt[0] <= 180 &&
      Number.isFinite(pt[1]) &&
      pt[1] >= -90 &&
      pt[1] <= 90,
  );
}

export function clampSampleRateHz(hz: number): number {
  if (!Number.isFinite(hz)) return 1;
  return Math.min(10, Math.max(0.1, Math.round(hz * 10) / 10));
}

export function formatFullName(firstName: string, lastName: string): string {
  return `${firstName.trim()} ${lastName.trim()}`.trim();
}

export function formatGenderLabel(gender: UserGender): string {
  switch (gender) {
    case 'male':
      return 'Male';
    case 'female':
      return 'Female';
    case 'other':
      return 'Other';
    case 'not_specified':
      return 'Not Specified';
  }
}

export function normalizeGender(raw?: string): UserGender {
  const value = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (value === 'male') return 'male';
  if (value === 'female') return 'female';
  if (value === 'other' || value === 'non_binary') return 'other';
  return 'not_specified';
}

export function normalizePreferredTrackingDevice(
  raw?: string,
): PreferredTrackingDevice {
  const value = (raw ?? '').trim().toLowerCase();
  if (
    value === 'auto' ||
    value === 'wear_os' ||
    value === 'apple_watch' ||
    value === 'ble_gnss' ||
    value === 'phone'
  ) {
    return value;
  }
  return 'auto';
}

export function normalizePreferredUpdateRate(
  raw?: string | number,
): PreferredUpdateRate {
  if (raw === 'auto' || raw === undefined || raw === null || raw === '') {
    return 'auto';
  }
  const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (num === 1 || num === 2 || num === 5 || num === 10) {
    return num;
  }
  return 'auto';
}

/**
 * Resolves the effective location update rate (1–10 Hz) for a target device:
 * - Wear OS, Apple Watch & Phone GPS: hardware GPS is assumed 1 Hz; a 10 Hz Kalman
 *   filter with 10 Hz IMU sensor fusion interpolates estimated data points up to target rate.
 * - External Bluetooth GNSS: assumed capable of native 10 Hz GPS sensor reading.
 */
export function resolveEffectiveUpdateRate(
  preference: PreferredUpdateRate,
  sourceType: DeviceSourceType,
): {
  sampleRateHz: number;
  sensorRateHz: number;
  kalmanInterpolationEnabled: boolean;
  configurable: boolean;
  rateNote: string;
} {
  const isBleNative = sourceType === 'ble_gnss' || sourceType === 'ble_gps';
  const isWatch = sourceType === 'wear_os' || sourceType === 'apple_watch';
  const isPhone = sourceType === 'phone';

  if (preference === 'auto') {
    if (isBleNative) {
      return {
        sampleRateHz: 10,
        sensorRateHz: 10,
        kalmanInterpolationEnabled: false,
        configurable: false,
        rateNote: 'Auto → Native 10 Hz Bluetooth GNSS sensor',
      };
    }
    if (isWatch) {
      return {
        sampleRateHz: 10,
        sensorRateHz: 1,
        kalmanInterpolationEnabled: true,
        configurable: false,
        rateNote: 'Auto → 1 Hz watch GPS + 10 Hz Kalman & IMU fusion',
      };
    }
    if (isPhone) {
      return {
        sampleRateHz: 10,
        sensorRateHz: 1,
        kalmanInterpolationEnabled: true,
        configurable: true,
        rateNote: 'Auto → 1 Hz phone GPS + 10 Hz Kalman & IMU fusion',
      };
    }
    return {
      sampleRateHz: 1,
      sensorRateHz: 1,
      kalmanInterpolationEnabled: false,
      configurable: true,
      rateNote: 'Auto → 1 Hz (configurable 1–10 Hz on device)',
    };
  }

  const intervalMs = Math.round(1000 / preference);
  if (isBleNative) {
    return {
      sampleRateHz: preference,
      sensorRateHz: preference,
      kalmanInterpolationEnabled: false,
      configurable: false,
      rateNote: `Manual → ${preference} Hz (Bluetooth GNSS native up to 10 Hz)`,
    };
  }

  if (isWatch || isPhone) {
    const useKalman = preference > 1;
    const label = isWatch ? 'watch GPS' : 'phone GPS';
    return {
      sampleRateHz: preference,
      sensorRateHz: 1,
      kalmanInterpolationEnabled: useKalman,
      configurable: isPhone,
      rateNote: useKalman
        ? `Manual → 1 Hz ${label} + ${preference} Hz Kalman & IMU fusion`
        : `Manual → 1 Hz native ${label} (no interpolation)`,
    };
  }

  return {
    sampleRateHz: preference,
    sensorRateHz: preference,
    kalmanInterpolationEnabled: false,
    configurable: true,
    rateNote: `Manual → ${preference} Hz (${intervalMs} ms)`,
  };
}

export function getUserInitials(firstName: string, lastName: string): string {
  const f = firstName.trim().charAt(0).toUpperCase();
  const l = lastName.trim().charAt(0).toUpperCase();
  return `${f}${l}` || 'U';
}

export const GPS_ACCURACY_THRESHOLD_METERS = 10;
export const GPS_SIGNAL_TIMEOUT_MS = 5000;

export type TrackingSignalMode = 'gps' | 'ble_fallback' | 'gps_weak_no_ble';

export interface GpsSignalEvaluation {
  strong: boolean;
  reason: 'strong' | 'weak_accuracy' | 'missing_accuracy' | 'stale' | 'no_fix';
  accuracyMeters?: number;
  ageMs?: number;
}

/**
 * Evaluates whether a GPS fix is strong enough to be used as the primary tracking source:
 * must be fresh (<= 5s old by default) and strictly better than 10m accuracy (< 10m).
 */
export function evaluateGpsSignal(
  fix: { accuracyMeters?: number; recordedAt?: string } | null | undefined,
  nowMs: number = Date.now(),
  maxAccuracyMeters: number = GPS_ACCURACY_THRESHOLD_METERS,
  maxAgeMs: number = GPS_SIGNAL_TIMEOUT_MS,
): GpsSignalEvaluation {
  if (!fix) {
    return { strong: false, reason: 'no_fix' };
  }

  let ageMs: number | undefined;
  if (fix.recordedAt) {
    const parsedMs = new Date(fix.recordedAt).getTime();
    if (Number.isFinite(parsedMs)) {
      ageMs = Math.max(0, nowMs - parsedMs);
      if (ageMs > maxAgeMs) {
        return {
          strong: false,
          reason: 'stale',
          accuracyMeters: fix.accuracyMeters,
          ageMs,
        };
      }
    }
  }

  if (
    typeof fix.accuracyMeters !== 'number' ||
    !Number.isFinite(fix.accuracyMeters) ||
    fix.accuracyMeters <= 0
  ) {
    return { strong: false, reason: 'missing_accuracy', ageMs };
  }

  if (fix.accuracyMeters >= maxAccuracyMeters) {
    return {
      strong: false,
      reason: 'weak_accuracy',
      accuracyMeters: fix.accuracyMeters,
      ageMs,
    };
  }

  return {
    strong: true,
    reason: 'strong',
    accuracyMeters: fix.accuracyMeters,
    ageMs,
  };
}

export function shouldFallbackToBluetoothLe(
  gpsFix: { accuracyMeters?: number; recordedAt?: string } | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  return !evaluateGpsSignal(gpsFix, nowMs).strong;
}

export interface DeviceDetectionState {
  preference: PreferredTrackingDevice;
  sampleRateHz: number;
  connectedBleGnss?: { deviceId: string; deviceName: string } | null;
  wearOsAttached?: boolean;
  appleWatchAttached?: boolean;
  gpsSignal?: GpsSignalEvaluation | null;
}

/**
 * Resolves the active tracking device from the user's profile preference.
 * In 'auto' mode, uses GPS whenever GPS signal is strong (< 10m accuracy),
 * and automatically falls back to Bluetooth LE when GPS is weak (>= 10m) or unavailable.
 */
export function resolveActiveTrackingDevice(state: DeviceDetectionState): {
  device: ActiveDeviceMetadata;
  resolutionNote: string;
} {
  const {
    preference,
    sampleRateHz,
    connectedBleGnss,
    wearOsAttached,
    appleWatchAttached,
    gpsSignal,
  } = state;

  if (preference === 'auto') {
    const gpsIsStrong = Boolean(gpsSignal?.strong);
    const accuracySuffix =
      gpsSignal?.accuracyMeters !== undefined
        ? `${gpsSignal.accuracyMeters.toFixed(1)}m`
        : 'no fix';

    // Prefer GPS when signal is strong (better than 10 meter accuracy)
    if (gpsIsStrong) {
      if (wearOsAttached) {
        return {
          device: {
            deviceId: 'wearos-companion',
            deviceName: 'Wear OS Watch',
            sourceType: 'wear_os',
            protocol: 'wearable_data_layer',
            sampleRateHz,
          },
          resolutionNote: `Auto → Wear OS GPS (${accuracySuffix} < ${GPS_ACCURACY_THRESHOLD_METERS}m)`,
        };
      }
      if (appleWatchAttached) {
        return {
          device: {
            deviceId: 'apple-watch-companion',
            deviceName: 'Apple Watch',
            sourceType: 'apple_watch',
            protocol: 'watch_connectivity',
            sampleRateHz,
          },
          resolutionNote: `Auto → Apple Watch GPS (${accuracySuffix} < ${GPS_ACCURACY_THRESHOLD_METERS}m)`,
        };
      }
      return {
        device: {
          deviceId: 'phone-local-gps',
          deviceName: 'Phone GPS',
          sourceType: 'phone',
          protocol: 'device_gps',
          sampleRateHz,
        },
        resolutionNote: `Auto → Phone GPS (${accuracySuffix} < ${GPS_ACCURACY_THRESHOLD_METERS}m)`,
      };
    }

    // GPS signal is weak (>= 10m) or unavailable -> fallback to Bluetooth LE
    if (connectedBleGnss) {
      const reasonText =
        gpsSignal?.reason === 'weak_accuracy'
          ? `GPS weak: ${accuracySuffix} ≥ ${GPS_ACCURACY_THRESHOLD_METERS}m`
          : gpsSignal?.reason === 'stale'
            ? 'GPS signal lost'
            : `awaiting GPS < ${GPS_ACCURACY_THRESHOLD_METERS}m`;
      return {
        device: {
          deviceId: connectedBleGnss.deviceId,
          deviceName: connectedBleGnss.deviceName,
          sourceType: 'ble_gnss',
          protocol: 'nmea_ble',
          sampleRateHz,
        },
        resolutionNote: `Auto → Bluetooth LE Fallback (${connectedBleGnss.deviceName}; ${reasonText})`,
      };
    }
    if (wearOsAttached) {
      return {
        device: {
          deviceId: 'wearos-companion',
          deviceName: 'Wear OS Watch',
          sourceType: 'wear_os',
          protocol: 'wearable_data_layer',
          sampleRateHz,
        },
        resolutionNote: 'Auto → Wear OS Watch (GPS primary, BLE fallback ready)',
      };
    }
    if (appleWatchAttached) {
      return {
        device: {
          deviceId: 'apple-watch-companion',
          deviceName: 'Apple Watch',
          sourceType: 'apple_watch',
          protocol: 'watch_connectivity',
          sampleRateHz,
        },
        resolutionNote: 'Auto → Apple Watch (GPS primary, BLE fallback ready)',
      };
    }
    return {
      device: {
        deviceId: 'phone-local-gps',
        deviceName: 'Phone GPS',
        sourceType: 'phone',
        protocol: 'device_gps',
        sampleRateHz,
      },
      resolutionNote:
        gpsSignal && !gpsSignal.strong && gpsSignal.reason === 'weak_accuracy'
          ? `Auto → GPS weak (${accuracySuffix} ≥ ${GPS_ACCURACY_THRESHOLD_METERS}m; pair BLE for fallback)`
          : `Auto → Phone GPS (< ${GPS_ACCURACY_THRESHOLD_METERS}m primary, Bluetooth LE fallback)`,
    };
  }

  if (preference === 'ble_gnss') {
    return {
      device: {
        deviceId: connectedBleGnss?.deviceId ?? 'ble-gnss-unpaired',
        deviceName: connectedBleGnss?.deviceName ?? 'Bluetooth GNSS Receiver',
        sourceType: 'ble_gnss',
        protocol: 'nmea_ble',
        sampleRateHz,
      },
      resolutionNote: connectedBleGnss
        ? `Manual → ${connectedBleGnss.deviceName}`
        : 'Manual → Bluetooth GNSS (pair in Devices tab)',
    };
  }

  if (preference === 'wear_os') {
    return {
      device: {
        deviceId: 'wearos-companion',
        deviceName: 'Wear OS Watch',
        sourceType: 'wear_os',
        protocol: 'wearable_data_layer',
        sampleRateHz,
      },
      resolutionNote: 'Manual → Wear OS Watch',
    };
  }

  if (preference === 'apple_watch') {
    return {
      device: {
        deviceId: 'apple-watch-companion',
        deviceName: 'Apple Watch',
        sourceType: 'apple_watch',
        protocol: 'watch_connectivity',
        sampleRateHz,
      },
      resolutionNote: 'Manual → Apple Watch',
    };
  }

  return {
    device: {
      deviceId: 'phone-local-gps',
      deviceName: 'Phone GPS',
      sourceType: 'phone',
      protocol: 'device_gps',
      sampleRateHz,
    },
    resolutionNote: 'Manual → Phone GPS',
  };
}

/**
 * Validates YYYY-MM-DD format and ensures it represents an actual calendar date.
 */
export function parseDateOfBirth(dob: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function calculateAgeYears(dob: string, now: Date = new Date()): number | null {
  const parsed = parseDateOfBirth(dob);
  if (!parsed) return null;
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  const currentDay = now.getUTCDate();

  let age = currentYear - parsed.year;
  if (
    currentMonth < parsed.month ||
    (currentMonth === parsed.month && currentDay < parsed.day)
  ) {
    age -= 1;
  }
  return age;
}

export function isAtLeastAge(
  dob: string,
  minAge: number = MINIMUM_USER_AGE_YEARS,
  now: Date = new Date(),
): boolean {
  const age = calculateAgeYears(dob, now);
  return age !== null && age >= minAge && age <= 130;
}

export function formatSourceLabel(sourceType: DeviceSourceType): string {
  switch (sourceType) {
    case 'wear_os':
      return 'Wear OS Watch';
    case 'apple_watch':
      return 'Apple Watch';
    case 'ble_gnss':
    case 'ble_gps':
      return 'Bluetooth GNSS (NMEA)';
    case 'mqtt_tracker':
      return 'MQTT Tracker';
    case 'phone':
      return 'Phone GPS';
    case 'simulator':
      return 'GPS Simulator';
  }
}

export function hasSampleLocalCoords(sample?: {
  x?: number;
  y?: number;
  z?: number;
} | null): boolean {
  return Boolean(
    sample &&
      typeof sample.x === 'number' &&
      Number.isFinite(sample.x) &&
      typeof sample.y === 'number' &&
      Number.isFinite(sample.y) &&
      typeof sample.z === 'number' &&
      Number.isFinite(sample.z),
  );
}

/**
 * Formats an individual tracking point's origin for UI display
 * (e.g., `Kalman Filtered`, `GPS`, `UWB`, `BLE`, or device fallback).
 */
export function formatPointSourceLabel(
  source?: string | null,
  sourceType?: DeviceSourceType,
  hasLocalCoords = false,
): string {
  const norm = (source ?? '').trim().toLowerCase();
  switch (norm) {
    case 'kf':
    case 'kalman':
    case 'kalman_filter':
    case 'kalman_filtered':
      return 'Kalman Filtered';
    case 'gps':
    case 'gnss':
      return 'GPS';
    case 'uwb':
      return 'UWB';
    case 'ble':
    case 'ble_gnss':
    case 'ble_gps':
      return 'BLE';
    case 'wear_os':
      return 'Wear OS';
    case 'apple_watch':
      return 'Apple Watch';
    case 'phone':
      return 'Phone GPS';
    case 'mqtt':
    case 'mqtt_tracker':
      return 'MQTT Tracker';
    case 'simulator':
      return 'Simulator';
    default:
      if (norm) {
        if (norm.length <= 4) return norm.toUpperCase();
        return norm
          .replace(/[_-]+/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
      }
      if (hasLocalCoords) return 'UWB / Local 3D';
      switch (sourceType) {
        case 'ble_gnss':
        case 'ble_gps':
          return 'BLE';
        case 'wear_os':
          return 'Wear OS GPS';
        case 'apple_watch':
          return 'Apple Watch GPS';
        case 'phone':
          return 'GPS';
        case 'mqtt_tracker':
          return 'MQTT Tracker';
        case 'simulator':
          return 'Simulator';
        default:
          return 'Unknown';
      }
  }
}

export function formatPointSourceShortTag(
  source?: string | null,
  sourceType?: DeviceSourceType,
  hasLocalCoords = false,
): string {
  const norm = (source ?? '').trim().toLowerCase();
  if (norm === 'kf' || norm === 'kalman' || norm === 'kalman_filter' || norm === 'kalman_filtered') {
    return 'KF';
  }
  if (norm === 'gps' || norm === 'gnss' || norm === 'phone') return 'GPS';
  if (norm === 'uwb') return 'UWB';
  if (norm === 'ble' || norm === 'ble_gnss' || norm === 'ble_gps') return 'BLE';
  if (norm === 'wear_os' || norm === 'apple_watch') return 'WATCH';
  if (norm === 'simulator') return 'SIM';
  if (norm === 'mqtt' || norm === 'mqtt_tracker') return 'MQTT';
  if (norm) return norm.slice(0, 6).toUpperCase();
  if (hasLocalCoords) return 'XYZ';
  if (sourceType === 'ble_gnss' || sourceType === 'ble_gps') return 'BLE';
  if (sourceType === 'phone') return 'GPS';
  if (sourceType === 'wear_os' || sourceType === 'apple_watch') return 'WATCH';
  if (sourceType === 'simulator') return 'SIM';
  if (sourceType === 'mqtt_tracker') return 'MQTT';
  return 'SRC';
}

export function getPointSourceBadgeKind(
  source?: string | null,
  sourceType?: DeviceSourceType,
  hasLocalCoords = false,
): PointSourceBadgeKind {
  const norm = (source ?? '').trim().toLowerCase();
  if (norm === 'kf' || norm === 'kalman' || norm === 'kalman_filter' || norm === 'kalman_filtered') {
    return 'kf';
  }
  if (norm === 'uwb' || (!norm && hasLocalCoords)) return 'uwb';
  if (norm === 'gps' || norm === 'gnss' || norm === 'phone') return 'gps';
  if (norm === 'ble' || norm === 'ble_gnss' || norm === 'ble_gps') return 'ble';
  if (!norm) {
    if (sourceType === 'ble_gnss' || sourceType === 'ble_gps') return 'ble';
    if (sourceType === 'phone' || sourceType === 'wear_os' || sourceType === 'apple_watch') {
      return 'gps';
    }
  }
  return 'other';
}

export const ANONYMOUS_TRACKER_USER_PREFIX = 'tracker:';

export function toAnonymousTrackerUserId(trackerId: string): string {
  return `${ANONYMOUS_TRACKER_USER_PREFIX}${trackerId.trim()}`;
}

export function isAnonymousTrackerUserId(userId?: string | null): boolean {
  return Boolean(userId && userId.startsWith(ANONYMOUS_TRACKER_USER_PREFIX));
}

export function parseAnonymousTrackerId(userId?: string | null): string | null {
  if (!userId || !userId.startsWith(ANONYMOUS_TRACKER_USER_PREFIX)) return null;
  const parsed = userId.slice(ANONYMOUS_TRACKER_USER_PREFIX.length).trim();
  return parsed || null;
}

/**
 * Checks whether `userId` is eligible to claim anonymous tracker `trackerId` in `session`.
 * A user can only claim an unclaimed tracker if they are NOT already a participant
 * and have NOT already claimed another tracker in this event.
 */
export function canUserClaimTracker(
  session: TrackingSession,
  userId: string,
  trackerId: string,
): { allowed: boolean; reason?: string } {
  const claim = session.trackerClaims?.[trackerId];
  if (claim?.claimedByUserId) {
    return { allowed: false, reason: 'This tracker has already been claimed.' };
  }
  if (session.participantIds.includes(userId)) {
    return {
      allowed: false,
      reason: 'You are already a participant in this event.',
    };
  }
  const alreadyClaimedOther = Object.values(session.trackerClaims ?? {}).some(
    (c) => c.claimedByUserId === userId,
  );
  if (alreadyClaimedOther) {
    return {
      allowed: false,
      reason: 'You have already claimed a tracker for this event.',
    };
  }
  return { allowed: true };
}

export type MapLayerMode = 'positions' | 'track' | 'heatmap';

export const MAX_MAPPED_USERS = 10;
export const MAX_LIVE_POSITION_USERS = 20;
export const DEFAULT_SPEED_WINDOW_SECONDS = 3;
export const SPEED_WINDOW_OPTIONS: ReadonlyArray<number> = [3, 5, 10, 30, 60];

export const TRACK_COLORS: ReadonlyArray<string> = [
  '#38bdf8', // sky
  '#34d399', // emerald
  '#f59e0b', // amber
  '#f472b6', // pink
  '#a78bfa', // violet
  '#fb7185', // rose
  '#22d3ee', // cyan
  '#a3e635', // lime
  '#fb923c', // orange
  '#e879f9', // fuchsia
  '#60a5fa', // blue
  '#2dd4bf', // teal
  '#facc15', // yellow
  '#c084fc', // purple
  '#f87171', // red
  '#4ade80', // green
  '#818cf8', // indigo
  '#fda4af', // soft rose
  '#67e8f9', // light cyan
  '#fdba74', // soft orange
];

/**
 * Selects up to `maxUsers` (default 20) participants for the Live Positions map layer:
 * 1) The intersection of all participants and the active user's followed users first.
 * 2) Remaining participants ordered by their primary `userId` (effectively random),
 *    capped at `maxUsers`.
 */
export function selectPrioritizedLiveParticipants<T extends { userId: string }>(
  items: T[],
  followingUserIds: string[],
  maxUsers: number = MAX_LIVE_POSITION_USERS,
): T[] {
  const followingSet = new Set(followingUserIds);
  const followed = items
    .filter((item) => followingSet.has(item.userId))
    .sort((a, b) => a.userId.localeCompare(b.userId));
  const remaining = items
    .filter((item) => !followingSet.has(item.userId))
    .sort((a, b) => a.userId.localeCompare(b.userId));
  return [...followed, ...remaining].slice(0, maxUsers);
}

export interface SpeedWindowRow {
  recordedAt: string;
  offsetSeconds: number;
  speedMetersPerSec: number;
  headingDegrees: number | null;
  compassCardinal: string;
  latitude: number | null;
  longitude: number | null;
  x?: number;
  y?: number;
  z?: number;
  source?: string;
  sourceLabel: string;
  sourceShortTag: string;
  sourceBadge: PointSourceBadgeKind;
}

export interface SpeedWindowSummary {
  windowSeconds: number;
  rows: SpeedWindowRow[];
  currentSpeedMetersPerSec: number;
  averageSpeedMetersPerSec: number;
  maxSpeedMetersPerSec: number;
  currentHeadingDegrees: number | null;
  currentCompassCardinal: string;
}

export interface HeatmapCell {
  latitude: number;
  longitude: number;
  count: number;
  intensity: number; // 0..1 normalized brightness
  userIds: string[];
}

const EARTH_RADIUS_METERS = 6371000;

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Computes initial forward compass azimuth in degrees (0 = North, 90 = East, 180 = South, 270 = West).
 */
export function computeCompassBearingDegrees(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number | null {
  if (Math.abs(lat2 - lat1) < 1e-9 && Math.abs(lon2 - lon1) < 1e-9) {
    return null;
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lon2 - lon1);

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const theta = Math.atan2(y, x);
  return ((theta * 180) / Math.PI + 360) % 360;
}

export function degreesToCompassCardinal(degrees: number | null): string {
  if (degrees === null || !Number.isFinite(degrees)) return '--';
  const normalized = ((degrees % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(normalized / 45) % 8;
  return dirs[idx];
}

/**
 * Computes speed and compass direction telemetry over the trailing `windowSeconds`
 * ending at `cursorTimestampMs` (defaults to 3 seconds). Derives speed and bearing
 * from consecutive GPS coordinates whenever explicit device values are absent.
 */
export function computeSpeedWindow(
  samples: PositionHistorySample[],
  cursorTimestampMs: number | null,
  windowSeconds: number = DEFAULT_SPEED_WINDOW_SECONDS,
): SpeedWindowSummary {
  const safeWindow = Math.max(1, Math.min(300, Math.round(windowSeconds)));
  if (samples.length === 0) {
    return {
      windowSeconds: safeWindow,
      rows: [],
      currentSpeedMetersPerSec: 0,
      averageSpeedMetersPerSec: 0,
      maxSpeedMetersPerSec: 0,
      currentHeadingDegrees: null,
      currentCompassCardinal: '--',
    };
  }

  const times = samples.map((s) => new Date(s.recordedAt).getTime());
  const effectiveCursorMs =
    cursorTimestampMs !== null ? cursorTimestampMs : times[times.length - 1];
  const windowStartMs = effectiveCursorMs - safeWindow * 1000;

  let endIdx = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (times[i] <= effectiveCursorMs) {
      endIdx = i;
    } else {
      break;
    }
  }
  if (endIdx < 0) endIdx = 0;

  const rows: SpeedWindowRow[] = [];
  for (let i = 0; i <= endIdx; i += 1) {
    const t = times[i];
    if (t < windowStartMs && i !== endIdx) continue;

    const sample = samples[i];
    const hasGeo = Boolean(sample.location?.coordinates);
    const lon = hasGeo ? sample.location!.coordinates[0] : null;
    const lat = hasGeo ? sample.location!.coordinates[1] : null;
    const hasLocal = hasSampleLocalCoords(sample);
    const prev = i > 0 ? samples[i - 1] : null;
    const prevTime = i > 0 ? times[i - 1] : null;

    let speed = sample.speedMetersPerSec;
    let heading: number | null =
      sample.headingDegrees !== undefined && Number.isFinite(sample.headingDegrees)
        ? ((sample.headingDegrees % 360) + 360) % 360
        : null;

    if (prev && prevTime !== null) {
      const dtSec = (t - prevTime) / 1000;
      if (hasGeo && prev.location?.coordinates) {
        const [pLon, pLat] = prev.location.coordinates;
        if (speed === undefined || !Number.isFinite(speed)) {
          if (dtSec > 0.01) {
            const dist = haversineDistanceMeters(pLat, pLon, lat!, lon!);
            speed = dist / dtSec;
          } else {
            speed = 0;
          }
        }
        if (heading === null) {
          heading = computeCompassBearingDegrees(pLat, pLon, lat!, lon!);
        }
      } else if (hasLocal && hasSampleLocalCoords(prev)) {
        const dx = sample.x! - prev.x!;
        const dy = sample.y! - prev.y!;
        const dz = sample.z! - prev.z!;
        if (speed === undefined || !Number.isFinite(speed)) {
          speed = dtSec > 0.01 ? Math.hypot(dx, dy, dz) / dtSec : 0;
        }
        if (heading === null && (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6)) {
          heading = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
        }
      }
    }

    const finalSpeed =
      speed !== undefined && Number.isFinite(speed) && speed >= 0 ? speed : 0;

    rows.push({
      recordedAt: sample.recordedAt,
      offsetSeconds: Math.round(((t - effectiveCursorMs) / 1000) * 10) / 10,
      speedMetersPerSec: Math.round(finalSpeed * 100) / 100,
      headingDegrees: heading !== null ? Math.round(heading) : null,
      compassCardinal: degreesToCompassCardinal(heading),
      latitude: lat,
      longitude: lon,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      source: sample.source,
      sourceLabel: formatPointSourceLabel(sample.source, sample.sourceType, hasLocal),
      sourceShortTag: formatPointSourceShortTag(sample.source, sample.sourceType, hasLocal),
      sourceBadge: getPointSourceBadgeKind(sample.source, sample.sourceType, hasLocal),
    });
  }

  const latestRow = rows[rows.length - 1];
  const speeds = rows.map((r) => r.speedMetersPerSec);
  const sum = speeds.reduce((acc, s) => acc + s, 0);
  const maxSpeed = speeds.length > 0 ? Math.max(...speeds) : 0;
  const avgSpeed = speeds.length > 0 ? sum / speeds.length : 0;

  let currentHeading = latestRow?.headingDegrees ?? null;
  if (currentHeading === null) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].headingDegrees !== null) {
        currentHeading = rows[i].headingDegrees;
        break;
      }
    }
  }

  return {
    windowSeconds: safeWindow,
    rows,
    currentSpeedMetersPerSec: latestRow?.speedMetersPerSec ?? 0,
    averageSpeedMetersPerSec: Math.round(avgSpeed * 100) / 100,
    maxSpeedMetersPerSec: Math.round(maxSpeed * 100) / 100,
    currentHeadingDegrees: currentHeading,
    currentCompassCardinal: degreesToCompassCardinal(currentHeading),
  };
}

/**
 * Aggregates all coordinates from visible tracks (capped at MAX_MAPPED_USERS) into
 * spatial density cells so frequently visited points render brighter on the heat graph.
 */
export function buildTrackHeatmapCells(
  tracks: SessionParticipantTrack[],
  cellSizeMeters = 10,
): HeatmapCell[] {
  const cappedTracks = tracks.slice(0, MAX_MAPPED_USERS);
  const metersPerDegLat = 111320;
  const latStep = cellSizeMeters / metersPerDegLat;

  const buckets = new Map<
    string,
    { latSum: number; lonSum: number; count: number; userIds: Set<string> }
  >();

  for (const track of cappedTracks) {
    for (const sample of track.samples) {
      if (!sample.location?.coordinates) continue;
      const [lon, lat] = sample.location.coordinates;
      const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
      const lonStep = cellSizeMeters / (metersPerDegLat * cosLat);

      const latIdx = Math.floor(lat / latStep);
      const lonIdx = Math.floor(lon / lonStep);
      const key = `${latIdx}:${lonIdx}`;

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { latSum: 0, lonSum: 0, count: 0, userIds: new Set() };
        buckets.set(key, bucket);
      }
      bucket.latSum += lat;
      bucket.lonSum += lon;
      bucket.count += 1;
      bucket.userIds.add(track.userId);
    }
  }

  let maxCount = 1;
  for (const b of buckets.values()) {
    if (b.count > maxCount) maxCount = b.count;
  }

  const cells: HeatmapCell[] = [];
  for (const b of buckets.values()) {
    // Logarithmic brightness curve makes frequently revisited points glow clearly brighter
    const intensity =
      maxCount <= 1
        ? 0.55
        : Math.min(1, 0.25 + 0.75 * (Math.log1p(b.count) / Math.log1p(maxCount)));
    cells.push({
      latitude: b.latSum / b.count,
      longitude: b.lonSum / b.count,
      count: b.count,
      intensity: Math.round(intensity * 1000) / 1000,
      userIds: Array.from(b.userIds),
    });
  }

  // Sort coolest to hottest so brighter hot spots paint on top
  cells.sort((a, b) => a.intensity - b.intensity);
  return cells;
}

/**
 * Maps a 0..1 heatmap intensity into a bright thermal RGBA palette
 * (cool deep cyan -> emerald -> bright yellow -> glowing orange-white core).
 */
export function heatmapIntensityToColor(intensity: number): {
  stroke: string;
  fill: string;
  core: string;
} {
  const t = Math.min(1, Math.max(0, intensity));
  if (t < 0.35) {
    return {
      stroke: 'rgba(56, 189, 248, 0.45)',
      fill: 'rgba(14, 165, 233, 0.28)',
      core: 'rgba(125, 211, 252, 0.55)',
    };
  }
  if (t < 0.65) {
    return {
      stroke: 'rgba(52, 211, 153, 0.6)',
      fill: 'rgba(16, 185, 129, 0.38)',
      core: 'rgba(167, 243, 208, 0.72)',
    };
  }
  if (t < 0.85) {
    return {
      stroke: 'rgba(250, 204, 21, 0.75)',
      fill: 'rgba(245, 158, 11, 0.5)',
      core: 'rgba(254, 240, 138, 0.88)',
    };
  }
  return {
    stroke: 'rgba(251, 146, 60, 0.9)',
    fill: 'rgba(249, 115, 22, 0.62)',
    core: 'rgba(255, 251, 235, 0.96)',
  };
}

export interface UpstreamTlsPolicyInput {
  url: string;
  productionMode: boolean;
  caCertPath?: string;
}

export interface UpstreamTlsPolicy {
  url: string;
  protocol: string;
  isTls: boolean;
  productionMode: boolean;
  rejectUnauthorized: boolean;
  caCertPath?: string;
}

/**
 * Resolves the TLS verification policy for central-receiver / MQTT-bridge
 * connections to the upstream Tracker backend:
 * - In production mode (`PRODUCTION_MODE=true`): requires a TLS endpoint (`wss:` / `mqtts:` / `https:`)
 *   and strict certificate validation (`rejectUnauthorized: true`).
 * - Outside production (`PRODUCTION_MODE=false`): allows untrusted/self-signed
 *   certificates (`rejectUnauthorized: false`) while still supporting custom CA certs.
 */
export function resolveUpstreamTlsPolicy(
  input: UpstreamTlsPolicyInput,
): UpstreamTlsPolicy {
  const trimmed = input.url.trim();
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid upstream URL "${input.url}".`);
  }
  const protocol = `${match[1].toLowerCase()}:`;
  const isTls =
    protocol === 'wss:' || protocol === 'mqtts:' || protocol === 'https:';

  if (input.productionMode && !isTls) {
    throw new Error(
      `PRODUCTION_MODE requires a TLS upstream URL (wss:// or mqtts://), got "${input.url}".`,
    );
  }

  return {
    url: trimmed,
    protocol,
    isTls,
    productionMode: input.productionMode,
    rejectUnauthorized: input.productionMode,
    caCertPath: input.caCertPath?.trim() || undefined,
  };
}

export const DEFAULT_SHARE_LINK_EXPIRY_MINUTES = 120; // 2 hours
export const MIN_SHARE_LINK_EXPIRY_MINUTES = 5;
export const MAX_SHARE_LINK_EXPIRY_MINUTES = 10080; // 7 days
export const SPRINT_INTERVAL_SECONDS = 3;
export const MOVING_SPEED_THRESHOLD_MPS = 0.5;

export type ShareLinkAccessMode = 'fan' | 'kiosk' | 'scoreboard' | 'spectator';

export type ScoreboardSportKind = 'team' | 'racing';
export type ScoreboardTeamSide = 'home' | 'away';

export interface ScoreboardPointAction {
  points: number;
  label: string;
  shortLabel: string;
}

export interface SportScoreboardPreset {
  sport: ActivityType;
  mode: ScoreboardSportKind;
  sportLabel: string;
  unitLabel: string;
  periods: string[];
  defaultPeriod: string;
  actions: ScoreboardPointAction[];
}

export interface ScoreboardPointEvent {
  id: string;
  team: ScoreboardTeamSide;
  points: number;
  label: string;
  period?: string;
  timestamp: string;
  /** Ordered participant IDs: index 0 receives the points (scorer), indices 1+ receive assists. */
  participantIds: string[];
  scorerUserId?: string;
  assistUserIds?: string[];
}

export interface RacePositionChangeEvent {
  id: string;
  timestamp: string;
  participantId: string;
  participantName: string;
  fromPosition: number;
  toPosition: number;
  overtakenParticipantId?: string;
  overtakenParticipantName?: string;
}

export interface SessionScoreboard {
  mode: ScoreboardSportKind;
  sport: ActivityType;
  homeTeamName: string;
  awayTeamName: string;
  homeScore: number;
  awayScore: number;
  period: string;
  pointLog: ScoreboardPointEvent[];
  /** Ordered list of participant userIds (index 0 = 1st place) for racing sports. */
  raceOrder: string[];
  racePositionLog: RacePositionChangeEvent[];
  revision: number;
  updatedAt?: string;
}

export type ScoreboardMutationRequest =
  | {
      action: 'add_point';
      team: ScoreboardTeamSide;
      points: number;
      label: string;
      period?: string;
      participantIds?: string[];
    }
  | {
      action: 'update_point_participants';
      eventId: string;
      participantIds: string[];
    }
  | {
      action: 'update_point_timestamp';
      eventId: string;
      timestamp: string;
      period?: string;
    }
  | {
      action: 'remove_point';
      eventId: string;
    }
  | {
      action: 'update_meta';
      homeTeamName?: string;
      awayTeamName?: string;
      period?: string;
    }
  | {
      action: 'set_race_order';
      raceOrder: string[];
      movedParticipantId?: string;
      movedParticipantName?: string;
      fromPosition?: number;
      toPosition?: number;
      overtakenParticipantId?: string;
      overtakenParticipantName?: string;
    }
  | {
      action: 'remove_race_log';
      eventId: string;
    }
  | {
      action: 'update_race_log_participant';
      eventId: string;
      participantId: string;
      participantName: string;
    }
  | {
      action: 'update_race_log_timestamp';
      eventId: string;
      timestamp: string;
    }
  | {
      action: 'reset_race_order';
      raceOrder: string[];
    };

export function isRacingActivityType(activityType: ActivityType): boolean {
  return (
    activityType === 'running' ||
    activityType === 'walking' ||
    activityType === 'cycling' ||
    activityType === 'skiing' ||
    activityType === 'hiking'
  );
}

export function getSportScoreboardPreset(
  activityType: ActivityType,
): SportScoreboardPreset {
  switch (activityType) {
    case 'soccer':
      return {
        sport: 'soccer',
        mode: 'team',
        sportLabel: 'Soccer',
        unitLabel: 'Goals',
        periods: ['1st Half', '2nd Half', 'ET', 'PK', 'Final'],
        defaultPeriod: '1st Half',
        actions: [{ points: 1, label: 'Goal', shortLabel: '+1 Goal' }],
      };
    case 'football':
      return {
        sport: 'football',
        mode: 'team',
        sportLabel: 'Football',
        unitLabel: 'Points',
        periods: ['Q1', 'Q2', 'Q3', 'Q4', 'OT', 'Final'],
        defaultPeriod: 'Q1',
        actions: [
          { points: 6, label: 'Touchdown', shortLabel: '+6 TD' },
          { points: 1, label: 'Extra Point', shortLabel: '+1 XP' },
          { points: 2, label: '2-Pt Conv', shortLabel: '+2 2PT' },
          { points: 3, label: 'Field Goal', shortLabel: '+3 FG' },
          { points: 2, label: 'Safety', shortLabel: '+2 Safety' },
        ],
      };
    case 'running':
    case 'walking':
    case 'cycling':
    case 'skiing':
    case 'hiking': {
      const labelMap: Record<
        'running' | 'walking' | 'cycling' | 'skiing' | 'hiking',
        string
      > = {
        running: 'Running Race',
        walking: 'Walking Race',
        cycling: 'Cycling Race',
        skiing: 'Skiing Race',
        hiking: 'Trail Race',
      };
      return {
        sport: activityType,
        mode: 'racing',
        sportLabel: labelMap[activityType],
        unitLabel: 'Position',
        periods: ['Start', 'In Progress', 'Final Lap', 'Finished'],
        defaultPeriod: 'In Progress',
        actions: [],
      };
    }
    default:
      return {
        sport: 'other',
        mode: 'team',
        sportLabel: 'Match',
        unitLabel: 'Points',
        periods: ['P1', 'P2', 'P3', 'OT', 'Final'],
        defaultPeriod: 'P1',
        actions: [
          { points: 1, label: 'Point', shortLabel: '+1' },
          { points: 2, label: '2 Points', shortLabel: '+2' },
          { points: 3, label: '3 Points', shortLabel: '+3' },
        ],
      };
  }
}

export function createInitialScoreboard(
  activityType: ActivityType,
  initialRaceOrder: string[] = [],
): SessionScoreboard {
  const preset = getSportScoreboardPreset(activityType);
  return {
    mode: preset.mode,
    sport: activityType,
    homeTeamName: 'Home',
    awayTeamName: 'Away',
    homeScore: 0,
    awayScore: 0,
    period: preset.defaultPeriod,
    pointLog: [],
    raceOrder: Array.from(new Set(initialRaceOrder)),
    racePositionLog: [],
    revision: 0,
  };
}

export function hasActiveScoreboard(
  scoreboard?: SessionScoreboard | null,
): boolean {
  if (!scoreboard) return false;
  return Boolean(
    scoreboard.revision > 0 ||
      scoreboard.updatedAt ||
      scoreboard.pointLog.length > 0 ||
      scoreboard.racePositionLog.length > 0 ||
      scoreboard.raceOrder.length > 0,
  );
}

/**
 * Pure deterministic scoreboard state reducer used by both the collaborative
 * scorebug client (for direct MQTT publishing) and the backend API fallback.
 */
export function applyLocalScoreboardMutation(
  current: SessionScoreboard,
  mutation: ScoreboardMutationRequest,
  nowIso: string = new Date().toISOString(),
): SessionScoreboard {
  const base: SessionScoreboard = {
    ...current,
    pointLog: [...(current.pointLog ?? [])],
    raceOrder: [...(current.raceOrder ?? [])],
    racePositionLog: [...(current.racePositionLog ?? [])],
  };

  const generateId = (): string => {
    const g = globalThis as { crypto?: { randomUUID?: () => string } };
    if (typeof g.crypto?.randomUUID === 'function') {
      return g.crypto.randomUUID();
    }
    return `sb-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  };

  const dedupePreserveOrder = (ids: string[] | undefined): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of ids ?? []) {
      const clean = raw.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  };

  const recomputeTeamScores = () => {
    let home = 0;
    let away = 0;
    for (const ev of base.pointLog) {
      if (ev.team === 'home') home += ev.points;
      else if (ev.team === 'away') away += ev.points;
    }
    base.homeScore = home;
    base.awayScore = away;
  };

  switch (mutation.action) {
    case 'add_point': {
      const pts = Math.max(1, Math.min(100, Math.round(mutation.points)));
      const pIds = dedupePreserveOrder(mutation.participantIds);
      const ev: ScoreboardPointEvent = {
        id: generateId(),
        team: mutation.team === 'away' ? 'away' : 'home',
        points: pts,
        label: mutation.label.trim().slice(0, 60) || `+${pts}`,
        period: mutation.period?.trim().slice(0, 40) || base.period,
        timestamp: nowIso,
        participantIds: pIds,
        scorerUserId: pIds[0],
        assistUserIds: pIds.slice(1),
      };
      base.pointLog.push(ev);
      recomputeTeamScores();
      break;
    }

    case 'update_point_participants': {
      const idx = base.pointLog.findIndex((e) => e.id === mutation.eventId);
      if (idx >= 0) {
        const pIds = dedupePreserveOrder(mutation.participantIds);
        base.pointLog[idx] = {
          ...base.pointLog[idx],
          participantIds: pIds,
          scorerUserId: pIds[0],
          assistUserIds: pIds.slice(1),
        };
      }
      break;
    }

    case 'update_point_timestamp': {
      const idx = base.pointLog.findIndex((e) => e.id === mutation.eventId);
      if (idx >= 0) {
        const parsedMs = Date.parse(mutation.timestamp);
        if (Number.isFinite(parsedMs)) {
          const nextIso = new Date(parsedMs).toISOString();
          base.pointLog[idx] = {
            ...base.pointLog[idx],
            timestamp: nextIso,
            period:
              typeof mutation.period === 'string' && mutation.period.trim()
                ? mutation.period.trim().slice(0, 40)
                : base.pointLog[idx].period,
          };
          base.pointLog.sort(
            (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
          );
        }
      }
      break;
    }

    case 'remove_point': {
      base.pointLog = base.pointLog.filter((e) => e.id !== mutation.eventId);
      recomputeTeamScores();
      break;
    }

    case 'update_meta': {
      if (typeof mutation.homeTeamName === 'string' && mutation.homeTeamName.trim()) {
        base.homeTeamName = mutation.homeTeamName.trim().slice(0, 40);
      }
      if (typeof mutation.awayTeamName === 'string' && mutation.awayTeamName.trim()) {
        base.awayTeamName = mutation.awayTeamName.trim().slice(0, 40);
      }
      if (typeof mutation.period === 'string' && mutation.period.trim()) {
        base.period = mutation.period.trim().slice(0, 40);
      }
      break;
    }

    case 'set_race_order': {
      base.raceOrder = dedupePreserveOrder(mutation.raceOrder);
      if (
        mutation.movedParticipantId &&
        typeof mutation.fromPosition === 'number' &&
        typeof mutation.toPosition === 'number' &&
        mutation.fromPosition !== mutation.toPosition
      ) {
        const logItem: RacePositionChangeEvent = {
          id: generateId(),
          timestamp: nowIso,
          participantId: mutation.movedParticipantId,
          participantName:
            mutation.movedParticipantName?.trim().slice(0, 80) ||
            mutation.movedParticipantId,
          fromPosition: Math.max(1, Math.round(mutation.fromPosition)),
          toPosition: Math.max(1, Math.round(mutation.toPosition)),
          overtakenParticipantId: mutation.overtakenParticipantId,
          overtakenParticipantName: mutation.overtakenParticipantName?.trim().slice(0, 80),
        };
        base.racePositionLog.push(logItem);
      }
      break;
    }

    case 'remove_race_log': {
      base.racePositionLog = base.racePositionLog.filter(
        (e) => e.id !== mutation.eventId,
      );
      break;
    }

    case 'update_race_log_participant': {
      const idx = base.racePositionLog.findIndex((e) => e.id === mutation.eventId);
      if (idx >= 0) {
        base.racePositionLog[idx] = {
          ...base.racePositionLog[idx],
          participantId: mutation.participantId.trim(),
          participantName:
            mutation.participantName.trim().slice(0, 80) ||
            mutation.participantId.trim(),
        };
      }
      break;
    }

    case 'update_race_log_timestamp': {
      const idx = base.racePositionLog.findIndex((e) => e.id === mutation.eventId);
      if (idx >= 0) {
        const parsedMs = Date.parse(mutation.timestamp);
        if (Number.isFinite(parsedMs)) {
          base.racePositionLog[idx] = {
            ...base.racePositionLog[idx],
            timestamp: new Date(parsedMs).toISOString(),
          };
          base.racePositionLog.sort(
            (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
          );
        }
      }
      break;
    }

    case 'reset_race_order': {
      base.raceOrder = dedupePreserveOrder(mutation.raceOrder);
      break;
    }
  }

  base.revision = (base.revision ?? 0) + 1;
  base.updatedAt = nowIso;
  return base;
}

export interface PlayerScoreTally {
  userId: string;
  points: number;
  scoringEvents: number;
  assists: number;
}

export function computePlayerScoreTallies(
  pointLog: ScoreboardPointEvent[],
): Record<string, PlayerScoreTally> {
  const map: Record<string, PlayerScoreTally> = {};
  const ensure = (uid: string) => {
    if (!map[uid]) {
      map[uid] = { userId: uid, points: 0, scoringEvents: 0, assists: 0 };
    }
    return map[uid];
  };
  for (const ev of pointLog) {
    const ids = ev.participantIds ?? [];
    if (ids.length === 0) continue;
    const scorer = ensure(ids[0]);
    scorer.points += ev.points;
    scorer.scoringEvents += 1;
    for (let i = 1; i < ids.length; i += 1) {
      const assister = ensure(ids[i]);
      assister.assists += 1;
    }
  }
  return map;
}

export interface SessionShareLink {
  id: string;
  sessionId: string;
  token: string;
  accessMode: ShareLinkAccessMode;
  shareUrl: string;
  createdByUserId: string;
  createdByDisplayName: string;
  expiresInMinutes: number;
  expiresAt: string;
  createdAt: string;
  revokedAt?: string;
  active: boolean;
}

export interface CreateSessionShareLinkRequest {
  /** Duration in minutes until link expires (defaults to 120 = 2 hours). */
  expiresInMinutes?: number;
  /** 'fan' (scrollable map/roster), 'kiosk' (zero-scroll 3-col), or 'scoreboard' (private collaborative). */
  accessMode?: ShareLinkAccessMode;
}

export interface PublicShareSessionSummary {
  id: string;
  ownerUserId: string;
  ownerDisplayName: string;
  locationName: string;
  activityType: ActivityType;
  visibility: SessionVisibility;
  status: SessionStatus;
  sampleRateHz: number;
  deviceMetadata: ActiveDeviceMetadata;
  participantIds: string[];
  scheduledStartAt?: string;
  scheduledEndAt?: string;
  /** Optional early notification lead time in minutes (5, 15, 30, or 60) that also extends the tracking window start earlier while keeping scheduledStartAt as the game start time. */
  earlyNotificationMinutes?: EarlyNotificationMinutes;
  startedAt: string;
  endedAt?: string;
  scoreboard?: SessionScoreboard;
  updatedAt: string;
}

export interface PublicShareParticipantSummary {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  isHost: boolean;
  isAnonymousTracker: boolean;
  trackerId?: string;
  deviceName?: string;
  sourceType?: DeviceSourceType;
  sampleCount: number;
  latestRecordedAt?: string;
  latestLatitude?: number;
  latestLongitude?: number;
  latestAltitudeMeters?: number;
  latestSourceLabel?: string;
  currentSpeedMps: number;
  liveSprint3sSpeedMps: number;
  bestSprint3sSpeedMps: number;
  distanceMeters: number;
  movingPaceMps: number;
  movingDurationSec: number;
  idleDurationSec: number;
  totalDurationSec: number;
  isCurrentlyMoving: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  isAnonymousTracker: boolean;
  trackerId?: string;
  value: number;
  unit: string;
  /** Floating-point metric formatted strictly to 2 decimal places */
  formattedValue: string;
}

export interface SessionLeaderboardMetrics {
  sprintIntervalSeconds: number;
  movingSpeedThresholdMps: number;
  fastestSprint3s: LeaderboardEntry[];
  longestDistance: LeaderboardEntry[];
  fastestMovingPace: LeaderboardEntry[];
  participants: Record<string, PublicShareParticipantSummary>;
}

export interface PublicSessionShareResponse {
  shareLink: SessionShareLink;
  session: PublicShareSessionSummary;
  tracks: SessionParticipantTrack[];
  serverTime: string;
}

const MAX_CONTINUOUS_SEGMENT_GAP_SEC = 15;
const MAX_PLAUSIBLE_SPEED_MPS = 45; // ~162 km/h sanity cap against GPS teleports

function computeSegmentDistanceMeters(
  prev: PositionHistorySample,
  curr: PositionHistorySample,
  dtSec: number,
): number {
  if (prev.location?.coordinates && curr.location?.coordinates) {
    const [pLon, pLat] = prev.location.coordinates;
    const [cLon, cLat] = curr.location.coordinates;
    return haversineDistanceMeters(pLat, pLon, cLat, cLon);
  }
  if (hasSampleLocalCoords(prev) && hasSampleLocalCoords(curr)) {
    const dx = curr.x! - prev.x!;
    const dy = curr.y! - prev.y!;
    const dz = curr.z! - prev.z!;
    return Math.hypot(dx, dy, dz);
  }
  if (
    typeof curr.speedMetersPerSec === 'number' &&
    Number.isFinite(curr.speedMetersPerSec) &&
    curr.speedMetersPerSec >= 0
  ) {
    return curr.speedMetersPerSec * dtSec;
  }
  return 0;
}

/**
 * Computes gamified leaderboard metrics for all participants in a tracking session:
 *  1. Fastest Sprint (3-second interval) — peak speed over a sliding 3s window (m/s).
 *  2. Longest Distance Travelled — cumulative valid distance (m or km).
 *  3. Fastest Moving Pace — average speed while moving (segments >= 0.5 m/s),
 *     ignoring stationary/idle periods and signal gaps (m/s).
 *
 * Returns Top 3 ranked entries per widget with 2-decimal formatted floating-point strings,
 * plus full per-participant summary cards.
 */
export function computeSessionLeaderboardMetrics(
  tracks: SessionParticipantTrack[],
  hostUserId?: string,
  options?: {
    sprintIntervalSeconds?: number;
    movingSpeedThresholdMps?: number;
    topN?: number;
  },
): SessionLeaderboardMetrics {
  const sprintSec = options?.sprintIntervalSeconds ?? SPRINT_INTERVAL_SECONDS;
  const sprintMs = sprintSec * 1000;
  const minSprintWindowMs = Math.max(1000, sprintMs - 500);
  const maxSprintWindowMs = sprintMs + 3000;
  const movingThreshold =
    options?.movingSpeedThresholdMps ?? MOVING_SPEED_THRESHOLD_MPS;
  const topN = options?.topN ?? 3;

  const participants: Record<string, PublicShareParticipantSummary> = {};
  const summaryList: PublicShareParticipantSummary[] = [];

  for (const track of tracks) {
    const samples = track.samples;
    const n = samples.length;
    const times = samples.map((s) => new Date(s.recordedAt).getTime());

    let totalDistanceMeters = 0;
    let movingDistanceMeters = 0;
    let movingDurationSec = 0;
    let idleDurationSec = 0;
    let bestSprint3sSpeedMps = 0;
    let fallbackMaxSegSpeedMps = 0;
    let currentSpeedMps = 0;
    let liveSprint3sSpeedMps = 0;

    // Prefix sums reset on signal gaps (> MAX_CONTINUOUS_SEGMENT_GAP_SEC)
    const cumDist = new Float64Array(n);
    const runStart = new Int32Array(n);
    if (n > 0) {
      cumDist[0] = 0;
      runStart[0] = 0;
    }

    for (let i = 1; i < n; i += 1) {
      const dtMs = times[i] - times[i - 1];
      const dtSec = dtMs / 1000;
      if (dtSec <= 0.005) {
        cumDist[i] = cumDist[i - 1];
        runStart[i] = runStart[i - 1];
        continue;
      }

      if (dtSec > MAX_CONTINUOUS_SEGMENT_GAP_SEC) {
        // Large gap treated as idle/paused break between contiguous runs
        idleDurationSec += dtSec;
        cumDist[i] = 0;
        runStart[i] = i;
        continue;
      }

      let segDist = computeSegmentDistanceMeters(samples[i - 1], samples[i], dtSec);
      let segSpeed = segDist / dtSec;

      if (!Number.isFinite(segSpeed) || segSpeed > MAX_PLAUSIBLE_SPEED_MPS) {
        // Ignore implausible GPS teleport spikes
        segDist = 0;
        segSpeed = 0;
      }

      totalDistanceMeters += segDist;
      cumDist[i] = cumDist[i - 1] + segDist;
      runStart[i] = runStart[i - 1];

      if (segSpeed > fallbackMaxSegSpeedMps) {
        fallbackMaxSegSpeedMps = segSpeed;
      }

      if (segSpeed >= movingThreshold) {
        movingDistanceMeters += segDist;
        movingDurationSec += dtSec;
      } else {
        idleDurationSec += dtSec;
      }

      if (i === n - 1) {
        currentSpeedMps = segSpeed;
      }
    }

    // Two-pointer sliding 3-second sprint window within each contiguous run
    let left = 0;
    for (let right = 1; right < n; right += 1) {
      if (runStart[right] > left) {
        left = runStart[right];
      }
      while (left + 1 < right && times[right] - times[left + 1] >= sprintMs) {
        left += 1;
      }
      const spanMs = times[right] - times[left];
      if (spanMs >= minSprintWindowMs && spanMs <= maxSprintWindowMs) {
        const windowDist = cumDist[right] - cumDist[left];
        const windowSpeed = windowDist / (spanMs / 1000);
        if (
          Number.isFinite(windowSpeed) &&
          windowSpeed <= MAX_PLAUSIBLE_SPEED_MPS &&
          windowSpeed > bestSprint3sSpeedMps
        ) {
          bestSprint3sSpeedMps = windowSpeed;
        }
      }
    }

    // Live trailing 3-second sprint speed at the end of the track
    if (n >= 2) {
      const lastIdx = n - 1;
      const runBegin = runStart[lastIdx];
      let trailLeft = lastIdx - 1;
      while (
        trailLeft > runBegin &&
        times[lastIdx] - times[trailLeft] < sprintMs
      ) {
        trailLeft -= 1;
      }
      const trailSpanMs = times[lastIdx] - times[trailLeft];
      if (trailSpanMs > 50 && trailSpanMs <= maxSprintWindowMs) {
        const trailSpeed =
          (cumDist[lastIdx] - cumDist[trailLeft]) / (trailSpanMs / 1000);
        if (Number.isFinite(trailSpeed) && trailSpeed <= MAX_PLAUSIBLE_SPEED_MPS) {
          liveSprint3sSpeedMps = trailSpeed;
        }
      }
    }

    if (bestSprint3sSpeedMps === 0 && fallbackMaxSegSpeedMps > 0) {
      bestSprint3sSpeedMps = fallbackMaxSegSpeedMps;
    }

    // If single sample with explicit reported speed
    if (n === 1 && typeof samples[0].speedMetersPerSec === 'number') {
      const s = Math.max(0, samples[0].speedMetersPerSec);
      currentSpeedMps = s;
      bestSprint3sSpeedMps = s;
      liveSprint3sSpeedMps = s;
    }

    const movingPaceMps =
      movingDurationSec > 0 ? movingDistanceMeters / movingDurationSec : 0;
    const totalDurationSec =
      n >= 2 ? Math.max(0, (times[n - 1] - times[0]) / 1000) : 0;

    const latest = n > 0 ? samples[n - 1] : undefined;
    const hasLocal = latest ? hasSampleLocalCoords(latest) : false;

    const summary: PublicShareParticipantSummary = {
      userId: track.userId,
      firstName: track.firstName,
      lastName: track.lastName,
      displayName: track.displayName,
      isHost: Boolean(hostUserId && track.userId === hostUserId),
      isAnonymousTracker: Boolean(track.isAnonymousTracker),
      trackerId: track.trackerId,
      deviceName: track.deviceName,
      sourceType: track.sourceType,
      sampleCount: n,
      latestRecordedAt: latest?.recordedAt,
      latestLatitude: latest?.location?.coordinates?.[1],
      latestLongitude: latest?.location?.coordinates?.[0],
      latestAltitudeMeters: latest?.altitudeMeters,
      latestSourceLabel: latest
        ? formatPointSourceLabel(latest.source, latest.sourceType, hasLocal)
        : undefined,
      currentSpeedMps,
      liveSprint3sSpeedMps,
      bestSprint3sSpeedMps,
      distanceMeters: totalDistanceMeters,
      movingPaceMps,
      movingDurationSec,
      idleDurationSec,
      totalDurationSec,
      isCurrentlyMoving: currentSpeedMps >= movingThreshold,
    };

    participants[track.userId] = summary;
    summaryList.push(summary);
  }

  const buildTopEntries = (
    selector: (p: PublicShareParticipantSummary) => number,
    unit: string,
    transform: (val: number) => number = (v) => v,
  ): LeaderboardEntry[] => {
    return [...summaryList]
      .sort((a, b) => {
        const diff = selector(b) - selector(a);
        if (Math.abs(diff) > 1e-9) return diff;
        if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
        return a.displayName.localeCompare(b.displayName);
      })
      .slice(0, topN)
      .map((p, idx) => {
        const val = transform(selector(p));
        return {
          rank: idx + 1,
          userId: p.userId,
          firstName: p.firstName,
          lastName: p.lastName,
          displayName: p.displayName,
          isAnonymousTracker: p.isAnonymousTracker,
          trackerId: p.trackerId,
          value: val,
          unit,
          formattedValue: val.toFixed(2),
        };
      });
  };

  const maxDistMeters = summaryList.reduce(
    (max, p) => Math.max(max, p.distanceMeters),
    0,
  );
  const useKm = maxDistMeters >= 1000;

  return {
    sprintIntervalSeconds: sprintSec,
    movingSpeedThresholdMps: movingThreshold,
    fastestSprint3s: buildTopEntries((p) => p.bestSprint3sSpeedMps, 'm/s'),
    longestDistance: buildTopEntries(
      (p) => p.distanceMeters,
      useKm ? 'km' : 'm',
      useKm ? (m) => m / 1000 : (m) => m,
    ),
    fastestMovingPace: buildTopEntries((p) => p.movingPaceMps, 'm/s'),
    participants,
  };
}

/**
 * Returns the primary date of a session for feed ordering and calendar placement:
 * scheduled events use `scheduledStartAt` if present; otherwise `startedAt`.
 */
export function getSessionEffectiveDate(
  session: Pick<TrackingSession, 'status' | 'scheduledStartAt' | 'startedAt'>,
): Date {
  const iso =
    session.status === 'scheduled' && session.scheduledStartAt
      ? session.scheduledStartAt
      : session.startedAt;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date(session.startedAt) : d;
}

/**
 * Formats a Date or ISO string into a local `YYYY-MM-DD` calendar key.
 */
export function toLocalDateKey(input: Date | string): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface ParsedDateRange {
  start: Date;
  end: Date;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

/**
 * Parses common human-entered date search queries (e.g. "2026-12-16", "2026-12",
 * "12/16/2026", "12/16", "Dec 16", "Dec 16, 2026", "December 2026") into an
 * inclusive UTC Date range adjusted by `tzOffsetMinutes` (from `Date#getTimezoneOffset()`).
 * Returns null if the query is not recognizable as a date.
 */
export function parseSearchDateRange(
  rawQuery: string,
  tzOffsetMinutes = 0,
  referenceNow: Date = new Date(),
): ParsedDateRange | null {
  const q = rawQuery.trim();
  if (!q) return null;

  const offsetMs = Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes * 60_000 : 0;
  const makeLocalRange = (
    year: number,
    monthIndex: number,
    dayStart: number,
    dayEnd: number,
  ): ParsedDateRange | null => {
    if (monthIndex < 0 || monthIndex > 11) return null;
    if (dayStart < 1 || dayStart > 31 || dayEnd < 1 || dayEnd > 31) return null;
    const startUtc = Date.UTC(year, monthIndex, dayStart, 0, 0, 0, 0) + offsetMs;
    const endUtc = Date.UTC(year, monthIndex, dayEnd, 23, 59, 59, 999) + offsetMs;
    const start = new Date(startUtc);
    const end = new Date(endUtc);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { start, end };
  };

  // YYYY-MM-DD
  const isoDay = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(q);
  if (isoDay) {
    return makeLocalRange(Number(isoDay[1]), Number(isoDay[2]) - 1, Number(isoDay[3]), Number(isoDay[3]));
  }

  // YYYY-MM
  const isoMonth = /^(\d{4})-(\d{1,2})$/.exec(q);
  if (isoMonth) {
    const y = Number(isoMonth[1]);
    const m = Number(isoMonth[2]) - 1;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return makeLocalRange(y, m, 1, lastDay);
  }

  // M/D/YYYY or M-D-YYYY or M/D
  const slashDay = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(q);
  if (slashDay) {
    const m = Number(slashDay[1]) - 1;
    const d = Number(slashDay[2]);
    let y = referenceNow.getUTCFullYear();
    if (slashDay[3]) {
      y = slashDay[3].length === 2 ? 2000 + Number(slashDay[3]) : Number(slashDay[3]);
    }
    return makeLocalRange(y, m, d, d);
  }

  // "Dec 16", "Dec 16, 2026", "December 16 2026"
  const monthDay = /^([a-zA-Z]+)\s+(\d{1,2})(?:[,\s]+(\d{4}))?$/.exec(q);
  if (monthDay) {
    const m = MONTH_NAME_MAP[monthDay[1].toLowerCase()];
    if (m !== undefined) {
      const d = Number(monthDay[2]);
      const y = monthDay[3] ? Number(monthDay[3]) : referenceNow.getUTCFullYear();
      return makeLocalRange(y, m, d, d);
    }
  }

  // "Dec 2026" or "December"
  const monthYear = /^([a-zA-Z]+)(?:\s+(\d{4}))?$/.exec(q);
  if (monthYear) {
    const m = MONTH_NAME_MAP[monthYear[1].toLowerCase()];
    if (m !== undefined) {
      const y = monthYear[2] ? Number(monthYear[2]) : referenceNow.getUTCFullYear();
      const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      return makeLocalRange(y, m, 1, lastDay);
    }
  }

  return null;
}

export interface CalendarGridDay {
  date: Date;
  dateKey: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

/**
 * Generates a 42-cell (6-week, Sun..Sat) calendar grid for the given local month.
 */
export function buildCalendarMonthGrid(
  year: number,
  monthIndex: number,
  today: Date = new Date(),
): CalendarGridDay[] {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const startWeekday = firstOfMonth.getDay(); // 0=Sun..6=Sat
  const todayKey = toLocalDateKey(today);
  const cells: CalendarGridDay[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(year, monthIndex, 1 - startWeekday + i);
    const key = toLocalDateKey(d);
    cells.push({
      date: d,
      dateKey: key,
      dayNumber: d.getDate(),
      inCurrentMonth: d.getMonth() === monthIndex && d.getFullYear() === year,
      isToday: key === todayKey,
    });
  }
  return cells;
}

export * from './kalman.js';
export * from './checksum.js';
export * from './mqttPayload.js';
