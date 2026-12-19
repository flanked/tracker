import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  isAtLeastAge,
  isSuperuser,
  isValidPolygonRing,
  MINIMUM_USER_AGE_YEARS,
  parseDateOfBirth,
  type ActivityType,
  type SessionStatus,
  type UserProfile,
  type WsClientMessage,
} from '@tracking/shared';
import type { AppConfig } from '../config.js';
import type { AuthService } from '../auth/authService.js';
import type { MongoTrackingDatabase } from '../db/mongo.js';
import type { TrackingService } from '../services/trackingService.js';
import type { DeviceProfileService } from '../services/deviceProfileService.js';
import type { ShareLinkService } from '../services/shareLinkService.js';
import type { SocialService } from '../services/socialService.js';
import { seedSampleSessionsForUser } from '../services/sampleSessions.js';
import type { RealtimeHub } from '../ws/realtimeHub.js';
import type { MqttConfigPublisher } from '../services/mqttConfigPublisher.js';

const sourceTypeEnum = z.enum([
  'wear_os',
  'apple_watch',
  'ble_gnss',
  'ble_gps',
  'mqtt_tracker',
  'phone',
  'simulator',
]);

const protocolEnum = z.enum([
  'wearable_data_layer',
  'watch_connectivity',
  'nmea_ble',
  'gatt_lns',
  'mqtt_ws',
  'mqtt_tcp',
  'device_gps',
  'direct_api',
  'simulator',
]);

const activityTypeEnum = z.enum([
  'running',
  'walking',
  'skiing',
  'football',
  'soccer',
  'hiking',
  'cycling',
  'other',
]);

const telemetrySchema = z.object({
  deviceId: z.string().min(1).max(128),
  deviceName: z.string().max(128).optional(),
  sourceType: sourceTypeEnum,
  source: z.string().max(64).optional(),
  protocol: protocolEnum.optional(),
  sessionId: z.string().max(128).optional(),
  userId: z.string().max(128).optional(),
  userDisplayName: z.string().max(128).optional(),
  activityType: activityTypeEnum.optional(),
  entityId: z.string().max(128).optional(),
  entityKind: z.enum(['person', 'object', 'vehicle']).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitudeMeters: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
  accuracyMeters: z.number().nonnegative().optional(),
  speedMetersPerSec: z.number().nonnegative().optional(),
  headingDegrees: z.number().min(0).max(360).optional(),
  batteryPercent: z.number().min(0).max(100).optional(),
  satellites: z.number().int().nonnegative().optional(),
  hdop: z.number().nonnegative().optional(),
  nmeaSentence: z.string().max(512).optional(),
  recordedAt: z.string().datetime().optional(),
  imuSamples: z
    .array(
      z.object({
        timestampMs: z.number(),
        accelEastMps2: z.number(),
        accelNorthMps2: z.number(),
        accelUpMps2: z.number().optional(),
        headingDegrees: z.number().optional(),
      }),
    )
    .max(50)
    .optional(),
  metadata: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const genderEnum = z.enum(['male', 'female', 'other', 'not_specified']);

const dateOfBirthSchema = z
  .string()
  .trim()
  .refine((val) => parseDateOfBirth(val) !== null, {
    message: 'Date of birth must be a valid date in YYYY-MM-DD format.',
  })
  .refine((val) => isAtLeastAge(val, MINIMUM_USER_AGE_YEARS), {
    message: `You must be at least ${MINIMUM_USER_AGE_YEARS} years old.`,
  });

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(6).max(200),
  firstName: z.string().trim().min(1, 'First name is required.').max(80),
  lastName: z.string().trim().min(1, 'Last name is required.').max(80),
  gender: genderEnum,
  dateOfBirth: dateOfBirthSchema,
});

const preferredDeviceEnum = z.enum([
  'auto',
  'wear_os',
  'apple_watch',
  'ble_gnss',
  'phone',
]);

const preferredUpdateRateSchema = z.union([
  z.literal('auto'),
  z.literal(1),
  z.literal(2),
  z.literal(5),
  z.literal(10),
]);

const updateProfileSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required.').max(80),
  lastName: z.string().trim().min(1, 'Last name is required.').max(80),
  gender: genderEnum,
  dateOfBirth: dateOfBirthSchema,
  preferredTrackingDevice: preferredDeviceEnum.optional(),
  preferredUpdateRate: preferredUpdateRateSchema.optional(),
  autoStartStopEvents: z.boolean().optional(),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(200),
});

const createSessionSchema = z.object({
  locationName: z.string().min(1).max(160),
  activityType: activityTypeEnum.default('running'),
  visibility: z.enum(['private', 'public_event']).default('private'),
  inviteOnly: z.boolean().optional(),
  sampleRateHz: z.number().min(0.1).max(10).default(1),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
  scheduledStartAt: z.string().datetime().optional(),
  scheduledEndAt: z.string().datetime().optional(),
  earlyNotificationMinutes: z
    .union([z.literal(0), z.literal(5), z.literal(15), z.literal(30), z.literal(60)])
    .optional(),
  includeCreatorAsParticipant: z.boolean().optional(),
  status: z.enum(['scheduled', 'active', 'finished', 'completed', 'stopped']).optional(),
  invitedEmails: z.array(z.string().email()).max(100).optional(),
  deviceProfileIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  deviceMetadata: z.object({
    deviceId: z.string().min(1).max(128),
    deviceName: z.string().min(1).max(128),
    sourceType: sourceTypeEnum,
    protocol: protocolEnum.optional(),
    sampleRateHz: z.number().min(0.1).max(10).default(1),
  }),
});

