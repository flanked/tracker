/**
 * Zero-dependency binary MQTT 3.1.1 (protocol level 4) and MQTT 5.0 (protocol level 5)
 * packet encoder/decoder and stream framer.
 *
 * Implements the OASIS MQTT 3.1.1 & 5.0 wire specifications for:
 * CONNECT, CONNACK, PUBLISH, PUBACK, PUBREC, PUBREL, PUBCOMP,
 * SUBSCRIBE, SUBACK, UNSUBSCRIBE, UNSUBACK, PINGREQ, PINGRESP, DISCONNECT.
 */

export type MqttProtocolVersion = 3 | 4 | 5;

export const MQTT_PACKET_TYPE = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  PUBREC: 5,
  PUBREL: 6,
  PUBCOMP: 7,
  SUBSCRIBE: 8,
  SUBACK: 9,
  UNSUBSCRIBE: 10,
  UNSUBACK: 11,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

export interface MqttConnectPacket {
  type: 'connect';
  protocolName: string;
  protocolVersion: MqttProtocolVersion;
  cleanSession: boolean;
  keepAliveSeconds: number;
  clientId: string;
  username?: string;
  password?: Buffer;
  authMethod?: string;
  authData?: Buffer;
}

export interface MqttPublishPacket {
  type: 'publish';
  dup: boolean;
  qos: 0 | 1 | 2;
  retain: boolean;
  topic: string;
  packetId?: number;
  payload: Buffer;
}

export interface MqttAckPacket {
  type: 'puback' | 'pubrec' | 'pubrel' | 'pubcomp';
  packetId: number;
}

export interface MqttSubscribePacket {
  type: 'subscribe';
  packetId: number;
  subscriptions: Array<{ topic: string; qos: number }>;
}

export interface MqttUnsubscribePacket {
  type: 'unsubscribe';
  packetId: number;
  topics: string[];
}

export interface MqttPingReqPacket {
  type: 'pingreq';
}

export interface MqttPingRespPacket {
  type: 'pingresp';
}

export interface MqttDisconnectPacket {
  type: 'disconnect';
  reasonCode?: number;
}

export interface MqttConnAckPacket {
  type: 'connack';
  sessionPresent: boolean;
  returnCode: number;
}

export type MqttDecodedPacket =
  | MqttConnectPacket
  | MqttConnAckPacket
  | MqttPublishPacket
  | MqttAckPacket
  | MqttSubscribePacket
  | MqttUnsubscribePacket
  | MqttPingReqPacket
  | MqttPingRespPacket
  | MqttDisconnectPacket;

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let x = value;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    bytes.push(encodedByte);
  } while (x > 0);
  return Buffer.from(bytes);
}

function decodeVarInt(
  buf: Buffer,
  offset: number,
): { value: number; bytesRead: number } | null {
  let multiplier = 1;
  let value = 0;
  let bytesRead = 0;

  while (true) {
    if (offset + bytesRead >= buf.length) return null;
    const encodedByte = buf[offset + bytesRead];
    bytesRead += 1;
    value += (encodedByte & 0x7f) * multiplier;
    if ((encodedByte & 0x80) === 0) {
      return { value, bytesRead };
    }
    multiplier *= 128;
    if (bytesRead >= 4) {
      throw new Error('Malformed MQTT variable byte integer');
    }
  }
}

function encodeUtf8String(str: string): Buffer {
  const data = Buffer.from(str, 'utf8');
  const out = Buffer.allocUnsafe(2 + data.length);
  out.writeUInt16BE(data.length, 0);
  data.copy(out, 2);
  return out;
}

function encodeBinaryData(data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(2 + data.length);
  out.writeUInt16BE(data.length, 0);
  data.copy(out, 2);
  return out;
}

