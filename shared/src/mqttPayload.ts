/**
 * Shared Tracking MQTT JSON payload codec (full + shortened keys) and pure-Uint8Array
 * MQTT 3.1.1 client packet builders (compatible with React Native Hermes, Node, and Web).
 *
 * Matches `mqtt.md` and `multitracking/mqtt.md` (`type: "track_point"`).
 */

export const SQLITE_FLUSH_BATCH_SIZE = 1000;
export const SQLITE_MAX_CACHED_POINTS = 50_000;
export const MQTT_RETRY_INITIAL_MS = 1000;
export const MQTT_RETRY_MAX_MS = 10_000;
export const MQTT_DEFAULT_TCP_TLS_PORT = 8883;
export const MQTT_DEFAULT_TCP_PORT = 1883;
export const MQTT_DEFAULT_WS_TLS_PORT = 443;
export const MQTT_DEFAULT_WS_PORT = 80;

export type MqttTransportKind = 'tcp_tls' | 'tcp' | 'ws_tls' | 'ws';

export interface MqttTransportCandidate {
  kind: MqttTransportKind;
  url: string;
  host: string;
  port: number;
  tls: boolean;
  /** True outside production mode so self-signed/untrusted dev certs connect with zero errors. */
  allowUntrustedCert: boolean;
  label: string;
}

function parseUrlParts(raw?: string | null): {
  scheme: string;
  host: string;
  port: number | null;
  path: string;
} | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/:?#]+)(?::(\d+))?(\/[^?#]*)?/.exec(
    trimmed,
  );
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const host = m[2];
  const port = m[3] ? Number.parseInt(m[3], 10) : null;
  const path = m[4] || '';
  return {
    scheme,
    host,
    port: port !== null && Number.isFinite(port) && port > 0 ? port : null,
    path,
  };
}

/**
 * Builds the prioritized MQTT transport fallback list for mobile clients (Phone & Wear OS):
 *  1. Direct TCP over TLS (`mqtts://<host>:8883`)
 *  2. Direct TCP plain (`mqtt://<host>:1883`) — non-production fallback only
 *  3. WebSocket over TLS (`wss://<host>/mqtt`, port 443)
 *  4. WebSocket plain (`ws://<host>/mqtt`, port 80) — non-production fallback only
 *
 * When `productionMode` is false, TLS connections set `allowUntrustedCert: true` so
 * self-signed testing certificates succeed without certificate errors.
 */
export function resolveMobileMqttCandidates(opts: {
  apiBaseUrl?: string;
  explicitUrl?: string;
  productionMode: boolean;
  tcpTlsPort?: number;
  tcpPort?: number;
  wsTlsPort?: number;
  wsPort?: number;
  wsPath?: string;
}): MqttTransportCandidate[] {
  const explicit = parseUrlParts(opts.explicitUrl);
  const api = parseUrlParts(opts.apiBaseUrl);
  const host = explicit?.host || api?.host || 'localhost';

  const tcpTlsPort =
    explicit?.scheme === 'mqtts' && explicit.port
      ? explicit.port
      : (opts.tcpTlsPort ?? MQTT_DEFAULT_TCP_TLS_PORT);
  const tcpPort =
    explicit?.scheme === 'mqtt' && explicit.port
      ? explicit.port
      : (opts.tcpPort ?? MQTT_DEFAULT_TCP_PORT);
  const wsPath =
    (explicit?.scheme === 'wss' || explicit?.scheme === 'ws') && explicit.path
      ? explicit.path
      : (opts.wsPath ?? '/mqtt');
  const wsTlsPort =
    explicit?.scheme === 'wss' && explicit.port
      ? explicit.port
      : api?.scheme === 'https' && api.port
        ? api.port
        : (opts.wsTlsPort ?? MQTT_DEFAULT_WS_TLS_PORT);
  const wsPort =
    explicit?.scheme === 'ws' && explicit.port
      ? explicit.port
      : (opts.wsPort ?? MQTT_DEFAULT_WS_PORT);

  const allowUntrustedCert = !opts.productionMode;
  const wsTlsUrl =
    wsTlsPort === 443
      ? `wss://${host}${wsPath}`
      : `wss://${host}:${wsTlsPort}${wsPath}`;
  const wsUrl =
    wsPort === 80 ? `ws://${host}${wsPath}` : `ws://${host}:${wsPort}${wsPath}`;

  const candidates: MqttTransportCandidate[] = [
    {
      kind: 'tcp_tls',
      url: `mqtts://${host}:${tcpTlsPort}`,
      host,
      port: tcpTlsPort,
      tls: true,
      allowUntrustedCert,
      label: `TCP TLS (:${tcpTlsPort})`,
    },
  ];

  if (!opts.productionMode) {
    candidates.push({
      kind: 'tcp',
      url: `mqtt://${host}:${tcpPort}`,
      host,
      port: tcpPort,
      tls: false,
      allowUntrustedCert: false,
      label: `TCP (:${tcpPort})`,
    });
  }

  candidates.push({
    kind: 'ws_tls',
    url: wsTlsUrl,
    host,
    port: wsTlsPort,
    tls: true,
    allowUntrustedCert,
    label: `WSS (:${wsTlsPort})`,
  });

  if (!opts.productionMode) {
    candidates.push({
      kind: 'ws',
      url: wsUrl,
      host,
      port: wsPort,
      tls: false,
      allowUntrustedCert: false,
      label: `WS (:${wsPort})`,
    });
  }

  return candidates;
}

