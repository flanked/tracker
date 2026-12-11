#!/usr/bin/env node
/**
 * Central Receiver -> Upstream Tracker Backend MQTT Client / Bridge
 *
 * Connects to the Tracker backend over:
 *   - wss://<host>:443/mqtt   (native MQTT 3.1.1 / 5.0 over WebSocket + TLS)
 *   - mqtts://<host>:8883     (native TCP MQTT 3.1.1 / 5.0 over Nginx TLS -> backend:1883)
 *
 * Environment flags (configured via systemd unit in deploy/systemd/tracking-central-receiver.service):
 *   PRODUCTION_MODE=true|false      In production mode, requires wss:// or mqtts:// AND a valid,
 *                                   trusted TLS certificate (rejectUnauthorized=true).
 *                                   When false (non-production), allows untrusted/self-signed certs.
 *   TRACKING_UPSTREAM_WS_URL        Upstream URL (e.g. mqtts://172.28.0.30:8883 or wss://172.28.0.30/mqtt)
 *   TRACKING_DEVICE_ACCESS_TOKEN    Device Access Token (dat_...) sent as MQTT CONNECT password
 *   TRACKING_USER_ID                User UID sent as MQTT CONNECT username
 *   TRACKING_MQTT_VERSION           4 (MQTT 3.1.1) or 5 (MQTT 5.0, default: 5)
 *   TRACKING_CA_CERT                Optional path to a custom CA cert PEM (if needed)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

function parseBoolEnv(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  const s = String(val).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

export function resolveTlsPolicy({ url, productionMode, caCertPath }) {
  const parsed = new URL(url);
  const proto = parsed.protocol.toLowerCase();
  const isTls = proto === 'wss:' || proto === 'mqtts:' || proto === 'https:';
  if (productionMode && !isTls) {
    throw new Error(
      `PRODUCTION_MODE=true requires a valid TLS upstream URL (wss:// or mqtts://); got "${url}"`,
    );
  }
  const ca =
    caCertPath && fs.existsSync(caCertPath) ? fs.readFileSync(caCertPath) : undefined;
  return {
    parsed,
    proto,
    isTls,
    productionMode,
    rejectUnauthorized: Boolean(productionMode),
    ca,
  };
}

// --- Minimal binary MQTT 3.1.1 & 5.0 client packet encoders ---

function encodeVarInt(value) {
  const out = [];
  let x = value;
  do {
    let b = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) b |= 0x80;
    out.push(b);
  } while (x > 0);
  return Buffer.from(out);
}

function encodeUtf8(str) {
  const data = Buffer.from(str, 'utf8');
  const buf = Buffer.allocUnsafe(2 + data.length);
  buf.writeUInt16BE(data.length, 0);
  data.copy(buf, 2);
  return buf;
}

function buildMqttPacket(firstByte, body) {
  return Buffer.concat([Buffer.from([firstByte]), encodeVarInt(body.length), body]);
}

export function encodeMqttConnect({
  protocolVersion = 5,
  clientId = `receiver-${crypto.randomBytes(4).toString('hex')}`,
  username,
  password,
  keepAliveSeconds = 30,
  authMethod,
  authData,
}) {
  let flags = 0x02; // Clean Start / Clean Session
  if (username !== undefined) flags |= 0x80;
  if (password !== undefined) flags |= 0x40;

  const ka = Buffer.allocUnsafe(2);
  ka.writeUInt16BE(keepAliveSeconds, 0);

  const parts = [encodeUtf8('MQTT'), Buffer.from([protocolVersion]), Buffer.from([flags]), ka];
  if (protocolVersion === 5) {
    const props = [];
    if (authMethod) {
      props.push(Buffer.from([0x15]), encodeUtf8(authMethod));
    }
    if (authData !== undefined) {
      const raw = Buffer.isBuffer(authData) ? authData : Buffer.from(authData, 'utf8');
      const lenBuf = Buffer.allocUnsafe(2);
      lenBuf.writeUInt16BE(raw.length, 0);
      props.push(Buffer.from([0x16]), lenBuf, raw);
    }
    const propsBuf = Buffer.concat(props);
    parts.push(encodeVarInt(propsBuf.length), propsBuf);
  }

  parts.push(encodeUtf8(clientId));
  if (username !== undefined) parts.push(encodeUtf8(username));
  if (password !== undefined) parts.push(encodeUtf8(password));
  return buildMqttPacket(0x10, Buffer.concat(parts));
}

export function encodeMqttPublish({
  protocolVersion = 5,
  topic,
  payload,
  qos = 1,
  packetId = 1,
}) {
  const firstByte = 0x30 | ((qos & 0x03) << 1);
  const parts = [encodeUtf8(topic)];
  if (qos > 0) {
    const idBuf = Buffer.allocUnsafe(2);
    idBuf.writeUInt16BE(packetId, 0);
    parts.push(idBuf);
  }
  if (protocolVersion === 5) {
    parts.push(Buffer.from([0x00])); // empty properties
  }
  parts.push(Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8'));
  return buildMqttPacket(firstByte, Buffer.concat(parts));
}

export function encodeMqttPingReq() {
  return Buffer.from([0xc0, 0x00]);
}

export function encodeMqttSubscribe({ protocolVersion = 5, packetId = 1, topic, qos = 1 }) {
  const idBuf = Buffer.allocUnsafe(2);
  idBuf.writeUInt16BE(packetId, 0);
  const parts = [idBuf];
  if (protocolVersion === 5) parts.push(Buffer.from([0x00])); // properties length
  parts.push(encodeUtf8(topic), Buffer.from([qos & 0x03]));
  return buildMqttPacket(0x82, Buffer.concat(parts));
}

export function encodeMqttDisconnect(protocolVersion = 5) {
  return protocolVersion === 5 ? Buffer.from([0xe0, 0x00]) : Buffer.from([0xe0, 0x00]);
}

/**
 * Encodes a UTF-8 JSON `track_point` payload matching `mqtt.md` & `multitracking/mqtt.md`.
 * Supports full keys (default) or shortened keys (`compact: true`) for smaller payloads.
 */