function readBinaryData(
  buf: Buffer,
  offset: number,
  end: number,
): { data: Buffer; nextOffset: number } {
  if (offset + 2 > end) {
    throw new Error('Truncated MQTT length-prefixed field');
  }
  const len = buf.readUInt16BE(offset);
  const start = offset + 2;
  if (start + len > end) {
    throw new Error('Truncated MQTT field payload');
  }
  return {
    data: buf.subarray(start, start + len),
    nextOffset: start + len,
  };
}

function readUtf8String(
  buf: Buffer,
  offset: number,
  end: number,
): { value: string; nextOffset: number } {
  const { data, nextOffset } = readBinaryData(buf, offset, end);
  return { value: data.toString('utf8'), nextOffset };
}

/**
 * Parses MQTT 5.0 properties section, extracting Authentication Method (0x15)
 * and Authentication Data (0x16) while cleanly advancing past all standard
 * MQTT 5.0 property identifiers.
 */
function parseMqtt5Properties(
  buf: Buffer,
  offset: number,
  end: number,
): {
  nextOffset: number;
  authMethod?: string;
  authData?: Buffer;
} {
  const propLenInfo = decodeVarInt(buf, offset);
  if (!propLenInfo) {
    throw new Error('Truncated MQTT 5 properties length');
  }
  let cursor = offset + propLenInfo.bytesRead;
  const propsEnd = cursor + propLenInfo.value;
  if (propsEnd > end) {
    throw new Error('MQTT 5 properties exceed packet boundary');
  }

  let authMethod: string | undefined;
  let authData: Buffer | undefined;

  while (cursor < propsEnd) {
    const id = buf[cursor++];
    switch (id) {
      // 1-byte integer properties
      case 0x01: // Payload Format Indicator
      case 0x17: // Request Problem Information
      case 0x19: // Request Response Information
      case 0x24: // Maximum QoS
      case 0x25: // Retain Available
      case 0x28: // Wildcard Subscription Available
      case 0x29: // Subscription Identifier Available
      case 0x2a: // Shared Subscription Available
        cursor += 1;
        break;
      // 2-byte integer properties
      case 0x13: // Server Keep Alive
      case 0x21: // Receive Maximum
      case 0x22: // Topic Alias Maximum
      case 0x23: // Topic Alias
        cursor += 2;
        break;
      // 4-byte integer properties
      case 0x02: // Message Expiry Interval
      case 0x11: // Session Expiry Interval
      case 0x18: // Will Delay Interval
      case 0x27: // Maximum Packet Size
        cursor += 4;
        break;
      // Variable byte integer properties
      case 0x0b: {
        // Subscription Identifier
        const subId = decodeVarInt(buf, cursor);
        if (!subId) throw new Error('Truncated MQTT 5 Subscription Identifier');
        cursor += subId.bytesRead;
        break;
      }
      // Binary data properties
      case 0x09: // Correlation Data
      case 0x16: {
        // Authentication Data
        const bin = readBinaryData(buf, cursor, propsEnd);
        if (id === 0x16) authData = Buffer.from(bin.data);
        cursor = bin.nextOffset;
        break;
      }
      // UTF-8 string properties
      case 0x03: // Content Type
      case 0x08: // Response Topic
      case 0x12: // Assigned Client Identifier
      case 0x15: // Authentication Method
      case 0x1a: // Response Information
      case 0x1c: // Server Reference
      case 0x1f: {
        // Reason String
        const str = readUtf8String(buf, cursor, propsEnd);
        if (id === 0x15) authMethod = str.value;
        cursor = str.nextOffset;
        break;
      }
      // UTF-8 string pair (User Property)
      case 0x26: {
        const key = readUtf8String(buf, cursor, propsEnd);
        const val = readUtf8String(buf, key.nextOffset, propsEnd);
        cursor = val.nextOffset;
        break;
      }
      default:
        // Unknown property ID: jump cleanly to end of properties block
        cursor = propsEnd;
        break;
    }
  }

  return { nextOffset: propsEnd, authMethod, authData };
}

