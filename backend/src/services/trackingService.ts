import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  canUserClaimTracker,
  clampSampleRateHz,
  computeTrackDatasetChecksum,
  createInitialScoreboard,
  formatFullName,
  getPastSessionsOrdered,
  getUpcomingSessionsOrdered,
  isAnonymousTrackerUserId,
  isSessionEnded,
  isSuperuser,
  MAX_LIVE_POSITION_USERS,
  parseAnonymousTrackerId,
  parseSearchDateRange,
  selectPrioritizedLiveParticipants,
  SESSION_TAG_STARRED,
  toAnonymousTrackerUserId,
  type ActiveDeviceMetadata,
  type ActivityType,
  type AdminSessionCatalogQuery,
  type AdminSessionCatalogResponse,
  type ChecksumVerificationResponse,
  type ClaimTrackerResponse,
  type DeleteSessionResponse,
  type DeviceProfile,
  type EventPreview,
  type FollowedUserEventsResponse,
  type GeofenceAlertEvent,
  type GeofenceDefinition,
  type GeoJsonPolygon,
  type NearbyDeviceResult,
  type PositionHistorySample,
  type PublicShareSessionSummary,
  type RacePositionChangeEvent,
  type ReconcileTelemetryResponse,
  type ScoreboardMutationRequest,
  type ScoreboardPointEvent,
  type SessionDetailResponse,
  type SessionFeedQuery,
  type SessionFeedResponse,
  type SessionFilterScope,
  type SessionParticipantSummary,
  type SessionParticipantTrack,
  type SessionScoreboard,
  type SessionStatus,
  type SessionTrackerClaim,
  type SessionVisibility,
  type TelemetryIngestPayload,
  type ToggleSessionStarResponse,
  type TrackedDeviceSnapshot,
  type TrackingSession,
  type UpdateSessionRequest,
  type UserProfile,
  toGeoJsonPoint,
} from '@tracking/shared';
import type {
  DeviceDocument,
  MongoTrackingDatabase,
  PositionDocument,
  SessionDocument,
} from '../db/mongo.js';
import {
  TelemetryWriteBatcher,
  type TelemetryBatcherConfig,
  type TelemetryBatcherStats,
} from './telemetryBatcher.js';

export interface IngestResult {
  snapshot: TrackedDeviceSnapshot;
  sample: PositionHistorySample;
  alerts: GeofenceAlertEvent[];
}

function resolveIngestSource(payload: TelemetryIngestPayload): string | undefined {
  if (typeof payload.source === 'string' && payload.source.trim()) {
    return payload.source.trim();
  }
  if (payload.metadata?.kalmanInterpolated === true) {
    return 'kf';
  }
  if (payload.sourceType === 'ble_gnss' || payload.sourceType === 'ble_gps') {
    return 'ble';
  }
  if (payload.sourceType === 'phone' || payload.sourceType === 'wear_os' || payload.sourceType === 'apple_watch') {
    return 'gps';
  }
  return undefined;
}

