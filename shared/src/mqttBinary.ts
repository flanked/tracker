/**
 * Binary multitracker MQTT wire format & pure-Uint8Array MQTT 3.1.1 client helpers.
 * Runs identically in React Native (Hermes), Node.js, and browsers with zero Node polyfills.
 *
 * Binary Telemetry Layout (Big-Endian, mimicking the Bluetooth multitracker message):
 *   User tracking   (topic: usertracking/<userId>, version = 0x01):
 *     [0]              uint8   0x01
 *     [1]              uint8   userIdLen
 *     [2 .. 2+N)       utf8    userId
 *     [+0 .. +4)       uint32  timestampSec   (Unix epoch seconds, 4-byte int)
 *     [+4 .. +8)       int32   longitudeE7    (round(longitude * 1e7), 4-byte int)
 *     [+8 .. +12)      int32   latitudeE7     (round(latitude * 1e7), 4-byte int)
 *     [+12 .. +16)     int32   altitudeCm     (round(altitudeMeters * 100), 4-byte int)
 *     [+16 .. +20)     uint32  accuracyCm     (round(accuracyMeters * 100), 4-byte int)
 *     [+20 .. +22)     uint16  speedCmps      (optional: round(speedMetersPerSec * 100))
 *     [+22 .. +24)     uint16  millis         (optional: 0..999 sub-second ms)
 *
 *   Device tracking (topic: devicetracking/<deviceId>, version = 0x02):
 *     [0]              uint8   0x02
 *     [1]              uint8   trackerIdLen
 *     [2 .. 2+N)       utf8    trackerId
 *     [+0 .. +20)      same five 4-byte integers (timestampSec, lonE7, latE7, altCm, accCm)
 *     [+20 .. +24)     optional [speedCmps:uint16][millis:uint16]
 */

export const MQTT_BINARY_VERSION_USER = 0x01;
export const MQTT_BINARY_VERSION_DEVICE_TRACKER = 0x02;

export function userTrackingTopic(userId: string): string {
  return `usertracking/${userId.trim()}`;
}

export function deviceTrackingTopic(deviceId: string): string {
  return `devicetracking/${deviceId.trim()}`;
}

export function deviceConfigTopic(deviceId: string): string {
  return `deviceconfig/${deviceId.trim()}`;
}

export interface BinaryTrackingPayloadInput {
  /** User ID (for usertracking/<userId>) or Tracker ID (for devicetracking/<deviceId>) */
  id: string;
  /** Epoch timestamp in milliseconds (or ISO string) */
  timestampMs: number;
  longitude: number;
  latitude: number;
  altitudeMeters?: number;
  accuracyMeters?: number;
  speedMetersPerSec?: number;
}

export interface DecodedBinaryTrackingPayload {
  kind: 'user' | 'device_tracker';
  id: string;
  timestampMs: number;
  longitude: number;
  latitude: number;
  altitudeMeters: number;
  accuracyMeters: number;
  speedMetersPerSec: number;
}