function buildPacket(firstByte: number, body: Buffer): Buffer {
  const remLen = encodeVarInt(body.length);
  return Buffer.concat([Buffer.from([firstByte]), remLen, body]);
}

export function encodeMqttConnAck(
  protocolVersion: MqttProtocolVersion,
  returnCode: number,
  sessionPresent = false,
): Buffer {
  const ackFlags = sessionPresent ? 0x01 : 0x00;
  if (protocolVersion === 5) {
    // MQTT 5.0 CONNACK: Ack Flags (1) + Reason Code (1) + Properties Length 0 (1)
    return buildPacket(
      MQTT_PACKET_TYPE.CONNACK << 4,
      Buffer.from([ackFlags, returnCode, 0x00]),
    );
  }
  // MQTT 3.1.1 CONNACK: Ack Flags (1) + Return Code (1)
  return buildPacket(
    MQTT_PACKET_TYPE.CONNACK << 4,
    Buffer.from([ackFlags, returnCode]),
  );
}

export function encodeMqttPubAck(
  protocolVersion: MqttProtocolVersion,
  packetId: number,
  reasonCode = 0x00,
): Buffer {
  if (protocolVersion === 5 && reasonCode !== 0x00) {
    const body = Buffer.allocUnsafe(4);
    body.writeUInt16BE(packetId, 0);
    body[2] = reasonCode;
    body[3] = 0x00; // properties length
    return buildPacket(MQTT_PACKET_TYPE.PUBACK << 4, body);
  }
  const body = Buffer.allocUnsafe(2);
  body.writeUInt16BE(packetId, 0);
  return buildPacket(MQTT_PACKET_TYPE.PUBACK << 4, body);
}

export function encodeMqttPubRec(packetId: number): Buffer {
  const body = Buffer.allocUnsafe(2);
  body.writeUInt16BE(packetId, 0);
  return buildPacket(MQTT_PACKET_TYPE.PUBREC << 4, body);
}

export function encodeMqttPubComp(packetId: number): Buffer {
  const body = Buffer.allocUnsafe(2);
  body.writeUInt16BE(packetId, 0);
  return buildPacket(MQTT_PACKET_TYPE.PUBCOMP << 4, body);
}

export function encodeMqttSubAck(
  protocolVersion: MqttProtocolVersion,
  packetId: number,
  grantedQos: number[],
): Buffer {
  const idBuf = Buffer.allocUnsafe(2);
  idBuf.writeUInt16BE(packetId, 0);
  const codesBuf = Buffer.from(grantedQos.map((q) => Math.min(2, Math.max(0, q))));
  if (protocolVersion === 5) {
    return buildPacket(
      MQTT_PACKET_TYPE.SUBACK << 4,
      Buffer.concat([idBuf, Buffer.from([0x00]), codesBuf]),
    );
  }
  return buildPacket(MQTT_PACKET_TYPE.SUBACK << 4, Buffer.concat([idBuf, codesBuf]));
}

export function encodeMqttUnsubAck(
  protocolVersion: MqttProtocolVersion,
  packetId: number,
  topicCount: number,
): Buffer {
  const idBuf = Buffer.allocUnsafe(2);
  idBuf.writeUInt16BE(packetId, 0);
  if (protocolVersion === 5) {
    const reasons = Buffer.alloc(topicCount, 0x00);
    return buildPacket(
      MQTT_PACKET_TYPE.UNSUBACK << 4,
      Buffer.concat([idBuf, Buffer.from([0x00]), reasons]),
    );
  }
  return buildPacket(MQTT_PACKET_TYPE.UNSUBACK << 4, idBuf);
}

export function encodeMqttPingResp(): Buffer {
  return Buffer.from([MQTT_PACKET_TYPE.PINGRESP << 4, 0x00]);
}

