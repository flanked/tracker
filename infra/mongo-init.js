// Runs automatically on first MongoDB container initialization.
// Creates collections and 2dsphere GIS + user/session indexes.

const dbName = process.env.MONGO_INITDB_DATABASE || 'tracking';
const trackingDb = db.getSiblingDB(dbName);

trackingDb.createCollection('users');
trackingDb.createCollection('sessions');
trackingDb.createCollection('devices');
trackingDb.createCollection('positions');
trackingDb.createCollection('geofences');
trackingDb.createCollection('follows');
trackingDb.createCollection('friend_invites');

trackingDb.users.createIndex({ email: 1 }, { unique: true });

trackingDb.follows.createIndex(
  { followerUserId: 1, followeeUserId: 1 },
  { unique: true },
);
trackingDb.follows.createIndex({ followerUserId: 1, createdAt: -1 });
trackingDb.follows.createIndex({ followeeUserId: 1, createdAt: -1 });
trackingDb.friend_invites.createIndex({ inviterUserId: 1, invitedEmail: 1 });
trackingDb.friend_invites.createIndex({ invitedEmail: 1, createdAt: -1 });

trackingDb.sessions.createIndex({ ownerUserId: 1, startedAt: -1 });
trackingDb.sessions.createIndex({ participantIds: 1, startedAt: -1 });
trackingDb.sessions.createIndex({ invitedEmails: 1 });
trackingDb.sessions.createIndex({ inviteToken: 1 }, { unique: true, sparse: true });

trackingDb.devices.createIndex({ lastLocation: '2dsphere' });
trackingDb.devices.createIndex({ entityId: 1 });
trackingDb.devices.createIndex({ updatedAt: -1 });

trackingDb.positions.createIndex({ location: '2dsphere' });
trackingDb.positions.createIndex({ deviceId: 1, recordedAt: -1 });
trackingDb.positions.createIndex({ entityId: 1, recordedAt: -1 });
trackingDb.positions.createIndex({ sessionId: 1, recordedAt: 1 });
trackingDb.positions.createIndex({ sessionId: 1, userId: 1, recordedAt: 1 });

trackingDb.geofences.createIndex({ geometry: '2dsphere' });
trackingDb.geofences.createIndex({ active: 1 });
