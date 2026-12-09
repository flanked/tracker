import type net from 'node:net';
import type { WebSocket } from '@fastify/websocket';
import type { FastifyRequest } from 'fastify';
import type { DeviceProfile } from '@tracking/shared';
import type { DeviceProfileService } from '../services/deviceProfileService.js';
import type { TrackingService } from '../services/trackingService.js';
import type { RealtimeHub } from './realtimeHub.js';
import {
  encodeMqttConnAck,
  encodeMqttDisconnect,
  encodeMqttPingResp,
  encodeMqttPubAck,
  encodeMqttPubComp,
  encodeMqttPubRec,
  encodeMqttSubAck,
  encodeMqttUnsubAck,
  looksLikeMqttConnectByte,
  MqttPacketFramer,
  type MqttConnectPacket,
  type MqttDecodedPacket,
  type MqttProtocolVersion,
} from './mqttCodec.js';

interface ActiveDeviceConnection {
  userId: string;
  profile: DeviceProfile;
  defaultSessionId?: string;
  protocolVersion?: MqttProtocolVersion;
  closeWithRevocation: (reason: string) => void;
}

interface ParsedMqttTrackerEntry {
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
}

function asFiniteNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function extractTopicIds(topic?: string): { sessionId?: string; trackerId?: string } {
  if (!topic) return {};
  const parts = topic.split('/').map((p) => p.trim()).filter(Boolean);
  let sessionId: string | undefined;
  let trackerId: string | undefined;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i].toLowerCase();
    if (seg === 'event' || seg === 'events' || seg === 'session' || seg === 'sessions') {
      sessionId = parts[i + 1];
    }
    if (seg === 'tracker' || seg === 'trackers') {
      trackerId = parts[i + 1];
    }
  }
  return { sessionId, trackerId };
}

function extractEntryFromObject(
  obj: Record<string, unknown>,
  inheritedTopic?: string,
  inheritedSessionId?: string,
): { isTracker: boolean; entry?: ParsedMqttTrackerEntry } {
  const topicIds = extractTopicIds(
    typeof obj.topic === 'string' ? obj.topic : inheritedTopic,
  );
  const rawType = String(
    obj.deviceType ?? obj.device_type ?? obj.kind ?? obj.type ?? '',
  )
    .trim()
    .toLowerCase();

  // Only devices explicitly typed as "tracker" mimic users in events
  if (rawType !== 'tracker') {
    return { isTracker: false };
  }

  const trackerId = String(
    obj.trackerId ??
      obj.tracker_id ??
      obj.deviceId ??
      obj.device_id ??
      obj.id ??
      topicIds.trackerId ??
      '',
  ).trim();

  const latitude = asFiniteNumber(obj.latitude ?? obj.lat);
  const longitude = asFiniteNumber(obj.longitude ?? obj.lon ?? obj.lng);
  if (!trackerId || latitude === undefined || longitude === undefined) {
    return { isTracker: true };
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return { isTracker: true };
  }

  const sessionId =
    (typeof obj.sessionId === 'string' && obj.sessionId.trim()) ||
    (typeof obj.eventId === 'string' && obj.eventId.trim()) ||
    topicIds.sessionId ||
    inheritedSessionId;

  const meta: Record<string, string | number | boolean> = {};
  if (obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)) {
    for (const [k, v] of Object.entries(obj.metadata as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        meta[k] = v;
      }
    }
  }

  return {
    isTracker: true,
    entry: {
      trackerId,
      sessionId: sessionId || undefined,
      latitude,
      longitude,
      altitudeMeters: asFiniteNumber(obj.altitudeMeters ?? obj.altitude ?? obj.alt),
      accuracyMeters: asFiniteNumber(obj.accuracyMeters ?? obj.accuracy),
      speedMetersPerSec: asFiniteNumber(obj.speedMetersPerSec ?? obj.speed),
      headingDegrees: asFiniteNumber(obj.headingDegrees ?? obj.heading ?? obj.course),
      batteryPercent: asFiniteNumber(obj.batteryPercent ?? obj.battery),
      satellites: asFiniteNumber(obj.satellites ?? obj.sats),
      hdop: asFiniteNumber(obj.hdop),
      recordedAt:
        typeof obj.recordedAt === 'string'
          ? obj.recordedAt
          : typeof obj.timestamp === 'string'
            ? obj.timestamp
            : typeof obj.timestamp === 'number'
              ? new Date(obj.timestamp).toISOString()
              : undefined,
      metadata: Object.keys(meta).length > 0 ? meta : undefined,
    },
  };
}