export function encodeMqttPingReq(): Buffer {
  return Buffer.from([MQTT_PACKET_TYPE.PINGREQ << 4, 0x00]);
}

export function encodeMqttDisconnect(
  protocolVersion: MqttProtocolVersion,
  reasonCode = 0x00,
): Buffer {
  if (protocolVersion === 5 && reasonCode !== 0x00) {
    return buildPacket(
      MQTT_PACKET_TYPE.DISCONNECT << 4,
      Buffer.from([reasonCode, 0x00]),
    );
  }
  return Buffer.from([MQTT_PACKET_TYPE.DISCONNECT << 4, 0x00]);
}

export function encodeMqttConnect(opts: {
  protocolVersion?: MqttProtocolVersion;
  clientId: string;
  username?: string;
  password?: string | Buffer;
  keepAliveSeconds?: number;
  cleanSession?: boolean;
  authMethod?: string;
  authData?: string | Buffer;
}): Buffer {
  const version: MqttProtocolVersion = opts.protocolVersion ?? 4;
  const protoName = encodeUtf8String(version === 3 ? 'MQIsdp' : 'MQTT');
  const protoLevel = Buffer.from([version]);

  let flags = 0;
  if (opts.cleanSession ?? true) flags |= 0x02;
  const hasUser = opts.username !== undefined;
  const hasPass = opts.password !== undefined;
  if (hasUser) flags |= 0x80;
  if (hasPass) flags |= 0x40;

  const keepAlive = Buffer.allocUnsafe(2);
  keepAlive.writeUInt16BE(opts.keepAliveSeconds ?? 60, 0);

  const parts: Buffer[] = [protoName, protoLevel, Buffer.from([flags]), keepAlive];

  if (version === 5) {
    const propParts: Buffer[] = [];
    if (opts.authMethod) {
      propParts.push(Buffer.from([0x15]), encodeUtf8String(opts.authMethod));
    }
    if (opts.authData !== undefined) {
      const raw = Buffer.isBuffer(opts.authData)
        ? opts.authData
        : Buffer.from(opts.authData, 'utf8');
      propParts.push(Buffer.from([0x16]), encodeBinaryData(raw));
    }
    const propsPayload = Buffer.concat(propParts);
    parts.push(encodeVarInt(propsPayload.length), propsPayload);
  }

  parts.push(encodeUtf8String(opts.clientId));
  if (hasUser && opts.username !== undefined) {
    parts.push(encodeUtf8String(opts.username));
  }
  if (hasPass && opts.password !== undefined) {
    const passBuf = Buffer.isBuffer(opts.password)
      ? opts.password
      : Buffer.from(opts.password, 'utf8');
    parts.push(encodeBinaryData(passBuf));
  }

  return buildPacket(MQTT_PACKET_TYPE.CONNECT << 4, Buffer.concat(parts));
}

export function encodeMqttPublish(opts: {
  protocolVersion?: MqttProtocolVersion;
  topic: string;
  payload: string | Buffer;
  qos?: 0 | 1 | 2;
  packetId?: number;
  retain?: boolean;
  dup?: boolean;
}): Buffer {
  const version: MqttProtocolVersion = opts.protocolVersion ?? 4;
  const qos = opts.qos ?? 0;
  const firstByte =
    (MQTT_PACKET_TYPE.PUBLISH << 4) |
    (opts.dup ? 0x08 : 0) |
    ((qos & 0x03) << 1) |
    (opts.retain ? 0x01 : 0);

  const parts: Buffer[] = [encodeUtf8String(opts.topic)];
  if (qos > 0) {
    const idBuf = Buffer.allocUnsafe(2);
    idBuf.writeUInt16BE(opts.packetId ?? 1, 0);
    parts.push(idBuf);
  }
  if (version === 5) {
    parts.push(Buffer.from([0x00])); // empty properties
  }
  parts.push(
    Buffer.isBuffer(opts.payload) ? opts.payload : Buffer.from(opts.payload, 'utf8'),
  );
  return buildPacket(firstByte, Buffer.concat(parts));
}