/**
 * Exponential retry backoff capped at `maxMs` (default 10s: 1s -> 2s -> 4s -> 8s -> 10s).
 */
export function computeRetryBackoffMs(
  attempt: number,
  initialMs: number = MQTT_RETRY_INITIAL_MS,
  maxMs: number = MQTT_RETRY_MAX_MS,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const delay = initialMs * Math.pow(2, safeAttempt - 1);
  return Math.min(maxMs, Math.max(initialMs, Math.round(delay)));
}

export function userTrackingTopic(userId: string): string {
  return `usertracking/${userId.trim()}`;
}

export function deviceTrackingTopic(deviceId: string): string {
  return `devicetracking/${deviceId.trim()}`;
}

export function deviceConfigTopic(deviceId: string): string {
  return `deviceconfig/${deviceId.trim()}`;
}

export function sessionStateTopic(sessionId: string): string {
  return `session/${sessionId.trim()}/state`;
}

export function parseSessionStateTopic(topic: string): string | null {
  const match = /^\/?session\/([^/]+)\/state$/.exec(topic.trim());
  return match ? match[1] : null;
}

export function sessionScoreboardTopic(sessionId: string): string {
  return `session/${sessionId.trim()}/scoreboard`;
}

export function parseSessionScoreboardTopic(topic: string): string | null {
  const match = /^\/?session\/([^/]+)\/scoreboard$/.exec(topic.trim());
  return match ? match[1] : null;
}

export function parseSessionScoreboardMqttMessage(
  raw: string,
): Record<string, unknown> | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    const candidate =
      obj.scoreboard && typeof obj.scoreboard === 'object'
        ? (obj.scoreboard as Record<string, unknown>)
        : obj;
    if (
      typeof candidate.mode !== 'string' ||
      typeof candidate.homeScore !== 'number' ||
      typeof candidate.awayScore !== 'number'
    ) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

export type SessionStateMqttStatus = 'active' | 'complete';

export interface SessionStateMqttMessage {
  sessionId: string;
  status: SessionStateMqttStatus;
  timestamp: string;
  timestamp_ms: number;
  /** User ID (or 'auto' when triggered automatically by schedule) */
  startedBy?: string;
  /** Human-readable display name of the user who started the event, or 'auto' */
  startedByName?: string;
  /** User ID (or 'auto' when ended automatically by schedule) */
  endedBy?: string;
  /** Human-readable display name of the user who ended the event, or 'auto' */
  endedByName?: string;
}

