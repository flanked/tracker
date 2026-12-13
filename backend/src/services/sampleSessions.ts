import { randomBytes, scryptSync } from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  computeCompassBearingDegrees,
  haversineDistanceMeters,
  toGeoJsonPoint,
  type DeviceProtocol,
  type DeviceSourceType,
  type UserGender,
  type UserProfile,
} from '@tracking/shared';
import type {
  MongoTrackingDatabase,
  PositionDocument,
  SessionDocument,
  UserDocument,
} from '../db/mongo.js';

export const DEFAULT_SAMPLE_RUN_SESSION_ID = '675100000000000000000001';
export const DEFAULT_SAMPLE_SOCCER_SESSION_ID = '675100000000000000000002';
export const DEFAULT_SAMPLE_UPCOMING_SOCCER_ID = '675100000000000000000003';
export const DEFAULT_SAMPLE_UPCOMING_RUN_ID = '675100000000000000000004';

const SAMPLE_PLAYER_1_ID = '675100000000000000000101';
const SAMPLE_PLAYER_2_ID = '675100000000000000000102';

interface SampleSoccerPlayerSeed {
  knownId: string;
  email: string;
  firstName: string;
  lastName: string;
  gender: UserGender;
  dateOfBirth: string;
  deviceId: string;
  deviceName: string;
  sourceType: DeviceSourceType;
  protocol: DeviceProtocol;
  seedOffset: number;
  anchors: Array<[number, number, number]>;
}

const SAMPLE_SOCCER_TEAMMATES: SampleSoccerPlayerSeed[] = [
  {
    knownId: SAMPLE_PLAYER_1_ID,
    email: 'maya.chen@test.internal',
    firstName: 'Maya',
    lastName: 'Chen',
    gender: 'female',
    dateOfBirth: '1992-08-15',
    deviceId: 'applewatch-maya-bmo',
    deviceName: 'Apple Watch Ultra 2',
    sourceType: 'apple_watch',
    protocol: 'watch_connectivity',
    seedOffset: 101,
    // Attacking striker operating across the north half, penalty box, and right wing
    anchors: [
      [0.62, 0.12, 18], // north penalty arc
      [0.86, -0.18, 16], // north-west 6-yard box run
      [0.45, 0.58, 14], // attacking right wing
      [0.78, 0.34, 16], // far post right
      [0.18, 0.08, 18], // drop to link midfield
      [0.88, 0.04, 15], // central striker box hotspot
      [0.52, -0.52, 14], // left attacking channel
      [0.74, -0.22, 17], // inside left channel
      [0.30, 0.25, 16], // high press trigger
      [0.82, 0.10, 18], // box revisit
    ],
  },
  {
    knownId: SAMPLE_PLAYER_2_ID,
    email: 'liam.patel@test.internal',
    firstName: 'Liam',
    lastName: 'Patel',
    gender: 'male',
    dateOfBirth: '1989-11-03',
    deviceId: 'wearos-liam-bmo',
    deviceName: 'Pixel Watch 3',
    sourceType: 'wear_os',
    protocol: 'wearable_data_layer',
    seedOffset: 207,
    // Sweeper / fullback covering the south half, defensive box, and left/right touchlines
    anchors: [
      [-0.58, -0.10, 20], // south defensive central zone
      [-0.82, 0.18, 18], // south penalty box clearance
      [-0.35, -0.62, 15], // left-back overlap
      [-0.12, -0.48, 16], // midfield left touchline
      [-0.68, -0.35, 18], // defensive left channel
      [-0.76, -0.02, 20], // central defensive box hotspot
      [-0.40, 0.48, 16], // right defensive cover
      [-0.15, 0.15, 16], // holding midfield cover
      [-0.84, -0.20, 17], // back post sweep
      [-0.52, 0.08, 19], // defensive line reset
    ],
  },
];

function hashSamplePassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