function parseMqttFrame(
  rawObj: Record<string, unknown>,
  defaultSessionId?: string,
): { trackerEntries: ParsedMqttTrackerEntry[]; nonTrackerCount: number } {
  const trackerEntries: ParsedMqttTrackerEntry[] = [];
  let nonTrackerCount = 0;

  const topTopic = typeof rawObj.topic === 'string' ? rawObj.topic : undefined;
  const topSessionId =
    (typeof rawObj.sessionId === 'string' && rawObj.sessionId.trim()) ||
    (typeof rawObj.eventId === 'string' && rawObj.eventId.trim()) ||
    extractTopicIds(topTopic).sessionId ||
    defaultSessionId;

  const inspectCandidate = (
    cand: unknown,
    topic?: string,
    sessId?: string,
  ): void => {
    if (typeof cand === 'string') {
      try {
        const parsed = JSON.parse(cand) as unknown;
        inspectCandidate(parsed, topic, sessId);
      } catch {
        // Non-JSON payload
      }
      return;
    }
    if (Array.isArray(cand)) {
      for (const item of cand) {
        inspectCandidate(item, topic, sessId);
      }
      return;
    }
    if (!cand || typeof cand !== 'object') return;
    const rec = cand as Record<string, unknown>;
    const localTopic = typeof rec.topic === 'string' ? rec.topic : topic;
    const localSession =
      (typeof rec.sessionId === 'string' && rec.sessionId.trim()) ||
      (typeof rec.eventId === 'string' && rec.eventId.trim()) ||
      extractTopicIds(localTopic).sessionId ||
      sessId;

    // Multi-device envelopes: { devices: [...] } / { messages: [...] } / { samples: [...] } / { values: [...] }
    const nestedLists = [rec.devices, rec.messages, rec.samples, rec.values];
    let hadNested = false;
    for (const list of nestedLists) {
      if (Array.isArray(list)) {
        hadNested = true;
        for (const item of list) {
          inspectCandidate(item, localTopic, localSession);
        }
      }
    }
    if (rec.payload !== undefined) {
      hadNested = true;
      inspectCandidate(rec.payload, localTopic, localSession);
    }
    if (hadNested && !rec.deviceType && !rec.device_type && !rec.kind && !rec.latitude && !rec.lat) {
      return;
    }

    const extracted = extractEntryFromObject(rec, localTopic, localSession);
    if (extracted.isTracker) {
      if (extracted.entry) {
        trackerEntries.push(extracted.entry);
      }
    } else if (rec.deviceId || rec.device_id || rec.deviceType || rec.device_type || rec.value !== undefined) {
      nonTrackerCount += 1;
    }
  };

  inspectCandidate(rawObj, topTopic, topSessionId);
  return { trackerEntries, nonTrackerCount };
}

function extractUpgradeToken(request: FastifyRequest): string | null {
  const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  const queryTok = url.searchParams.get('token') ?? url.searchParams.get('dat');
  if (queryTok?.trim()) return queryTok.trim();

  const authHeader = request.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const t = authHeader.slice('Bearer '.length).trim();
    if (t) return t;
  }

  const headerTok = request.headers['x-device-token'];
  if (typeof headerTok === 'string' && headerTok.trim()) {
    return headerTok.trim();
  }

  const protoHeader = request.headers['sec-websocket-protocol'];
  if (typeof protoHeader === 'string') {
    const parts = protoHeader.split(',').map((s) => s.trim());
    const datPart = parts.find((p) => p.startsWith('dat_'));
    if (datPart) return datPart;
  }
  return null;
}