export function parseSessionStateMqttMessage(
  raw: string,
  fallbackSessionId?: string,
): SessionStateMqttMessage | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof obj.sessionId === 'string' && obj.sessionId.trim()
        ? obj.sessionId.trim()
        : fallbackSessionId ?? '';
    const rawStatus =
      typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : '';
    const status: SessionStateMqttStatus | null =
      rawStatus === 'active'
        ? 'active'
        : rawStatus === 'complete' ||
            rawStatus === 'completed' ||
            rawStatus === 'finished' ||
            rawStatus === 'stopped'
          ? 'complete'
          : null;
    if (!sessionId || !status) return null;
    const timestamp =
      typeof obj.timestamp === 'string' && obj.timestamp.trim()
        ? obj.timestamp.trim()
        : new Date().toISOString();
    const timestamp_ms =
      typeof obj.timestamp_ms === 'number' && Number.isFinite(obj.timestamp_ms)
        ? obj.timestamp_ms
        : Date.parse(timestamp) || Date.now();
    return {
      sessionId,
      status,
      timestamp,
      timestamp_ms,
      startedBy: typeof obj.startedBy === 'string' ? obj.startedBy : undefined,
      startedByName:
        typeof obj.startedByName === 'string' ? obj.startedByName : undefined,
      endedBy: typeof obj.endedBy === 'string' ? obj.endedBy : undefined,
      endedByName:
        typeof obj.endedByName === 'string' ? obj.endedByName : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Returns true if the session is active today, scheduled to start today,
 * or spans the current local calendar day.
 */
export function isSessionScheduledForToday(
  session: {
    status: string;
    startedAt?: string;
    scheduledStartAt?: string;
    scheduledEndAt?: string;
  },
  now: Date = new Date(),
): boolean {
  if (session.status === 'active') return true;
  if (
    session.status === 'completed' ||
    session.status === 'finished' ||
    session.status === 'stopped'
  ) {
    return false;
  }
  const dayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  const dayEnd = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();

  const refStartStr = session.scheduledStartAt ?? session.startedAt;
  const startMs = refStartStr ? Date.parse(refStartStr) : NaN;
  const endMs = session.scheduledEndAt ? Date.parse(session.scheduledEndAt) : NaN;

  if (Number.isFinite(startMs) && startMs >= dayStart && startMs <= dayEnd) {
    return true;
  }
  if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
    return startMs <= dayEnd && endMs >= dayStart;
  }
  return false;
}

export const MQTT_SHORT_KEY_MAP = {
  type: 'tp',
  event_id: 'ev',
  device_id: 'd',
  user_id: 'u',
  timestamp_ms: 't',
  lat: 'la',
  lon: 'lo',
  alt_m: 'al',
  x: 'x',
  y: 'y',
  z: 'z',
  accuracy_m: 'ac',
  fix_quality: 'fq',
  satellites: 'sa',
  speed_mps: 'sp',
  rssi: 'rs',
  receiver_id: 'rx',
  source: 'sr',
  received_at_ms: 'rt',
  seen_by: 'sb',
} as const;

export interface MqttTrackPoint {
  type?: 'track_point';
  event_id?: string;
  device_id?: string;
  user_id?: string;
  timestamp_ms: number;
  /** Geographic WGS-84 coordinates (all 3 of lat, lon, alt_m required unless x, y, z are provided) */
  lat?: number;
  lon?: number;
  alt_m?: number;
  /** Local 3D Cartesian coordinates in meters (e.g. UWB; all 3 of x, y, z required unless lat, lon, alt_m are provided) */
  x?: number;
  y?: number;
  z?: number;
  accuracy_m?: number;
  fix_quality?: number;
  satellites?: number;
  speed_mps?: number;
  rssi?: number;
  receiver_id?: string;
  /** Fix origin: `gps`, `uwb`, `kf` (Kalman-filtered), `ble`, `mqtt`, `phone`, `wear_os`, `apple_watch`, etc. */
  source?: string;
  received_at_ms?: number;
  seen_by?: string[];
}