function encodeUtf8Bytes(str: string): Uint8Array {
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

function decodeUtf8Bytes(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f),
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp =
        (((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function encodeTrackingBinaryWithVersion(
  version: number,
  input: BinaryTrackingPayloadInput,
): Uint8Array {
  const idBytes = encodeUtf8Bytes(input.id.trim());
  if (idBytes.length === 0 || idBytes.length > 255) {
    throw new Error('Tracking binary ID must be 1..255 UTF-8 bytes.');
  }

  const tsMs = Number.isFinite(input.timestampMs) ? Math.max(0, Math.round(input.timestampMs)) : Date.now();
  const tsSec = Math.floor(tsMs / 1000) >>> 0;
  const millis = tsMs % 1000;

  const lonE7 = Math.round(input.longitude * 1e7) | 0;
  const latE7 = Math.round(input.latitude * 1e7) | 0;
  const altCm = Math.round((input.altitudeMeters ?? 0) * 100) | 0;
  const accCm = Math.max(0, Math.round((input.accuracyMeters ?? 5) * 100)) >>> 0;
  const speedCmps = Math.min(
    65535,
    Math.max(0, Math.round((input.speedMetersPerSec ?? 0) * 100)),
  );

  // Header (2) + id + 5x4-byte ints (20) + 4-byte optional speed/millis trailer
  const totalLen = 2 + idBytes.length + 24;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  buf[0] = version;
  buf[1] = idBytes.length;
  buf.set(idBytes, 2);

  const base = 2 + idBytes.length;
  view.setUint32(base + 0, tsSec, false);
  view.setInt32(base + 4, lonE7, false);
  view.setInt32(base + 8, latE7, false);
  view.setInt32(base + 12, altCm, false);
  view.setUint32(base + 16, accCm, false);
  view.setUint16(base + 20, speedCmps, false);
  view.setUint16(base + 22, millis, false);

  return buf;
}

export function encodeUserTrackingBinary(
  input: BinaryTrackingPayloadInput,
): Uint8Array {
  return encodeTrackingBinaryWithVersion(MQTT_BINARY_VERSION_USER, input);
}

export function encodeDeviceTrackingBinary(
  input: BinaryTrackingPayloadInput,
): Uint8Array {
  return encodeTrackingBinaryWithVersion(MQTT_BINARY_VERSION_DEVICE_TRACKER, input);
}

export function decodeTrackingBinary(
  bytes: Uint8Array,
): DecodedBinaryTrackingPayload {
  if (bytes.length < 22) {
    throw new Error('Binary tracking payload too short.');
  }
  const version = bytes[0];
  if (
    version !== MQTT_BINARY_VERSION_USER &&
    version !== MQTT_BINARY_VERSION_DEVICE_TRACKER
  ) {
    throw new Error(`Unsupported binary tracking version: 0x${version.toString(16)}`);
  }
  const idLen = bytes[1];
  const base = 2 + idLen;
  if (bytes.length < base + 20) {
    throw new Error('Truncated binary tracking payload.');
  }
  const id = decodeUtf8Bytes(bytes.subarray(2, base));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const tsSec = view.getUint32(base + 0, false);
  const lonE7 = view.getInt32(base + 4, false);
  const latE7 = view.getInt32(base + 8, false);
  const altCm = view.getInt32(base + 12, false);
  const accCm = view.getUint32(base + 16, false);

  let speedCmps = 0;
  let millis = 0;
  if (bytes.length >= base + 24) {
    speedCmps = view.getUint16(base + 20, false);
    millis = view.getUint16(base + 22, false);
  }

  return {
    kind: version === MQTT_BINARY_VERSION_USER ? 'user' : 'device_tracker',
    id,
    timestampMs: tsSec * 1000 + Math.min(999, millis),
    longitude: lonE7 / 1e7,
    latitude: latE7 / 1e7,
    altitudeMeters: altCm / 100,
    accuracyMeters: accCm / 100,
    speedMetersPerSec: speedCmps / 100,
  };
}

// --- Pure Uint8Array MQTT 3.1.1 Packet Encoders (for React Native WebSocket client) ---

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
  payload: Uint8Array;
  qos?: 0 | 1;
  packetId?: number;
  retain?: boolean;
}): Uint8Array {
  const qos = opts.qos ?? 0;
  const firstByte = 0x30 | ((qos & 0x03) << 1) | (opts.retain ? 0x01 : 0);
  const parts: Uint8Array[] = [encodeMqttString(opts.topic)];
  if (qos > 0) {
    const pid = opts.packetId ?? 1;
    parts.push(new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]));
  }
  parts.push(opts.payload);
  return wrapMqttPacket(firstByte, concatUint8(parts));
}

export function encodeMqtt311PingReq(): Uint8Array {
  return new Uint8Array([0xc0, 0x00]);
}

export function encodeMqtt311Disconnect(): Uint8Array {
  return new Uint8Array([0xe0, 0x00]);
}