export function encodeTrackPointJson(input, { compact = false, omitType = false } = {}) {
  const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
  const hasGeo =
    typeof input.lat === 'number' &&
    typeof input.lon === 'number' &&
    typeof input.alt_m === 'number';
  const hasLocal =
    typeof input.x === 'number' &&
    typeof input.y === 'number' &&
    typeof input.z === 'number';

  if (compact) {
    const out = {
      ...(omitType ? {} : { tp: 'track_point' }),
      t: Math.round(input.timestamp_ms),
    };
    if (input.event_id) out.ev = input.event_id;
    if (input.device_id) out.d = input.device_id;
    if (input.user_id) out.u = input.user_id;
    if (hasGeo) {
      out.la = round(input.lat, 7);
      out.lo = round(input.lon, 7);
      out.al = round(input.alt_m, 2);
    }
    if (hasLocal) {
      out.x = round(input.x, 3);
      out.y = round(input.y, 3);
      out.z = round(input.z, 3);
    }
    if (input.accuracy_m !== undefined) out.ac = round(Math.max(0, input.accuracy_m), 2);
    if (input.fix_quality !== undefined) out.fq = Math.round(input.fix_quality);
    if (input.satellites !== undefined) out.sa = Math.round(input.satellites);
    if (input.speed_mps !== undefined) out.sp = round(input.speed_mps, 2);
    if (input.rssi !== undefined) out.rs = Math.round(input.rssi);
    if (input.receiver_id) out.rx = input.receiver_id;
    if (input.source) out.sr = input.source;
    if (input.received_at_ms !== undefined) out.rt = Math.round(input.received_at_ms);
    if (input.seen_by?.length) out.sb = input.seen_by;
    return JSON.stringify(out);
  }
  const out = {
    ...(omitType ? {} : { type: 'track_point' }),
    ...(input.event_id ? { event_id: input.event_id } : {}),
    ...(input.device_id ? { device_id: input.device_id } : {}),
    ...(input.user_id ? { user_id: input.user_id } : {}),
    timestamp_ms: Math.round(input.timestamp_ms),
    ...(hasGeo
      ? {
          lat: round(input.lat, 7),
          lon: round(input.lon, 7),
          alt_m: round(input.alt_m, 2),
        }
      : {}),
    ...(hasLocal
      ? {
          x: round(input.x, 3),
          y: round(input.y, 3),
          z: round(input.z, 3),
        }
      : {}),
    ...(input.accuracy_m !== undefined
      ? { accuracy_m: round(Math.max(0, input.accuracy_m), 2) }
      : {}),
    ...(input.fix_quality !== undefined ? { fix_quality: Math.round(input.fix_quality) } : {}),
    ...(input.satellites !== undefined ? { satellites: Math.round(input.satellites) } : {}),
    ...(input.speed_mps !== undefined ? { speed_mps: round(input.speed_mps, 2) } : {}),
    ...(input.rssi !== undefined ? { rssi: Math.round(input.rssi) } : {}),
    ...(input.receiver_id ? { receiver_id: input.receiver_id } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.received_at_ms !== undefined ? { received_at_ms: Math.round(input.received_at_ms) } : {}),
    ...(input.seen_by?.length ? { seen_by: input.seen_by } : {}),
  };
  return JSON.stringify(out);
}

