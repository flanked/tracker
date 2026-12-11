/**
 * Shared Tracking MQTT JSON payload codec (full + shortened keys) and pure-Uint8Array
 * MQTT 3.1.1 client packet builders (compatible with React Native Hermes, Node, and Web).
 *
 * Matches `mqtt.md` and `multitracking/mqtt.md` (`type: "track_point"`).
 */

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
  type: 'track_point';
  event_id?: string;
  device_id?: string;
  user_id?: string;
  timestamp_ms: number;
  lat: number;
  lon: number;
  alt_m: number;
  accuracy_m: number;
  fix_quality?: number;
  satellites?: number;
  speed_mps?: number;
  rssi?: number;
  receiver_id?: string;
  source?: string;
  received_at_ms?: number;
  seen_by?: string[];
}

export interface MqttCompactTrackPoint {
  tp: 'track_point';
  ev?: string;
  d?: string;
  u?: string;
  t: number;
  la: number;
  lo: number;
  al: number;
  ac: number;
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
  /** When true, emits shortened keys (`tp`, `u`/`d`, `t`, `la`, `lo`, `al`, `ac`, ...) for smaller payloads */
  compact?: boolean;
}

function roundNum(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function toFullTrackPoint(
  input: Omit<MqttTrackPoint, 'type'>,
): MqttTrackPoint {
  const out: MqttTrackPoint = {
    type: 'track_point',
    timestamp_ms: Math.round(input.timestamp_ms),
    lat: roundNum(input.lat, 7),
    lon: roundNum(input.lon, 7),
    alt_m: roundNum(input.alt_m, 2),
    accuracy_m: roundNum(Math.max(0, input.accuracy_m), 2),
  };
  if (input.event_id) out.event_id = input.event_id;
  if (input.device_id) out.device_id = input.device_id;
  if (input.user_id) out.user_id = input.user_id;
  if (input.fix_quality !== undefined) out.fix_quality = Math.round(input.fix_quality);
  if (input.satellites !== undefined) out.satellites = Math.round(input.satellites);
  if (input.speed_mps !== undefined && Number.isFinite(input.speed_mps)) {
    out.speed_mps = roundNum(Math.max(0, input.speed_mps), 2);
  }
  if (input.rssi !== undefined) out.rssi = Math.round(input.rssi);
  if (input.receiver_id) out.receiver_id = input.receiver_id;
  if (input.source) out.source = input.source;
  if (input.received_at_ms !== undefined) out.received_at_ms = Math.round(input.received_at_ms);
  if (input.seen_by && input.seen_by.length > 0) out.seen_by = input.seen_by;
  return out;
}

export function toCompactTrackPoint(
  input: Omit<MqttTrackPoint, 'type'>,
): MqttCompactTrackPoint {
  const full = toFullTrackPoint(input);
  const out: MqttCompactTrackPoint = {
    tp: 'track_point',
    t: full.timestamp_ms,
    la: full.lat,
    lo: full.lon,
    al: full.alt_m,
    ac: full.accuracy_m,
  };
  if (full.event_id) out.ev = full.event_id;
  if (full.device_id) out.d = full.device_id;
  if (full.user_id) out.u = full.user_id;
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
    opts.compact ? toCompactTrackPoint(input) : toFullTrackPoint(input),
  );
}

export function encodeUserTrackPointJson(
  input: Omit<MqttTrackPoint, 'type' | 'device_id'> & { user_id: string },
  opts: EncodeTrackPointOptions = {},
): string {
  return JSON.stringify(
    opts.compact ? toCompactTrackPoint(input) : toFullTrackPoint(input),
  );
}

export function decodeTrackPointJson(
  raw: string | Record<string, unknown>,
): MqttTrackPoint {
  const obj =
    typeof raw === 'string'
      ? (JSON.parse(raw) as Record<string, unknown>)
      : raw;

  const num = (k1: string, k2: string): number | undefined => {
    const v = obj[k1] ?? obj[k2];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const str = (k1: string, k2: string): string | undefined => {
    const v = obj[k1] ?? obj[k2];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };

  const lat = num('lat', 'la');
  const lon = num('lon', 'lo');
  const timestampMs = num('timestamp_ms', 't');
  if (lat === undefined || lon === undefined || timestampMs === undefined) {
    throw new Error('TrackPoint JSON requires lat/la, lon/lo, and timestamp_ms/t.');
  }

  const seenRaw = obj.seen_by ?? obj.sb;
  const seenBy = Array.isArray(seenRaw)
    ? seenRaw.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;

  return toFullTrackPoint({
    event_id: str('event_id', 'ev'),
    device_id: str('device_id', 'd'),
    user_id: str('user_id', 'u'),
    timestamp_ms: timestampMs,
    lat,
    lon,
    alt_m: num('alt_m', 'al') ?? 0,
    accuracy_m: num('accuracy_m', 'ac') ?? 5,
    fix_quality: num('fix_quality', 'fq'),
    satellites: num('satellites', 'sa'),
    speed_mps: num('speed_mps', 'sp'),
    rssi: num('rssi', 'rs'),
    receiver_id: str('receiver_id', 'rx'),
    source: str('source', 'sr'),
    received_at_ms: num('received_at_ms', 'rt'),
    seen_by: seenBy,
  });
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