const updateSessionSchema = z.object({
  locationName: z.string().trim().min(1, 'Event name is required.').max(160),
  activityType: activityTypeEnum,
  visibility: z.enum(['private', 'public_event']).optional(),
  inviteOnly: z.boolean().optional(),
  status: z.enum(['scheduled', 'active', 'finished', 'completed', 'stopped']).optional(),
  sampleRateHz: z.number().min(0.1).max(10).optional(),
  scheduledStartAt: z.string().datetime().nullable().optional(),
  scheduledEndAt: z.string().datetime().nullable().optional(),
  earlyNotificationMinutes: z
    .union([z.literal(0), z.literal(5), z.literal(15), z.literal(30), z.literal(60)])
    .nullable()
    .optional(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().nullable().optional(),
  deviceProfileIds: z.array(z.string().min(1).max(128)).optional(),
});

const polygonSchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z
    .array(z.array(z.tuple([z.number(), z.number()])))
    .min(1)
    .refine((rings) => rings.every(isValidPolygonRing), {
      message: 'Polygon rings must have at least 4 closed [lon, lat] points.',
    }),
});

const createGeofenceSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  geometry: polygonSchema,
  active: z.boolean().optional(),
});

function extractBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim();
}

function checkApiKeyOrBearer(
  config: AppConfig,
  auth: AuthService,
  request: FastifyRequest,
  reply: FastifyReply,
): boolean {
  const token = extractBearerToken(request);
  if (token && auth.verifyToken(token)) return true;
  if (!config.apiKey) return true;
  const provided = request.headers['x-api-key'];
  if (provided === config.apiKey) return true;
  void reply.code(401).send({ error: 'Unauthorized: invalid credentials' });
  return false;
}