async function ensureSampleTeammateUser(
  mongo: MongoTrackingDatabase,
  seed: SampleSoccerPlayerSeed,
): Promise<UserProfile> {
  const existing = await mongo.collections.users.findOne({ email: seed.email });
  if (existing?._id) {
    return {
      id: existing._id.toHexString(),
      email: existing.email,
      firstName: existing.firstName,
      lastName: existing.lastName,
      displayName: existing.displayName,
      gender: existing.gender,
      dateOfBirth: existing.dateOfBirth,
      preferredTrackingDevice: existing.preferredTrackingDevice ?? 'auto',
      preferredUpdateRate: existing.preferredUpdateRate ?? 'auto',
      autoStartStopEvents: Boolean(existing.autoStartStopEvents),
      groups: Array.isArray(existing.groups) ? existing.groups : [],
      createdAt: existing.createdAt.toISOString(),
    };
  }

  const _id = new ObjectId(seed.knownId);
  const now = new Date();
  const displayName = `${seed.firstName} ${seed.lastName}`;
  const doc: UserDocument = {
    _id,
    email: seed.email,
    firstName: seed.firstName,
    lastName: seed.lastName,
    displayName,
    gender: seed.gender,
    dateOfBirth: seed.dateOfBirth,
    preferredTrackingDevice: 'auto',
    preferredUpdateRate: 'auto',
    autoStartStopEvents: false,
    passwordHash: hashSamplePassword('sample@123'),
    createdAt: now,
    updatedAt: now,
  };

  await mongo.collections.users.replaceOne({ _id }, doc, { upsert: true });
  return {
    id: _id.toHexString(),
    email: doc.email,
    firstName: doc.firstName,
    lastName: doc.lastName,
    displayName: doc.displayName,
    gender: doc.gender,
    dateOfBirth: doc.dateOfBirth,
    preferredTrackingDevice: 'auto',
    preferredUpdateRate: 'auto',
    autoStartStopEvents: false,
    groups: [],
    createdAt: now.toISOString(),
  };
}

export interface SampleSessionIds {
  runSessionId: string;
  soccerSessionId: string;
}

function parseKnownObjectId(raw: string, fallback: string): ObjectId {
  return ObjectId.isValid(raw) ? new ObjectId(raw) : new ObjectId(fallback);
}

/**
 * Generates a realistic 5.0 km run along Toronto's Martin Goodman Waterfront Trail
 * (Ontario Place / Coronation Park -> HTO Park -> Harbourfront Centre -> Sugar Beach -> Parliament Slip).
 */
