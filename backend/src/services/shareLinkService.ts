import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  DEFAULT_SHARE_LINK_EXPIRY_MINUTES,
  isSuperuser,
  MAX_SHARE_LINK_EXPIRY_MINUTES,
  MIN_SHARE_LINK_EXPIRY_MINUTES,
  type SessionShareLink,
  type ShareLinkAccessMode,
  type UserProfile,
} from '@tracking/shared';
import type {
  MongoTrackingDatabase,
  SessionShareLinkDocument,
} from '../db/mongo.js';

function normalizeShareAccessMode(
  raw?: ShareLinkAccessMode | string,
): 'fan' | 'kiosk' | 'scoreboard' {
  if (raw === 'kiosk') return 'kiosk';
  if (raw === 'scoreboard') return 'scoreboard';
  return 'fan';
}

function toSessionShareLink(
  doc: SessionShareLinkDocument,
  publicWebUrl: string,
  nowMs: number = Date.now(),
): SessionShareLink {
  const baseUrl = publicWebUrl.replace(/\/$/, '');
  const active = !doc.revokedAt && doc.expiresAt.getTime() > nowMs;
  const accessMode = normalizeShareAccessMode(doc.accessMode);
  const suffix =
    accessMode === 'scoreboard'
      ? '/scoreboard'
      : accessMode === 'kiosk'
        ? '/kiosk'
        : '';
  return {
    id: doc._id?.toHexString() ?? '',
    sessionId: doc.sessionId,
    token: doc.token,
    accessMode,
    shareUrl: `${baseUrl}/share/${encodeURIComponent(doc.token)}${suffix}`,
    createdByUserId: doc.createdByUserId,
    createdByDisplayName: doc.createdByDisplayName,
    expiresInMinutes: doc.expiresInMinutes,
    expiresAt: doc.expiresAt.toISOString(),
    createdAt: doc.createdAt.toISOString(),
    revokedAt: doc.revokedAt?.toISOString(),
    active,
  };
}

export type ShareLinkResolution =
  | { status: 'not_found' }
  | { status: 'revoked'; link: SessionShareLink }
  | { status: 'expired'; link: SessionShareLink }
  | { status: 'active'; link: SessionShareLink };

export class ShareLinkService {
  constructor(
    private readonly mongo: MongoTrackingDatabase,
    private readonly publicWebUrl: string,
  ) {}

  private async requireCreatorOrSuperuser(
    sessionId: string,
    actor: UserProfile,
  ): Promise<void> {
    if (!ObjectId.isValid(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const session = await this.mongo.collections.sessions.findOne({
      _id: new ObjectId(sessionId),
    });
    if (!session) {
      throw new Error('Session not found.');
    }
    if (session.ownerUserId !== actor.id && !isSuperuser(actor)) {
      throw new Error(
        'Forbidden: only the event creator or a superuser can manage public share links.',
      );
    }
  }

  async createShareLink(
    sessionId: string,
    actor: UserProfile,
    rawExpiresInMinutes?: number,
    accessMode: ShareLinkAccessMode = 'fan',
  ): Promise<SessionShareLink> {
    await this.requireCreatorOrSuperuser(sessionId, actor);

    const parsed =
      rawExpiresInMinutes === undefined || rawExpiresInMinutes === null
        ? DEFAULT_SHARE_LINK_EXPIRY_MINUTES
        : Math.round(rawExpiresInMinutes);

    if (
      !Number.isFinite(parsed) ||
      parsed < MIN_SHARE_LINK_EXPIRY_MINUTES ||
      parsed > MAX_SHARE_LINK_EXPIRY_MINUTES
    ) {
      throw new Error(
        `Expiration must be between ${MIN_SHARE_LINK_EXPIRY_MINUTES} minutes and ${MAX_SHARE_LINK_EXPIRY_MINUTES} minutes (7 days).`,
      );
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + parsed * 60_000);
    const token = crypto.randomBytes(18).toString('base64url');
    const normalizedMode = normalizeShareAccessMode(accessMode);

    const doc: SessionShareLinkDocument = {
      sessionId,
      token,
      accessMode: normalizedMode,
      createdByUserId: actor.id,
      createdByDisplayName: actor.displayName,
      expiresInMinutes: parsed,
      expiresAt,
      createdAt: now,
    };

    const insert = await this.mongo.collections.sessionShareLinks.insertOne(doc);
    doc._id = insert.insertedId;
    return toSessionShareLink(doc, this.publicWebUrl, now.getTime());
  }

  async listShareLinksForSession(
    sessionId: string,
    actor: UserProfile,
  ): Promise<SessionShareLink[]> {
    await this.requireCreatorOrSuperuser(sessionId, actor);
    const docs = await this.mongo.collections.sessionShareLinks
      .find({ sessionId })
      .sort({ createdAt: -1 })
      .limit(25)
      .toArray();
    const nowMs = Date.now();
    return docs.map((d) => toSessionShareLink(d, this.publicWebUrl, nowMs));
  }

  async revokeShareLink(
    sessionId: string,
    linkId: string,
    actor: UserProfile,
  ): Promise<SessionShareLink> {
    await this.requireCreatorOrSuperuser(sessionId, actor);
    if (!ObjectId.isValid(linkId)) {
      throw new Error('Invalid share link ID.');
    }
    const _id = new ObjectId(linkId);
    const existing = await this.mongo.collections.sessionShareLinks.findOne({
      _id,
      sessionId,
    });
    if (!existing) {
      throw new Error('Share link not found.');
    }
    const revokedAt = new Date();
    await this.mongo.collections.sessionShareLinks.updateOne(
      { _id },
      { $set: { revokedAt } },
    );
    return toSessionShareLink(
      { ...existing, revokedAt },
      this.publicWebUrl,
      revokedAt.getTime(),
    );
  }

  /**
   * Permanently deletes an expired or revoked share link from MongoDB.
   */
  async deleteShareLink(
    sessionId: string,
    linkId: string,
    actor: UserProfile,
  ): Promise<{ deleted: boolean; linkId: string }> {
    await this.requireCreatorOrSuperuser(sessionId, actor);
    if (!ObjectId.isValid(linkId)) {
      throw new Error('Invalid share link ID.');
    }
    const _id = new ObjectId(linkId);
    const existing = await this.mongo.collections.sessionShareLinks.findOne({
      _id,
      sessionId,
    });
    if (!existing) {
      throw new Error('Share link not found.');
    }
    const isActive = !existing.revokedAt && existing.expiresAt.getTime() > Date.now();
    if (isActive) {
      throw new Error('Revoke this active share link before deleting it.');
    }
    await this.mongo.collections.sessionShareLinks.deleteOne({ _id, sessionId });
    return { deleted: true, linkId };
  }

  async resolveActiveShareLink(token: string): Promise<ShareLinkResolution> {
    const clean = token.trim();
    if (!clean) return { status: 'not_found' };
    const doc = await this.mongo.collections.sessionShareLinks.findOne({
      token: clean,
    });
    if (!doc) return { status: 'not_found' };
    const nowMs = Date.now();
    const link = toSessionShareLink(doc, this.publicWebUrl, nowMs);
    if (doc.revokedAt) {
      return { status: 'revoked', link };
    }
    if (doc.expiresAt.getTime() <= nowMs) {
      return { status: 'expired', link };
    }
    return { status: 'active', link };
  }
}
