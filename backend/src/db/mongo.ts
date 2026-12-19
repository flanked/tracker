import { Collection, Db, MongoClient, ObjectId } from 'mongodb';
import type {
  ActiveDeviceMetadata,
  ActivityType,
  DeviceProtocol,
  DeviceSourceType,
  GeoJsonPoint,
  GeoJsonPolygon,
  PreferredTrackingDevice,
  PreferredUpdateRate,
  SessionChecksumRecord,
  SessionScoreboard,
  SessionStatus,
  SessionTrackerClaim,
  SessionVisibility,
  ShareLinkAccessMode,
  TrackedEntityKind,
  UserGender,
} from '@tracking/shared';

export interface UserDocument {
  _id?: ObjectId;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  gender: UserGender;
  dateOfBirth: string;
  preferredTrackingDevice?: PreferredTrackingDevice;
  preferredUpdateRate?: PreferredUpdateRate;
  autoStartStopEvents?: boolean;
  groups?: string[];
  passwordHash: string;
  createdAt: Date;
  updatedAt?: Date;
}

export interface UserGroupDocument {
  _id: string; // canonical group ID, e.g. 'superuser'
  name: string;
  description: string;
  memberUserIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionDocument {
  _id?: ObjectId;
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
  participantIds: string[];
  scheduledStartAt?: Date;
  scheduledEndAt?: Date;
  earlyNotificationMinutes?: number;
  startedAt: Date;
  endedAt?: Date;
  updatedAt: Date;
  verifiedChecksums?: Record<string, SessionChecksumRecord>;
  trackerClaims?: Record<string, SessionTrackerClaim>;
  deviceProfileIds?: string[];
  tags?: string[];
  starredByUserIds?: string[];
  scoreboard?: SessionScoreboard;
}

export interface DeviceProfileDocument {
  _id?: ObjectId;
  userId: string;
  name: string;
  description: string;
  tokenHash?: string;
  tokenPreview: string;
  tokenRevokedAt?: Date;
  lastConfig?: Record<string, unknown>;
  lastConfigPushedAt?: Date;
  lastConnectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeviceDocument {
  _id: string;
  deviceName: string;
  sourceType: DeviceSourceType;
  source?: string;
  protocol?: DeviceProtocol;
  sessionId?: string;
  userId?: string;
  userDisplayName?: string;
  entityId: string;
  entityKind: TrackedEntityKind;
  lastLocation?: GeoJsonPoint;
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
  metadata?: Record<string, string | number | boolean>;
  recordedAt: Date;
  updatedAt: Date;
}

export interface PositionDocument {
  _id?: ObjectId;
  sessionId?: string;
  userId?: string;
  userDisplayName?: string;
  deviceId: string;
  deviceName?: string;
  trackerId?: string;
  deviceProfileId?: string;
  entityId: string;
  sourceType: DeviceSourceType;
  protocol?: DeviceProtocol;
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
  fixQuality?: number;
  rssi?: number;
  receiverId?: string;
  source?: string;
  eventId?: string;
  seenBy?: string[];
  receivedAt?: Date;
  recordedAt: Date;
}

export interface GeofenceDocument {
  _id?: ObjectId;
  name: string;
  description?: string;
  geometry: GeoJsonPolygon;
  active: boolean;
  createdAt: Date;
}

export interface FollowDocument {
  _id?: ObjectId;
  followerUserId: string;
  followeeUserId: string;
  createdAt: Date;
}

export interface FriendInviteDocument {
  _id?: ObjectId;
  inviterUserId: string;
  inviterEmail: string;
  inviterDisplayName: string;
  email: string;
  status: 'mock_sent';
  createdAt: Date;
}

export interface SessionShareLinkDocument {
  _id?: ObjectId;
  sessionId: string;
  token: string;
  accessMode?: ShareLinkAccessMode;
  createdByUserId: string;
  createdByDisplayName: string;
  expiresInMinutes: number;
  expiresAt: Date;
  revokedAt?: Date;
  createdAt: Date;
}

export interface TrackingCollections {
  users: Collection<UserDocument>;
  groups: Collection<UserGroupDocument>;
  sessions: Collection<SessionDocument>;
  sessionShareLinks: Collection<SessionShareLinkDocument>;
  devices: Collection<DeviceDocument>;
  positions: Collection<PositionDocument>;
  geofences: Collection<GeofenceDocument>;
  follows: Collection<FollowDocument>;
  friendInvites: Collection<FriendInviteDocument>;
  deviceProfiles: Collection<DeviceProfileDocument>;
}

export class MongoTrackingDatabase {
  private client: MongoClient;
  public readonly db: Db;
  public readonly collections: TrackingCollections;