async function requireUser(
  auth: AuthService,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<UserProfile | null> {
  const token = extractBearerToken(request);
  if (!token) {
    void reply.code(401).send({ error: 'Authentication required (Bearer token missing)' });
    return null;
  }
  const payload = auth.verifyToken(token);
  if (!payload) {
    void reply.code(401).send({ error: 'Invalid or expired auth token' });
    return null;
  }
  const user = await auth.getUserById(payload.sub);
  if (!user) {
    void reply.code(401).send({ error: 'User account not found' });
    return null;
  }
  return user;
}

async function requireSuperuser(
  auth: AuthService,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<UserProfile | null> {
  const user = await requireUser(auth, request, reply);
  if (!user) return null;
  if (!isSuperuser(user)) {
    void reply.code(403).send({
      error: 'Forbidden: superuser group privilege is required.',
    });
    return null;
  }
  return user;
}

export function registerApiRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    auth: AuthService;
    mongo: MongoTrackingDatabase;
    tracking: TrackingService;
    deviceProfiles: DeviceProfileService;
    shareLinks: ShareLinkService;
    social: SocialService;
    hub: RealtimeHub;
    mqttConfigPublisher: MqttConfigPublisher;
  },
): void {
  const {
    config,
    auth,
    mongo,
    tracking,
    deviceProfiles,
    shareLinks,
    social,
    hub,
    mqttConfigPublisher,
  } = deps;

  app.get('/health', async (_request, reply) => {
    try {
      const mongoOk = await mongo.ping();
      return {
        status: mongoOk ? 'ok' : 'degraded',
        database: 'mongodb-gis',
        productionMode: config.productionMode,
        mqttBroker: `${config.mqttBrokerHost}:${config.mqttBrokerPort}`,
        mqttConfigPublisherConnected: mqttConfigPublisher.isConnected,
        wsConnections: hub.connectionCount,
        telemetryBatcher: tracking.getBatcherStats(),
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      return reply.code(503).send({
        status: 'error',
        error: error instanceof Error ? error.message : 'MongoDB ping failed',
      });
    }
  });

  // --- Auth Endpoints (shared by website & Android/iOS mobile apps) ---

  app.post('/api/v1/auth/register', async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        issues: parsed.error.issues,
      });
    }
    try {
      const res = await auth.register(parsed.data);
      return reply.code(201).send(res);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Registration failed';
      const statusCode = message.includes('already exists') ? 409 : 400;
      return reply.code(statusCode).send({ error: message });
    }
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        issues: parsed.error.issues,
      });
    }
    try {
      const res = await auth.login(parsed.data.email, parsed.data.password);
      return reply.send(res);
    } catch (err) {
      return reply.code(401).send({
        error: err instanceof Error ? err.message : 'Login failed',
      });
    }
  });

  app.get('/api/v1/auth/me', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    return { user };
  });

  app.patch('/api/v1/auth/profile', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const parsed = updateProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        issues: parsed.error.issues,
      });
    }

    try {
      const res = await auth.updateProfile(user.id, parsed.data);
      return reply.send(res);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to update profile',
      });
    }
  });

  if (config.nodeEnv === 'development') {
    app.post('/api/v1/dev/seed-samples', async (request, reply) => {
      const user = await requireUser(auth, request, reply);
      if (!user) return;

      const result = await seedSampleSessionsForUser(mongo, user, {
        runSessionId: config.sampleRunSessionId,
        soccerSessionId: config.sampleSoccerSessionId,
      });
      return reply.send({ seeded: true, ...result });
    });
  }

  // --- User Device Profiles & Device Access Tokens (DAT) for MQTT Brokers ---

  const deviceProfileBodySchema = z.object({
    name: z.string().trim().min(1, 'Device profile name is required.').max(100),
    description: z.string().trim().max(400).optional(),
  });

  app.get('/api/v1/device-profiles', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const profiles = await deviceProfiles.listForUser(user.id);
    return {
      profiles,
      wsPath: '/mqtt',
      mqttBrokerPort: config.mqttBrokerPort,
    };
  });

  app.post('/api/v1/device-profiles', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const parsed = deviceProfileBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid device profile payload',
        issues: parsed.error.issues,
      });
    }
    try {
      const created = await deviceProfiles.createProfile(user.id, parsed.data);
      void mqttConfigPublisher.publishDeviceConfig(created.profile.id, {
        event: 'profile_created',
        userId: user.id,
        name: created.profile.name,
        description: created.profile.description,
        active: true,
        trackingTopic: created.profile.trackingTopic,
      });
      return reply.code(201).send(created);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to create device profile',
      });
    }
  });

  app.patch('/api/v1/device-profiles/:profileId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { profileId } = request.params as { profileId: string };
    const parsed = deviceProfileBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid device profile payload',
        issues: parsed.error.issues,
      });
    }
    try {
      const profile = await deviceProfiles.updateProfile(user.id, profileId, parsed.data);
      void mqttConfigPublisher.publishDeviceConfig(profile.id, {
        event: 'profile_updated',
        userId: user.id,
        name: profile.name,
        description: profile.description,
        active: profile.hasActiveToken,
        trackingTopic: profile.trackingTopic,
      });
      return { profile };
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Device profile not found',
      });
    }
  });

  app.post('/api/v1/device-profiles/:profileId/config', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { profileId } = request.params as { profileId: string };
    const parsed = z
      .object({
        config: z.record(z.unknown()),
        retain: z.boolean().optional(),
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Valid JSON config object is required.',
        issues: parsed.error.issues,
      });
    }
    try {
      const profile = await deviceProfiles.saveLastConfig(
        user.id,
        profileId,
        parsed.data.config,
      );
      const pub = await mqttConfigPublisher.publishDeviceConfig(
        profile.id,
        {
          event: 'device_config',
          userId: user.id,
          name: profile.name,
          active: profile.hasActiveToken,
          trackingTopic: profile.trackingTopic,
          config: parsed.data.config,
        },
        parsed.data.retain ?? true,
      );
      return {
        published: pub.published,
        topic: pub.topic,
        profile,
      };
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Unable to push device config',
      });
    }
  });

  app.post('/api/v1/device-profiles/:profileId/regenerate-token', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { profileId } = request.params as { profileId: string };
    try {
      const rotated = await deviceProfiles.regenerateToken(user.id, profileId);
      void mqttConfigPublisher.publishDeviceConfig(profileId, {
        event: 'token_regenerated',
        userId: user.id,
        active: true,
      });
      return rotated;
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Unable to regenerate token',
      });
    }
  });

  app.post('/api/v1/device-profiles/:profileId/revoke-token', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { profileId } = request.params as { profileId: string };
    try {
      const revoked = await deviceProfiles.revokeToken(user.id, profileId);
      void mqttConfigPublisher.publishDeviceConfig(profileId, {
        event: 'token_revoked',
        userId: user.id,
        active: false,
      });
      return revoked;
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Unable to revoke token',
      });
    }
  });

  app.delete('/api/v1/device-profiles/:profileId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { profileId } = request.params as { profileId: string };
    try {
      const deleted = await deviceProfiles.deleteProfile(user.id, profileId);
      if (!deleted) {
        return reply.code(404).send({ error: 'Device profile not found.' });
      }
      void mqttConfigPublisher.publishDeviceConfig(profileId, {
        event: 'profile_deleted',
        userId: user.id,
        active: false,
      });
      return { deleted: true, profileId };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to delete device profile',
      });
    }
  });

  // --- Session Device Profile Attachment (for MQTT tracker routing) ---

  app.post('/api/v1/sessions/:sessionId/device-profiles', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({ deviceProfileId: z.string().trim().min(1) })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'deviceProfileId is required.' });
    }
    try {
      const session = await tracking.attachDeviceProfileToSession(
        sessionId,
        parsed.data.deviceProfileId,
        user,
      );
      const attachedProfile = await deviceProfiles.getProfileById(
        parsed.data.deviceProfileId,
      );
      void mqttConfigPublisher.publishDeviceConfig(parsed.data.deviceProfileId, {
        event: 'session_attached',
        userId: attachedProfile?.userId ?? user.id,
        sessionId: session.id,
        locationName: session.locationName,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        scheduledStartAt: session.scheduledStartAt,
        scheduledEndAt: session.scheduledEndAt,
      });
      hub.broadcastSessionStatus(session);
      return { session };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to attach device profile';
      const code = msg.toLowerCase().includes('not found') ? 404 : 403;
      return reply.code(code).send({ error: msg });
    }
  });

  app.delete(
    '/api/v1/sessions/:sessionId/device-profiles/:profileId',
    async (request, reply) => {
      const user = await requireUser(auth, request, reply);
      if (!user) return;
      const { sessionId, profileId } = request.params as {
        sessionId: string;
        profileId: string;
      };
      try {
        const session = await tracking.detachDeviceProfileFromSession(
          sessionId,
          profileId,
          user,
        );
        hub.broadcastSessionStatus(session);
        return { session };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to detach device profile';
        const code = msg.toLowerCase().includes('not found') ? 404 : 403;
        return reply.code(code).send({ error: msg });
      }
    },
  );

  // --- Anonymous MQTT Tracker Claiming ---

  app.post('/api/v1/sessions/:sessionId/trackers/:trackerId/claim', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId, trackerId } = request.params as {
      sessionId: string;
      trackerId: string;
    };
    try {
      const followingIds = await social.getFollowingUserIds(user.id);
      const res = await tracking.claimSessionTracker(
        sessionId,
        decodeURIComponent(trackerId),
        user,
        followingIds,
      );
      hub.broadcastSessionStatus(res.session);
      return reply.send(res);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode ?? 400;
      const msg = err instanceof Error ? err.message : 'Unable to claim tracker';
      const resolvedCode =
        code !== 400
          ? code
          : msg.toLowerCase().includes('forbidden')
            ? 403
            : msg.toLowerCase().includes('not found')
              ? 404
              : 400;
      return reply.code(resolvedCode).send({ error: msg });
    }
  });

  // --- Tracking Sessions & Public Events ---

  app.post('/api/v1/sessions', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const parsed = createSessionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        issues: parsed.error.issues,
      });
    }

    const validDeviceProfileIds = parsed.data.deviceProfileIds
      ? await deviceProfiles.filterOwnedProfileIds(
          user.id,
          parsed.data.deviceProfileIds,
        )
      : undefined;

    const session = await tracking.createSession(user, {
      ...parsed.data,
      deviceProfileIds: validDeviceProfileIds,
    });
    hub.broadcastSessionStatus(session);
    if (session.status === 'active') {
      mqttConfigPublisher.publishSessionState(session.id, {
        status: 'active',
        timestamp: session.startedAt,
        startedBy: user.id,
        startedByName: user.displayName,
      });
    }
    return reply.code(201).send({ session });
  });

  app.post('/api/v1/sessions/:sessionId/start', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = await tracking.startSession(sessionId, user);
      hub.notifySessionStarted(session, user.id, user.displayName);
      mqttConfigPublisher.publishSessionState(session.id, {
        status: 'active',
        timestamp: session.startedAt,
        startedBy: user.id,
        startedByName: user.displayName,
      });
      return { session };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Unable to start session',
      });
    }
  });

  app.post('/api/v1/sessions/:sessionId/stop', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = await tracking.stopSession(sessionId, user);
      hub.notifySessionStopped(session, 'manual', user.displayName);
      mqttConfigPublisher.publishSessionState(session.id, {
        status: 'complete',
        timestamp: session.endedAt ?? new Date().toISOString(),
        endedBy: user.id,
        endedByName: user.displayName,
      });
      return { session };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Unable to stop session',
      });
    }
  });

  /**
   * Removes a participant from a session.
   * Allowed for the event host (including removing themselves to be host-only),
   * for any participant removing themselves, or for a superuser.
   */
  app.delete(
    '/api/v1/sessions/:sessionId/participants/:participantUserId',
    async (request, reply) => {
      const user = await requireUser(auth, request, reply);
      if (!user) return;

      const { sessionId, participantUserId } = request.params as {
        sessionId: string;
        participantUserId: string;
      };
      try {
        const session = await tracking.removeParticipant(
          sessionId,
          participantUserId,
          user,
        );
        hub.broadcastSessionStatus(session);
        return { session };
      } catch (err) {
        return reply.code(403).send({
          error: err instanceof Error ? err.message : 'Unable to remove participant',
        });
      }
    },
  );

  /**
   * Adds the authenticated user as a participant of a session (e.g. when a host
   * clicks "Start Tracking" on an event they host).
   */
  app.post('/api/v1/sessions/:sessionId/participants/self', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = await tracking.joinAsParticipant(sessionId, user);
      hub.broadcastSessionStatus(session);
      return { session };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Unable to join as participant',
      });
    }
  });

  app.patch('/api/v1/sessions/:sessionId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    const parsed = updateSessionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid event update payload',
        issues: parsed.error.issues,
      });
    }

    try {
      const session = await tracking.updateSession(sessionId, user, parsed.data);
      hub.broadcastSessionStatus(session);
      if (parsed.data.status === 'active') {
        mqttConfigPublisher.publishSessionState(session.id, {
          status: 'active',
          timestamp: session.startedAt,
          startedBy: user.id,
          startedByName: user.displayName,
        });
      } else if (
        parsed.data.status === 'completed' ||
        parsed.data.status === 'finished' ||
        parsed.data.status === 'stopped'
      ) {
        mqttConfigPublisher.publishSessionState(session.id, {
          status: 'complete',
          timestamp: session.endedAt ?? new Date().toISOString(),
          endedBy: user.id,
          endedByName: user.displayName,
        });
      }
      return { session };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to update event';
      const code = message.includes('Only the event creator')
        ? 403
        : message.includes('not found')
          ? 404
          : 400;
      return reply.code(code).send({ error: message });
    }
  });

  app.delete('/api/v1/sessions/:sessionId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    try {
      const { result, participantIds } = await tracking.deleteSession(
        sessionId,
        user,
      );
      hub.notifySessionDeleted(sessionId, participantIds);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to delete event';
      const code = message.includes('Only the event creator')
        ? 403
        : message.includes('not found')
          ? 404
          : 400;
      return reply.code(code).send({ error: message });
    }
  });

  app.get('/api/v1/sessions', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const query = request.query as {
      scope?: string;
      search?: string;
      starredOnly?: string;
      date?: string;
      tzOffsetMinutes?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: string;
      offset?: string;
    };
    const scope = query.scope === 'mine' ? 'mine' : 'all';
    const starredOnly =
      query.starredOnly === 'true' || query.starredOnly === '1';
    const parsedLimit = query.limit !== undefined ? Number(query.limit) : undefined;
    const parsedOffset = query.offset !== undefined ? Number(query.offset) : undefined;
    const parsedTzOffset =
      query.tzOffsetMinutes !== undefined ? Number(query.tzOffsetMinutes) : undefined;

    const followingIds = await social.getFollowingUserIds(user.id);
    const result = await tracking.querySessionsFeedForUser(user, followingIds, {
      scope,
      search: query.search,
      starredOnly,
      date: query.date,
      tzOffsetMinutes:
        parsedTzOffset !== undefined && Number.isFinite(parsedTzOffset)
          ? parsedTzOffset
          : undefined,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      limit:
        parsedLimit !== undefined && Number.isFinite(parsedLimit)
          ? parsedLimit
          : undefined,
      offset:
        parsedOffset !== undefined && Number.isFinite(parsedOffset)
          ? parsedOffset
          : undefined,
    });
    return result;
  });

  app.post('/api/v1/sessions/:sessionId/star', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({ starred: z.boolean().optional() })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid star toggle payload' });
    }
    try {
      const followingIds = await social.getFollowingUserIds(user.id);
      const result = await tracking.toggleSessionStar(
        sessionId,
        user,
        followingIds,
        parsed.data.starred,
      );
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to update session star';
      const code = message.includes('Forbidden')
        ? 403
        : message.includes('not found')
          ? 404
          : 400;
      return reply.code(code).send({ error: message });
    }
  });

  app.get('/api/v1/sessions/:sessionId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    try {
      const followingIds = await social.getFollowingUserIds(user.id);
      const detail = await tracking.getSessionDetail(sessionId, user, followingIds);
      return detail;
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Session lookup failed',
      });
    }
  });

  // --- Social Following & Invite-a-Friend Endpoints ---

  app.get('/api/v1/social/following', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const following = await social.listFollowing(user.id);
    return { following };
  });

  app.get('/api/v1/social/followers', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const followers = await social.listFollowers(user.id);
    return { followers };
  });

  app.get('/api/v1/social/users/:targetUserId/sessions', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { targetUserId } = request.params as { targetUserId: string };
    try {
      const followingIds = await social.getFollowingUserIds(user.id);
      const data = await tracking.listEventsForFollowedUser(
        user,
        targetUserId,
        followingIds,
      );
      return data;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to load user events';
      const code = message.includes('Follow this user')
        ? 403
        : message.includes('not found')
          ? 404
          : 400;
      return reply.code(code).send({ error: message });
    }
  });

  app.post('/api/v1/social/follow', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const parsed = z
      .object({ targetUserId: z.string().min(1).max(128) })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Valid targetUserId is required.',
      });
    }

    try {
      const result = await social.followUser(user, parsed.data.targetUserId);
      return reply.code(result.alreadyFollowing ? 200 : 201).send(result);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to follow user',
      });
    }
  });

  app.delete('/api/v1/social/following/:targetUserId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { targetUserId } = request.params as { targetUserId: string };
    const removed = await social.unfollowUser(user, targetUserId);
    return { unfollowed: removed, targetUserId };
  });

  app.delete('/api/v1/social/followers/:followerUserId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { followerUserId } = request.params as { followerUserId: string };
    const removed = await social.removeFollower(user, followerUserId);
    return { removed, followerUserId };
  });

  app.post('/api/v1/social/invite-friend', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const parsed = z
      .object({ email: z.string().email('Please enter a valid email address.') })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Valid email is required.',
      });
    }

    try {
      const result = await social.inviteFriendByEmail(user, parsed.data.email);
      return reply.send(result);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to invite friend',
      });
    }
  });

  app.post('/api/v1/sessions/:sessionId/telemetry', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    const batchSchema = z.object({
      samples: z.array(telemetrySchema).min(1).max(500),
    });

    const parsed = batchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid telemetry batch',
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await tracking.ingestSessionBatch(
        user,
        sessionId,
        parsed.data.samples,
      );
      if (result.latest) {
        hub.broadcastPosition(result.latest.snapshot);
        hub.broadcastSessionPosition(sessionId, result.latest.sample);
        for (const alert of result.latest.alerts) {
          hub.broadcastGeofenceAlert(alert);
        }
      }
      return reply.code(202).send(result);
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Telemetry ingest failed',
      });
    }
  });

  app.post('/api/v1/sessions/:sessionId/verify-checksum', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({
        clientChecksum: z.string().min(16).max(128),
        sampleCount: z.number().int().nonnegative(),
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid checksum payload',
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await tracking.verifySessionChecksum(
        sessionId,
        user,
        parsed.data.clientChecksum,
        parsed.data.sampleCount,
      );
      if (result.matched && result.session) {
        hub.broadcastSessionStatus(result.session);
      }
      return reply.send(result);
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Checksum verification failed',
      });
    }
  });

  app.post('/api/v1/sessions/:sessionId/telemetry/reconcile', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({
        samples: z.array(telemetrySchema).max(2000),
        replaceExisting: z.boolean().default(true),
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid reconcile telemetry payload',
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await tracking.reconcileSessionTelemetry(
        user,
        sessionId,
        parsed.data.samples,
        parsed.data.replaceExisting,
      );
      return reply.send(result);
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Telemetry reconciliation failed',
      });
    }
  });

  app.post('/api/v1/sessions/:sessionId/invite', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({ emails: z.array(z.string().email()).min(1).max(100) })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid email list',
        issues: parsed.error.issues,
      });
    }

    try {
      const session = await tracking.inviteToEvent(
        sessionId,
        user,
        parsed.data.emails,
      );
      return { session };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Invite failed',
      });
    }
  });

  app.get('/api/v1/events/preview/:inviteToken', async (request, reply) => {
    const { inviteToken } = request.params as { inviteToken: string };
    const event = await tracking.previewEventByToken(inviteToken);
    if (!event) {
      return reply.code(404).send({ error: 'Invite link is invalid or expired' });
    }
    return { event };
  });

  app.post('/api/v1/events/join', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;

    const parsed = z
      .object({
        sessionId: z.string().optional(),
        inviteToken: z.string().optional(),
      })
      .refine((v) => Boolean(v.sessionId || v.inviteToken), {
        message: 'Provide either sessionId or inviteToken',
      })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid join payload',
        issues: parsed.error.issues,
      });
    }

    try {
      const session = await tracking.joinEvent(user, parsed.data);
      hub.broadcastSessionStatus(session);
      return { session };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Unable to join event',
      });
    }
  });

  // --- Legacy & Headless GIS Telemetry Endpoints ---

  app.post('/api/v1/telemetry', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;

    const parsed = telemetrySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        issues: parsed.error.issues,
      });
    }

    const result = await tracking.ingestTelemetry(parsed.data);
    hub.broadcastPosition(result.snapshot);
    if (result.sample.sessionId) {
      hub.broadcastSessionPosition(result.sample.sessionId, result.sample);
    }
    for (const alert of result.alerts) {
      hub.broadcastGeofenceAlert(alert);
    }

    return reply.code(202).send(result);
  });

  app.get('/api/v1/devices', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;
    const query = request.query as { limit?: string };
    const limit = Math.min(Math.max(Number.parseInt(query.limit ?? '100', 10) || 100, 1), 500);
    const devices = await tracking.listDevices(limit);
    return { devices };
  });

  app.get('/api/v1/devices/nearby', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;

    const querySchema = z.object({
      lon: z.coerce.number().min(-180).max(180),
      lat: z.coerce.number().min(-90).max(90),
      radiusMeters: z.coerce.number().positive().max(500000).default(1000),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    });

    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid nearby GIS query parameters',
        issues: parsed.error.issues,
      });
    }

    const results = await tracking.findNearbyDevices(
      parsed.data.lon,
      parsed.data.lat,
      parsed.data.radiusMeters,
      parsed.data.limit,
    );
    return { results };
  });

  app.post('/api/v1/devices/within', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;

    const parsed = z.object({ geometry: polygonSchema }).safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid GeoJSON Polygon',
        issues: parsed.error.issues,
      });
    }

    const devices = await tracking.findDevicesWithinPolygon(parsed.data.geometry);
    return { devices };
  });

  app.get('/api/v1/devices/:deviceId/history', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;

    const { deviceId } = request.params as { deviceId: string };
    const query = request.query as { from?: string; to?: string; limit?: string };
    const limit = Math.min(Math.max(Number.parseInt(query.limit ?? '250', 10) || 250, 1), 1000);

    const samples = await tracking.getDeviceHistory(
      deviceId,
      query.from,
      query.to,
      limit,
    );
    return { deviceId, samples };
  });

  app.post('/api/v1/geofences', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;

    const parsed = createGeofenceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid geofence payload',
        issues: parsed.error.issues,
      });
    }

    const geofence = await tracking.createGeofence(parsed.data);
    return reply.code(201).send({ geofence });
  });

  app.get('/api/v1/geofences', async (request, reply) => {
    if (!checkApiKeyOrBearer(config, auth, request, reply)) return;
    const geofences = await tracking.listGeofences();
    return { geofences };
  });

  // --- Superuser Group & Global Admin Catalog Endpoints ---

  app.get('/api/v1/admin/sessions', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;

    const q = request.query as {
      name?: string;
      creator?: string;
      startFrom?: string;
      startTo?: string;
      status?: string;
      activityType?: string;
    };
    const result = await tracking.searchAllSessionsForSuperuser({
      name: q.name,
      creator: q.creator,
      startFrom: q.startFrom,
      startTo: q.startTo,
      status: (q.status as SessionStatus | 'all' | undefined) ?? 'all',
      activityType: (q.activityType as ActivityType | 'all' | undefined) ?? 'all',
    });
    return result;
  });

  app.get('/api/v1/admin/users', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const { q } = request.query as { q?: string };
    const [users, superuserGroup] = await Promise.all([
      auth.listUsersForAdmin(q),
      auth.getSuperuserGroupInfo(),
    ]);
    return { users, superuserGroup };
  });

  app.get('/api/v1/admin/groups/superuser', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const group = await auth.getSuperuserGroupInfo();
    return { group };
  });

  app.post('/api/v1/admin/groups/superuser/members', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const schema = z
      .object({
        userId: z.string().trim().min(1).optional(),
        email: z.string().trim().email().optional(),
      })
      .refine((v) => Boolean(v.userId || v.email), {
        message: 'Provide either userId or email to grant superuser privilege.',
      });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
    }
    try {
      const result = await auth.grantSuperuserGroup(parsed.data);
      return result;
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Unable to grant superuser privilege',
      });
    }
  });

  app.delete('/api/v1/admin/groups/superuser/members/:userId', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const { userId } = request.params as { userId: string };
    try {
      const result = await auth.revokeSuperuserGroup(userId, admin.id);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to revoke superuser privilege';
      return reply.code(message.includes('not found') ? 404 : 400).send({ error: message });
    }
  });

  app.get('/api/v1/admin/device-profiles', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const { userId } = request.query as { userId?: string };
    const profiles = await deviceProfiles.listAllProfilesWithOwners(userId);
    return { profiles, wsPath: '/mqtt' };
  });

  app.post('/api/v1/admin/users/:userId/device-profiles', async (request, reply) => {
    const admin = await requireSuperuser(auth, request, reply);
    if (!admin) return;
    const { userId } = request.params as { userId: string };
    const targetUser = await auth.getUserById(userId);
    if (!targetUser) {
      return reply.code(404).send({ error: 'Target user not found.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1, 'Device name is required.').max(120),
      description: z.string().max(400).optional(),
      attachToSessionId: z.string().trim().optional(),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid device profile' });
    }

    try {
      const created = await deviceProfiles.createProfile(targetUser.id, {
        name: parsed.data.name,
        description: parsed.data.description,
      });

      mqttConfigPublisher.publishDeviceConfig(created.profile.id, {
        event: 'device_profile_created',
        userId: targetUser.id,
        name: created.profile.name,
        active: true,
        trackingTopic: created.profile.trackingTopic,
        createdBySuperuserId: admin.id,
      });

      let attachedSession = undefined;
      if (parsed.data.attachToSessionId) {
        attachedSession = await tracking.attachDeviceProfileToSession(
          parsed.data.attachToSessionId,
          created.profile.id,
          admin,
        );
        mqttConfigPublisher.publishDeviceConfig(created.profile.id, {
          event: 'session_attached',
          sessionId: attachedSession.id,
          sessionName: attachedSession.locationName,
          trackingTopic: created.profile.trackingTopic,
        });
      }

      return reply.code(201).send({
        profile: created.profile,
        deviceAccessToken: created.deviceAccessToken,
        targetUser: {
          id: targetUser.id,
          email: targetUser.email,
          displayName: targetUser.displayName,
        },
        ...(attachedSession ? { session: attachedSession } : {}),
      });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to create device profile for user',
      });
    }
  });

  app.post(
    '/api/v1/admin/users/:userId/device-profiles/:profileId/regenerate-token',
    async (request, reply) => {
      const admin = await requireSuperuser(auth, request, reply);
      if (!admin) return;
      const { userId, profileId } = request.params as { userId: string; profileId: string };
      try {
        const result = await deviceProfiles.regenerateToken(userId, profileId);
        mqttConfigPublisher.publishDeviceConfig(profileId, {
          event: 'token_regenerated',
          userId,
          active: true,
          regeneratedBySuperuserId: admin.id,
        });
        return result;
      } catch (err) {
        return reply.code(404).send({
          error: err instanceof Error ? err.message : 'Unable to regenerate device token',
        });
      }
    },
  );

  app.post(
    '/api/v1/admin/users/:userId/device-profiles/:profileId/revoke-token',
    async (request, reply) => {
      const admin = await requireSuperuser(auth, request, reply);
      if (!admin) return;
      const { userId, profileId } = request.params as { userId: string; profileId: string };
      try {
        const result = await deviceProfiles.revokeToken(userId, profileId);
        mqttConfigPublisher.publishDeviceConfig(profileId, {
          event: 'token_revoked',
          userId,
          active: false,
          revokedBySuperuserId: admin.id,
        });
        return result;
      } catch (err) {
        return reply.code(404).send({
          error: err instanceof Error ? err.message : 'Unable to revoke device token',
        });
      }
    },
  );

  // --- Expiring Public Session Share Links (Live Kiosk & Post-Event Scoreboard) ---

  app.post('/api/v1/sessions/:sessionId/share-links', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId } = request.params as { sessionId: string };
    const parsed = z
      .object({
        expiresInMinutes: z.number().min(5).max(10080).optional(),
        accessMode: z.enum(['fan', 'kiosk', 'scoreboard', 'spectator']).optional(),
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'expiresInMinutes must be between 5 minutes and 10080 minutes (7 days).',
        issues: parsed.error.issues,
      });
    }
    try {
      const shareLink = await shareLinks.createShareLink(
        sessionId,
        user,
        parsed.data.expiresInMinutes,
        parsed.data.accessMode ?? 'fan',
      );
      return reply.code(201).send({ shareLink });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create share link';
      const code = msg.toLowerCase().includes('not found')
        ? 404
        : msg.toLowerCase().includes('forbidden')
          ? 403
          : 400;
      return reply.code(code).send({ error: msg });
    }
  });

  app.get('/api/v1/sessions/:sessionId/share-links', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId } = request.params as { sessionId: string };
    try {
      const links = await shareLinks.listShareLinksForSession(sessionId, user);
      return { shareLinks: links };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to list share links';
      const code = msg.toLowerCase().includes('not found')
        ? 404
        : msg.toLowerCase().includes('forbidden')
          ? 403
          : 400;
      return reply.code(code).send({ error: msg });
    }
  });

  app.delete('/api/v1/sessions/:sessionId/share-links/:linkId', async (request, reply) => {
    const user = await requireUser(auth, request, reply);
    if (!user) return;
    const { sessionId, linkId } = request.params as {
      sessionId: string;
      linkId: string;
    };
    const query = request.query as { permanent?: string };
    try {
      if (query.permanent === 'true' || query.permanent === '1') {
        const result = await shareLinks.deleteShareLink(sessionId, linkId, user);
        return result;
      }
      const shareLink = await shareLinks.revokeShareLink(sessionId, linkId, user);
      return { shareLink };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to update share link';
      const code = msg.toLowerCase().includes('not found')
        ? 404
        : msg.toLowerCase().includes('forbidden')
          ? 403
          : 400;
      return reply.code(code).send({ error: msg });
    }
  });

  /**
   * Public unauthenticated endpoint for viewing an active/completed session
   * via an unexpired share link (Kiosk / TV / Tablet / Scoreboard view).
   */
  app.get('/api/v1/public/share/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await shareLinks.resolveActiveShareLink(token);
    if (resolved.status === 'not_found') {
      return reply.code(404).send({
        error: 'Share link not found.',
        reason: 'not_found',
      });
    }
    if (resolved.status === 'revoked') {
      return reply.code(410).send({
        error: 'This share link has been revoked by the event creator.',
        reason: 'revoked',
        revokedAt: resolved.link.revokedAt,
      });
    }
    if (resolved.status === 'expired') {
      return reply.code(410).send({
        error: 'This share link has expired.',
        reason: 'expired',
        expiresAt: resolved.link.expiresAt,
      });
    }

    try {
      const snapshot = await tracking.getPublicSessionSnapshot(
        resolved.link.sessionId,
      );
      return {
        shareLink: resolved.link,
        session: snapshot.session,
        tracks: snapshot.tracks,
        serverTime: new Date().toISOString(),
      };
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Session not found.',
      });
    }
  });

  const scoreboardMutationSchema = z.discriminatedUnion('action', [
    z.object({
      action: z.literal('add_point'),
      team: z.enum(['home', 'away']),
      points: z.number().int().min(1).max(100),
      label: z.string().min(1).max(60),
      period: z.string().max(40).optional(),
      participantIds: z.array(z.string().min(1).max(128)).max(20).optional(),
    }),
    z.object({
      action: z.literal('update_point_participants'),
      eventId: z.string().min(1).max(128),
      participantIds: z.array(z.string().min(1).max(128)).max(20),
    }),
    z.object({
      action: z.literal('update_point_timestamp'),
      eventId: z.string().min(1).max(128),
      timestamp: z.string().min(1).max(64),
      period: z.string().max(40).optional(),
    }),
    z.object({
      action: z.literal('remove_point'),
      eventId: z.string().min(1).max(128),
    }),
    z.object({
      action: z.literal('update_meta'),
      homeTeamName: z.string().min(1).max(40).optional(),
      awayTeamName: z.string().min(1).max(40).optional(),
      period: z.string().min(1).max(40).optional(),
    }),
    z.object({
      action: z.literal('set_race_order'),
      raceOrder: z.array(z.string().min(1).max(128)).max(200),
      movedParticipantId: z.string().min(1).max(128).optional(),
      movedParticipantName: z.string().max(80).optional(),
      fromPosition: z.number().int().min(1).optional(),
      toPosition: z.number().int().min(1).optional(),
      overtakenParticipantId: z.string().min(1).max(128).optional(),
      overtakenParticipantName: z.string().max(80).optional(),
    }),
    z.object({
      action: z.literal('remove_race_log'),
      eventId: z.string().min(1).max(128),
    }),
    z.object({
      action: z.literal('update_race_log_participant'),
      eventId: z.string().min(1).max(128),
      participantId: z.string().min(1).max(128),
      participantName: z.string().min(1).max(80),
    }),
    z.object({
      action: z.literal('update_race_log_timestamp'),
      eventId: z.string().min(1).max(128),
      timestamp: z.string().min(1).max(64),
    }),
    z.object({
      action: z.literal('reset_race_order'),
      raceOrder: z.array(z.string().min(1).max(128)).max(200),
    }),
  ]);

  /**
   * Collaborative unauthenticated scoreboard update endpoint gated by an active
   * private `'scoreboard'` share link token. Broadcasts changes in real time to
   * all connected Scoreboard collaborators, Fan/Kiosk views, and Web/Mobile clients.
   */
  app.post('/api/v1/public/share/:token/scoreboard', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await shareLinks.resolveActiveShareLink(token);
    if (resolved.status === 'not_found') {
      return reply.code(404).send({
        error: 'Share link not found.',
        reason: 'not_found',
      });
    }
    if (resolved.status === 'revoked') {
      return reply.code(410).send({
        error: 'This share link has been revoked by the event creator.',
        reason: 'revoked',
        revokedAt: resolved.link.revokedAt,
      });
    }
    if (resolved.status === 'expired') {
      return reply.code(410).send({
        error: 'This share link has expired.',
        reason: 'expired',
        expiresAt: resolved.link.expiresAt,
      });
    }
    if (resolved.link.accessMode !== 'scoreboard') {
      return reply.code(403).send({
        error: 'This link is read-only. Use the private Scoreboard link to edit scores.',
        reason: 'read_only',
      });
    }

    const parsed = scoreboardMutationSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid scoreboard update payload.',
        issues: parsed.error.issues,
      });
    }

    try {
      const scoreboard = await tracking.applyScoreboardMutation(
        resolved.link.sessionId,
        parsed.data,
      );
      hub.broadcastSessionScoreboard(resolved.link.sessionId, scoreboard);
      mqttConfigPublisher.publishSessionScoreboard(
        resolved.link.sessionId,
        scoreboard,
      );
      return { scoreboard };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to update scoreboard';
      return reply.code(msg.toLowerCase().includes('not found') ? 404 : 400).send({
        error: msg,
      });
    }
  });

  app.get('/ws', { websocket: true }, async (socket, request) => {
    const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
    const shareTokenParam = url.searchParams.get('shareToken');

    // Public read-only Kiosk/Scoreboard WebSocket mode authenticated strictly by an active shareToken
    if (shareTokenParam) {
      const resolved = await shareLinks.resolveActiveShareLink(shareTokenParam);
      if (resolved.status !== 'active') {
        socket.close(4010, 'Share link expired or invalid');
        return;
      }
      const allowedSessionId = resolved.link.sessionId;
      const expiresAtMs = new Date(resolved.link.expiresAt).getTime();

      hub.register(socket, undefined);
      hub.updateSubscription(socket, undefined, undefined, [allowedSessionId]);

      const expiryCheck = setInterval(() => {
        if (Date.now() >= expiresAtMs) {
          clearInterval(expiryCheck);
          try {
            socket.close(4010, 'Share link expired');
          } catch {
            // ignore close error
          }
        }
      }, 15_000);

      socket.on('message', (raw: { toString(): string }) => {
        try {
          const msg = JSON.parse(raw.toString()) as WsClientMessage;
          if (msg.type === 'ping') {
            hub.send(socket, { type: 'pong', serverTime: new Date().toISOString() });
          }
        } catch {
          // ignore malformed messages on public read-only stream
        }
      });

      socket.on('close', () => {
        clearInterval(expiryCheck);
        hub.unregister(socket);
      });
      return;
    }

    const jwtParam = url.searchParams.get('token');
    const verifiedJwt = jwtParam ? auth.verifyToken(jwtParam) : null;

    if (config.apiKey && !verifiedJwt) {
      const token = url.searchParams.get('apiKey') ?? request.headers['x-api-key'];
      if (token !== config.apiKey) {
        socket.close(1008, 'Unauthorized');
        return;
      }
    }

    hub.register(socket, verifiedJwt?.sub);

    socket.on('message', async (raw: { toString(): string }) => {
      try {
        const msg = JSON.parse(raw.toString()) as WsClientMessage;
        if (msg.type === 'ping') {
          hub.send(socket, { type: 'pong', serverTime: new Date().toISOString() });
          return;
        }
        if (msg.type === 'subscribe') {
          hub.updateSubscription(socket, msg.entityIds, msg.deviceIds, msg.sessionIds);
          return;
        }
        if (msg.type === 'session:live:subscribe') {
          if (!verifiedJwt) {
            hub.send(socket, {
              type: 'error',
              message: 'Authentication required for live session subscriptions.',
            });
            return;
          }
          const wsUser = await auth.getUserById(verifiedJwt.sub);
          if (!wsUser) {
            hub.send(socket, { type: 'error', message: 'User account not found.' });
            return;
          }
          const followingIds = await social.getFollowingUserIds(wsUser.id);
          const { positions, orderedUserIds } =
            await tracking.getLatestSessionPositions(
              msg.sessionId,
              wsUser,
              followingIds,
              20,
            );
          hub.subscribeLiveSession(socket, msg.sessionId, orderedUserIds);
          hub.send(socket, {
            type: 'session:live:snapshot',
            sessionId: msg.sessionId,
            positions,
            orderedUserIds,
          });
          return;
        }
        if (msg.type === 'session:live:unsubscribe') {
          hub.unsubscribeLiveSession(socket, msg.sessionId);
          return;
        }
        if (msg.type === 'telemetry:ingest') {
          const parsed = telemetrySchema.safeParse(msg.payload);
          if (!parsed.success) {
            hub.send(socket, {
              type: 'error',
              message: 'Invalid telemetry payload over WebSocket',
            });
            return;
          }
          const enriched = verifiedJwt
            ? {
                ...parsed.data,
                userId: parsed.data.userId ?? verifiedJwt.sub,
                userDisplayName: parsed.data.userDisplayName ?? verifiedJwt.displayName,
              }
            : parsed.data;
          const result = await tracking.ingestTelemetry(enriched);
          hub.broadcastPosition(result.snapshot);
          if (result.sample.sessionId) {
            hub.broadcastSessionPosition(result.sample.sessionId, result.sample);
          }
          for (const alert of result.alerts) {
            hub.broadcastGeofenceAlert(alert);
          }
        }
      } catch (err) {
        hub.send(socket, {
          type: 'error',
          message: err instanceof Error ? err.message : 'Malformed WebSocket message',
        });
      }
    });

    socket.on('close', () => {
      hub.unregister(socket);
    });
  });
}
