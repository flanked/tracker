import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  deviceConfigTopic,
  deviceTrackingTopic,
  type AdminDeviceProfile,
  type CreateDeviceProfileRequest,
  type DeviceProfile,
  type DeviceProfileWithTokenResponse,
  type RevokeDeviceTokenResponse,
  type UpdateDeviceProfileRequest,
} from '@tracking/shared';
import type { DeviceProfileDocument, MongoTrackingDatabase } from '../db/mongo.js';

function hashDeviceAccessToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function generateDeviceAccessToken(): {
  rawToken: string;
  tokenHash: string;
  tokenPreview: string;
} {
  const secret = crypto.randomBytes(32).toString('base64url');
  const rawToken = `dat_${secret}`;
  const tokenHash = hashDeviceAccessToken(rawToken);
  const tokenPreview = `${rawToken.slice(0, 10)}…${rawToken.slice(-4)}`;
  return { rawToken, tokenHash, tokenPreview };
}

function toDeviceProfile(doc: DeviceProfileDocument): DeviceProfile {
  const id = doc._id?.toHexString() ?? '';
  return {
    id,
    userId: doc.userId,
    name: doc.name,
    description: doc.description,
    hasActiveToken: Boolean(doc.tokenHash),
    tokenPreview: doc.tokenHash ? doc.tokenPreview : '',
    tokenRevokedAt: doc.tokenRevokedAt?.toISOString(),
    wsPath: '/mqtt',
    trackingTopic: id ? deviceTrackingTopic(id) : undefined,
    configTopic: id ? deviceConfigTopic(id) : undefined,
    lastConfig: doc.lastConfig,
    lastConfigPushedAt: doc.lastConfigPushedAt?.toISOString(),
    lastConnectedAt: doc.lastConnectedAt?.toISOString(),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class DeviceProfileService {
  constructor(private readonly mongo: MongoTrackingDatabase) {}

  async listForUser(userId: string): Promise<DeviceProfile[]> {
    const docs = await this.mongo.collections.deviceProfiles
      .find({ userId })
      .sort({ createdAt: -1 })
      .toArray();
    return docs.map(toDeviceProfile);
  }

  async listAllProfilesWithOwners(filterUserId?: string): Promise<AdminDeviceProfile[]> {
    const query = filterUserId?.trim() ? { userId: filterUserId.trim() } : {};
    const docs = await this.mongo.collections.deviceProfiles
      .find(query)
      .sort({ createdAt: -1 })
      .limit(500)
      .toArray();

    const ownerObjIds = Array.from(
      new Set(docs.map((d) => d.userId).filter((id) => ObjectId.isValid(id))),
    ).map((id) => new ObjectId(id));
    const owners = ownerObjIds.length
      ? await this.mongo.collections.users
          .find({ _id: { $in: ownerObjIds } })
          .toArray()
      : [];
    const ownerMap = new Map(owners.map((u) => [u._id?.toHexString() ?? '', u]));

    return docs.map((doc) => {
      const base = toDeviceProfile(doc);
      const owner = ownerMap.get(doc.userId);
      return {
        ...base,
        ownerEmail: owner?.email,
        ownerDisplayName: owner?.displayName,
      };
    });
  }

  async getProfileById(profileId: string): Promise<DeviceProfile | null> {
    if (!ObjectId.isValid(profileId)) return null;
    const doc = await this.mongo.collections.deviceProfiles.findOne({
      _id: new ObjectId(profileId),
    });
    return doc ? toDeviceProfile(doc) : null;
  }

  async createProfile(
    userId: string,
    input: CreateDeviceProfileRequest,
  ): Promise<DeviceProfileWithTokenResponse> {
    const name = input.name.trim();
    if (!name) {
      throw new Error('Device profile name is required.');
    }
    const description = (input.description ?? '').trim();
    const { rawToken, tokenHash, tokenPreview } = generateDeviceAccessToken();
    const now = new Date();

    const doc: DeviceProfileDocument = {
      userId,
      name,
      description,
      tokenHash,
      tokenPreview,
      createdAt: now,
      updatedAt: now,
    };

    const res = await this.mongo.collections.deviceProfiles.insertOne(doc);
    doc._id = res.insertedId;
    return {
      profile: toDeviceProfile(doc),
      deviceAccessToken: rawToken,
    };
  }

  async updateProfile(
    userId: string,
    profileId: string,
    input: UpdateDeviceProfileRequest,
  ): Promise<DeviceProfile> {
    if (!ObjectId.isValid(profileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const name = input.name.trim();
    if (!name) {
      throw new Error('Device profile name is required.');
    }
    const description = (input.description ?? '').trim();
    const _id = new ObjectId(profileId);
    const now = new Date();

    const res = await this.mongo.collections.deviceProfiles.findOneAndUpdate(
      { _id, userId },
      { $set: { name, description, updatedAt: now } },
      { returnDocument: 'after' },
    );
    if (!res) {
      throw new Error('Device profile not found.');
    }
    return toDeviceProfile(res);
  }

  async regenerateToken(
    userId: string,
    profileId: string,
  ): Promise<DeviceProfileWithTokenResponse> {
    if (!ObjectId.isValid(profileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const _id = new ObjectId(profileId);
    const { rawToken, tokenHash, tokenPreview } = generateDeviceAccessToken();
    const now = new Date();

    const res = await this.mongo.collections.deviceProfiles.findOneAndUpdate(
      { _id, userId },
      {
        $set: { tokenHash, tokenPreview, updatedAt: now },
        $unset: { tokenRevokedAt: '' },
      },
      { returnDocument: 'after' },
    );
    if (!res) {
      throw new Error('Device profile not found.');
    }
    return {
      profile: toDeviceProfile(res),
      deviceAccessToken: rawToken,
    };
  }

  /**
   * Revokes a Device Profile's Device Access Token by clearing `tokenHash` and
   * `tokenPreview` from MongoDB so the token can no longer be used to log in.
   */
  async revokeToken(
    userId: string,
    profileId: string,
  ): Promise<RevokeDeviceTokenResponse> {
    if (!ObjectId.isValid(profileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const _id = new ObjectId(profileId);
    const now = new Date();

    const res = await this.mongo.collections.deviceProfiles.findOneAndUpdate(
      { _id, userId },
      {
        $unset: { tokenHash: '' },
        $set: { tokenPreview: '', tokenRevokedAt: now, updatedAt: now },
      },
      { returnDocument: 'after' },
    );
    if (!res) {
      throw new Error('Device profile not found.');
    }
    return {
      profile: toDeviceProfile(res),
      revoked: true,
    };
  }

  async saveLastConfig(
    userId: string,
    profileId: string,
    config: Record<string, unknown>,
  ): Promise<DeviceProfile> {
    if (!ObjectId.isValid(profileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const now = new Date();
    const res = await this.mongo.collections.deviceProfiles.findOneAndUpdate(
      { _id: new ObjectId(profileId), userId },
      { $set: { lastConfig: config, lastConfigPushedAt: now, updatedAt: now } },
      { returnDocument: 'after' },
    );
    if (!res) {
      throw new Error('Device profile not found.');
    }
    return toDeviceProfile(res);
  }

  async getOwnedProfileById(
    userId: string,
    profileId: string,
  ): Promise<DeviceProfile | null> {
    if (!ObjectId.isValid(profileId)) return null;
    const doc = await this.mongo.collections.deviceProfiles.findOne({
      _id: new ObjectId(profileId),
      userId,
    });
    return doc ? toDeviceProfile(doc) : null;
  }

  async filterOwnedProfileIds(
    userId: string,
    profileIds: string[],
  ): Promise<string[]> {
    const validObjIds = Array.from(
      new Set(profileIds.map((id) => id.trim()).filter((id) => ObjectId.isValid(id))),
    ).map((id) => new ObjectId(id));
    if (validObjIds.length === 0) return [];
    const docs = await this.mongo.collections.deviceProfiles
      .find({ userId, _id: { $in: validObjIds } }, { projection: { _id: 1 } })
      .toArray();
    return docs.map((d) => d._id!.toHexString());
  }

  async deleteProfile(userId: string, profileId: string): Promise<boolean> {
    if (!ObjectId.isValid(profileId)) {
      throw new Error('Invalid device profile ID.');
    }
    const res = await this.mongo.collections.deviceProfiles.deleteOne({
      _id: new ObjectId(profileId),
      userId,
    });
    return res.deletedCount > 0;
  }

  /**
   * Verifies a Device Access Token (DAT) presented during a `/<userId>/ws` handshake.
   * Ensures the token belongs to the exact `userId` in the WebSocket path using
   * constant-time digest comparison and records `lastConnectedAt`.
   */
  async verifyHandshakeToken(
    userId: string,
    rawToken: string,
  ): Promise<DeviceProfile | null> {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;

    const candidateHash = hashDeviceAccessToken(trimmed);
    const doc = await this.mongo.collections.deviceProfiles.findOne({
      userId,
      tokenHash: candidateHash,
    });
    if (!doc || !doc._id || !doc.tokenHash) return null;

    const a = Buffer.from(doc.tokenHash, 'hex');
    const b = Buffer.from(candidateHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const now = new Date();
    await this.mongo.collections.deviceProfiles.updateOne(
      { _id: doc._id },
      { $set: { lastConnectedAt: now } },
    );
    return toDeviceProfile({ ...doc, lastConnectedAt: now });
  }

  /**
   * Verifies a Device Access Token (DAT) without requiring the userId in the URL path
   * (used by raw TCP/TLS MQTT `CONNECT` connections on port 8883). If an optional
   * `expectedUserId` is supplied (e.g., via MQTT `username` when it is not the token itself),
   * verifies that the profile belongs to that user.
   */
  async verifyHandshakeTokenAnyUser(
    rawToken: string,
    expectedUserId?: string,
  ): Promise<DeviceProfile | null> {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;

    const candidateHash = hashDeviceAccessToken(trimmed);
    const query: Record<string, unknown> = { tokenHash: candidateHash };
    if (expectedUserId && expectedUserId.trim()) {
      query.userId = expectedUserId.trim();
    }

    const doc = await this.mongo.collections.deviceProfiles.findOne(query);
    if (!doc || !doc._id || !doc.tokenHash) return null;

    const a = Buffer.from(doc.tokenHash, 'hex');
    const b = Buffer.from(candidateHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const now = new Date();
    await this.mongo.collections.deviceProfiles.updateOne(
      { _id: doc._id },
      { $set: { lastConnectedAt: now } },
    );
    return toDeviceProfile({ ...doc, lastConnectedAt: now });
  }
}
