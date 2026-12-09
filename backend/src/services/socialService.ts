import { ObjectId } from 'mongodb';
import {
  formatFullName,
  type InviteFriendResponse,
  type SocialUserSummary,
  type UserProfile,
} from '@tracking/shared';
import type { MongoTrackingDatabase, UserDocument } from '../db/mongo.js';
import type { EmailInviteService } from './emailInviteService.js';

function toSocialSummary(doc: UserDocument, followedAt: Date): SocialUserSummary {
  const firstName =
    doc.firstName?.trim() || doc.displayName.split(/\s+/)[0] || 'User';
  const lastName =
    doc.lastName !== undefined
      ? doc.lastName.trim()
      : doc.displayName.split(/\s+/).slice(1).join(' ');
  const displayName = formatFullName(firstName, lastName) || doc.displayName;
  return {
    userId: doc._id?.toHexString() ?? '',
    firstName,
    lastName,
    displayName,
    email: doc.email,
    followedAt: followedAt.toISOString(),
  };
}

export class SocialService {
  constructor(
    private readonly mongo: MongoTrackingDatabase,
    private readonly emailInvites: EmailInviteService,
    private readonly publicWebUrl: string,
  ) {}

  async getFollowingUserIds(userId: string): Promise<string[]> {
    const docs = await this.mongo.collections.follows
      .find({ followerUserId: userId })
      .project<{ followeeUserId: string }>({ followeeUserId: 1 })
      .toArray();
    return docs.map((d) => d.followeeUserId);
  }

  async followUser(
    actor: UserProfile,
    targetUserId: string,
  ): Promise<{ summary: SocialUserSummary; alreadyFollowing: boolean }> {
    if (actor.id === targetUserId) {
      throw new Error('You cannot follow yourself.');
    }
    if (!ObjectId.isValid(targetUserId)) {
      throw new Error('Invalid target user ID.');
    }

    const target = await this.mongo.collections.users.findOne({
      _id: new ObjectId(targetUserId),
    });
    if (!target) {
      throw new Error('User not found.');
    }

    const existing = await this.mongo.collections.follows.findOne({
      followerUserId: actor.id,
      followeeUserId: targetUserId,
    });

    if (existing) {
      return {
        summary: toSocialSummary(target, existing.createdAt),
        alreadyFollowing: true,
      };
    }

    const now = new Date();
    await this.mongo.collections.follows.insertOne({
      followerUserId: actor.id,
      followeeUserId: targetUserId,
      createdAt: now,
    });

    return {
      summary: toSocialSummary(target, now),
      alreadyFollowing: false,
    };
  }

  async unfollowUser(actor: UserProfile, targetUserId: string): Promise<boolean> {
    const res = await this.mongo.collections.follows.deleteOne({
      followerUserId: actor.id,
      followeeUserId: targetUserId,
    });
    return res.deletedCount > 0;
  }

  /**
   * Detaches a follower from the active user without permanently blocking them
   * from following again at a later time.
   */
  async removeFollower(actor: UserProfile, followerUserId: string): Promise<boolean> {
    const res = await this.mongo.collections.follows.deleteOne({
      followerUserId,
      followeeUserId: actor.id,
    });
    return res.deletedCount > 0;
  }

  async listFollowing(userId: string): Promise<SocialUserSummary[]> {
    const rels = await this.mongo.collections.follows
      .find({ followerUserId: userId })
      .sort({ createdAt: -1 })
      .toArray();

    if (rels.length === 0) return [];

    const validIds = rels
      .map((r) => r.followeeUserId)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const users = await this.mongo.collections.users
      .find({ _id: { $in: validIds } })
      .toArray();
    const userMap = new Map(users.map((u) => [u._id?.toHexString() ?? '', u]));

    const result: SocialUserSummary[] = [];
    for (const rel of rels) {
      const target = userMap.get(rel.followeeUserId);
      if (target) {
        result.push(toSocialSummary(target, rel.createdAt));
      }
    }
    return result;
  }

  async listFollowers(userId: string): Promise<SocialUserSummary[]> {
    const rels = await this.mongo.collections.follows
      .find({ followeeUserId: userId })
      .sort({ createdAt: -1 })
      .toArray();

    if (rels.length === 0) return [];

    const validIds = rels
      .map((r) => r.followerUserId)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const users = await this.mongo.collections.users
      .find({ _id: { $in: validIds } })
      .toArray();
    const userMap = new Map(users.map((u) => [u._id?.toHexString() ?? '', u]));

    const result: SocialUserSummary[] = [];
    for (const rel of rels) {
      const follower = userMap.get(rel.followerUserId);
      if (follower) {
        result.push(toSocialSummary(follower, rel.createdAt));
      }
    }
    return result;
  }

  async inviteFriendByEmail(
    actor: UserProfile,
    rawEmail: string,
  ): Promise<InviteFriendResponse> {
    const email = rawEmail.trim().toLowerCase();
    if (email === actor.email.toLowerCase()) {
      throw new Error('You cannot invite or follow your own email address.');
    }

    const existingUser = await this.mongo.collections.users.findOne({ email });
    if (existingUser && existingUser._id) {
      const { summary, alreadyFollowing } = await this.followUser(
        actor,
        existingUser._id.toHexString(),
      );
      return {
        status: alreadyFollowing ? 'already_following' : 'followed',
        followedUser: summary,
        message: alreadyFollowing
          ? `You are already following ${summary.displayName}.`
          : `Found ${summary.displayName} — you are now following them.`,
      };
    }

    const now = new Date();
    await this.mongo.collections.friendInvites.insertOne({
      inviterUserId: actor.id,
      inviterEmail: actor.email,
      inviterDisplayName: actor.displayName,
      email,
      status: 'mock_sent',
      createdAt: now,
    });

    await this.emailInvites.sendFriendInvite({
      toEmail: email,
      inviterName: actor.displayName,
      inviterEmail: actor.email,
      signupUrl: `${this.publicWebUrl}/?invitedBy=${encodeURIComponent(actor.email)}`,
    });

    return {
      status: 'invited_mock',
      email,
      message: `No account found for ${email}. Mock invite email logged (SMTP integration pending).`,
    };
  }
}