export interface MqttCompactTrackPoint {
  tp?: 'track_point';
  ev?: string;
  d?: string;
  u?: string;
  t: number;
  la?: number;
  lo?: number;
  al?: number;
  x?: number;
  y?: number;
  z?: number;
  ac?: number;
  fq?: number;
  sa?: number;
  sp?: number;
  rs?: number;
  rx?: string;
  sr?: string;
  rt?: number;
  sb?: string[];
}

export interface EncodeTrackPointOptions {
  /** When true, emits shortened keys (`tp`, `u`/`d`, `t`, `la`, `lo`, `al`, `x`, `y`, `z`, `sr`, ...) for smaller payloads */
  compact?: boolean;
  /** When true, omits the optional `type`/`tp` field for minimal partial payloads */
  omitType?: boolean;
}

function roundNum(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function validateTrackPointMetrics(
  input: Omit<MqttTrackPoint, 'type'>,
  requireIdentity = true,
): { hasGeo: boolean; hasLocal: boolean } {
  if (!isFiniteNum(input.timestamp_ms) || input.timestamp_ms <= 0) {
    throw new Error('TrackPoint JSON requires a valid timestamp_ms (t).');
  }
  if (requireIdentity && !input.user_id?.trim() && !input.device_id?.trim()) {
    throw new Error('TrackPoint JSON requires user_id (u) or device_id (d).');
  }

  const hasGeo =
    isFiniteNum(input.lat) &&
    isFiniteNum(input.lon) &&
    isFiniteNum(input.alt_m) &&
    input.lat >= -90 &&
    input.lat <= 90 &&
    input.lon >= -180 &&
    input.lon <= 180;

  const hasLocal =
    isFiniteNum(input.x) && isFiniteNum(input.y) && isFiniteNum(input.z);

  if (!hasGeo && !hasLocal) {
    throw new Error(
      'TrackPoint JSON requires either (lat, lon, alt_m) or (x, y, z) coordinates.',
    );
  }
  return { hasGeo, hasLocal };
}

export function toFullTrackPoint(
  input: Omit<MqttTrackPoint, 'type'>,
  opts?: { omitType?: boolean; requireIdentity?: boolean },
): MqttTrackPoint {
  const { hasGeo, hasLocal } = validateTrackPointMetrics(
    input,
    opts?.requireIdentity ?? true,
  );
  const out: MqttTrackPoint = {
    ...(opts?.omitType ? {} : { type: 'track_point' as const }),
    timestamp_ms: Math.round(input.timestamp_ms),
  };
  if (input.event_id) out.event_id = input.event_id;
  if (input.device_id) out.device_id = input.device_id;
  if (input.user_id) out.user_id = input.user_id;
  if (hasGeo) {
    out.lat = roundNum(input.lat!, 7);
    out.lon = roundNum(input.lon!, 7);
    out.alt_m = roundNum(input.alt_m!, 2);
  }
  if (hasLocal) {
    out.x = roundNum(input.x!, 3);
    out.y = roundNum(input.y!, 3);
    out.z = roundNum(input.z!, 3);
  }
  if (isFiniteNum(input.accuracy_m)) {
    out.accuracy_m = roundNum(Math.max(0, input.accuracy_m), 2);
  }
  if (isFiniteNum(input.fix_quality)) out.fix_quality = Math.round(input.fix_quality);
  if (isFiniteNum(input.satellites)) out.satellites = Math.round(input.satellites);
  if (isFiniteNum(input.speed_mps)) {
    out.speed_mps = roundNum(Math.max(0, input.speed_mps), 2);
  }
  if (isFiniteNum(input.rssi)) out.rssi = Math.round(input.rssi);
  if (input.receiver_id) out.receiver_id = input.receiver_id;
  if (input.source) out.source = input.source;
  if (isFiniteNum(input.received_at_ms)) {
    out.received_at_ms = Math.round(input.received_at_ms);
  }
  if (input.seen_by && input.seen_by.length > 0) out.seen_by = input.seen_by;
  return out;
}

export function toCompactTrackPoint(
  input: Omit<MqttTrackPoint, 'type'>,
  opts?: { omitType?: boolean; requireIdentity?: boolean },
): MqttCompactTrackPoint {
  const full = toFullTrackPoint(input, opts);
  const out: MqttCompactTrackPoint = {
    ...(opts?.omitType ? {} : { tp: 'track_point' as const }),
    t: full.timestamp_ms,
  };
  if (full.event_id) out.ev = full.event_id;
  if (full.device_id) out.d = full.device_id;
  if (full.user_id) out.u = full.user_id;
  if (full.lat !== undefined) out.la = full.lat;
  if (full.lon !== undefined) out.lo = full.lon;
  if (full.alt_m !== undefined) out.al = full.alt_m;
  if (full.x !== undefined) out.x = full.x;
  if (full.y !== undefined) out.y = full.y;
  if (full.z !== undefined) out.z = full.z;
  if (full.accuracy_m !== undefined) out.ac = full.accuracy_m;
  if (full.fix_quality !== undefined) out.fq = full.fix_quality;
  if (full.satellites !== undefined) out.sa = full.satellites;
  if (full.speed_mps !== undefined) out.sp = full.speed_mps;
  if (full.rssi !== undefined) out.rs = full.rssi;
  if (full.receiver_id) out.rx = full.receiver_id;
  if (full.source) out.sr = full.source;
  if (full.received_at_ms !== undefined) out.rt = full.received_at_ms;
  if (full.seen_by && full.seen_by.length > 0) out.sb = full.seen_by;
  return out;
}

export function encodeDeviceTrackPointJson(
  input: Omit<MqttTrackPoint, 'type' | 'user_id'> & { device_id: string },
  opts: EncodeTrackPointOptions = {},
): string {
  return JSON.stringify(
    opts.compact
      ? toCompactTrackPoint(input, { omitType: opts.omitType })
      : toFullTrackPoint(input, { omitType: opts.omitType }),
  );
}

export function encodeUserTrackPointJson(
  input: Omit<MqttTrackPoint, 'type' | 'device_id'> & { user_id: string },
  opts: EncodeTrackPointOptions = {},
): string {
  return JSON.stringify(
    opts.compact
      ? toCompactTrackPoint(input, { omitType: opts.omitType })
      : toFullTrackPoint(input, { omitType: opts.omitType }),
  );
}

export function decodeTrackPointJson(
  raw: string | Record<string, unknown>,
  opts?: { requireIdentity?: boolean },
): MqttTrackPoint {
  const obj =
    typeof raw === 'string'
      ? (JSON.parse(raw) as Record<string, unknown>)
      : raw;

  const num = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const str = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return undefined;
  };

  const timestampMs = num('timestamp_ms', 't');
  if (timestampMs === undefined || timestampMs <= 0) {
    throw new Error('TrackPoint JSON requires timestamp_ms (t).');
  }

  const seenRaw = obj.seen_by ?? obj.sb;
  const seenBy = Array.isArray(seenRaw)
    ? seenRaw.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;

  return toFullTrackPoint(
    {
      event_id: str('event_id', 'ev'),
      device_id: str('device_id', 'd'),
      user_id: str('user_id', 'u'),
      timestamp_ms: timestampMs,
      lat: num('lat', 'la'),
      lon: num('lon', 'lo'),
      alt_m: num('alt_m', 'al'),
      x: num('x', 'x_m'),
      y: num('y', 'y_m'),
      z: num('z', 'z_m'),
      accuracy_m: num('accuracy_m', 'ac'),
      fix_quality: num('fix_quality', 'fq'),
      satellites: num('satellites', 'sa'),
      speed_mps: num('speed_mps', 'sp'),
      rssi: num('rssi', 'rs'),
      receiver_id: str('receiver_id', 'rx'),
      source: str('source', 'sr'),
      received_at_ms: num('received_at_ms', 'rt'),
      seen_by: seenBy,
    },
    { requireIdentity: opts?.requireIdentity ?? true },
  );
}

