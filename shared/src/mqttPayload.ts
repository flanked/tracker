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

export interface DecodedMqttControlPackets {
  connAckCode: number | null;
  pubAckPacketIds: number[];
  hasPingResp: boolean;
}

/**
 * Parses one or more coalesced MQTT 3.1.1 control packets from a WebSocket binary frame,
 * extracting `CONNACK` return codes, QoS 1 `PUBACK` packet identifiers, and `PINGRESP`.
 */
export function decodeMqtt311ControlPackets(
  bytes: Uint8Array,
): DecodedMqttControlPackets {
  let connAckCode: number | null = null;
  const pubAckPacketIds: number[] = [];
  let hasPingResp = false;

  let offset = 0;
  while (offset + 2 <= bytes.length) {
    const packetType = (bytes[offset] >> 4) & 0x0f;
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
    } else if (packetType === 4 && remLen >= 2) {
      // PUBACK (QoS 1 acknowledgement)
      const pid = (bytes[idx] << 8) | bytes[idx + 1];
      pubAckPacketIds.push(pid);
    } else if (packetType === 13) {
      // PINGRESP
      hasPingResp = true;
    }

    offset = idx + remLen;
  }

  return { connAckCode, pubAckPacketIds, hasPingResp };
}