function buildTorontoWaterfront5kTrack(
  sessionId: string,
  user: UserProfile,
  startedAt: Date,
): { positions: PositionDocument[]; endedAt: Date; totalMeters: number } {
  const waypoints: Array<[number, number]> = [
    [43.6317, -79.4235], // Marilyn Bell Park / Ontario Place West
    [43.6307, -79.4162], // Ontario Place Waterfront
    [43.6328, -79.4068], // Coronation Park
    [43.6352, -79.3985], // Little Norway Park
    [43.6378, -79.3900], // HTO Park
    [43.6386, -79.3822], // Harbourfront Centre
    [43.6406, -79.3760], // Jack Layton Ferry Terminal
    [43.6435, -79.3690], // Sugar Beach
    [43.6459, -79.3628], // Sherbourne Common / Parliament Slip
    [43.6472, -79.3572], // Keating Channel Trail
  ];

  // Build dense 5,000m path sampled every 2 seconds (~3.2 m/s => ~1560s => ~780 samples)
  const targetDistanceMeters = 5000;
  const stepSeconds = 2;
  const baseSpeedMps = 3.2; // ~5:12 min/km pace

  const positions: PositionDocument[] = [];
  let elapsedSec = 0;
  let totalDist = 0;
  let segIdx = 0;
  let segOffsetDist = 0;

  let prevLat = waypoints[0][0];
  let prevLon = waypoints[0][1];

  while (totalDist < targetDistanceMeters && segIdx < waypoints.length - 1) {
    const [aLat, aLon] = waypoints[segIdx];
    const [bLat, bLon] = waypoints[segIdx + 1];
    const segLen = haversineDistanceMeters(aLat, aLon, bLat, bLon);

    // Subtle pace variation (2.9 - 3.6 m/s) along the waterfront
    const speed =
      baseSpeedMps + 0.3 * Math.sin(elapsedSec / 45) + 0.12 * Math.cos(elapsedSec / 17);
    const stepMeters = speed * stepSeconds;
    segOffsetDist += stepMeters;

    while (segOffsetDist > segLen && segIdx < waypoints.length - 2) {
      segOffsetDist -= segLen;
      segIdx += 1;
      break;
    }

    const [curALat, curALon] = waypoints[segIdx];
    const [curBLat, curBLon] = waypoints[Math.min(segIdx + 1, waypoints.length - 1)];
    const curSegLen = Math.max(1, haversineDistanceMeters(curALat, curALon, curBLat, curBLon));
    const t = Math.min(1, segOffsetDist / curSegLen);

    // Slight lateral GPS trail curve (~1.5m)
    const lat = curALat + (curBLat - curALat) * t + Math.sin(elapsedSec / 12) * 0.000012;
    const lon = curALon + (curBLon - curALon) * t + Math.cos(elapsedSec / 15) * 0.000012;

    const deltaMeters =
      positions.length === 0 ? 0 : haversineDistanceMeters(prevLat, prevLon, lat, lon);
    totalDist += deltaMeters;

    const heading =
      positions.length === 0
        ? computeCompassBearingDegrees(curALat, curALon, curBLat, curBLon)
        : computeCompassBearingDegrees(prevLat, prevLon, lat, lon);

    const recordedAt = new Date(startedAt.getTime() + elapsedSec * 1000);
    positions.push({
      sessionId,
      userId: user.id,
      userDisplayName: user.displayName,
      deviceId: 'wearos-test-watch',
      deviceName: 'Pixel Watch 3',
      entityId: user.id,
      sourceType: 'wear_os',
      protocol: 'wearable_data_layer',
      location: toGeoJsonPoint(lat, lon),
      altitudeMeters: 77 + Math.sin(elapsedSec / 90) * 2.5,
      accuracyMeters: 3.2,
      speedMetersPerSec: Math.round(speed * 100) / 100,
      headingDegrees: heading !== null ? Math.round(heading) : 72,
      satellites: 11,
      recordedAt,
    });

    prevLat = lat;
    prevLon = lon;
    elapsedSec += stepSeconds;

    if (t >= 1 && segIdx >= waypoints.length - 2) {
      break;
    }
  }

  const endedAt = new Date(startedAt.getTime() + elapsedSec * 1000);
  return { positions, endedAt, totalMeters: Math.round(totalDist) };
}

const DEFAULT_MIDFIELDER_ANCHORS: Array<[number, number, number]> = [
  [0.0, 0.0, 22], // center circle hotspot
  [0.55, 0.25, 18], // attacking right half-space
  [0.78, 0.05, 16], // top of north penalty box (hotspot)
  [0.2, -0.45, 15], // left midfield wing
  [-0.25, 0.1, 18], // defensive midfield
  [0.05, 0.05, 20], // center circle revisit
  [0.72, -0.15, 15], // attacking left box
  [0.35, 0.55, 14], // right wing run
  [-0.55, -0.1, 16], // defensive box edge
  [0.0, -0.05, 22], // midfield hub revisit
];

/**
 * Generates a 1-hour (3600s) soccer match track on the pitch at BMO Field, Toronto, ON
 * (center ~43.633223, -79.418562), with natural role-based hotspots for the Heat Graph.
 */