// --- Pure Uint8Array UTF-8 & MQTT 3.1.1 Packet Encoders (Hermes / Browser / Node) ---

export function encodeUtf8Bytes(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      }
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function concatUint8(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function encodeMqttVarInt(value: number): Uint8Array {
  const bytes: number[] = [];
  let x = value;
  do {
    let b = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) b |= 0x80;
    bytes.push(b);
  } while (x > 0);
  return new Uint8Array(bytes);
}

function encodeMqttString(str: string): Uint8Array {
  const data = encodeUtf8Bytes(str);
  const out = new Uint8Array(2 + data.length);
  out[0] = (data.length >> 8) & 0xff;
  out[1] = data.length & 0xff;
  out.set(data, 2);
  return out;
}

function wrapMqttPacket(firstByte: number, body: Uint8Array): Uint8Array {
  return concatUint8([
    new Uint8Array([firstByte]),
    encodeMqttVarInt(body.length),
    body,
  ]);
}

export function encodeMqtt311Connect(opts: {
  clientId: string;
  username?: string;
  password?: string;
  keepAliveSeconds?: number;
  cleanSession?: boolean;
}): Uint8Array {
  let flags = opts.cleanSession === false ? 0x00 : 0x02;
  if (opts.username !== undefined) flags |= 0x80;
  if (opts.password !== undefined) flags |= 0x40;

  const ka = opts.keepAliveSeconds ?? 30;
  const header = concatUint8([
    encodeMqttString('MQTT'),
    new Uint8Array([0x04, flags, (ka >> 8) & 0xff, ka & 0xff]),
    encodeMqttString(opts.clientId),
    ...(opts.username !== undefined ? [encodeMqttString(opts.username)] : []),
    ...(opts.password !== undefined ? [encodeMqttString(opts.password)] : []),
  ]);
  return wrapMqttPacket(0x10, header);
}