function toSnapshot(doc: DeviceDocument): TrackedDeviceSnapshot {
  return {
    deviceId: doc._id,
    deviceName: doc.deviceName,
    sourceType: doc.sourceType,
    source: doc.source,
    protocol: doc.protocol,
    sessionId: doc.sessionId,
    userId: doc.userId,
    userDisplayName: doc.userDisplayName,
    entityId: doc.entityId,
    entityKind: doc.entityKind,
    location: doc.lastLocation,
    altitudeMeters: doc.altitudeMeters,
    x: doc.x,
    y: doc.y,
    z: doc.z,
    accuracyMeters: doc.accuracyMeters,
    speedMetersPerSec: doc.speedMetersPerSec,
    headingDegrees: doc.headingDegrees,
    batteryPercent: doc.batteryPercent,
    satellites: doc.satellites,
    hdop: doc.hdop,
    recordedAt: doc.recordedAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toPositionSample(doc: PositionDocument, id: string): PositionHistorySample {
  return {
    id,
    sessionId: doc.sessionId,
    userId: doc.userId,
    userDisplayName: doc.userDisplayName,
    deviceId: doc.deviceId,
    deviceName: doc.deviceName,
    entityId: doc.entityId,
    sourceType: doc.sourceType,
    source: doc.source,
    protocol: doc.protocol,
    location: doc.location,
    altitudeMeters: doc.altitudeMeters,
    x: doc.x,
    y: doc.y,
    z: doc.z,
    accuracyMeters: doc.accuracyMeters,
    speedMetersPerSec: doc.speedMetersPerSec,
    headingDegrees: doc.headingDegrees,
    satellites: doc.satellites,
    hdop: doc.hdop,
    fixQuality: doc.fixQuality,
    rssi: doc.rssi,
    receiverId: doc.receiverId,
    seenBy: doc.seenBy,
    recordedAt: doc.recordedAt.toISOString(),
  };
}

function toSession(
  doc: SessionDocument,
  publicWebUrl: string,
  viewerUserId?: string,
): TrackingSession {
  const id = doc._id?.toHexString() ?? '';
  const starred = Boolean(
    viewerUserId && doc.starredByUserIds?.includes(viewerUserId),
  );
  const tagSet = new Set<string>(
    (doc.tags ?? []).map((t) => t.trim()).filter(Boolean),
  );
  if (starred) {
    tagSet.add(SESSION_TAG_STARRED);
  }
  return {
    id,
    ownerUserId: doc.ownerUserId,
    ownerEmail: doc.ownerEmail,
    ownerDisplayName: doc.ownerDisplayName,
    locationName: doc.locationName,
    activityType: doc.activityType,
    visibility: doc.visibility,
    inviteOnly: doc.inviteOnly,
    status: doc.status,
    sampleRateHz: doc.sampleRateHz,
    deviceMetadata: doc.deviceMetadata,
    invitedEmails: doc.invitedEmails,
    inviteToken: doc.inviteToken,
    inviteUrl: doc.inviteToken ? `${publicWebUrl}/join/${doc.inviteToken}` : undefined,
    participantIds: doc.participantIds,
    scheduledStartAt: doc.scheduledStartAt?.toISOString(),
    scheduledEndAt: doc.scheduledEndAt?.toISOString(),
    earlyNotificationMinutes:
      doc.earlyNotificationMinutes === 5 ||
      doc.earlyNotificationMinutes === 15 ||
      doc.earlyNotificationMinutes === 30 ||
      doc.earlyNotificationMinutes === 60
        ? doc.earlyNotificationMinutes
        : 0,
    startedAt: doc.startedAt.toISOString(),
    endedAt: doc.endedAt?.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    verifiedChecksums: doc.verifiedChecksums,
    trackerClaims: doc.trackerClaims,
    deviceProfileIds: doc.deviceProfileIds ?? [],
    tags: Array.from(tagSet),
    starred,
    scoreboard: doc.scoreboard,
  };
}

export class TrackingService {
  private readonly batcher: TelemetryWriteBatcher;

  constructor(
    private readonly mongo: MongoTrackingDatabase,
    private readonly publicWebUrl: string,
    batcherConfig?: TelemetryBatcherConfig,
  ) {
    this.batcher = new TelemetryWriteBatcher(mongo, batcherConfig);
  }

  async flushPendingWrites(): Promise<void> {
    await this.batcher.flush();
  }

  async shutdownBatcher(): Promise<void> {
    await this.batcher.shutdown();
  }

  getBatcherStats(): TelemetryBatcherStats {
    return this.batcher.getStats();
  }

  async createSession(
    user: UserProfile,
    input: {
      locationName: string;
      activityType: ActivityType;
      visibility?: SessionVisibility;
      inviteOnly?: boolean;
      sampleRateHz?: number;
      deviceMetadata: ActiveDeviceMetadata;
      invitedEmails?: string[];
      startedAt?: string;
      endedAt?: string;
      scheduledStartAt?: string;
      scheduledEndAt?: string;
      earlyNotificationMinutes?: number;
      includeCreatorAsParticipant?: boolean;
      status?: SessionStatus;
      deviceProfileIds?: string[];
    },
  ): Promise<TrackingSession> {
    const now = new Date();
    const scheduledStartAt = input.scheduledStartAt
      ? new Date(input.scheduledStartAt)
      : undefined;
    const scheduledEndAt = input.scheduledEndAt
      ? new Date(input.scheduledEndAt)
      : undefined;

    let status: SessionStatus;
    if (
      input.status === 'finished' ||
      input.status === 'completed' ||
      input.status === 'stopped'
    ) {
      status = input.status === 'stopped' ? 'finished' : input.status;
    } else if (
      input.status === 'scheduled' ||
      (scheduledStartAt && scheduledStartAt.getTime() > now.getTime() + 5000)
    ) {
      status = 'scheduled';
    } else {
      status = 'active';
    }

    const startedAt = input.startedAt
      ? new Date(input.startedAt)
      : scheduledStartAt && status === 'scheduled'
        ? scheduledStartAt
        : now;
    const endedAt = isSessionEnded(status)
      ? input.endedAt
        ? new Date(input.endedAt)
        : now
      : undefined;

    const visibility = input.visibility ?? 'private';
    const inviteOnly = visibility === 'public_event' ? (input.inviteOnly ?? true) : true;
    const inviteToken =
      visibility === 'public_event'
        ? crypto.randomBytes(12).toString('base64url')
        : undefined;

    const normalizedInvites = Array.from(
      new Set(
        (input.invitedEmails ?? [])
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean),
      ),
    );

    const doc: SessionDocument = {
      ownerUserId: user.id,
      ownerEmail: user.email,
      ownerDisplayName: user.displayName,
      locationName: input.locationName.trim(),
      activityType: input.activityType,
      visibility,
      inviteOnly,
      status,
      sampleRateHz: clampSampleRateHz(input.sampleRateHz ?? 1),
      deviceMetadata: {
        ...input.deviceMetadata,
        sampleRateHz: clampSampleRateHz(input.deviceMetadata.sampleRateHz ?? input.sampleRateHz ?? 1),
      },
      invitedEmails: normalizedInvites,
      ...(inviteToken ? { inviteToken } : {}),
      participantIds:
        input.includeCreatorAsParticipant === false ? [] : [user.id],
      ...(input.deviceProfileIds && input.deviceProfileIds.length > 0
        ? { deviceProfileIds: Array.from(new Set(input.deviceProfileIds)) }
        : {}),
      scheduledStartAt,
      scheduledEndAt,
      ...(input.earlyNotificationMinutes &&
      [5, 15, 30, 60].includes(input.earlyNotificationMinutes)
        ? { earlyNotificationMinutes: input.earlyNotificationMinutes }
        : {}),
      startedAt,
      endedAt,
      updatedAt: now,
    };

    const result = await this.mongo.collections.sessions.insertOne(doc);
    doc._id = result.insertedId;
    this.batcher.invalidateRoutingCache();
    return toSession(doc, this.publicWebUrl);
  }

  /**
   * Transitions a scheduled session into active tracking.
   * Allowed for the creator anytime, or for any participant/invited user when
   * starting a scheduled event manually or via auto-start.
   */
  async startSession(sessionId: string, user: UserProfile): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Session not found.');
    }

    const isOwner = existing.ownerUserId === user.id;
    const isParticipant = existing.participantIds.includes(user.id);
    const isInvited = existing.invitedEmails.includes(user.email.toLowerCase());
    if (!isOwner && !isParticipant && !isInvited && !isSuperuser(user)) {
      throw new Error('You do not have permission to start this session.');
    }
    if (isSessionEnded(existing.status)) {
      throw new Error('This session has already ended.');
    }

    const now = new Date();
    const updateOps: {
      $set: Partial<SessionDocument>;
      $addToSet?: { participantIds: string };
    } = {
      $set: {
        status: 'active',
        startedAt: existing.status === 'scheduled' ? now : existing.startedAt,
        updatedAt: now,
      },
    };
    // Only auto-add non-owner invited users; a host who opted out of participating
    // remains host-only until they explicitly click "Start Tracking".
    if (!isParticipant && !isOwner) {
      updateOps.$addToSet = { participantIds: user.id };
    }

    await this.mongo.collections.sessions.updateOne({ _id }, updateOps);
    this.batcher.invalidateRoutingCache();
    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Session disappeared after start.');
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Removes a participant from a session.
   * Allowed for the event host (who can remove any participant including themselves),
   * for any participant removing themselves, or for a superuser.
   */
  async removeParticipant(
    sessionId: string,
    targetUserId: string,
    actor: UserProfile,
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Session not found.');
    }
    const isOwner = existing.ownerUserId === actor.id;
    const isSelf = actor.id === targetUserId;
    if (!isOwner && !isSelf && !isSuperuser(actor)) {
      throw new Error('Only the host can remove other participants.');
    }

    const now = new Date();
    await this.mongo.collections.sessions.updateOne(
      { _id },
      {
        $pull: { participantIds: targetUserId },
        $set: { updatedAt: now },
      },
    );
    this.batcher.invalidateRoutingCache();
    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Session not found after update.');
    return toSession(updated, this.publicWebUrl, actor.id);
  }

  /**
   * Adds the calling user to `participantIds` (e.g. when a host clicks "Start Tracking"
   * or rejoins as a participant).
   */
  async joinAsParticipant(
    sessionId: string,
    user: UserProfile,
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Session not found.');
    }
    const isOwner = existing.ownerUserId === user.id;
    const isInvited = existing.invitedEmails.includes(user.email.toLowerCase());
    const isOpenPublic = existing.visibility === 'public_event' && !existing.inviteOnly;
    if (!isOwner && !isInvited && !isOpenPublic && !isSuperuser(user)) {
      throw new Error('You do not have permission to join this event as a participant.');
    }

    const now = new Date();
    await this.mongo.collections.sessions.updateOne(
      { _id },
      {
        $addToSet: { participantIds: user.id },
        $set: { updatedAt: now },
      },
    );
    this.batcher.invalidateRoutingCache();
    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Session not found after update.');
    return toSession(updated, this.publicWebUrl, user.id);
  }

  /**
   * Automatically activates scheduled sessions whose tracking window has opened
   * (`scheduledStartAt - earlyNotificationMinutes`, keeping `scheduledStartAt` unchanged
   * as the game start time).
   */
  async startDueScheduledSessions(): Promise<TrackingSession[]> {
    const now = new Date();
    const maxEarlyLookahead = new Date(now.getTime() + 60 * 60_000);
    const candidateDocs = await this.mongo.collections.sessions
      .find({
        status: 'scheduled',
        scheduledStartAt: { $lte: maxEarlyLookahead },
        $or: [
          { scheduledEndAt: { $exists: false } },
          { scheduledEndAt: { $gt: now } },
        ],
      })
      .toArray();

    const dueDocs = candidateDocs.filter((doc) => {
      if (!doc.scheduledStartAt) return false;
      const earlyMin =
        doc.earlyNotificationMinutes === 5 ||
        doc.earlyNotificationMinutes === 15 ||
        doc.earlyNotificationMinutes === 30 ||
        doc.earlyNotificationMinutes === 60
          ? doc.earlyNotificationMinutes
          : 0;
      const windowStartMs = doc.scheduledStartAt.getTime() - earlyMin * 60_000;
      return now.getTime() >= windowStartMs;
    });

    if (dueDocs.length === 0) return [];

    const startedSessions: TrackingSession[] = [];
    for (const doc of dueDocs) {
      if (!doc._id) continue;
      // Keep startedAt at the actual window open time while preserving scheduledStartAt as game start time
      const startTime = now;
      await this.mongo.collections.sessions.updateOne(
        { _id: doc._id, status: 'scheduled' },
        {
          $set: {
            status: 'active',
            startedAt: startTime,
            updatedAt: now,
          },
        },
      );
      startedSessions.push(
        toSession(
          { ...doc, status: 'active', startedAt: startTime, updatedAt: now },
          this.publicWebUrl,
        ),
      );
    }
    this.batcher.invalidateRoutingCache();
    return startedSessions;
  }

  /**
   * Automatically completes active sessions that have run past their scheduled end time.
   */
  async stopExpiredScheduledSessions(): Promise<TrackingSession[]> {
    const now = new Date();
    const expiredDocs = await this.mongo.collections.sessions
      .find({
        status: 'active',
        scheduledEndAt: { $lte: now },
      })
      .toArray();

    if (expiredDocs.length === 0) return [];

    const stoppedSessions: TrackingSession[] = [];
    for (const doc of expiredDocs) {
      if (!doc._id) continue;
      const endTime = doc.scheduledEndAt ?? now;
      await this.mongo.collections.sessions.updateOne(
        { _id: doc._id, status: 'active' },
        {
          $set: {
            status: 'completed',
            endedAt: endTime,
            updatedAt: now,
          },
        },
      );
      stoppedSessions.push(
        toSession(
          { ...doc, status: 'completed', endedAt: endTime, updatedAt: now },
          this.publicWebUrl,
        ),
      );
    }
    this.batcher.invalidateRoutingCache();
    return stoppedSessions;
  }

  async stopSession(sessionId: string, user: UserProfile): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    await this.batcher.flush();
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Session not found.');
    }
    const isOwner = existing.ownerUserId === user.id;
    const isParticipant = existing.participantIds.includes(user.id);
    if (!isOwner && !isParticipant && !isSuperuser(user)) {
      throw new Error('Only the session creator or a participant can finish this session.');
    }

    const now = new Date();
    const nextStatus: SessionStatus = 'completed';
    await this.mongo.collections.sessions.updateOne(
      { _id },
      { $set: { status: nextStatus, endedAt: existing.endedAt ?? now, updatedAt: now } },
    );
    this.batcher.invalidateRoutingCache();

    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Session disappeared after update.');
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Computes a deterministic SHA-256 checksum over all stored MongoDB position samples
   * for (sessionId, user.id) and compares it to the recording device's local dataset
   * checksum. When matched, marks the session as 'completed' (checksum verified).
   */
  async verifySessionChecksum(
    sessionId: string,
    user: UserProfile,
    clientChecksum: string,
    clientCount: number,
  ): Promise<ChecksumVerificationResponse> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    await this.batcher.flush();
    const _id = new ObjectId(sessionId);
    const session = await this.mongo.collections.sessions.findOne({ _id });
    if (!session) {
      throw new Error('Session not found.');
    }
    const isAllowed =
      session.ownerUserId === user.id || session.participantIds.includes(user.id);
    if (!isAllowed) {
      throw new Error('You do not have permission to verify this session.');
    }

    const storedPositions = await this.mongo.collections.positions
      .find({ sessionId, userId: user.id })
      .sort({ recordedAt: 1 })
      .toArray();

    const { checksum: serverChecksum, sampleCount: serverCount } =
      computeTrackDatasetChecksum(
        storedPositions.map((p) => ({
          recordedAt: p.recordedAt.toISOString(),
          location: p.location,
          speedMetersPerSec: p.speedMetersPerSec,
        })),
      );

    const normalizedClient = clientChecksum.trim().toLowerCase();
    const matched =
      serverChecksum === normalizedClient && serverCount === clientCount;

    const now = new Date();
    if (matched) {
      await this.mongo.collections.sessions.updateOne(
        { _id },
        {
          $set: {
            status: 'completed',
            endedAt: session.endedAt ?? now,
            updatedAt: now,
            [`verifiedChecksums.${user.id}`]: {
              checksum: serverChecksum,
              sampleCount: serverCount,
              verifiedAt: now.toISOString(),
            },
          },
        },
      );
      const updated = await this.mongo.collections.sessions.findOne({ _id });
      const mapped = updated ? toSession(updated, this.publicWebUrl) : undefined;
      return {
        matched: true,
        sessionId,
        userId: user.id,
        clientChecksum: normalizedClient,
        clientCount,
        serverChecksum,
        serverCount,
        status: 'completed',
        session: mapped,
      };
    }

    const fallbackStatus: SessionStatus =
      session.status === 'active' ? 'finished' : session.status;
    if (session.status === 'active') {
      await this.mongo.collections.sessions.updateOne(
        { _id },
        { $set: { status: 'finished', endedAt: session.endedAt ?? now, updatedAt: now } },
      );
    }

    return {
      matched: false,
      sessionId,
      userId: user.id,
      clientChecksum: normalizedClient,
      clientCount,
      serverChecksum,
      serverCount,
      status: fallbackStatus,
    };
  }

  /**
   * Re-uploads the recording device's complete local dataset after a checksum mismatch
   * (supports chunked upload by passing replaceExisting=true on chunk 0 and false on
   * subsequent chunks), preventing duplicates and returning the updated MongoDB checksum.
   */
  async reconcileSessionTelemetry(
    user: UserProfile,
    sessionId: string,
    payloads: TelemetryIngestPayload[],
    replaceExisting = true,
  ): Promise<ReconcileTelemetryResponse> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    await this.batcher.flush();
    const _id = new ObjectId(sessionId);
    const session = await this.mongo.collections.sessions.findOne({ _id });
    if (!session) {
      throw new Error('Session not found.');
    }
    const isAllowed =
      session.ownerUserId === user.id || session.participantIds.includes(user.id);
    if (!isAllowed) {
      throw new Error('Join this event before reconciling location telemetry.');
    }

    if (replaceExisting) {
      await this.mongo.collections.positions.deleteMany({
        sessionId,
        userId: user.id,
      });
    }

    const now = new Date();
    if (payloads.length > 0) {
      const docs: PositionDocument[] = payloads.map((payload) => ({
        sessionId,
        userId: user.id,
        userDisplayName: payload.userDisplayName ?? user.displayName,
        deviceId: payload.deviceId,
        deviceName: payload.deviceName ?? session.deviceMetadata.deviceName,
        entityId: payload.entityId?.trim() || user.id,
        sourceType: payload.sourceType,
        source: resolveIngestSource(payload),
        protocol: payload.protocol,
        location: toGeoJsonPoint(payload.latitude, payload.longitude),
        altitudeMeters: payload.altitudeMeters,
        x: payload.x,
        y: payload.y,
        z: payload.z,
        accuracyMeters: payload.accuracyMeters,
        speedMetersPerSec: payload.speedMetersPerSec,
        headingDegrees: payload.headingDegrees,
        batteryPercent: payload.batteryPercent,
        satellites: payload.satellites,
        hdop: payload.hdop,
        recordedAt: payload.recordedAt ? new Date(payload.recordedAt) : now,
      }));
      await this.mongo.collections.positions.insertMany(docs);
      await this.mongo.collections.sessions.updateOne(
        { _id },
        { $set: { updatedAt: now } },
      );
    }

    const storedPositions = await this.mongo.collections.positions
      .find({ sessionId, userId: user.id })
      .sort({ recordedAt: 1 })
      .toArray();

    const { checksum: serverChecksum, sampleCount: serverCount } =
      computeTrackDatasetChecksum(
        storedPositions.map((p) => ({
          recordedAt: p.recordedAt.toISOString(),
          location: p.location,
          speedMetersPerSec: p.speedMetersPerSec,
        })),
      );

    return {
      sessionId,
      userId: user.id,
      replacedCount: payloads.length,
      serverChecksum,
      serverCount,
    };
  }

  /**
   * Allows the event creator to update an event's name, activity type,
   * and scheduled start / end times.
   */
  async updateSession(
    sessionId: string,
    user: UserProfile,
    input: UpdateSessionRequest,
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Event session not found.');
    }
    if (existing.ownerUserId !== user.id && !isSuperuser(user)) {
      throw new Error('Only the event creator or a superuser can edit this event.');
    }

    const locationName = input.locationName.trim();
    if (!locationName) {
      throw new Error('Event name is required.');
    }

    let nextScheduledStart: Date | undefined = existing.scheduledStartAt;
    let nextScheduledEnd: Date | undefined = existing.scheduledEndAt;
    const unsetFields: Record<string, ''> = {};

    if (input.scheduledStartAt === null) {
      nextScheduledStart = undefined;
      unsetFields.scheduledStartAt = '';
    } else if (input.scheduledStartAt !== undefined) {
      const parsed = new Date(input.scheduledStartAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error('Invalid scheduled start time.');
      }
      nextScheduledStart = parsed;
    }

    if (input.scheduledEndAt === null) {
      nextScheduledEnd = undefined;
      unsetFields.scheduledEndAt = '';
    } else if (input.scheduledEndAt !== undefined) {
      const parsed = new Date(input.scheduledEndAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error('Invalid scheduled end time.');
      }
      nextScheduledEnd = parsed;
    }

    if (
      nextScheduledStart &&
      nextScheduledEnd &&
      nextScheduledEnd.getTime() <= nextScheduledStart.getTime()
    ) {
      throw new Error('Scheduled end time must be after scheduled start time.');
    }

    const now = new Date();
    const setFields: Partial<SessionDocument> = {
      locationName,
      activityType: input.activityType,
      updatedAt: now,
    };

    if (input.visibility !== undefined) {
      setFields.visibility = input.visibility;
      if (input.visibility === 'public_event' && !existing.inviteToken) {
        setFields.inviteToken = crypto.randomBytes(12).toString('base64url');
      }
    }
    if (input.inviteOnly !== undefined) {
      setFields.inviteOnly = Boolean(input.inviteOnly);
    }
    if (input.status !== undefined) {
      setFields.status = input.status;
    }
    if (input.sampleRateHz !== undefined) {
      setFields.sampleRateHz = clampSampleRateHz(input.sampleRateHz);
    }
    if (input.earlyNotificationMinutes === null || input.earlyNotificationMinutes === 0) {
      unsetFields.earlyNotificationMinutes = '';
    } else if (
      input.earlyNotificationMinutes !== undefined &&
      [5, 15, 30, 60].includes(input.earlyNotificationMinutes)
    ) {
      setFields.earlyNotificationMinutes = input.earlyNotificationMinutes;
    }
    if (input.startedAt !== undefined) {
      const parsedStarted = new Date(input.startedAt);
      if (Number.isNaN(parsedStarted.getTime())) {
        throw new Error('Invalid start time.');
      }
      setFields.startedAt = parsedStarted;
    }
    if (input.endedAt === null) {
      unsetFields.endedAt = '';
    } else if (input.endedAt !== undefined) {
      const parsedEnded = new Date(input.endedAt);
      if (Number.isNaN(parsedEnded.getTime())) {
        throw new Error('Invalid end time.');
      }
      setFields.endedAt = parsedEnded;
    }
    if (input.deviceProfileIds !== undefined) {
      setFields.deviceProfileIds = Array.from(
        new Set(input.deviceProfileIds.map((id) => id.trim()).filter(Boolean)),
      );
    }

    if (nextScheduledStart) {
      setFields.scheduledStartAt = nextScheduledStart;
      if ((input.status ?? existing.status) === 'scheduled' && input.startedAt === undefined) {
        setFields.startedAt = nextScheduledStart;
      }
    }
    if (nextScheduledEnd) {
      setFields.scheduledEndAt = nextScheduledEnd;
    }

    const updateDoc: {
      $set: Partial<SessionDocument>;
      $unset?: Record<string, ''>;
    } = { $set: setFields };
    if (Object.keys(unsetFields).length > 0) {
      updateDoc.$unset = unsetFields;
    }

    await this.mongo.collections.sessions.updateOne({ _id }, updateDoc);
    this.batcher.invalidateRoutingCache();
    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Event session disappeared after update.');
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Superuser catalog search across ALL event sessions in the system,
   * searchable by event name, creator (display name / email / UID), start time range,
   * status, and activity type.
   */
  async searchAllSessionsForSuperuser(
    query: AdminSessionCatalogQuery,
  ): Promise<AdminSessionCatalogResponse> {
    const andClauses: Array<Record<string, unknown>> = [];

    const name = query.name?.trim();
    if (name) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      andClauses.push({ locationName: { $regex: escaped, $options: 'i' } });
    }

    const creator = query.creator?.trim();
    if (creator) {
      const escaped = creator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      andClauses.push({
        $or: [
          { ownerDisplayName: regex },
          { ownerEmail: regex },
          { ownerUserId: creator },
        ],
      });
    }

    if (query.status && query.status !== 'all') {
      andClauses.push({ status: query.status });
    }

    if (query.activityType && query.activityType !== 'all') {
      andClauses.push({ activityType: query.activityType });
    }

    const startFrom = query.startFrom?.trim() ? new Date(query.startFrom.trim()) : null;
    const startTo = query.startTo?.trim() ? new Date(query.startTo.trim()) : null;
    if (startFrom && !Number.isNaN(startFrom.getTime())) {
      andClauses.push({
        $or: [
          { scheduledStartAt: { $gte: startFrom } },
          { scheduledStartAt: { $exists: false }, startedAt: { $gte: startFrom } },
          { startedAt: { $gte: startFrom } },
        ],
      });
    }
    if (startTo && !Number.isNaN(startTo.getTime())) {
      andClauses.push({
        $or: [
          { scheduledStartAt: { $lte: startTo } },
          { scheduledStartAt: { $exists: false }, startedAt: { $lte: startTo } },
          { startedAt: { $lte: startTo } },
        ],
      });
    }

    const filter = andClauses.length > 0 ? { $and: andClauses } : {};
    const [docs, total] = await Promise.all([
      this.mongo.collections.sessions
        .find(filter)
        .sort({ startedAt: -1 })
        .limit(250)
        .toArray(),
      this.mongo.collections.sessions.countDocuments(filter),
    ]);

    return {
      sessions: docs.map((d) => toSession(d, this.publicWebUrl)),
      total,
    };
  }

  /**
   * Permanently deletes an event and ALL associated tracking data across all users.
   * Only the event creator may delete the event.
   */
  async deleteSession(
    sessionId: string,
    user: UserProfile,
  ): Promise<{
    result: DeleteSessionResponse;
    participantIds: string[];
  }> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    await this.batcher.flush();
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Event session not found.');
    }
    if (existing.ownerUserId !== user.id && !isSuperuser(user)) {
      throw new Error('Only the event creator or a superuser can delete this event.');
    }

    const [positionsDelete] = await Promise.all([
      this.mongo.collections.positions.deleteMany({ sessionId }),
      this.mongo.collections.devices.updateMany(
        { sessionId },
        { $unset: { sessionId: '' } },
      ),
      this.mongo.collections.sessions.deleteOne({ _id }),
    ]);
    this.batcher.invalidateRoutingCache();

    return {
      result: {
        deleted: true,
        sessionId,
        deletedPositionsCount: positionsDelete.deletedCount ?? 0,
      },
      participantIds: Array.from(
        new Set([existing.ownerUserId, ...existing.participantIds]),
      ),
    };
  }

  async inviteToEvent(
    sessionId: string,
    user: UserProfile,
    emails: string[],
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) throw new Error('Event session not found.');
    if (existing.ownerUserId !== user.id && !isSuperuser(user)) {
      throw new Error('Only the event creator or a superuser can send invitations.');
    }

    const normalized = emails
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes('@'));

    if (normalized.length > 0) {
      await this.mongo.collections.sessions.updateOne(
        { _id },
        {
          $addToSet: { invitedEmails: { $each: normalized } },
          $set: { updatedAt: new Date() },
        },
      );
    }

    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) throw new Error('Event session not found.');
    return toSession(updated, this.publicWebUrl);
  }

  async previewEventByToken(inviteToken: string): Promise<EventPreview | null> {
    const doc = await this.mongo.collections.sessions.findOne({
      inviteToken,
      visibility: 'public_event',
    });
    if (!doc) return null;

    return {
      id: doc._id?.toHexString() ?? '',
      locationName: doc.locationName,
      activityType: doc.activityType,
      ownerDisplayName: doc.ownerDisplayName,
      status: doc.status,
      inviteOnly: doc.inviteOnly,
      participantCount: doc.participantIds.length,
      scheduledStartAt: doc.scheduledStartAt?.toISOString(),
      scheduledEndAt: doc.scheduledEndAt?.toISOString(),
      startedAt: doc.startedAt.toISOString(),
    };
  }

  async joinEvent(
    user: UserProfile,
    input: { sessionId?: string; inviteToken?: string },
  ): Promise<TrackingSession> {
    let doc: SessionDocument | null = null;
    if (input.inviteToken) {
      doc = await this.mongo.collections.sessions.findOne({
        inviteToken: input.inviteToken.trim(),
        visibility: 'public_event',
      });
    } else if (input.sessionId && ObjectId.isValid(input.sessionId)) {
      doc = await this.mongo.collections.sessions.findOne({
        _id: new ObjectId(input.sessionId),
        $or: [
          { visibility: 'public_event' },
          { invitedEmails: user.email.toLowerCase() },
        ],
      });
    }

    if (!doc || !doc._id) {
      throw new Error('Public event not found.');
    }

    const hasTokenAccess = Boolean(
      input.inviteToken && doc.inviteToken === input.inviteToken.trim(),
    );
    const isInvitedEmail = doc.invitedEmails.includes(user.email.toLowerCase());
    const isMember = doc.ownerUserId === user.id || doc.participantIds.includes(user.id);

    if (doc.inviteOnly && !hasTokenAccess && !isInvitedEmail && !isMember) {
      throw new Error('This public event is invite-only.');
    }

    await this.mongo.collections.sessions.updateOne(
      { _id: doc._id },
      {
        $addToSet: { participantIds: user.id },
        $set: { updatedAt: new Date() },
      },
    );

    const updated = await this.mongo.collections.sessions.findOne({ _id: doc._id });
    if (!updated) throw new Error('Event session not found.');
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Lists past, active, and upcoming sessions scoped to the active user or followed users
   * with optional pagination (infinite scroll), name/date search, calendar date range,
   * and per-user starred filter.
   */
  async querySessionsFeedForUser(
    user: UserProfile,
    followingUserIds: string[] = [],
    options: SessionFeedQuery = {},
  ): Promise<SessionFeedResponse> {
    const scope: SessionFilterScope = options.scope === 'mine' ? 'mine' : 'all';
    const allowedIds =
      scope === 'mine'
        ? [user.id]
        : Array.from(new Set([user.id, ...followingUserIds]));

    const andFilters: Record<string, unknown>[] = [
      {
        $or: [
          { ownerUserId: { $in: allowedIds } },
          { participantIds: { $in: allowedIds } },
        ],
      },
    ];

    if (options.starredOnly) {
      andFilters.push({ starredByUserIds: user.id });
    }

    const tzOffset =
      typeof options.tzOffsetMinutes === 'number' &&
      Number.isFinite(options.tzOffsetMinutes)
        ? options.tzOffsetMinutes
        : 0;

    if (options.date && options.date.trim()) {
      const range = parseSearchDateRange(options.date.trim(), tzOffset);
      if (range) {
        andFilters.push({
          $or: [
            { startedAt: { $gte: range.start, $lte: range.end } },
            { scheduledStartAt: { $gte: range.start, $lte: range.end } },
          ],
        });
      }
    }

    if (options.dateFrom || options.dateTo) {
      const startBound = options.dateFrom ? new Date(options.dateFrom) : null;
      const endBound = options.dateTo ? new Date(options.dateTo) : null;
      const rangeExpr: Record<string, Date> = {};
      if (startBound && !Number.isNaN(startBound.getTime())) {
        rangeExpr.$gte = startBound;
      }
      if (endBound && !Number.isNaN(endBound.getTime())) {
        rangeExpr.$lte = endBound;
      }
      if (Object.keys(rangeExpr).length > 0) {
        andFilters.push({
          $or: [
            { startedAt: rangeExpr },
            { scheduledStartAt: rangeExpr },
          ],
        });
      }
    }

    const rawSearch = options.search?.trim() ?? '';
    if (rawSearch) {
      const escaped = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      const searchOr: Record<string, unknown>[] = [
        { locationName: regex },
        { activityType: regex },
        { ownerDisplayName: regex },
      ];
      const parsedRange = parseSearchDateRange(rawSearch, tzOffset);
      if (parsedRange) {
        searchOr.push(
          { startedAt: { $gte: parsedRange.start, $lte: parsedRange.end } },
          { scheduledStartAt: { $gte: parsedRange.start, $lte: parsedRange.end } },
        );
      }
      andFilters.push({ $or: searchOr });
    }

    const filter = andFilters.length === 1 ? andFilters[0] : { $and: andFilters };
    const limit = Math.max(1, Math.min(200, Math.round(options.limit ?? 150)));
    const offset = Math.max(0, Math.round(options.offset ?? 0));

    const [total, docs] = await Promise.all([
      this.mongo.collections.sessions.countDocuments(filter),
      this.mongo.collections.sessions
        .find(filter)
        .sort({ startedAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
    ]);

    const sessions = docs.map((doc) => toSession(doc, this.publicWebUrl, user.id));
    const nextOffset = offset + sessions.length;
    return {
      sessions,
      total,
      hasMore: nextOffset < total,
      nextOffset,
    };
  }

  async listSessionsForUser(
    user: UserProfile,
    followingUserIds: string[] = [],
    scope: SessionFilterScope = 'all',
  ): Promise<TrackingSession[]> {
    const res = await this.querySessionsFeedForUser(user, followingUserIds, {
      scope,
      limit: 150,
      offset: 0,
    });
    return res.sessions;
  }

  /**
   * Stars or unstars a session for the authenticated user.
   * Users cannot directly type custom tags; starring is the user-controlled tag action.
   */
  async toggleSessionStar(
    sessionId: string,
    user: UserProfile,
    followingUserIds: string[] = [],
    desiredStarred?: boolean,
  ): Promise<ToggleSessionStarResponse> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const existing = await this.mongo.collections.sessions.findOne({ _id });
    if (!existing) {
      throw new Error('Session not found.');
    }

    const followingSet = new Set(followingUserIds);
    const followsAnyMember =
      followingSet.has(existing.ownerUserId) ||
      existing.participantIds.some((pid) => followingSet.has(pid));

    const canAccess =
      isSuperuser(user) ||
      existing.ownerUserId === user.id ||
      existing.participantIds.includes(user.id) ||
      existing.invitedEmails.includes(user.email.toLowerCase()) ||
      followsAnyMember;

    if (!canAccess) {
      throw new Error('Forbidden: you do not have access to this session.');
    }

    const currentlyStarred = Boolean(existing.starredByUserIds?.includes(user.id));
    const nextStarred =
      typeof desiredStarred === 'boolean' ? desiredStarred : !currentlyStarred;

    if (nextStarred) {
      await this.mongo.collections.sessions.updateOne(
        { _id },
        { $addToSet: { starredByUserIds: user.id } },
      );
    } else {
      await this.mongo.collections.sessions.updateOne(
        { _id },
        { $pull: { starredByUserIds: user.id } },
      );
    }

    const updated = await this.mongo.collections.sessions.findOne({ _id });
    if (!updated) {
      throw new Error('Session not found after star update.');
    }
    return {
      session: toSession(updated, this.publicWebUrl, user.id),
      starred: nextStarred,
    };
  }

  /**
   * Returns a followed user's upcoming and past events separated into two ordered lists.
   */
  async listEventsForFollowedUser(
    viewer: UserProfile,
    targetUserId: string,
    followingUserIds: string[],
  ): Promise<FollowedUserEventsResponse> {
    if (!ObjectId.isValid(targetUserId)) {
      throw new Error('Invalid user ID.');
    }
    const isAllowed =
      targetUserId === viewer.id || followingUserIds.includes(targetUserId);
    if (!isAllowed) {
      throw new Error('Follow this user first to view their events.');
    }

    const userDoc = await this.mongo.collections.users.findOne({
      _id: new ObjectId(targetUserId),
    });
    if (!userDoc) {
      throw new Error('User not found.');
    }

    const docs = await this.mongo.collections.sessions
      .find({
        $or: [{ ownerUserId: targetUserId }, { participantIds: targetUserId }],
      })
      .sort({ startedAt: -1 })
      .limit(150)
      .toArray();

    const mapped = docs.map((d) => toSession(d, this.publicWebUrl, viewer.id));
    const firstName =
      userDoc.firstName?.trim() ||
      userDoc.displayName.split(/\s+/)[0] ||
      'User';
    const lastName =
      userDoc.lastName !== undefined
        ? userDoc.lastName.trim()
        : userDoc.displayName.split(/\s+/).slice(1).join(' ');

    return {
      user: {
        userId: targetUserId,
        firstName,
        lastName,
        displayName: formatFullName(firstName, lastName) || userDoc.displayName,
        email: userDoc.email,
      },
      upcoming: getUpcomingSessionsOrdered(mapped),
      past: getPastSessionsOrdered(mapped),
    };
  }

  async getSessionDetail(
    sessionId: string,
    user: UserProfile,
    followingUserIds: string[] = [],
  ): Promise<SessionDetailResponse> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const doc = await this.mongo.collections.sessions.findOne({
      _id: new ObjectId(sessionId),
    });
    if (!doc) {
      throw new Error('Session not found.');
    }

    const followingSet = new Set(followingUserIds);
    const followsAnyMember =
      followingSet.has(doc.ownerUserId) ||
      doc.participantIds.some((pid) => followingSet.has(pid));

    const canAccess =
      isSuperuser(user) ||
      doc.ownerUserId === user.id ||
      doc.participantIds.includes(user.id) ||
      doc.invitedEmails.includes(user.email.toLowerCase()) ||
      followsAnyMember;

    if (!canAccess) {
      throw new Error('Forbidden: you do not have access to this session.');
    }

    return this.buildSessionDetailFromDoc(doc, true, user.id);
  }

  /**
   * Public unauthenticated snapshot used by expiring share links (/share/:token).
   * Strips private fields such as invitedEmails, inviteToken, and participant emails.
   */
  async getPublicSessionSnapshot(sessionId: string): Promise<{
    session: PublicShareSessionSummary;
    tracks: SessionParticipantTrack[];
  }> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const doc = await this.mongo.collections.sessions.findOne({
      _id: new ObjectId(sessionId),
    });
    if (!doc) {
      throw new Error('Session not found.');
    }
    const detail = await this.buildSessionDetailFromDoc(doc, false);
    const publicSession: PublicShareSessionSummary = {
      id: detail.session.id,
      ownerUserId: detail.session.ownerUserId,
      ownerDisplayName: detail.session.ownerDisplayName,
      locationName: detail.session.locationName,
      activityType: detail.session.activityType,
      visibility: detail.session.visibility,
      status: detail.session.status,
      sampleRateHz: detail.session.sampleRateHz,
      deviceMetadata: detail.session.deviceMetadata,
      participantIds: detail.session.participantIds,
      scheduledStartAt: detail.session.scheduledStartAt,
      scheduledEndAt: detail.session.scheduledEndAt,
      startedAt: detail.session.startedAt,
      endedAt: detail.session.endedAt,
      scoreboard: detail.session.scoreboard,
      updatedAt: detail.session.updatedAt,
    };
    return {
      session: publicSession,
      tracks: detail.tracks,
    };
  }

  /**
   * Applies a collaborative scoreboard mutation (add/remove/assign point, update
   * team/period metadata, or reorder racers & log position changes) and persists
   * the updated scoreboard on the session document.
   */
  async applyScoreboardMutation(
    sessionId: string,
    mutation: ScoreboardMutationRequest,
  ): Promise<SessionScoreboard> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const doc = await this.mongo.collections.sessions.findOne({ _id });
    if (!doc) {
      throw new Error('Session not found.');
    }

    const base: SessionScoreboard = doc.scoreboard
      ? {
          ...doc.scoreboard,
          pointLog: [...(doc.scoreboard.pointLog ?? [])],
          raceOrder: [...(doc.scoreboard.raceOrder ?? [])],
          racePositionLog: [...(doc.scoreboard.racePositionLog ?? [])],
        }
      : createInitialScoreboard(doc.activityType, doc.participantIds);

    const nowIso = new Date().toISOString();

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
          id: crypto.randomUUID(),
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
        if (idx < 0) {
          throw new Error('Point log entry not found.');
        }
        const pIds = dedupePreserveOrder(mutation.participantIds);
        base.pointLog[idx] = {
          ...base.pointLog[idx],
          participantIds: pIds,
          scorerUserId: pIds[0],
          assistUserIds: pIds.slice(1),
        };
        break;
      }

      case 'update_point_timestamp': {
        const idx = base.pointLog.findIndex((e) => e.id === mutation.eventId);
        if (idx < 0) {
          throw new Error('Point log entry not found.');
        }
        const parsedMs = Date.parse(mutation.timestamp);
        if (!Number.isFinite(parsedMs)) {
          throw new Error('Invalid timestamp.');
        }
        base.pointLog[idx] = {
          ...base.pointLog[idx],
          timestamp: new Date(parsedMs).toISOString(),
          period:
            typeof mutation.period === 'string' && mutation.period.trim()
              ? mutation.period.trim().slice(0, 40)
              : base.pointLog[idx].period,
        };
        base.pointLog.sort(
          (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
        );
        break;
      }

      case 'remove_point': {
        const before = base.pointLog.length;
        base.pointLog = base.pointLog.filter((e) => e.id !== mutation.eventId);
        if (base.pointLog.length === before) {
          throw new Error('Point log entry not found.');
        }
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
            id: crypto.randomUUID(),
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
        const before = base.racePositionLog.length;
        base.racePositionLog = base.racePositionLog.filter(
          (e) => e.id !== mutation.eventId,
        );
        if (base.racePositionLog.length === before) {
          throw new Error('Race position log entry not found.');
        }
        break;
      }

      case 'update_race_log_participant': {
        const idx = base.racePositionLog.findIndex((e) => e.id === mutation.eventId);
        if (idx < 0) {
          throw new Error('Race position log entry not found.');
        }
        base.racePositionLog[idx] = {
          ...base.racePositionLog[idx],
          participantId: mutation.participantId.trim(),
          participantName:
            mutation.participantName.trim().slice(0, 80) ||
            mutation.participantId.trim(),
        };
        break;
      }

      case 'update_race_log_timestamp': {
        const idx = base.racePositionLog.findIndex((e) => e.id === mutation.eventId);
        if (idx < 0) {
          throw new Error('Race position log entry not found.');
        }
        const parsedMs = Date.parse(mutation.timestamp);
        if (!Number.isFinite(parsedMs)) {
          throw new Error('Invalid timestamp.');
        }
        base.racePositionLog[idx] = {
          ...base.racePositionLog[idx],
          timestamp: new Date(parsedMs).toISOString(),
        };
        base.racePositionLog.sort(
          (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
        );
        break;
      }

      case 'reset_race_order': {
        base.raceOrder = dedupePreserveOrder(mutation.raceOrder);
        break;
      }
    }

    base.revision = (base.revision ?? 0) + 1;
    base.updatedAt = nowIso;

    await this.mongo.collections.sessions.updateOne(
      { _id },
      { $set: { scoreboard: base, updatedAt: new Date() } },
    );

    return base;
  }

  private async buildSessionDetailFromDoc(
    doc: SessionDocument,
    includePrivateEmails: boolean,
    viewerUserId?: string,
  ): Promise<SessionDetailResponse> {
    const sessionId = doc._id?.toHexString() ?? '';
    await this.batcher.flush();

    const positionDocs = await this.mongo.collections.positions
      .find({ sessionId })
      .sort({ recordedAt: 1 })
      .limit(20000)
      .toArray();

    const userIds = Array.from(
      new Set([
        ...doc.participantIds,
        ...positionDocs.map((p) => p.userId).filter((v): v is string => Boolean(v)),
      ]),
    );

    const validObjectIds = userIds
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const userDocs = validObjectIds.length
      ? await this.mongo.collections.users
          .find({ _id: { $in: validObjectIds } })
          .toArray()
      : [];

    const userMap = new Map(
      userDocs.map((u) => [u._id?.toHexString() ?? '', u]),
    );

    const resolveName = (uid: string | undefined, fallbackName: string) => {
      const u = uid ? userMap.get(uid) : undefined;
      if (u) {
        const firstName = u.firstName?.trim() || u.displayName.split(/\s+/)[0] || fallbackName;
        const lastName =
          u.lastName !== undefined
            ? u.lastName.trim()
            : u.displayName.split(/\s+/).slice(1).join(' ');
        const displayName = formatFullName(firstName, lastName) || u.displayName;
        return {
          firstName,
          lastName,
          displayName,
          email: includePrivateEmails ? u.email : undefined,
        };
      }
      const parts = fallbackName.trim().split(/\s+/).filter(Boolean);
      return {
        firstName: parts[0] || fallbackName,
        lastName: parts.slice(1).join(' '),
        displayName: fallbackName,
        email: undefined,
      };
    };

    const participants: SessionParticipantSummary[] = doc.participantIds.map((pid) => {
      const info = resolveName(
        pid,
        pid === doc.ownerUserId ? doc.ownerDisplayName : 'Participant',
      );
      return {
        userId: pid,
        firstName: info.firstName,
        lastName: info.lastName,
        displayName: info.displayName,
        email: info.email,
      };
    });

    const participantKeySet = new Set(participants.map((p) => p.userId));
    const trackerClaims = doc.trackerClaims ?? {};

    // Dynamically include unclaimed anonymous MQTT trackers as event participants (with no user data)
    for (const claim of Object.values(trackerClaims)) {
      if (claim.claimedByUserId) continue;
      const anonUid = toAnonymousTrackerUserId(claim.trackerId);
      if (!participantKeySet.has(anonUid)) {
        participantKeySet.add(anonUid);
        participants.push({
          userId: anonUid,
          firstName: claim.trackerId,
          lastName: '',
          displayName: claim.trackerId,
          isAnonymousTracker: true,
          trackerId: claim.trackerId,
          deviceProfileId: claim.deviceProfileId,
        });
      }
    }

    const trackMap = new Map<string, SessionParticipantTrack>();

    for (const participant of participants) {
      trackMap.set(participant.userId, {
        userId: participant.userId,
        firstName: participant.firstName,
        lastName: participant.lastName,
        displayName: participant.displayName,
        email: participant.email,
        deviceName: participant.isAnonymousTracker
          ? participant.trackerId
          : participant.userId === doc.ownerUserId
            ? doc.deviceMetadata.deviceName
            : undefined,
        sourceType: participant.isAnonymousTracker
          ? 'mqtt_tracker'
          : participant.userId === doc.ownerUserId
            ? doc.deviceMetadata.sourceType
            : undefined,
        isAnonymousTracker: participant.isAnonymousTracker,
        trackerId: participant.trackerId,
        deviceProfileId: participant.deviceProfileId,
        samples: [],
      });
    }

    for (const pos of positionDocs) {
      const key = pos.userId || pos.deviceId;
      const anonTrackerId = parseAnonymousTrackerId(pos.userId);

      if (anonTrackerId) {
        if (!participantKeySet.has(key)) {
          participantKeySet.add(key);
          participants.push({
            userId: key,
            firstName: anonTrackerId,
            lastName: '',
            displayName: anonTrackerId,
            isAnonymousTracker: true,
            trackerId: anonTrackerId,
            deviceProfileId: pos.deviceProfileId,
          });
        }
        let track = trackMap.get(key);
        if (!track) {
          track = {
            userId: key,
            firstName: anonTrackerId,
            lastName: '',
            displayName: anonTrackerId,
            deviceName: anonTrackerId,
            sourceType: 'mqtt_tracker',
            isAnonymousTracker: true,
            trackerId: anonTrackerId,
            deviceProfileId: pos.deviceProfileId,
            samples: [],
          };
          trackMap.set(key, track);
        }
        const sample = toPositionSample(
          pos,
          pos._id?.toHexString() ?? `${key}-${pos.recordedAt.getTime()}`,
        );
        sample.userDisplayName = anonTrackerId;
        track.samples.push(sample);
        continue;
      }

      const info = resolveName(
        pos.userId,
        pos.userDisplayName ?? pos.deviceName ?? pos.deviceId,
      );
      let track = trackMap.get(key);
      if (!track) {
        track = {
          userId: key,
          firstName: info.firstName,
          lastName: info.lastName,
          displayName: info.displayName,
          email: info.email,
          deviceName: pos.deviceName ?? doc.deviceMetadata.deviceName,
          sourceType: pos.sourceType,
          samples: [],
        };
        trackMap.set(key, track);
      } else {
        track.firstName = info.firstName;
        track.lastName = info.lastName;
        track.displayName = info.displayName;
        track.deviceName = pos.deviceName ?? track.deviceName;
        track.sourceType = pos.sourceType ?? track.sourceType;
      }

      const sample = toPositionSample(
        pos,
        pos._id?.toHexString() ?? `${key}-${pos.recordedAt.getTime()}`,
      );
      sample.userDisplayName = info.displayName;
      track.samples.push(sample);
    }

    return {
      session: toSession(doc, this.publicWebUrl, viewerUserId),
      participants,
      tracks: Array.from(trackMap.values()),
    };
  }

  /**
   * Ingests a position sample from an on-premise MQTT broker over `/<userId>/ws`
   * for a device of type "tracker".
   * - If the tracker has already been claimed by a user for this event, writes directly
   *   under that user's ID.
   * - Otherwise, dynamically attaches the anonymous tracker (`tracker:<trackerId>`) to
   *   the event with no user data so any eligible user can later claim it.
   */
  /**
   * Attaches one of `user`'s Device Profiles to a session so incoming MQTT
   * traffic authenticated with that device token routes directly into this session.
   */
  async attachDeviceProfileToSession(
    sessionId: string,
    deviceProfileId: string,
    user: UserProfile,
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    if (!ObjectId.isValid(deviceProfileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const _id = new ObjectId(sessionId);
    const session = await this.mongo.collections.sessions.findOne({ _id });
    if (!session) {
      throw new Error('Session not found.');
    }
    const isAllowed =
      isSuperuser(user) ||
      session.ownerUserId === user.id ||
      session.participantIds.includes(user.id);
    if (!isAllowed) {
      throw new Error('Only the session creator or a participant can attach devices to this session.');
    }

    const profileFilter = isSuperuser(user)
      ? { _id: new ObjectId(deviceProfileId) }
      : { _id: new ObjectId(deviceProfileId), userId: user.id };
    const ownedProfile = await this.mongo.collections.deviceProfiles.findOne(profileFilter);
    if (!ownedProfile) {
      throw new Error('Device profile not found.');
    }

    const now = new Date();
    const updated = await this.mongo.collections.sessions.findOneAndUpdate(
      { _id },
      {
        $addToSet: { deviceProfileIds: deviceProfileId },
        $set: { updatedAt: now },
      },
      { returnDocument: 'after' },
    );
    if (!updated) throw new Error('Session disappeared after update.');
    this.batcher.invalidateRoutingCache();
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Detaches a Device Profile from a session.
   */
  async detachDeviceProfileFromSession(
    sessionId: string,
    deviceProfileId: string,
    user: UserProfile,
  ): Promise<TrackingSession> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const _id = new ObjectId(sessionId);
    const session = await this.mongo.collections.sessions.findOne({ _id });
    if (!session) {
      throw new Error('Session not found.');
    }
    const isAllowed =
      isSuperuser(user) ||
      session.ownerUserId === user.id ||
      session.participantIds.includes(user.id);
    if (!isAllowed) {
      throw new Error('Only the session creator or a participant can detach devices from this session.');
    }

    const now = new Date();
    const updated = await this.mongo.collections.sessions.findOneAndUpdate(
      { _id },
      {
        $pull: { deviceProfileIds: deviceProfileId },
        $set: { updatedAt: now },
      },
      { returnDocument: 'after' },
    );
    if (!updated) throw new Error('Session disappeared after update.');
    this.batcher.invalidateRoutingCache();
    return toSession(updated, this.publicWebUrl);
  }

  /**
   * Routes an incoming MQTT `"tracker"` sample to matching session(s):
   * 1. If `input.sessionId` is specified, writes directly to that session (provided
   *    the device owner is creator/participant OR the device profile is attached).
   * 2. Otherwise, looks up sessions where `deviceProfile.id` has been explicitly
   *    added (`deviceProfileIds` contains `deviceProfile.id`):
   *    - Prefers all currently `active` sessions with this device attached.
   *    - If none are `active`, routes to the most recent `scheduled` session with this device attached.
   * 3. Fallback: routes to the device owner's most recent `active` session.
   */
  async ingestMqttTrackerSample(
    ownerUserId: string,
    deviceProfile: DeviceProfile,
    input: {
      trackerId: string;
      sessionId?: string;
      latitude: number;
      longitude: number;
      altitudeMeters?: number;
      accuracyMeters?: number;
      speedMetersPerSec?: number;
      headingDegrees?: number;
      batteryPercent?: number;
      satellites?: number;
      hdop?: number;
      recordedAt?: string;
      metadata?: Record<string, string | number | boolean>;
      protocol?: 'mqtt_ws' | 'mqtt_tcp';
    },
  ): Promise<{
    result: IngestResult;
    sessionId: string;
    trackerAdded: boolean;
    session: TrackingSession;
    routedSessions: Array<{
      result: IngestResult;
      sessionId: string;
      trackerAdded: boolean;
      session: TrackingSession;
    }>;
  }> {
    const cleanTrackerId = input.trackerId.trim();
    if (!cleanTrackerId) {
      throw new Error('MQTT tracker identifier is required.');
    }

    const routingCacheKey = input.sessionId
      ? `explicit:${deviceProfile.id}:${ownerUserId}:${input.sessionId}`
      : `profile:${deviceProfile.id}:${ownerUserId}`;

    const targetSessionDocs = await this.batcher.getOrLoadRoutingSessions(
      routingCacheKey,
      async () => {
        if (input.sessionId && ObjectId.isValid(input.sessionId)) {
          const explicitDoc = await this.mongo.collections.sessions.findOne({
            _id: new ObjectId(input.sessionId),
            $or: [
              { ownerUserId },
              { participantIds: ownerUserId },
              { deviceProfileIds: deviceProfile.id },
            ],
          });
          return explicitDoc ? [explicitDoc] : [];
        }

        // Priority 1: Active sessions explicitly attached to this user's Device Profile
        const activeAttached = await this.mongo.collections.sessions
          .find({
            deviceProfileIds: deviceProfile.id,
            status: 'active',
          })
          .sort({ updatedAt: -1 })
          .toArray();
        if (activeAttached.length > 0) return activeAttached;

        // Priority 2: Scheduled sessions explicitly attached to this user's Device Profile
        const scheduledAttached = await this.mongo.collections.sessions.findOne(
          {
            deviceProfileIds: deviceProfile.id,
            status: 'scheduled',
          },
          { sort: { scheduledStartAt: 1, updatedAt: -1 } },
        );
        if (scheduledAttached) return [scheduledAttached];

        // Priority 3: Fallback to owner's most recent active session
        const fallbackActive = await this.mongo.collections.sessions.findOne(
          {
            $or: [{ ownerUserId }, { participantIds: ownerUserId }],
            status: 'active',
          },
          { sort: { startedAt: -1 } },
        );
        return fallbackActive ? [fallbackActive] : [];
      },
    );

    if (targetSessionDocs.length === 0) {
      throw new Error(
        input.sessionId
          ? `Session ${input.sessionId} not found for this device.`
          : 'No matching session found for this device. Attach this device profile to a session, start an event, or pass sessionId in the MQTT payload.',
      );
    }

    const routedSessions: Array<{
      result: IngestResult;
      sessionId: string;
      trackerAdded: boolean;
      session: TrackingSession;
    }> = [];

    const now = new Date();
    const recordedAt = input.recordedAt ? new Date(input.recordedAt) : now;
    const validRecordedAt = Number.isNaN(recordedAt.getTime()) ? now : recordedAt;
    const location = toGeoJsonPoint(input.latitude, input.longitude);
    const sampleProtocol = input.protocol ?? 'mqtt_ws';

    for (let i = 0; i < targetSessionDocs.length; i += 1) {
      let sessionDoc = targetSessionDocs[i];
      if (!sessionDoc._id) continue;
      const sessionId = sessionDoc._id.toHexString();
      const existingClaim = sessionDoc.trackerClaims?.[cleanTrackerId];
      let trackerAdded = false;

      const attributedUserId = existingClaim?.claimedByUserId
        ? existingClaim.claimedByUserId
        : toAnonymousTrackerUserId(cleanTrackerId);
      const attributedDisplayName = existingClaim?.claimedByUserId
        ? existingClaim.claimedByDisplayName
        : cleanTrackerId;

      if (!existingClaim) {
        trackerAdded = true;
        const newClaim: SessionTrackerClaim = {
          trackerId: cleanTrackerId,
          deviceProfileId: deviceProfile.id,
          firstSeenAt: now.toISOString(),
        };
        await this.mongo.collections.sessions.updateOne(
          { _id: sessionDoc._id },
          {
            $set: {
              [`trackerClaims.${cleanTrackerId}`]: newClaim,
              updatedAt: now,
            },
          },
        );
        sessionDoc = {
          ...sessionDoc,
          trackerClaims: {
            ...(sessionDoc.trackerClaims ?? {}),
            [cleanTrackerId]: newClaim,
          },
          updatedAt: now,
        };
        // Keep the cached routing entry up to date so subsequent samples see the tracker immediately
        targetSessionDocs[i] = sessionDoc;
      }

      const positionDoc: PositionDocument = {
        _id: new ObjectId(),
        sessionId,
        userId: attributedUserId,
        userDisplayName: attributedDisplayName,
        deviceId: cleanTrackerId,
        deviceName: cleanTrackerId,
        trackerId: cleanTrackerId,
        deviceProfileId: deviceProfile.id,
        entityId: attributedUserId,
        sourceType: 'mqtt_tracker',
        protocol: sampleProtocol,
        location,
        altitudeMeters: input.altitudeMeters,
        accuracyMeters: input.accuracyMeters,
        speedMetersPerSec: input.speedMetersPerSec,
        headingDegrees: input.headingDegrees,
        batteryPercent: input.batteryPercent,
        satellites: input.satellites,
        hdop: input.hdop,
        recordedAt: validRecordedAt,
      };

      const deviceDoc: DeviceDocument = {
        _id: `${deviceProfile.id}:${sessionId}:${cleanTrackerId}`,
        deviceName: cleanTrackerId,
        sourceType: 'mqtt_tracker',
        protocol: sampleProtocol,
        sessionId,
        userId: attributedUserId,
        userDisplayName: attributedDisplayName,
        entityId: attributedUserId,
        entityKind: 'person',
        lastLocation: location,
        altitudeMeters: input.altitudeMeters,
        accuracyMeters: input.accuracyMeters,
        speedMetersPerSec: input.speedMetersPerSec,
        headingDegrees: input.headingDegrees,
        batteryPercent: input.batteryPercent,
        satellites: input.satellites,
        hdop: input.hdop,
        metadata: {
          ...(input.metadata ?? {}),
          trackerId: cleanTrackerId,
          deviceProfileId: deviceProfile.id,
          anonymousTracker: !existingClaim?.claimedByUserId,
        },
        recordedAt: validRecordedAt,
        updatedAt: now,
      };

      const [insertedId] = this.batcher.enqueue({
        positions: [positionDoc],
        device: deviceDoc,
        touchSessionId: trackerAdded ? undefined : sessionId,
        touchAt: now,
      });

      const alerts = await this.evaluateGeofences(
        location,
        deviceDoc._id,
        attributedUserId,
        now,
      );

      const sample = toPositionSample(positionDoc, insertedId);
      routedSessions.push({
        result: {
          snapshot: toSnapshot(deviceDoc),
          sample,
          alerts,
        },
        sessionId,
        trackerAdded,
        session: toSession(sessionDoc, this.publicWebUrl),
      });
    }

    const primary = routedSessions[0];
    return {
      ...primary,
      routedSessions,
    };
  }

  /**
   * Claims an anonymous MQTT tracker in an event for `user`, reassigning all of that
   * tracker's datapoints to `user` and adding `user` as an event participant.
   * Rules enforced:
   * - Tracker must exist in the event and not already be claimed.
   * - User cannot claim if they are already a participant in the event.
   * - User cannot claim if they have already claimed a tracker in the event.
   */
  async claimSessionTracker(
    sessionId: string,
    trackerId: string,
    user: UserProfile,
    followingUserIds: string[] = [],
  ): Promise<ClaimTrackerResponse> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const cleanTrackerId = trackerId.trim();
    if (!cleanTrackerId) {
      throw new Error('Tracker ID is required.');
    }

    await this.batcher.flush();

    const _id = new ObjectId(sessionId);
    const doc = await this.mongo.collections.sessions.findOne({ _id });
    if (!doc) {
      throw new Error('Event session not found.');
    }

    const followingSet = new Set(followingUserIds);
    const followsAnyMember =
      followingSet.has(doc.ownerUserId) ||
      doc.participantIds.some((pid) => followingSet.has(pid));
    const canAccess =
      doc.ownerUserId === user.id ||
      doc.participantIds.includes(user.id) ||
      doc.invitedEmails.includes(user.email.toLowerCase()) ||
      doc.visibility === 'public_event' ||
      followsAnyMember;
    if (!canAccess) {
      throw new Error('Forbidden: you do not have access to this event.');
    }

    const anonUserId = toAnonymousTrackerUserId(cleanTrackerId);
    const existingClaim = doc.trackerClaims?.[cleanTrackerId];
    const hasAnonymousPositions =
      Boolean(existingClaim) ||
      Boolean(
        await this.mongo.collections.positions.findOne({
          sessionId,
          $or: [{ userId: anonUserId }, { trackerId: cleanTrackerId }],
        }),
      );

    if (!hasAnonymousPositions) {
      throw new Error(`Tracker "${cleanTrackerId}" was not found in this event.`);
    }

    const mappedSession = toSession(doc, this.publicWebUrl);
    const eligibility = canUserClaimTracker(mappedSession, user.id, cleanTrackerId);
    if (!eligibility.allowed) {
      const err = new Error(eligibility.reason ?? 'Unable to claim this tracker.') as Error & {
        statusCode?: number;
      };
      err.statusCode = 409;
      throw err;
    }

    const now = new Date();
    const updatedClaim: SessionTrackerClaim = {
      trackerId: cleanTrackerId,
      deviceProfileId: existingClaim?.deviceProfileId,
      claimedByUserId: user.id,
      claimedByDisplayName: user.displayName,
      claimedAt: now.toISOString(),
      firstSeenAt: existingClaim?.firstSeenAt ?? now.toISOString(),
    };

    const [posUpdate] = await Promise.all([
      this.mongo.collections.positions.updateMany(
        {
          sessionId,
          $or: [
            { userId: anonUserId },
            { trackerId: cleanTrackerId, userId: anonUserId },
          ],
        },
        {
          $set: {
            userId: user.id,
            userDisplayName: user.displayName,
            entityId: user.id,
          },
        },
      ),
      this.mongo.collections.devices.updateMany(
        { sessionId, userId: anonUserId },
        {
          $set: {
            userId: user.id,
            userDisplayName: user.displayName,
            entityId: user.id,
            updatedAt: now,
          },
        },
      ),
      this.mongo.collections.sessions.updateOne(
        { _id },
        {
          $addToSet: { participantIds: user.id },
          $set: {
            [`trackerClaims.${cleanTrackerId}`]: updatedClaim,
            updatedAt: now,
          },
        },
      ),
    ]);

    const refreshed = await this.mongo.collections.sessions.findOne({ _id });
    if (!refreshed) {
      throw new Error('Event session not found after claiming tracker.');
    }
    this.batcher.invalidateRoutingCache();

    return {
      claimed: true,
      sessionId,
      trackerId: cleanTrackerId,
      reassignedPositionsCount: posUpdate.modifiedCount ?? 0,
      session: toSession(refreshed, this.publicWebUrl),
    };
  }

  /**
   * Returns the single most recent location entry for each participant in a session,
   * prioritized by (1) followed participants first, then (2) remaining participants
   * ordered by primary userId, limited to `maxUsers` (default 20).
   */
  async getLatestSessionPositions(
    sessionId: string,
    user: UserProfile,
    followingUserIds: string[] = [],
    maxUsers: number = MAX_LIVE_POSITION_USERS,
  ): Promise<{ positions: PositionHistorySample[]; orderedUserIds: string[] }> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const doc = await this.mongo.collections.sessions.findOne({
      _id: new ObjectId(sessionId),
    });
    if (!doc) {
      throw new Error('Session not found.');
    }

    const followingSet = new Set(followingUserIds);
    const followsAnyMember =
      followingSet.has(doc.ownerUserId) ||
      doc.participantIds.some((pid) => followingSet.has(pid));
    const canAccess =
      isSuperuser(user) ||
      doc.ownerUserId === user.id ||
      doc.participantIds.includes(user.id) ||
      doc.invitedEmails.includes(user.email.toLowerCase()) ||
      followsAnyMember;
    if (!canAccess) {
      throw new Error('Forbidden: you do not have access to this session.');
    }

    await this.batcher.flush();

    const latestByUser = await this.mongo.collections.positions
      .aggregate<{ _id: string; latest: PositionDocument }>([
        { $match: { sessionId, userId: { $exists: true, $ne: null } } },
        { $sort: { recordedAt: -1 } },
        { $group: { _id: '$userId', latest: { $first: '$$ROOT' } } },
      ])
      .toArray();

    const allParticipantIds = Array.from(
      new Set([
        ...doc.participantIds,
        ...latestByUser.map((entry) => entry._id).filter(Boolean),
      ]),
    );

    const prioritized = selectPrioritizedLiveParticipants(
      allParticipantIds.map((uid) => ({ userId: uid })),
      followingUserIds,
      maxUsers,
    );
    const orderedUserIds = prioritized.map((p) => p.userId);
    const latestMap = new Map(latestByUser.map((e) => [e._id, e.latest]));

    const positions: PositionHistorySample[] = [];
    for (const uid of orderedUserIds) {
      const posDoc = latestMap.get(uid);
      if (!posDoc) continue;
      positions.push(
        toPositionSample(
          posDoc,
          posDoc._id?.toHexString() ?? `${uid}-${posDoc.recordedAt.getTime()}`,
        ),
      );
    }

    return { positions, orderedUserIds };
  }

  async ingestSessionBatch(
    user: UserProfile,
    sessionId: string,
    payloads: TelemetryIngestPayload[],
  ): Promise<{ inserted: number; latest: IngestResult | null }> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const session = await this.mongo.collections.sessions.findOne({
      _id: new ObjectId(sessionId),
    });
    if (!session) {
      throw new Error('Session not found.');
    }

    const isAllowed =
      session.ownerUserId === user.id || session.participantIds.includes(user.id);
    if (!isAllowed) {
      throw new Error('Join this event before streaming location telemetry.');
    }
    if (session.status === 'scheduled') {
      throw new Error('Start this scheduled session before uploading telemetry.');
    }

    if (payloads.length === 0) {
      return { inserted: 0, latest: null };
    }

    const now = new Date();
    const docs: PositionDocument[] = payloads.map((payload) => {
      const location = toGeoJsonPoint(payload.latitude, payload.longitude);
      const recordedAt = payload.recordedAt ? new Date(payload.recordedAt) : now;
      return {
        sessionId,
        userId: user.id,
        userDisplayName: payload.userDisplayName ?? user.displayName,
        deviceId: payload.deviceId,
        deviceName: payload.deviceName ?? session.deviceMetadata.deviceName,
        entityId: payload.entityId?.trim() || user.id,
        sourceType: payload.sourceType,
        source: resolveIngestSource(payload),
        protocol: payload.protocol,
        location,
        altitudeMeters: payload.altitudeMeters,
        x: payload.x,
        y: payload.y,
        z: payload.z,
        accuracyMeters: payload.accuracyMeters,
        speedMetersPerSec: payload.speedMetersPerSec,
        headingDegrees: payload.headingDegrees,
        batteryPercent: payload.batteryPercent,
        satellites: payload.satellites,
        hdop: payload.hdop,
        recordedAt,
      };
    });

    const lastPayload = payloads[payloads.length - 1];
    const lastDoc = docs[docs.length - 1];

    const deviceDoc: DeviceDocument = {
      _id: lastPayload.deviceId,
      deviceName: lastDoc.deviceName ?? lastPayload.deviceId,
      sourceType: lastPayload.sourceType,
      source: lastDoc.source,
      protocol: lastPayload.protocol,
      sessionId,
      userId: user.id,
      userDisplayName: user.displayName,
      entityId: lastDoc.entityId,
      entityKind: lastPayload.entityKind ?? 'person',
      lastLocation: lastDoc.location,
      altitudeMeters: lastPayload.altitudeMeters,
      x: lastPayload.x,
      y: lastPayload.y,
      z: lastPayload.z,
      accuracyMeters: lastPayload.accuracyMeters,
      speedMetersPerSec: lastPayload.speedMetersPerSec,
      headingDegrees: lastPayload.headingDegrees,
      batteryPercent: lastPayload.batteryPercent,
      satellites: lastPayload.satellites,
      hdop: lastPayload.hdop,
      metadata: lastPayload.metadata,
      recordedAt: lastDoc.recordedAt,
      updatedAt: now,
    };

    const insertedIds = this.batcher.enqueue({
      positions: docs,
      device: deviceDoc,
      touchSessionId: sessionId,
      touchAt: now,
    });
    const lastInsertedId =
      insertedIds[insertedIds.length - 1] ??
      `${lastDoc.deviceId}-${lastDoc.recordedAt.getTime()}`;

    const alerts = lastDoc.location
      ? await this.evaluateGeofences(
          lastDoc.location,
          lastPayload.deviceId,
          lastDoc.entityId,
          now,
        )
      : [];

    return {
      inserted: docs.length,
      latest: {
        snapshot: toSnapshot(deviceDoc),
        sample: toPositionSample(lastDoc, lastInsertedId),
        alerts,
      },
    };
  }

  async ingestTelemetry(payload: TelemetryIngestPayload): Promise<IngestResult> {
    const items = [payload];
    const updatedAt = new Date();

    const positionDocs: PositionDocument[] = items.map((item) => ({
      sessionId: item.sessionId,
      userId: item.userId,
      userDisplayName: item.userDisplayName,
      deviceId: item.deviceId,
      deviceName: item.deviceName?.trim() || item.deviceId,
      entityId: item.entityId?.trim() || item.deviceId,
      sourceType: item.sourceType,
      source: resolveIngestSource(item),
      protocol: item.protocol,
      location: toGeoJsonPoint(item.latitude, item.longitude),
      altitudeMeters: item.altitudeMeters,
      x: item.x,
      y: item.y,
      z: item.z,
      accuracyMeters: item.accuracyMeters,
      speedMetersPerSec: item.speedMetersPerSec,
      headingDegrees: item.headingDegrees,
      batteryPercent: item.batteryPercent,
      satellites: item.satellites,
      hdop: item.hdop,
      recordedAt: item.recordedAt ? new Date(item.recordedAt) : updatedAt,
    }));

    const latestItem = items[items.length - 1];
    const latestPos = positionDocs[positionDocs.length - 1];
    const deviceDoc: DeviceDocument = {
      _id: latestItem.deviceId,
      deviceName: latestPos.deviceName ?? latestItem.deviceId,
      sourceType: latestItem.sourceType,
      source: latestPos.source,
      protocol: latestItem.protocol,
      sessionId: latestItem.sessionId,
      userId: latestItem.userId,
      userDisplayName: latestItem.userDisplayName,
      entityId: latestPos.entityId,
      entityKind: latestItem.entityKind ?? 'person',
      lastLocation: latestPos.location,
      altitudeMeters: latestItem.altitudeMeters,
      x: latestItem.x,
      y: latestItem.y,
      z: latestItem.z,
      accuracyMeters: latestItem.accuracyMeters,
      speedMetersPerSec: latestItem.speedMetersPerSec,
      headingDegrees: latestItem.headingDegrees,
      batteryPercent: latestItem.batteryPercent,
      satellites: latestItem.satellites,
      hdop: latestItem.hdop,
      metadata: latestItem.metadata,
      recordedAt: latestPos.recordedAt,
      updatedAt,
    };

    const insertedIds = this.batcher.enqueue({
      positions: positionDocs,
      device: deviceDoc,
      touchSessionId: latestItem.sessionId,
      touchAt: updatedAt,
    });

    const lastId =
      insertedIds[insertedIds.length - 1] ??
      `${latestPos.deviceId}-${latestPos.recordedAt.getTime()}`;

    const alerts = latestPos.location
      ? await this.evaluateGeofences(
          latestPos.location,
          latestItem.deviceId,
          latestPos.entityId,
          updatedAt,
        )
      : [];

    return {
      snapshot: toSnapshot(deviceDoc),
      sample: toPositionSample(latestPos, lastId),
      alerts,
    };
  }

  private async evaluateGeofences(
    location: ReturnType<typeof toGeoJsonPoint>,
    deviceId: string,
    entityId: string,
    triggeredAt: Date,
  ): Promise<GeofenceAlertEvent[]> {
    const [lon, lat] = location.coordinates;
    const matchingGeofences = await this.batcher.matchActiveGeofencesInMemory(lon, lat);

    return matchingGeofences.map((gf) => ({
      geofenceId: gf.id,
      geofenceName: gf.name,
      deviceId,
      entityId,
      location,
      triggeredAt: triggeredAt.toISOString(),
    }));
  }

  async listDevices(limit = 100): Promise<TrackedDeviceSnapshot[]> {
    await this.batcher.flush();
    const docs = await this.mongo.collections.devices
      .find({})
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();

    return docs.map(toSnapshot);
  }

  async findNearbyDevices(
    longitude: number,
    latitude: number,
    maxDistanceMeters: number,
    limit = 50,
  ): Promise<NearbyDeviceResult[]> {
    await this.batcher.flush();
    const origin = toGeoJsonPoint(latitude, longitude);
    const docs = await this.mongo.collections.devices
      .aggregate<DeviceDocument & { distanceMeters: number }>([
        {
          $geoNear: {
            near: origin,
            distanceField: 'distanceMeters',
            maxDistance: maxDistanceMeters,
            spherical: true,
            key: 'lastLocation',
          },
        },
        { $limit: limit },
      ])
      .toArray();

    return docs.map((doc) => ({
      device: toSnapshot(doc),
      distanceMeters: doc.distanceMeters,
    }));
  }

  async findDevicesWithinPolygon(
    polygon: GeoJsonPolygon,
    limit = 100,
  ): Promise<TrackedDeviceSnapshot[]> {
    await this.batcher.flush();
    const docs = await this.mongo.collections.devices
      .find({
        lastLocation: {
          $geoWithin: {
            $geometry: polygon,
          },
        },
      })
      .limit(limit)
      .toArray();

    return docs.map(toSnapshot);
  }

  async getDeviceHistory(
    deviceId: string,
    fromIso?: string,
    toIso?: string,
    limit = 250,
  ): Promise<PositionHistorySample[]> {
    await this.batcher.flush();
    const query: {
      deviceId: string;
      recordedAt?: { $gte?: Date; $lte?: Date };
    } = { deviceId };

    if (fromIso || toIso) {
      query.recordedAt = {};
      if (fromIso) query.recordedAt.$gte = new Date(fromIso);
      if (toIso) query.recordedAt.$lte = new Date(toIso);
    }

    const docs = await this.mongo.collections.positions
      .find(query)
      .sort({ recordedAt: -1 })
      .limit(limit)
      .toArray();

    return docs.map((doc) =>
      toPositionSample(
        doc,
        doc._id?.toHexString() ?? `${doc.deviceId}-${doc.recordedAt.getTime()}`,
      ),
    );
  }

  async createGeofence(input: {
    name: string;
    description?: string;
    geometry: GeoJsonPolygon;
    active?: boolean;
  }): Promise<GeofenceDefinition> {
    const now = new Date();
    const doc = {
      name: input.name.trim(),
      description: input.description?.trim(),
      geometry: input.geometry,
      active: input.active ?? true,
      createdAt: now,
    };

    const result = await this.mongo.collections.geofences.insertOne(doc);
    this.batcher.invalidateGeofenceCache();
    return {
      id: result.insertedId.toHexString(),
      name: doc.name,
      description: doc.description,
      geometry: doc.geometry,
      active: doc.active,
      createdAt: doc.createdAt.toISOString(),
    };
  }

  async listGeofences(): Promise<GeofenceDefinition[]> {
    const docs = await this.mongo.collections.geofences
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return docs.map((doc) => ({
      id: doc._id?.toHexString() ?? doc.name,
      name: doc.name,
      description: doc.description,
      geometry: doc.geometry,
      active: doc.active,
      createdAt: doc.createdAt.toISOString(),
    }));
  }
}