// --- Minimal RFC 6455 masked WebSocket framing over raw net/tls socket ---

function encodeWsFrame(payloadBuf, opcode = 0x02) {
  const maskKey = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    maskKey.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    maskKey.copy(header, 4);
  } else {
    header = Buffer.allocUnsafe(14);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    maskKey.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payloadBuf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function createWsFrameDecoder(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let payloadLen = buf[1] & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        payloadLen = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + payloadLen) return;
      let payload = buf.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i & 3];
        }
      }
      buf = buf.subarray(offset + maskLen + payloadLen);
      onFrame(opcode, payload);
    }
  };
}

/**
 * Connects an upstream MQTT 3.1.1 / 5.0 client over either:
 *   - wss:// or ws:// (WebSocket with Sec-WebSocket-Protocol: mqtt)
 *   - mqtts:// or mqtt:// (raw TCP/TLS)
 */
export async function connectUpstreamMqtt({
  url,
  deviceAccessToken,
  username,
  protocolVersion = 5,
  productionMode = false,
  caCertPath,
  clientId,
  authMethod,
  authData,
  useUpgradeAuthOnly = false,
  timeoutMs = 8000,
}) {
  const policy = resolveTlsPolicy({ url, productionMode, caCertPath });
  const { parsed, proto, isTls, rejectUnauthorized, ca } = policy;
  const isWs = proto === 'wss:' || proto === 'ws:';
  const defaultPort = isTls ? (isWs ? 443 : 8883) : isWs ? 80 : 1883;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  const host = parsed.hostname;
  const isIpLiteral = net.isIP(host) !== 0;

  const socket = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`Timed out connecting to ${url}`));
    }, timeoutMs);

    const sock = isTls
      ? tls.connect({
          host,
          port,
          rejectUnauthorized,
          ...(ca ? { ca } : {}),
          ...(!isIpLiteral ? { servername: host } : {}),
        })
      : net.connect({ host, port });

    const onReady = () => {
      clearTimeout(timer);
      sock.off('error', onErr);
      resolve(sock);
    };
    const onErr = (err) => {
      clearTimeout(timer);
      reject(err);
    };
    sock.once('error', onErr);
    sock.once(isTls ? 'secureConnect' : 'connect', onReady);
  });

  const peerCert = isTls && typeof socket.getPeerCertificate === 'function'
    ? socket.getPeerCertificate()
    : null;
  const authorized = isTls ? Boolean(socket.authorized) : false;

  const incomingMqttChunks = [];
  const waiters = [];
  let closed = false;
  let closeCode = null;
  let negotiatedSubprotocol = null;

  const deliverMqttBytes = (bytes) => {
    if (waiters.length > 0) {
      const w = waiters.shift();
      w.resolve(bytes);
    } else {
      incomingMqttChunks.push(bytes);
    }
  };

  socket.on('close', () => {
    closed = true;
    while (waiters.length > 0) {
      waiters.shift().reject(new Error(`Connection closed (code=${closeCode ?? 'tcp'})`));
    }
  });

  if (isWs) {
    // Perform RFC 6455 HTTP/1.1 WebSocket Upgrade negotiating Sec-WebSocket-Protocol: mqtt
    const wsKey = crypto.randomBytes(16).toString('base64');
    const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const extraHeaders = useUpgradeAuthOnly
      ? `Authorization: Bearer ${deviceAccessToken}\r\n`
      : '';
    const upgradeReq =
      `GET ${pathWithQuery} HTTP/1.1\r\n` +
      `Host: ${parsed.host}\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${wsKey}\r\n` +
      `Sec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Protocol: mqtt\r\n` +
      extraHeaders +
      `\r\n`;

    const leftover = await new Promise((resolve, reject) => {
      let headerBuf = Buffer.alloc(0);
      const timer = setTimeout(() => reject(new Error('WS Upgrade timed out')), timeoutMs);
      const onData = (chunk) => {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        clearTimeout(timer);
        socket.off('data', onData);
        const headerStr = headerBuf.subarray(0, idx).toString('utf8');
        const rest = headerBuf.subarray(idx + 4);
        const lines = headerStr.split('\r\n');
        if (!lines[0]?.includes(' 101 ')) {
          socket.destroy();
          reject(new Error(`WebSocket upgrade rejected: ${lines[0]}`));
          return;
        }
        const protoLine = lines.find((l) =>
          l.toLowerCase().startsWith('sec-websocket-protocol:'),
        );
        if (protoLine) {
          negotiatedSubprotocol = protoLine.split(':').slice(1).join(':').trim();
        }
        resolve(rest);
      };
      socket.on('data', onData);
      socket.write(upgradeReq);
    });

    const decodeWs = createWsFrameDecoder((opcode, payload) => {
      if (opcode === 0x02 || opcode === 0x01) {
        deliverMqttBytes(payload);
      } else if (opcode === 0x08) {
        closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        socket.end();
      } else if (opcode === 0x09) {
        socket.write(encodeWsFrame(payload, 0x0a)); // PONG
      }
    });
    socket.on('data', decodeWs);
    if (leftover.length > 0) decodeWs(leftover);
  } else {
    socket.on('data', (chunk) => deliverMqttBytes(chunk));
  }

  const sendRaw = (buf) => {
    if (isWs) {
      socket.write(encodeWsFrame(buf, 0x02));
    } else {
      socket.write(buf);
    }
  };

  const nextMqttBytes = (waitMs = timeoutMs) => {
    if (incomingMqttChunks.length > 0) {
      return Promise.resolve(incomingMqttChunks.shift());
    }
    if (closed) return Promise.reject(new Error('Connection already closed'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for MQTT packet'));
      }, waitMs);
      const entry = {
        resolve: (b) => {
          clearTimeout(timer);
          resolve(b);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      waiters.push(entry);
    });
  };

  // Send MQTT CONNECT packet
  const connectPkt = encodeMqttConnect({
    protocolVersion,
    clientId,
    username: useUpgradeAuthOnly ? undefined : username,
    password:
      useUpgradeAuthOnly || authData !== undefined ? undefined : deviceAccessToken,
    authMethod,
    authData,
  });
  sendRaw(connectPkt);

  // Wait for CONNACK (first byte 0x20)
  const connAckBuf = await nextMqttBytes();
  if (connAckBuf.length < 4 || connAckBuf[0] !== 0x20) {
    socket.destroy();
    throw new Error(`Expected MQTT CONNACK (0x20), got ${connAckBuf.toString('hex')}`);
  }
  const connAckCode = connAckBuf[3];

  let nextPacketId = 1;

  return {
    socket,
    policy,
    authorized,
    peerCert,
    negotiatedSubprotocol,
    connAckCode,
    connAckOk: connAckCode === 0x00,
    async publish(topic, payloadObj, qos = 1) {
      const packetId = nextPacketId++;
      if (nextPacketId > 65000) nextPacketId = 1;
      const payload = Buffer.isBuffer(payloadObj)
        ? payloadObj
        : payloadObj instanceof Uint8Array
          ? Buffer.from(payloadObj)
          : typeof payloadObj === 'string'
            ? payloadObj
            : JSON.stringify(payloadObj);
      sendRaw(encodeMqttPublish({ protocolVersion, topic, payload, qos, packetId }));
      if (qos === 1) {
        const ack = await nextMqttBytes();
        if (ack[0] !== 0x40 || ack.readUInt16BE(2) !== packetId) {
          throw new Error(`Expected PUBACK for packetId=${packetId}, got ${ack.toString('hex')}`);
        }
        return { pubAckPacketId: packetId };
      }
      return { pubAckPacketId: null };
    },
    async subscribe(topic, qos = 1) {
      const packetId = nextPacketId++;
      if (nextPacketId > 65000) nextPacketId = 1;
      sendRaw(encodeMqttSubscribe({ protocolVersion, packetId, topic, qos }));
      const subAck = await nextMqttBytes();
      if ((subAck[0] & 0xf0) !== 0x90) {
        throw new Error(`Expected SUBACK (0x90), got ${subAck.toString('hex')}`);
      }
      return { packetId };
    },
    async nextPublishMessage(waitMs = 5000) {
      const pkt = await nextMqttBytes(waitMs);
      if ((pkt[0] & 0xf0) !== 0x30) {
        throw new Error(`Expected PUBLISH (0x30), got ${pkt.toString('hex')}`);
      }
      // Decode remaining length VBI accurately and preserve any coalesced trailing packet
      let offset = 1;
      let remLen = 0;
      let mult = 1;
      while (offset < pkt.length) {
        const b = pkt[offset++];
        remLen += (b & 0x7f) * mult;
        if ((b & 0x80) === 0) break;
        mult *= 128;
      }
      const pktEnd = Math.min(pkt.length, offset + remLen);
      if (pktEnd < pkt.length) {
        incomingMqttChunks.unshift(pkt.subarray(pktEnd));
      }
      const topicLen = pkt.readUInt16BE(offset);
      offset += 2;
      const topic = pkt.subarray(offset, offset + topicLen).toString('utf8');
      offset += topicLen;
      const qos = (pkt[0] >> 1) & 0x03;
      if (qos > 0) offset += 2;
      if (protocolVersion === 5) {
        let propLen = 0;
        let pMult = 1;
        while (offset < pktEnd) {
          const b = pkt[offset++];
          propLen += (b & 0x7f) * pMult;
          if ((b & 0x80) === 0) break;
          pMult *= 128;
        }
        offset += propLen;
      }
      return { topic, payload: pkt.subarray(offset, pktEnd) };
    },
    async ping() {
      sendRaw(encodeMqttPingReq());
      const resp = await nextMqttBytes();
      if (resp[0] !== 0xd0) {
        throw new Error(`Expected PINGRESP (0xd0), got ${resp.toString('hex')}`);
      }
      return true;
    },
    waitForClose(waitMs = 5000) {
      if (closed) return Promise.resolve({ closeCode });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for close')), waitMs);
        socket.once('close', () => {
          clearTimeout(timer);
          resolve({ closeCode });
        });
      });
    },
    close() {
      try {
        sendRaw(encodeMqttDisconnect(protocolVersion));
      } catch {}
      socket.end();
    },
  };
}