export function encodeMqtt311Publish(opts: {
  topic: string;
  payload: Uint8Array | string;
  qos?: 0 | 1;
  packetId?: number;
  retain?: boolean;
}): Uint8Array {
  const qos = opts.qos ?? 0;
  const firstByte = 0x30 | ((qos & 0x03) << 1) | (opts.retain ? 0x01 : 0);
  const payloadBytes =
    typeof opts.payload === 'string' ? encodeUtf8Bytes(opts.payload) : opts.payload;
  const parts: Uint8Array[] = [encodeMqttString(opts.topic)];
  if (qos > 0) {
    const pid = opts.packetId ?? 1;
    parts.push(new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]));
  }
  parts.push(payloadBytes);
  return wrapMqttPacket(firstByte, concatUint8(parts));
}

export function encodeMqtt311PingReq(): Uint8Array {
  return new Uint8Array([0xc0, 0x00]);
}

export function encodeMqtt311Disconnect(): Uint8Array {
  return new Uint8Array([0xe0, 0x00]);
}

export function encodeMqtt311Subscribe(opts: {
  packetId: number;
  topics: Array<{ topic: string; qos?: 0 | 1 }>;
}): Uint8Array {
  const parts: Uint8Array[] = [
    new Uint8Array([(opts.packetId >> 8) & 0xff, opts.packetId & 0xff]),
  ];
  for (const item of opts.topics) {
    parts.push(encodeMqttString(item.topic));
    parts.push(new Uint8Array([item.qos ?? 0]));
  }
  return wrapMqttPacket(0x82, concatUint8(parts));
}

export function encodeMqtt311Unsubscribe(opts: {
  packetId: number;
  topics: string[];
}): Uint8Array {
  const parts: Uint8Array[] = [
    new Uint8Array([(opts.packetId >> 8) & 0xff, opts.packetId & 0xff]),
  ];
  for (const topic of opts.topics) {
    parts.push(encodeMqttString(topic));
  }
  return wrapMqttPacket(0xa2, concatUint8(parts));
}