/**
 * Extracts a Device Access Token (DAT) and optional explicit userId from a
 * standard MQTT 3.1.1 / 5.0 CONNECT packet:
 *   1. `password` field (e.g., username = <userId> or "dat", password = "dat_...")
 *   2. `username` field (if password is omitted or username starts with "dat_")
 *   3. MQTT 5.0 `authData` property (0x16)
 *   4. Optional HTTP Upgrade fallback token (headers / query string)
 */
function extractMqttConnectCredentials(
  packet: MqttConnectPacket,
  upgradeToken?: string | null,
): { rawToken: string; userId?: string } {
  const passwordStr = packet.password?.toString('utf8').trim() ?? '';
  const usernameStr = packet.username?.trim() ?? '';
  const authDataStr = packet.authData?.toString('utf8').trim() ?? '';

  // Strip optional AWS IoT custom-authorizer query suffix from username if present
  const cleanUser = usernameStr.split('?')[0]?.trim() || undefined;

  if (passwordStr) {
    return {
      rawToken: passwordStr,
      userId: cleanUser && !cleanUser.startsWith('dat_') ? cleanUser : undefined,
    };
  }
  if (authDataStr) {
    return {
      rawToken: authDataStr,
      userId: cleanUser && !cleanUser.startsWith('dat_') ? cleanUser : undefined,
    };
  }
  if (usernameStr.startsWith('dat_')) {
    return { rawToken: usernameStr };
  }
  if (upgradeToken) {
    return {
      rawToken: upgradeToken,
      userId: cleanUser && !cleanUser.startsWith('dat_') ? cleanUser : undefined,
    };
  }
  return { rawToken: '', userId: cleanUser };
}

function rawWsMessageToBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof ArrayBuffer) return Buffer.from(raw);
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw.map((chunk) => rawWsMessageToBuffer(chunk)));
  }
  return Buffer.from(String(raw), 'utf8');
}

/**
 * Manages per-user MQTT/Device connections at `/<userId>/ws` (WSS/WS) and raw
 * TLS-terminated TCP port `8883`:
 * - Native MQTT 3.1.1 & 5.0 binary packets (`CONNECT`, `CONNACK`, `PUBLISH`,
 *   `PUBACK`, `PUBREC`/`PUBREL`/`PUBCOMP`, `SUBSCRIBE`/`SUBACK`, `PINGREQ`/`PINGRESP`,
 *   `DISCONNECT`) over WebSocket (`Sec-WebSocket-Protocol: mqtt` or auto-detected binary)
 *   and over raw TCP/TLS port 8883.
 * - Backward-compatible JSON-over-WebSocket handshake + MQTT frames.
 */
export class DeviceMqttBridge {
  private readonly activeConnections = new Set<ActiveDeviceConnection>();

  constructor(
    private readonly deviceProfiles: DeviceProfileService,
    private readonly tracking: TrackingService,
    private readonly hub: RealtimeHub,
  ) {}

  disconnectProfileSockets(profileId: string, reason = 'Device access token revoked'): void {
    for (const entry of Array.from(this.activeConnections)) {
      if (entry.profile.id === profileId) {
        this.activeConnections.delete(entry);
        try {
          entry.closeWithRevocation(reason);
        } catch {
          // ignore close errors
        }
      }
    }
  }