  constructor(
    uri: string,
    dbName: string,
    private readonly positionTtlSeconds: number,
  ) {
    this.client = new MongoClient(uri);
    this.db = this.client.db(dbName);
    this.collections = {
      users: this.db.collection<UserDocument>('users'),
      groups: this.db.collection<UserGroupDocument>('groups'),
      sessions: this.db.collection<SessionDocument>('sessions'),
      sessionShareLinks: this.db.collection<SessionShareLinkDocument>('session_share_links'),
      devices: this.db.collection<DeviceDocument>('devices'),
      positions: this.db.collection<PositionDocument>('positions'),
      geofences: this.db.collection<GeofenceDocument>('geofences'),
      follows: this.db.collection<FollowDocument>('follows'),
      friendInvites: this.db.collection<FriendInviteDocument>('friend_invites'),
      deviceProfiles: this.db.collection<DeviceProfileDocument>('device_profiles'),
    };
  }

  async connect(): Promise<void> {
    await this.client.connect();
    await this.ensureGisIndexes();
  }

  async ping(): Promise<boolean> {
    const result = await this.db.command({ ping: 1 });
    return result.ok === 1;
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  /**
   * Ensures MongoDB 2dsphere GIS indexes, user/session indexes, and time-series lookup indexes exist.
   */
  private async ensureGisIndexes(): Promise<void> {
    await Promise.all([
      this.collections.users.createIndex({ email: 1 }, { unique: true }),
      this.collections.users.createIndex({ groups: 1 }),
      this.collections.groups.createIndex({ memberUserIds: 1 }),

      this.collections.sessions.createIndex({ ownerUserId: 1, startedAt: -1 }),
      this.collections.sessions.createIndex({ participantIds: 1, startedAt: -1 }),
      this.collections.sessions.createIndex({ status: 1, scheduledStartAt: 1 }),
      this.collections.sessions.createIndex({ status: 1, scheduledEndAt: 1 }),
      this.collections.sessions.createIndex({ invitedEmails: 1 }),
      this.collections.sessions.createIndex({ inviteToken: 1 }, { unique: true, sparse: true }),
      this.collections.sessions.createIndex({ status: 1, visibility: 1 }),
      this.collections.sessions.createIndex({ deviceProfileIds: 1, status: 1, updatedAt: -1 }),
      this.collections.sessions.createIndex({ starredByUserIds: 1, startedAt: -1 }),
      this.collections.sessions.createIndex({ tags: 1 }),

      this.collections.sessionShareLinks.createIndex({ token: 1 }, { unique: true }),
      this.collections.sessionShareLinks.createIndex({ sessionId: 1, createdAt: -1 }),
      this.collections.sessionShareLinks.createIndex({ expiresAt: 1 }),

      this.collections.devices.createIndex({ lastLocation: '2dsphere' }),
      this.collections.devices.createIndex({ entityId: 1 }),
      this.collections.devices.createIndex({ sessionId: 1 }),
      this.collections.devices.createIndex({ updatedAt: -1 }),

      this.collections.positions.createIndex({ location: '2dsphere' }),
      this.collections.positions.createIndex({ deviceId: 1, recordedAt: -1 }),
      this.collections.positions.createIndex({ entityId: 1, recordedAt: -1 }),
      this.collections.positions.createIndex({ sessionId: 1, recordedAt: 1 }),
      this.collections.positions.createIndex({ sessionId: 1, userId: 1, recordedAt: 1 }),
      this.collections.positions.createIndex({ sessionId: 1, trackerId: 1, recordedAt: 1 }),

      this.collections.deviceProfiles.createIndex({ userId: 1, createdAt: -1 }),

      this.collections.geofences.createIndex({ geometry: '2dsphere' }),
      this.collections.geofences.createIndex({ active: 1 }),

      this.collections.follows.createIndex(
        { followerUserId: 1, followeeUserId: 1 },
        { unique: true },
      ),
      this.collections.follows.createIndex({ followerUserId: 1, createdAt: -1 }),
      this.collections.follows.createIndex({ followeeUserId: 1, createdAt: -1 }),

      this.collections.friendInvites.createIndex({ inviterUserId: 1, email: 1 }),
      this.collections.friendInvites.createIndex({ email: 1 }),
    ]);

    // Ensure sparse unique index on device_profiles.tokenHash so revoked profiles
    // (where tokenHash is cleared from MongoDB) never collide on missing values.
    try {
      const existingIndexes = await this.collections.deviceProfiles.indexes();
      const hashIdx = existingIndexes.find((i) => i.name === 'tokenHash_1');
      if (hashIdx && !hashIdx.sparse) {
        await this.collections.deviceProfiles.dropIndex('tokenHash_1');
      }
    } catch {
      // Collection may not exist yet; createIndex below will initialize it
    }
    await this.collections.deviceProfiles.createIndex(
      { tokenHash: 1 },
      { unique: true, sparse: true },
    );

    if (this.positionTtlSeconds > 0) {
      await this.collections.positions.createIndex(
        { recordedAt: 1 },
        { expireAfterSeconds: this.positionTtlSeconds },
      );
    }
  }
}