// Standalone daemon mode (invoked by deploy/systemd/tracking-central-receiver.service)
async function runCli() {
  const productionMode = parseBoolEnv(
    process.env.PRODUCTION_MODE ?? process.env.TRACKING_PRODUCTION,
    process.env.NODE_ENV === 'production',
  );
  const url = process.env.TRACKING_UPSTREAM_WS_URL;
  const deviceAccessToken = process.env.TRACKING_DEVICE_ACCESS_TOKEN;
  const username = process.env.TRACKING_USER_ID;
  const caCertPath = process.env.TRACKING_CA_CERT;
  const protocolVersion = Number(process.env.TRACKING_MQTT_VERSION || '5') === 4 ? 4 : 5;

  if (!url || !deviceAccessToken || !username) {
    console.error(
      'Missing TRACKING_UPSTREAM_WS_URL, TRACKING_USER_ID, or TRACKING_DEVICE_ACCESS_TOKEN environment variables.',
    );
    process.exit(1);
  }

  console.log(
    `[central-receiver] Starting upstream MQTT v${protocolVersion} bridge -> ${url} (PRODUCTION_MODE=${productionMode})`,
  );

  const client = await connectUpstreamMqtt({
    url,
    deviceAccessToken,
    username,
    protocolVersion,
    productionMode,
    caCertPath,
  });

  if (!client.connAckOk) {
    console.error(
      `[central-receiver] Upstream MQTT CONNACK rejected (code=0x${client.connAckCode.toString(16)})`,
    );
    process.exit(2);
  }

  console.log(
    `[central-receiver] Connected! tlsAuthorized=${client.authorized} subprotocol=${client.negotiatedSubprotocol ?? 'raw-tls'}`,
  );

  const keepAlive = setInterval(() => {
    void client.ping().catch((err) => {
      console.error('[central-receiver] Keepalive failed:', err.message);
      process.exit(1);
    });
  }, 20_000);

  const shutdown = () => {
    clearInterval(keepAlive);
    client.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli().catch((err) => {
    console.error('[central-receiver] Fatal error:', err.message);
    process.exit(1);
  });
}