  private sendJson(socket: WebSocket, payload: Record<string, unknown>): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  private async ingestParsedMqttFrame(
    userId: string,
    profile: DeviceProfile,
    frameObj: Record<string, unknown>,
    defaultSessionId?: string,
    protocol: 'mqtt_ws' | 'mqtt_tcp' = 'mqtt_ws',
  ): Promise<{
    acceptedTrackers: string[];
    nonTrackerCount: number;
    lastSessionId?: string;
    errors: string[];
  }> {
    const { trackerEntries, nonTrackerCount } = parseMqttFrame(
      frameObj,
      defaultSessionId,
    );

    const acceptedTrackers: string[] = [];
    const errors: string[] = [];
    let lastSessionId: string | undefined;

    for (const entry of trackerEntries) {
      try {
        const ingested = await this.tracking.ingestMqttTrackerSample(
          userId,
          profile,
          { ...entry, protocol },
        );
        lastSessionId = ingested.sessionId;
        acceptedTrackers.push(entry.trackerId);
        for (const routed of ingested.routedSessions) {
          this.hub.broadcastPosition(routed.result.snapshot);
          this.hub.broadcastSessionPosition(
            routed.sessionId,
            routed.result.sample,
          );
          if (routed.trackerAdded) {
            this.hub.broadcastSessionStatus(routed.session);
          }
          for (const alert of routed.result.alerts) {
            this.hub.broadcastGeofenceAlert(alert);
          }
        }
      } catch (err) {
        errors.push(
          `${entry.trackerId}: ${err instanceof Error ? err.message : 'ingest failed'}`,
        );
      }
    }

    return { acceptedTrackers, nonTrackerCount, lastSessionId, errors };
  }

  /**
   * Handles a decoded native MQTT 3.1.1 / 5.0 packet for either a WebSocket
   * transport (`/mqtt`) or a raw TCP transport (port `1883` behind Nginx `8883` TLS).
   */
  private async handleNativeMqttPacket(
    packet: MqttDecodedPacket,
    ctx: {
      protocol: 'mqtt_ws' | 'mqtt_tcp';
      upgradeToken?: string | null;
      upgradeUserId?: string | null;
      framer: MqttPacketFramer;
      bound: ActiveDeviceConnection | null;
      setBound: (conn: ActiveDeviceConnection) => void;
      clearHandshakeTimeout: () => void;
      sendBinary: (buf: Buffer) => void;
      closeTransport: (wsCode: number, reason: string) => void;
    },
  ): Promise<void> {
    if (packet.type === 'connect') {
      const version = packet.protocolVersion;
      const { rawToken, userId } = extractMqttConnectCredentials(
        packet,
        ctx.upgradeToken,
      );
      const effectiveUserId = userId ?? ctx.upgradeUserId ?? undefined;

      // Require userId (MQTT username) + active non-revoked DAT (MQTT password / authData)
      const profile =
        effectiveUserId && rawToken
          ? await this.deviceProfiles.verifyHandshakeToken(effectiveUserId, rawToken)
          : null;

      if (!profile) {
        const badCredCode = version === 5 ? 0x86 : 0x04;
        ctx.sendBinary(encodeMqttConnAck(version, badCredCode, false));
        ctx.closeTransport(4003, 'Invalid userId or Device Access Token');
        return;
      }

      ctx.clearHandshakeTimeout();
      const activeConn: ActiveDeviceConnection = {
        userId: profile.userId,
        profile,
        protocolVersion: version,
        closeWithRevocation: (reason: string) => {
          if (version === 5) {
            ctx.sendBinary(encodeMqttDisconnect(5, 0x87)); // Not Authorized
          }
          ctx.closeTransport(4003, reason);
        },
      };
      ctx.setBound(activeConn);
      this.activeConnections.add(activeConn);

      ctx.sendBinary(encodeMqttConnAck(version, 0x00, false));
      return;
    }

    // All packets after CONNECT require an authenticated session
    if (!ctx.bound) {
      const notAuthCode = ctx.framer.protocolVersion === 5 ? 0x87 : 0x05;
      ctx.sendBinary(encodeMqttConnAck(ctx.framer.protocolVersion, notAuthCode, false));
      ctx.closeTransport(4003, 'MQTT CONNECT required');
      return;
    }

    const version = ctx.bound.protocolVersion ?? ctx.framer.protocolVersion;

    switch (packet.type) {
      case 'publish': {
        const payloadText = packet.payload.toString('utf8');
        await this.ingestParsedMqttFrame(
          ctx.bound.userId,
          ctx.bound.profile,
          { topic: packet.topic, payload: payloadText },
          ctx.bound.defaultSessionId,
          ctx.protocol,
        );
        if (packet.qos === 1 && packet.packetId !== undefined) {
          ctx.sendBinary(encodeMqttPubAck(version, packet.packetId, 0x00));
        } else if (packet.qos === 2 && packet.packetId !== undefined) {
          ctx.sendBinary(encodeMqttPubRec(packet.packetId));
        }
        return;
      }

      case 'pubrel': {
        ctx.sendBinary(encodeMqttPubComp(packet.packetId));
        return;
      }

      case 'subscribe': {
        const granted = packet.subscriptions.map((s) => Math.min(1, s.qos));
        ctx.sendBinary(encodeMqttSubAck(version, packet.packetId, granted));
        return;
      }

      case 'unsubscribe': {
        ctx.sendBinary(
          encodeMqttUnsubAck(version, packet.packetId, packet.topics.length),
        );
        return;
      }

      case 'pingreq': {
        ctx.sendBinary(encodeMqttPingResp());
        return;
      }

      case 'disconnect': {
        ctx.closeTransport(1000, 'MQTT DISCONNECT');
        return;
      }

      default:
        return;
    }
  }