function decodeSinglePacket(
  firstByte: number,
  body: Buffer,
  protocolVersion: MqttProtocolVersion,
): MqttDecodedPacket | null {
  const packetType = (firstByte >> 4) & 0x0f;
  const flags = firstByte & 0x0f;
  const end = body.length;

  switch (packetType) {
    case MQTT_PACKET_TYPE.CONNECT: {
      const proto = readUtf8String(body, 0, end);
      let cursor = proto.nextOffset;
      if (cursor + 4 > end) {
        throw new Error('Truncated MQTT CONNECT header');
      }
      const rawLevel = body[cursor++];
      const version: MqttProtocolVersion =
        rawLevel === 5 ? 5 : rawLevel === 3 ? 3 : 4;
      const connectFlags = body[cursor++];
      const keepAliveSeconds = body.readUInt16BE(cursor);
      cursor += 2;

      const cleanSession = Boolean(connectFlags & 0x02);
      const willFlag = Boolean(connectFlags & 0x04);
      const passwordFlag = Boolean(connectFlags & 0x40);
      const usernameFlag = Boolean(connectFlags & 0x80);

      let authMethod: string | undefined;
      let authData: Buffer | undefined;
      if (version === 5) {
        const props = parseMqtt5Properties(body, cursor, end);
        cursor = props.nextOffset;
        authMethod = props.authMethod;
        authData = props.authData;
      }

      const client = readUtf8String(body, cursor, end);
      cursor = client.nextOffset;

      if (willFlag) {
        if (version === 5) {
          const willProps = parseMqtt5Properties(body, cursor, end);
          cursor = willProps.nextOffset;
        }
        const willTopic = readUtf8String(body, cursor, end);
        const willPayload = readBinaryData(body, willTopic.nextOffset, end);
        cursor = willPayload.nextOffset;
      }

      let username: string | undefined;
      if (usernameFlag) {
        const userRes = readUtf8String(body, cursor, end);
        username = userRes.value;
        cursor = userRes.nextOffset;
      }

      let password: Buffer | undefined;
      if (passwordFlag) {
        const passRes = readBinaryData(body, cursor, end);
        password = Buffer.from(passRes.data);
        cursor = passRes.nextOffset;
      }

      return {
        type: 'connect',
        protocolName: proto.value,
        protocolVersion: version,
        cleanSession,
        keepAliveSeconds,
        clientId: client.value,
        username,
        password,
        authMethod,
        authData,
      };
    }

    case MQTT_PACKET_TYPE.CONNACK: {
      if (end < 2) throw new Error('Truncated MQTT CONNACK');
      return {
        type: 'connack',
        sessionPresent: Boolean(body[0] & 0x01),
        returnCode: body[1],
      };
    }

    case MQTT_PACKET_TYPE.PUBLISH: {
      const dup = Boolean(flags & 0x08);
      const qos = ((flags >> 1) & 0x03) as 0 | 1 | 2;
      const retain = Boolean(flags & 0x01);

      const topicRes = readUtf8String(body, 0, end);
      let cursor = topicRes.nextOffset;
      let packetId: number | undefined;
      if (qos > 0) {
        if (cursor + 2 > end) throw new Error('Truncated MQTT PUBLISH packetId');
        packetId = body.readUInt16BE(cursor);
        cursor += 2;
      }
      if (protocolVersion === 5) {
        const props = parseMqtt5Properties(body, cursor, end);
        cursor = props.nextOffset;
      }
      const payload = Buffer.from(body.subarray(cursor, end));
      return {
        type: 'publish',
        dup,
        qos,
        retain,
        topic: topicRes.value,
        packetId,
        payload,
      };
    }

    case MQTT_PACKET_TYPE.PUBACK:
    case MQTT_PACKET_TYPE.PUBREC:
    case MQTT_PACKET_TYPE.PUBREL:
    case MQTT_PACKET_TYPE.PUBCOMP: {
      if (end < 2) throw new Error('Truncated MQTT ACK packet');
      const packetId = body.readUInt16BE(0);
      const map: Record<number, MqttAckPacket['type']> = {
        [MQTT_PACKET_TYPE.PUBACK]: 'puback',
        [MQTT_PACKET_TYPE.PUBREC]: 'pubrec',
        [MQTT_PACKET_TYPE.PUBREL]: 'pubrel',
        [MQTT_PACKET_TYPE.PUBCOMP]: 'pubcomp',
      };
      return { type: map[packetType], packetId };
    }

    case MQTT_PACKET_TYPE.SUBSCRIBE: {
      if (end < 2) throw new Error('Truncated MQTT SUBSCRIBE packet');
      const packetId = body.readUInt16BE(0);
      let cursor = 2;
      if (protocolVersion === 5) {
        const props = parseMqtt5Properties(body, cursor, end);
        cursor = props.nextOffset;
      }
      const subscriptions: Array<{ topic: string; qos: number }> = [];
      while (cursor < end) {
        const topic = readUtf8String(body, cursor, end);
        cursor = topic.nextOffset;
        if (cursor >= end) break;
        const options = body[cursor++];
        subscriptions.push({ topic: topic.value, qos: options & 0x03 });
      }
      return { type: 'subscribe', packetId, subscriptions };
    }

    case MQTT_PACKET_TYPE.UNSUBSCRIBE: {
      if (end < 2) throw new Error('Truncated MQTT UNSUBSCRIBE packet');
      const packetId = body.readUInt16BE(0);
      let cursor = 2;
      if (protocolVersion === 5) {
        const props = parseMqtt5Properties(body, cursor, end);
        cursor = props.nextOffset;
      }
      const topics: string[] = [];
      while (cursor < end) {
        const topic = readUtf8String(body, cursor, end);
        topics.push(topic.value);
        cursor = topic.nextOffset;
      }
      return { type: 'unsubscribe', packetId, topics };
    }

    case MQTT_PACKET_TYPE.PINGREQ:
      return { type: 'pingreq' };

    case MQTT_PACKET_TYPE.PINGRESP:
      return { type: 'pingresp' };

    case MQTT_PACKET_TYPE.DISCONNECT:
      return {
        type: 'disconnect',
        reasonCode: end >= 1 ? body[0] : 0x00,
      };

    default:
      return null;
  }
}

