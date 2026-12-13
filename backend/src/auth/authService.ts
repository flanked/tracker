import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  formatFullName,
  isAtLeastAge,
  MINIMUM_USER_AGE_YEARS,
  normalizeGender,
  normalizePreferredTrackingDevice,
  normalizePreferredUpdateRate,
  SUPERUSER_GROUP,
  type AdminUserSummary,
  type AuthResponse,
  type PreferredTrackingDevice,
  type PreferredUpdateRate,
  type RegisterRequest,
  type UpdateProfileRequest,
  type UserGender,
  type UserGroupInfo,
  type UserProfile,
} from '@tracking/shared';
import type { MongoTrackingDatabase, UserDocument } from '../db/mongo.js';

interface JwtPayload {
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  iat: number;
  exp: number;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function base64UrlDecode(input: string): string {
  const padded =
    input.replaceAll('-', '+').replaceAll('_', '/') +
    '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function splitLegacyName(displayName: string): { firstName: string; lastName: string } {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: 'Tracker', lastName: 'User' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

function toUserProfile(doc: UserDocument): UserProfile {
  const fallback = splitLegacyName(doc.displayName || doc.email.split('@')[0] || 'User');
  const firstName = doc.firstName?.trim() || fallback.firstName;
  const lastName = doc.lastName !== undefined ? doc.lastName.trim() : fallback.lastName;
  const displayName = formatFullName(firstName, lastName) || doc.displayName;
  const gender: UserGender = normalizeGender(doc.gender);
  const dateOfBirth = doc.dateOfBirth ?? '1990-01-01';
  const preferredTrackingDevice: PreferredTrackingDevice =
    normalizePreferredTrackingDevice(doc.preferredTrackingDevice);
  const preferredUpdateRate: PreferredUpdateRate = normalizePreferredUpdateRate(
    doc.preferredUpdateRate,
  );

  return {
    id: doc._id?.toHexString() ?? '',
    email: doc.email,
    firstName,
    lastName,
    displayName,
    gender,
    dateOfBirth,
    preferredTrackingDevice,
    preferredUpdateRate,
    autoStartStopEvents: Boolean(doc.autoStartStopEvents),
    groups: Array.isArray(doc.groups) ? doc.groups : [],
    createdAt: doc.createdAt.toISOString(),
  };
}

export class AuthService {
  private readonly superuserEmailSet: Set<string>;

  constructor(
    private readonly mongo: MongoTrackingDatabase,
    private readonly authSecret: string,
    superuserEmails: string[] = ['nate@test.internal'],
  ) {
    this.superuserEmailSet = new Set(
      superuserEmails.map((e) => e.trim().toLowerCase()).filter(Boolean),
    );
  }

  /**
   * Ensures the `superuser` group document exists in MongoDB and that every user
   * configured in `SUPERUSER_EMAILS` (default `nate@test.internal`) is assigned to it.
   */
  async ensureSuperuserGroup(): Promise<UserGroupInfo> {
    const now = new Date();
    await this.mongo.collections.groups.updateOne(
      { _id: SUPERUSER_GROUP },
      {
        $setOnInsert: {
          name: SUPERUSER_GROUP,
          description:
            'System Superusers with global session catalog, editing, device/token delegation, and group privileges',
          memberUserIds: [],
          createdAt: now,
        },
        $set: { updatedAt: now },
      },
      { upsert: true },
    );

    const envEmails = Array.from(this.superuserEmailSet);
    if (envEmails.length > 0) {
      const envUsers = await this.mongo.collections.users
        .find({ email: { $in: envEmails } })
        .toArray();
      const envUserIds = envUsers
        .map((u) => u._id?.toHexString())
        .filter((id): id is string => Boolean(id));
      if (envUserIds.length > 0) {
        await Promise.all([
          this.mongo.collections.users.updateMany(
            { email: { $in: envEmails } },
            { $addToSet: { groups: SUPERUSER_GROUP }, $set: { updatedAt: now } },
          ),
          this.mongo.collections.groups.updateOne(
            { _id: SUPERUSER_GROUP },
            {
              $addToSet: { memberUserIds: { $each: envUserIds } },
              $set: { updatedAt: now },
            },
          ),
        ]);
      }
    }

    return this.getSuperuserGroupInfo();
  }

  async getSuperuserGroupInfo(): Promise<UserGroupInfo> {
    const doc = await this.mongo.collections.groups.findOne({ _id: SUPERUSER_GROUP });
    if (!doc) {
      return {
        id: SUPERUSER_GROUP,
        name: SUPERUSER_GROUP,
        description: 'System Superusers',
        memberUserIds: [],
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      id: doc._id,
      name: doc.name,
      description: doc.description,
      memberUserIds: doc.memberUserIds ?? [],
      updatedAt: doc.updatedAt.toISOString(),
    };
  }

  async grantSuperuserGroup(target: {
    userId?: string;
    email?: string;
  }): Promise<{ user: UserProfile; group: UserGroupInfo }> {
    let userDoc: UserDocument | null = null;
    if (target.userId && ObjectId.isValid(target.userId)) {
      userDoc = await this.mongo.collections.users.findOne({
        _id: new ObjectId(target.userId),
      });
    } else if (target.email?.trim()) {
      userDoc = await this.mongo.collections.users.findOne({
        email: target.email.trim().toLowerCase(),
      });
    }
    if (!userDoc || !userDoc._id) {
      throw new Error('Target user not found.');
    }

    const targetId = userDoc._id.toHexString();
    const now = new Date();
    const [updatedUser] = await Promise.all([
      this.mongo.collections.users.findOneAndUpdate(
        { _id: userDoc._id },
        { $addToSet: { groups: SUPERUSER_GROUP }, $set: { updatedAt: now } },
        { returnDocument: 'after' },
      ),
      this.mongo.collections.groups.updateOne(
        { _id: SUPERUSER_GROUP },
        {
          $setOnInsert: {
            name: SUPERUSER_GROUP,
            description: 'System Superusers',
            createdAt: now,
          },
          $addToSet: { memberUserIds: targetId },
          $set: { updatedAt: now },
        },
        { upsert: true },
      ),
    ]);

    if (!updatedUser) throw new Error('Failed to update target user group.');
    const group = await this.getSuperuserGroupInfo();
    return { user: toUserProfile(updatedUser), group };
  }

  async revokeSuperuserGroup(
    targetUserId: string,
    actorUserId: string,
  ): Promise<{ user: UserProfile; group: UserGroupInfo }> {
    if (!ObjectId.isValid(targetUserId)) {
      throw new Error('Invalid user ID.');
    }
    if (targetUserId === actorUserId) {
      throw new Error('You cannot revoke your own superuser privilege.');
    }
    const groupDoc = await this.mongo.collections.groups.findOne({ _id: SUPERUSER_GROUP });
    const remaining = (groupDoc?.memberUserIds ?? []).filter((id) => id !== targetUserId);
    if (remaining.length === 0) {
      throw new Error('Cannot remove the last remaining superuser from the system.');
    }

    const now = new Date();
    const [updatedUser] = await Promise.all([
      this.mongo.collections.users.findOneAndUpdate(
        { _id: new ObjectId(targetUserId) },
        { $pull: { groups: SUPERUSER_GROUP }, $set: { updatedAt: now } },
        { returnDocument: 'after' },
      ),
      this.mongo.collections.groups.updateOne(
        { _id: SUPERUSER_GROUP },
        { $pull: { memberUserIds: targetUserId }, $set: { updatedAt: now } },
      ),
    ]);

    if (!updatedUser) throw new Error('Target user not found.');
    const group = await this.getSuperuserGroupInfo();
    return { user: toUserProfile(updatedUser), group };
  }

  async listUsersForAdmin(query?: string): Promise<AdminUserSummary[]> {
    const q = (query ?? '').trim();
    const filter: Record<string, unknown> = {};
    if (q) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      filter.$or = [
        { email: regex },
        { displayName: regex },
        { firstName: regex },
        { lastName: regex },
      ];
    }

    const [users, profileCounts] = await Promise.all([
      this.mongo.collections.users
        .find(filter)
        .sort({ createdAt: -1 })
        .limit(200)
        .toArray(),
      this.mongo.collections.deviceProfiles
        .aggregate<{ _id: string; count: number }>([
          { $group: { _id: '$userId', count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);

    const countMap = new Map(profileCounts.map((c) => [c._id, c.count]));
    return users.map((u) => {
      const prof = toUserProfile(u);
      return {
        id: prof.id,
        email: prof.email,
        firstName: prof.firstName,
        lastName: prof.lastName,
        displayName: prof.displayName,
        groups: prof.groups,
        isSuperuser: prof.groups.includes(SUPERUSER_GROUP),
        deviceProfileCount: countMap.get(prof.id) ?? 0,
        createdAt: prof.createdAt,
      };
    });
  }

  async register(input: RegisterRequest): Promise<AuthResponse> {
    const email = input.email.trim().toLowerCase();
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();

    if (!firstName || !lastName) {
      throw new Error('First name and last name are required.');
    }
    if (!isAtLeastAge(input.dateOfBirth, MINIMUM_USER_AGE_YEARS)) {
      throw new Error(
        `You must be at least ${MINIMUM_USER_AGE_YEARS} years old to create an account.`,
      );
    }

    const existing = await this.mongo.collections.users.findOne({ email });
    if (existing) {
      throw new Error('An account with this email already exists.');
    }

    const now = new Date();
    const isEnvSuperuser = this.superuserEmailSet.has(email);
    const doc: UserDocument = {
      email,
      firstName,
      lastName,
      displayName: formatFullName(firstName, lastName),
      gender: input.gender,
      dateOfBirth: input.dateOfBirth.trim(),
      preferredTrackingDevice: 'auto',
      preferredUpdateRate: 'auto',
      autoStartStopEvents: false,
      groups: isEnvSuperuser ? [SUPERUSER_GROUP] : [],
      passwordHash: hashPassword(input.password),
      createdAt: now,
      updatedAt: now,
    };

    const result = await this.mongo.collections.users.insertOne(doc);
    doc._id = result.insertedId;
    if (isEnvSuperuser) {
      await this.mongo.collections.groups.updateOne(
        { _id: SUPERUSER_GROUP },
        {
          $setOnInsert: {
            name: SUPERUSER_GROUP,
            description: 'System Superusers',
            createdAt: now,
          },
          $addToSet: { memberUserIds: doc._id.toHexString() },
          $set: { updatedAt: now },
        },
        { upsert: true },
      );
    }
    const user = toUserProfile(doc);
    return {
      token: this.signToken(user),
      user,
    };
  }

  async login(rawEmail: string, password: string): Promise<AuthResponse> {
    const email = rawEmail.trim().toLowerCase();
    const doc = await this.mongo.collections.users.findOne({ email });
    if (!doc || !verifyPassword(password, doc.passwordHash)) {
      throw new Error('Invalid email or password.');
    }

    const user = toUserProfile(doc);
    return {
      token: this.signToken(user),
      user,
    };
  }

  async updateProfile(
    userId: string,
    input: UpdateProfileRequest,
  ): Promise<AuthResponse> {
    if (!ObjectId.isValid(userId)) {
      throw new Error('Invalid user ID.');
    }

    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    if (!firstName || !lastName) {
      throw new Error('First name and last name are required.');
    }
    if (!isAtLeastAge(input.dateOfBirth, MINIMUM_USER_AGE_YEARS)) {
      throw new Error(
        `You must be at least ${MINIMUM_USER_AGE_YEARS} years old.`,
      );
    }

    const displayName = formatFullName(firstName, lastName);
    const now = new Date();
    const _id = new ObjectId(userId);
    const setFields: Partial<UserDocument> = {
      firstName,
      lastName,
      displayName,
      gender: input.gender,
      dateOfBirth: input.dateOfBirth.trim(),
      updatedAt: now,
    };
    if (input.preferredTrackingDevice !== undefined) {
      setFields.preferredTrackingDevice = normalizePreferredTrackingDevice(
        input.preferredTrackingDevice,
      );
    }
    if (input.preferredUpdateRate !== undefined) {
      setFields.preferredUpdateRate = normalizePreferredUpdateRate(
        input.preferredUpdateRate,
      );
    }
    if (input.autoStartStopEvents !== undefined) {
      setFields.autoStartStopEvents = Boolean(input.autoStartStopEvents);
    }

    const updateRes = await this.mongo.collections.users.findOneAndUpdate(
      { _id },
      { $set: setFields },
      { returnDocument: 'after' },
    );

    if (!updateRes) {
      throw new Error('User account not found.');
    }

    // Keep owned sessions and recorded tracks synced with the updated full name
    await Promise.all([
      this.mongo.collections.sessions.updateMany(
        { ownerUserId: userId },
        { $set: { ownerDisplayName: displayName } },
      ),
      this.mongo.collections.devices.updateMany(
        { userId },
        { $set: { userDisplayName: displayName } },
      ),
      this.mongo.collections.positions.updateMany(
        { userId },
        { $set: { userDisplayName: displayName } },
      ),
    ]);

    const user = toUserProfile(updateRes);
    return {
      token: this.signToken(user),
      user,
    };
  }

  async getUserById(userId: string): Promise<UserProfile | null> {
    if (!ObjectId.isValid(userId)) return null;
    const doc = await this.mongo.collections.users.findOne({
      _id: new ObjectId(userId),
    });
    return doc ? toUserProfile(doc) : null;
  }

  signToken(user: UserProfile): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: user.displayName,
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signature = crypto
      .createHmac('sha256', this.authSecret)
      .update(`${header}.${encodedPayload}`)
      .digest();
    return `${header}.${encodedPayload}.${base64UrlEncode(signature)}`;
  }

  verifyToken(token: string): JwtPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    const expectedSig = base64UrlEncode(
      crypto
        .createHmac('sha256', this.authSecret)
        .update(`${header}.${payload}`)
        .digest(),
    );

    const a = Buffer.from(signature);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    try {
      const parsed = JSON.parse(base64UrlDecode(payload)) as JwtPayload;
      if (parsed.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }
}