  /**
   * Handles a raw TCP socket carrying native MQTT 3.1.1 / 5.0 binary packets
   * (terminated by Nginx TLS on port 8883 and routed via `MqttTcpMuxServer`).
   */
  handleRawMqttSocket(socket: net.Socket, initialChunk?: Buffer): void {
    const framer = new MqttPacketFramer();
    let bound: ActiveDeviceConnection | null = null;
    let handshakeResolved = false;

    const handshakeTimeout = setTimeout(() => {
      if (!handshakeResolved && !socket.destroyed) {
        socket.end(encodeMqttConnAck(framer.protocolVersion, 0x05, false));
        socket.destroy();
      }
    }, 15_000);

    const ctx = {
      protocol: 'mqtt_tcp' as const,
      framer,
      get bound() {
        return bound;
      },
      setBound: (conn: ActiveDeviceConnection) => {
        bound = conn;
        handshakeResolved = true;
      },
      clearHandshakeTimeout: () => {
        clearTimeout(handshakeTimeout);
      },
      sendBinary: (buf: Buffer) => {
        if (!socket.destroyed && socket.writable) {
          socket.write(buf);
        }
      },
      closeTransport: (_wsCode: number, _reason: string) => {
        if (!socket.destroyed) {
          socket.end();
        }
      },
    };

    let processingChain = Promise.resolve();

    const enqueueChunk = (chunk: Buffer) => {
      processingChain = processingChain
        .then(async () => {
          const packets = framer.push(chunk);
          for (const pkt of packets) {
            await this.handleNativeMqttPacket(pkt, ctx);
          }
        })
        .catch(() => {
          if (!socket.destroyed) {
            socket.destroy();
          }
        });
    };

    socket.on('data', (chunk: Buffer) => {
      enqueueChunk(chunk);
    });

    socket.on('close', () => {
      clearTimeout(handshakeTimeout);
      if (bound) {
        this.activeConnections.delete(bound);
      }
    });

    socket.on('error', () => {
      clearTimeout(handshakeTimeout);
      if (bound) {
        this.activeConnections.delete(bound);
      }
    });

    if (initialChunk && initialChunk.length > 0) {
      enqueueChunk(initialChunk);
    }
  }