/**
 * Incremental MQTT binary stream framer. Handles arbitrarily fragmented
 * or coalesced packets over TCP or WebSocket frames.
 */
export class MqttPacketFramer {
  private buffer: Buffer = Buffer.alloc(0);
  public protocolVersion: MqttProtocolVersion = 4;

  push(chunk: Buffer): MqttDecodedPacket[] {
    this.buffer =
      this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);

    const packets: MqttDecodedPacket[] = [];
    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const rem = decodeVarInt(this.buffer, 1);
      if (!rem) break; // need more bytes for remaining length

      const headerLen = 1 + rem.bytesRead;
      const totalLen = headerLen + rem.value;
      if (this.buffer.length < totalLen) break; // wait for complete packet

      const body = this.buffer.subarray(headerLen, totalLen);
      this.buffer = this.buffer.subarray(totalLen);

      const decoded = decodeSinglePacket(firstByte, body, this.protocolVersion);
      if (decoded) {
        if (decoded.type === 'connect') {
          this.protocolVersion = decoded.protocolVersion;
        }
        packets.push(decoded);
      }
    }
    return packets;
  }
}

export function looksLikeMqttConnectByte(firstByte: number | undefined): boolean {
  return firstByte !== undefined && (firstByte & 0xf0) === MQTT_PACKET_TYPE.CONNECT << 4;
}