function buildBmoFieldSoccer1hTrack(
  sessionId: string,
  user: UserProfile,
  startedAt: Date,
  options?: {
    anchors?: Array<[number, number, number]>;
    seedOffset?: number;
    deviceId?: string;
    deviceName?: string;
    sourceType?: DeviceSourceType;
    protocol?: DeviceProtocol;
  },
): { positions: PositionDocument[]; endedAt: Date } {
  const centerLat = 43.633223;
  const centerLon = -79.418562;

  // BMO Field pitch half-dimensions (~52m N/S, ~34m E/W)
  const halfLat = 0.00043;
  const halfLon = 0.00037;
  const seedOffset = options?.seedOffset ?? 0;

  // Deterministic pseudo-random helper so seeded data is reproducible per player
  const pseudo = (n: number) => {
    const x = Math.sin((n + seedOffset) * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  };

  const anchors = options?.anchors ?? DEFAULT_MIDFIELDER_ANCHORS;
  const deviceId = options?.deviceId ?? 'gnss-test-bmo';
  const deviceName = options?.deviceName ?? 'Bluetooth GNSS (NMEA)';
  const sourceType: DeviceSourceType = options?.sourceType ?? 'ble_gnss';
  const protocol: DeviceProtocol = options?.protocol ?? 'nmea_ble';

  const totalDurationSec = 3600; // 1 full hour
  const stepSeconds = 2; // 1801 samples => 2-3 rows in every 3s speed window
  const positions: PositionDocument[] = [];

  let currentLat = centerLat + anchors[0][0] * halfLat;
  let currentLon = centerLon + anchors[0][1] * halfLon;
  let targetLat = currentLat;
  let targetLon = currentLon;
  let nextAnchorSwitchSec = 0;
  let anchorCounter = 0;

  for (let sec = 0; sec <= totalDurationSec; sec += stepSeconds) {
    if (sec >= nextAnchorSwitchSec) {
      const anchor = anchors[anchorCounter % anchors.length];
      const jitterLat = (pseudo(anchorCounter * 3 + 1) - 0.5) * 0.00012;
      const jitterLon = (pseudo(anchorCounter * 3 + 2) - 0.5) * 0.00012;
      targetLat = centerLat + anchor[0] * halfLat + jitterLat;
      targetLon = centerLon + anchor[1] * halfLon + jitterLon;
      nextAnchorSwitchSec = sec + anchor[2] + Math.floor(pseudo(anchorCounter * 5) * 14);
      anchorCounter += 1;
    }

    // Halftime pause/walk around player's home half near center (minutes 27-33)
    const isHalftime = sec >= 1620 && sec <= 1980;
    const prevLat = currentLat;
    const prevLon = currentLon;

    if (isHalftime) {
      targetLat = centerLat + Math.sin((sec + seedOffset) / 30) * 0.00006;
      targetLon = centerLon + Math.cos((sec + seedOffset) / 30) * 0.00006;
    }

    const distToTarget = haversineDistanceMeters(
      currentLat,
      currentLon,
      targetLat,
      targetLon,
    );

    // Sprint bursts up to 6.8 m/s, jogging 2.2-3.5 m/s, walking at halftime ~0.6 m/s
    const desiredSpeed = isHalftime
      ? 0.55
      : distToTarget > 25
        ? 5.2 + pseudo(sec) * 1.6
        : distToTarget > 8
          ? 2.4 + pseudo(sec) * 1.4
          : 0.9 + pseudo(sec) * 0.8;

    const maxStepMeters = desiredSpeed * stepSeconds;
    const moveFraction =
      distToTarget > 0.5 ? Math.min(1, maxStepMeters / distToTarget) : 0;

    currentLat = prevLat + (targetLat - prevLat) * moveFraction;
    currentLon = prevLon + (targetLon - prevLon) * moveFraction;

    const movedMeters = haversineDistanceMeters(prevLat, prevLon, currentLat, currentLon);
    const actualSpeed = sec === 0 ? 0 : movedMeters / stepSeconds;
    const heading =
      sec === 0
        ? 0
        : computeCompassBearingDegrees(prevLat, prevLon, currentLat, currentLon);

    positions.push({
      sessionId,
      userId: user.id,
      userDisplayName: user.displayName,
      deviceId,
      deviceName,
      entityId: user.id,
      sourceType,
      protocol,
      location: toGeoJsonPoint(currentLat, currentLon),
      altitudeMeters: 81.5,
      accuracyMeters: sourceType === 'ble_gnss' ? 1.4 : 2.8,
      speedMetersPerSec: Math.round(actualSpeed * 100) / 100,
      headingDegrees: heading !== null ? Math.round(heading) : undefined,
      satellites: sourceType === 'ble_gnss' ? 14 : 11,
      hdop: sourceType === 'ble_gnss' ? 0.7 : 1.0,
      recordedAt: new Date(startedAt.getTime() + sec * 1000),
    });
  }

  const endedAt = new Date(startedAt.getTime() + totalDurationSec * 1000);
  return { positions, endedAt };
}

/**
 * Idempotently ensures the two Toronto sample sessions exist with known primary keys
 * (one copy per session for the configured test user).
 */
export async function seedSampleSessionsForUser(
  mongo: MongoTrackingDatabase,
  user: UserProfile,
  ids: SampleSessionIds,
): Promise<{
  runSessionId: string;
  soccerSessionId: string;
  runPoints: number;
  soccerPoints: number;
  runMeters: number;
}> {
  const runObjectId = parseKnownObjectId(
    ids.runSessionId,
    DEFAULT_SAMPLE_RUN_SESSION_ID,
  );
  const soccerObjectId = parseKnownObjectId(
    ids.soccerSessionId,
    DEFAULT_SAMPLE_SOCCER_SESSION_ID,
  );

  const runSessionId = runObjectId.toHexString();
  const soccerSessionId = soccerObjectId.toHexString();

  const now = new Date();
  // Soccer match is most recent (started 2 hours ago); 5K waterfront run was 26 hours ago
  const soccerStart = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const runStart = new Date(now.getTime() - 26 * 60 * 60 * 1000);

  const runTrack = buildTorontoWaterfront5kTrack(runSessionId, user, runStart);

  // Ensure 2 sample teammate accounts exist and generate concurrent 1-hour tracks on BMO Field
  const teammates = await Promise.all(
    SAMPLE_SOCCER_TEAMMATES.map((seed) => ensureSampleTeammateUser(mongo, seed)),
  );
  const hostSoccerTrack = buildBmoFieldSoccer1hTrack(soccerSessionId, user, soccerStart);
  const teammateTracks = teammates.map((teammate, idx) => {
    const seed = SAMPLE_SOCCER_TEAMMATES[idx];
    return buildBmoFieldSoccer1hTrack(soccerSessionId, teammate, soccerStart, {
      anchors: seed.anchors,
      seedOffset: seed.seedOffset,
      deviceId: seed.deviceId,
      deviceName: seed.deviceName,
      sourceType: seed.sourceType,
      protocol: seed.protocol,
    });
  });

  const allSoccerPositions: PositionDocument[] = [
    ...hostSoccerTrack.positions,
    ...teammateTracks.flatMap((t) => t.positions),
  ];

  const runDoc: SessionDocument = {
    _id: runObjectId,
    ownerUserId: user.id,
    ownerEmail: user.email,
    ownerDisplayName: user.displayName,
    locationName: 'Toronto Waterfront Trail — 5K Run',
    activityType: 'running',
    visibility: 'private',
    inviteOnly: true,
    status: 'completed',
    sampleRateHz: 1,
    deviceMetadata: {
      deviceId: 'wearos-test-watch',
      deviceName: 'Pixel Watch 3',
      sourceType: 'wear_os',
      protocol: 'wearable_data_layer',
      sampleRateHz: 1,
    },
    invitedEmails: [],
    participantIds: [user.id],
    startedAt: runStart,
    endedAt: runTrack.endedAt,
    updatedAt: now,
  };

  const soccerDoc: SessionDocument = {
    _id: soccerObjectId,
    ownerUserId: user.id,
    ownerEmail: user.email,
    ownerDisplayName: user.displayName,
    locationName: 'BMO Field — Soccer Match (Toronto, ON)',
    activityType: 'soccer',
    visibility: 'public_event',
    inviteOnly: true,
    status: 'completed',
    sampleRateHz: 1,
    deviceMetadata: {
      deviceId: 'gnss-test-bmo',
      deviceName: 'Bluetooth GNSS (NMEA)',
      sourceType: 'ble_gnss',
      protocol: 'nmea_ble',
      sampleRateHz: 1,
    },
    invitedEmails: teammates.map((t) => t.email),
    inviteToken: 'sample-bmo-field-soccer',
    participantIds: [user.id, ...teammates.map((t) => t.id)],
    startedAt: soccerStart,
    endedAt: hostSoccerTrack.endedAt,
    updatedAt: now,
  };

  const upcomingSoccerObjectId = new ObjectId(DEFAULT_SAMPLE_UPCOMING_SOCCER_ID);
  const upcomingRunObjectId = new ObjectId(DEFAULT_SAMPLE_UPCOMING_RUN_ID);
  const upcomingSoccerStart = new Date(now.getTime() + 35 * 60 * 1000); // 35 minutes from now
  const upcomingSoccerEnd = new Date(upcomingSoccerStart.getTime() + 60 * 60 * 1000);
  const upcomingRunStart = new Date(now.getTime() + 18 * 60 * 60 * 1000); // 18 hours from now
  const upcomingRunEnd = new Date(upcomingRunStart.getTime() + 60 * 60 * 1000);

  const upcomingSoccerDoc: SessionDocument = {
    _id: upcomingSoccerObjectId,
    ownerUserId: user.id,
    ownerEmail: user.email,
    ownerDisplayName: user.displayName,
    locationName: 'BMO Field — Evening Soccer Scrimmage',
    activityType: 'soccer',
    visibility: 'public_event',
    inviteOnly: true,
    status: 'scheduled',
    sampleRateHz: 5,
    deviceMetadata: {
      deviceId: 'gnss-test-bmo',
      deviceName: 'Bluetooth GNSS (NMEA)',
      sourceType: 'ble_gnss',
      protocol: 'nmea_ble',
      sampleRateHz: 5,
    },
    invitedEmails: teammates.map((t) => t.email),
    inviteToken: 'upcoming-bmo-scrimmage',
    participantIds: [user.id, ...teammates.map((t) => t.id)],
    scheduledStartAt: upcomingSoccerStart,
    scheduledEndAt: upcomingSoccerEnd,
    startedAt: upcomingSoccerStart,
    updatedAt: now,
  };

  const upcomingRunDoc: SessionDocument = {
    _id: upcomingRunObjectId,
    ownerUserId: user.id,
    ownerEmail: user.email,
    ownerDisplayName: user.displayName,
    locationName: 'Toronto Waterfront — Sunrise 10K Group Run',
    activityType: 'running',
    visibility: 'public_event',
    inviteOnly: true,
    status: 'scheduled',
    sampleRateHz: 1,
    deviceMetadata: {
      deviceId: 'wearos-test-watch',
      deviceName: 'Pixel Watch 3',
      sourceType: 'wear_os',
      protocol: 'wearable_data_layer',
      sampleRateHz: 1,
    },
    invitedEmails: teammates.map((t) => t.email),
    inviteToken: 'upcoming-waterfront-10k',
    participantIds: [user.id, ...teammates.map((t) => t.id)],
    scheduledStartAt: upcomingRunStart,
    scheduledEndAt: upcomingRunEnd,
    startedAt: upcomingRunStart,
    updatedAt: now,
  };

  await Promise.all([
    mongo.collections.sessions.replaceOne({ _id: runObjectId }, runDoc, {
      upsert: true,
    }),
    mongo.collections.sessions.replaceOne({ _id: soccerObjectId }, soccerDoc, {
      upsert: true,
    }),
    mongo.collections.sessions.replaceOne(
      { _id: upcomingSoccerObjectId },
      upcomingSoccerDoc,
      { upsert: true },
    ),
    mongo.collections.sessions.replaceOne(
      { _id: upcomingRunObjectId },
      upcomingRunDoc,
      { upsert: true },
    ),
  ]);

  // Ensure exactly one copy of positions exists for each known session ID
  const [existingRunCount, existingSoccerCount] = await Promise.all([
    mongo.collections.positions.countDocuments({ sessionId: runSessionId }),
    mongo.collections.positions.countDocuments({ sessionId: soccerSessionId }),
  ]);

  if (existingRunCount !== runTrack.positions.length) {
    await mongo.collections.positions.deleteMany({ sessionId: runSessionId });
    await mongo.collections.positions.insertMany(runTrack.positions);
  }

  if (existingSoccerCount !== allSoccerPositions.length) {
    await mongo.collections.positions.deleteMany({ sessionId: soccerSessionId });
    await mongo.collections.positions.insertMany(allSoccerPositions);
  }

  return {
    runSessionId,
    soccerSessionId,
    runPoints: runTrack.positions.length,
    soccerPoints: allSoccerPositions.length,
    runMeters: runTrack.totalMeters,
  };
}