  /**
   * Handles a WebSocket connection at `/mqtt` in dual mode:
   * - Native MQTT 3.1.1 / 5.0 binary packets (negotiated via `Sec-WebSocket-Protocol: mqtt`
   *   or auto-detected when the first frame is a binary MQTT CONNECT packet), reading
   *   `username` = userId and `password` (or MQTT 5 authData) = DAT.
   * - Backward-compatible JSON-over-WebSocket handshake `{ type: 'handshake', userId, token }` + MQTT frames.
   */
  handleConnection(socket: WebSocket, request: FastifyRequest): void {
    let bound: ActiveDeviceConnection | null = null;
    let handshakeResolved = false;

    const negotiatedProto = String(socket.protocol ?? '').toLowerCase();
    const reqUrl = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
    const wantsNativeMqtt =
      negotiatedProto === 'mqtt' ||
      negotiatedProto === 'mqttv3.1' ||
      reqUrl.searchParams.get('protocol')?.toLowerCase() === 'mqtt';

    let mode: 'mqtt' | 'json' | 'auto' = wantsNativeMqtt ? 'mqtt' : 'auto';
    const framer = new MqttPacketFramer();

    const handshakeTimeout = setTimeout(() => {
      if (!handshakeResolved && socket.readyState === socket.OPEN) {
        if (mode === 'mqtt') {
          socket.close(4001, 'MQTT CONNECT timeout');
        } else {
          this.sendJson(socket, {
            type: 'error',
            code: 'handshake_timeout',
            message: 'Device handshake timed out. Send userId and Device Access Token as the first message.',
          });
          socket.close(4001, 'Handshake timeout');
        }
      }
    }, 15_000);

    const completeJsonHandshake = async (
      userId: string,
      rawToken: string,
      defaultSessionId?: string,
    ): Promise<boolean> => {
      const profile =
        userId.trim() && rawToken.trim()
          ? await this.deviceProfiles.verifyHandshakeToken(userId.trim(), rawToken.trim())
          : null;
      if (!profile) {
        this.sendJson(socket, {
          type: 'handshake_ack',
          ok: false,
          error: 'Invalid userId or Device Access Token.',
        });
        socket.close(4003, 'Invalid userId or Device Access Token');
        return false;
      }

      handshakeResolved = true;
      clearTimeout(handshakeTimeout);
      bound = {
        userId: profile.userId,
        profile,
        defaultSessionId,
        closeWithRevocation: (reason: string) => {
          if (socket.readyState === socket.OPEN) {
            socket.close(4003, reason);
          }
        },
      };
      this.activeConnections.add(bound);

      this.sendJson(socket, {
        type: 'handshake_ack',
        ok: true,
        userId: profile.userId,
        deviceProfileId: profile.id,
        deviceProfileName: profile.name,
        wsPath: profile.wsPath,
        serverTime: new Date().toISOString(),
      });
      return true;
    };

    const upgradeToken = extractUpgradeToken(request);
    const upgradeUserId =
      reqUrl.searchParams.get('userId')?.trim() ??
      reqUrl.searchParams.get('uid')?.trim() ??
      (typeof request.headers['x-user-id'] === 'string'
        ? request.headers['x-user-id'].trim()
        : null);

    if (!wantsNativeMqtt) {
      if (upgradeToken && upgradeUserId) {
        mode = 'json';
        void completeJsonHandshake(upgradeUserId, upgradeToken);
      } else {
        this.sendJson(socket, {
          type: 'handshake_required',
          wsPath: '/mqtt',
          protocols: ['mqtt-3.1.1', 'mqtt-5.0', 'json'],
          message:
            'Send MQTT CONNECT (username=<userId>, password=<DAT>) or JSON handshake frame {"type":"handshake","userId":"<uid>","token":"<DAT>"} to begin streaming.',
        });
      }
    }

    const mqttCtx = {
      protocol: 'mqtt_ws' as const,
      upgradeToken,
      upgradeUserId,
      framer,
      get bound() {
        return bound;
      },
      setBound: (conn: ActiveDeviceConnection) => {
        bound = conn;
        handshakeResolved = true;
      },
      clearHandshakeTimeout: () => {
        clearTimeout(handshakeTimeout);
      },
      sendBinary: (buf: Buffer) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(buf);
        }
      },
      closeTransport: (wsCode: number, reason: string) => {
        if (socket.readyState === socket.OPEN) {
          socket.close(wsCode, reason);
        }
      },
    };

    let processingChain = Promise.resolve();

    socket.on('message', (raw: unknown, isBinary?: boolean) => {
      processingChain = processingChain
        .then(async () => {
          const buf = rawWsMessageToBuffer(raw);

          // Auto-detect binary MQTT CONNECT on connections that did not declare Sec-WebSocket-Protocol: mqtt
          if (mode === 'auto') {
            if (isBinary || looksLikeMqttConnectByte(buf[0])) {
              mode = 'mqtt';
            } else {
              mode = 'json';
            }
          }

          if (mode === 'mqtt') {
            const packets = framer.push(buf);
            for (const pkt of packets) {
              await this.handleNativeMqttPacket(pkt, mqttCtx);
            }
            return;
          }

          // JSON-over-WebSocket mode
          const text = buf.toString('utf8');
          const parsed = JSON.parse(text) as Record<string, unknown>;
          const msgType = typeof parsed.type === 'string' ? parsed.type.toLowerCase() : '';

          if (msgType === 'ping') {
            this.sendJson(socket, { type: 'pong', serverTime: new Date().toISOString() });
            return;
          }

          if (!bound) {
            const token = String(
              parsed.token ?? parsed.password ?? parsed.deviceAccessToken ?? parsed.dat ?? '',
            ).trim();
            const parsedUserId = String(
              parsed.userId ?? parsed.uid ?? parsed.username ?? upgradeUserId ?? '',
            ).trim();
            const defaultSess =
              typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
                ? parsed.sessionId.trim()
                : undefined;

            if (!token || !parsedUserId) {
              this.sendJson(socket, {
                type: 'error',
                code: 'handshake_required',
                message:
                  'First connection message must include both userId (or username) and a valid Device Access Token (token / password / dat).',
              });
              return;
            }

            await completeJsonHandshake(parsedUserId, token, defaultSess);
            return;
          }

          if (msgType === 'handshake' || msgType === 'auth') {
            if (typeof parsed.sessionId === 'string' && parsed.sessionId.trim()) {
              bound.defaultSessionId = parsed.sessionId.trim();
            }
            this.sendJson(socket, {
              type: 'handshake_ack',
              ok: true,
              userId: bound.userId,
              deviceProfileId: bound.profile.id,
              deviceProfileName: bound.profile.name,
              wsPath: bound.profile.wsPath,
              serverTime: new Date().toISOString(),
            });
            return;
          }

          const ingested = await this.ingestParsedMqttFrame(
            bound.userId,
            bound.profile,
            parsed,
            bound.defaultSessionId,
            'mqtt_ws',
          );

          this.sendJson(socket, {
            type: 'mqtt_ack',
            ok: ingested.errors.length === 0,
            acceptedTrackers: ingested.acceptedTrackers,
            acceptedCount: ingested.acceptedTrackers.length,
            ignoredNonTrackerCount: ingested.nonTrackerCount,
            sessionId: ingested.lastSessionId ?? bound.defaultSessionId,
            ...(ingested.errors.length > 0 ? { errors: ingested.errors } : {}),
          });
        })
        .catch((err) => {
          if (mode === 'mqtt') {
            if (socket.readyState === socket.OPEN) {
              socket.close(1002, 'Malformed MQTT binary packet');
            }
          } else {
            this.sendJson(socket, {
              type: 'error',
              message:
                err instanceof Error ? err.message : 'Malformed MQTT WebSocket message',
            });
          }
        });
    });

    socket.on('close', () => {
      clearTimeout(handshakeTimeout);
      if (bound) {
        this.activeConnections.delete(bound);
      }
    });
  }
}