export function decodeUtf8Bytes(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const c = bytes[i];
    if (c < 0x80) {
      out += String.fromCharCode(c);
      i += 1;
    } else if ((c & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const cp = ((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((c & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const cp =
        ((c & 0x0f) << 12) |
        ((bytes[i + 1] & 0x3f) << 6) |
        (bytes[i + 2] & 0x3f);
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((c & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const cp =
        (((c & 0x07) << 18) |
          ((bytes[i + 1] & 0x3f) << 12) |
          ((bytes[i + 2] & 0x3f) << 6) |
          (bytes[i + 3] & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      i += 4;
    } else {
      i += 1;
    }
  }
  return out;
}

export interface DecodedMqttPublishPacket {
  topic: string;
  payloadText: string;
  qos: number;
  retain: boolean;
  packetId?: number;
}

export interface DecodedMqttControlPackets {
  connAckCode: number | null;
  pubAckPacketIds: number[];
  subAckPacketIds: number[];
  unsubAckPacketIds: number[];
  publishes: DecodedMqttPublishPacket[];
  hasPingResp: boolean;
  /** Number of bytes fully consumed from the input buffer (for TCP stream framing). */
  consumedBytes: number;
}

/**
 * Parses one or more coalesced MQTT 3.1.1 control packets from a WebSocket binary frame,
 * extracting `CONNACK`, `PUBLISH`, `PUBACK`, `SUBACK`, `UNSUBACK`, and `PINGRESP`.
 */
export function decodeMqtt311ControlPackets(
  bytes: Uint8Array,
): DecodedMqttControlPackets {
  let connAckCode: number | null = null;
  const pubAckPacketIds: number[] = [];
  const subAckPacketIds: number[] = [];
  const unsubAckPacketIds: number[] = [];
  const publishes: DecodedMqttPublishPacket[] = [];
  let hasPingResp = false;

  let offset = 0;
  while (offset + 2 <= bytes.length) {
    const firstByte = bytes[offset];
    const packetType = (firstByte >> 4) & 0x0f;
    let remLen = 0;
    let mult = 1;
    let idx = offset + 1;
    let validLen = false;
    while (idx < bytes.length) {
      const b = bytes[idx];
      remLen += (b & 0x7f) * mult;
      idx += 1;
      if ((b & 0x80) === 0) {
        validLen = true;
        break;
      }
      mult *= 128;
      if (mult > 128 * 128 * 128) break;
    }
    if (!validLen || idx + remLen > bytes.length) break;

    if (packetType === 2 && remLen >= 2) {
      // CONNACK
      connAckCode = bytes[idx + 1];
    } else if (packetType === 3 && remLen >= 2) {
      // PUBLISH (incoming subscription message)
      const qos = (firstByte >> 1) & 0x03;
      const retain = Boolean(firstByte & 0x01);
      const topicLen = (bytes[idx] << 8) | bytes[idx + 1];
      let cursor = idx + 2;
      if (cursor + topicLen <= idx + remLen) {
        const topic = decodeUtf8Bytes(bytes.subarray(cursor, cursor + topicLen));
        cursor += topicLen;
        let packetId: number | undefined;
        if (qos > 0 && cursor + 2 <= idx + remLen) {
          packetId = (bytes[cursor] << 8) | bytes[cursor + 1];
          cursor += 2;
        }
        const payloadText = decodeUtf8Bytes(bytes.subarray(cursor, idx + remLen));
        publishes.push({ topic, payloadText, qos, retain, packetId });
      }
    } else if (packetType === 4 && remLen >= 2) {
      // PUBACK (QoS 1 acknowledgement)
      const pid = (bytes[idx] << 8) | bytes[idx + 1];
      pubAckPacketIds.push(pid);
    } else if (packetType === 9 && remLen >= 2) {
      // SUBACK
      const pid = (bytes[idx] << 8) | bytes[idx + 1];
      subAckPacketIds.push(pid);
    } else if (packetType === 11 && remLen >= 2) {
      // UNSUBACK
      const pid = (bytes[idx] << 8) | bytes[idx + 1];
      unsubAckPacketIds.push(pid);
    } else if (packetType === 13) {
      // PINGRESP
      hasPingResp = true;
    }

    offset = idx + remLen;
  }

  return {
    connAckCode,
    pubAckPacketIds,
    subAckPacketIds,
    unsubAckPacketIds,
    publishes,
    hasPingResp,
    consumedBytes: offset,
  };
}
