import { DeviceEventEmitter, NativeModules, Platform, type EmitterSubscription } from 'react-native';
import { fromByteArray, toByteArray } from 'base64-js';
import {
  computeRetryBackoffMs,
  decodeMqtt311ControlPackets,
  encodeMqtt311Connect,
  encodeMqtt311Disconnect,
  encodeMqtt311PingReq,
  encodeMqtt311Publish,
  encodeMqtt311Subscribe,
  encodeMqtt311Unsubscribe,
  encodeUserTrackPointJson,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  parseSessionScoreboardMqttMessage,
  parseSessionScoreboardTopic,
  parseSessionStateMqttMessage,
  parseSessionStateTopic,
  resolveMobileMqttCandidates,
  sessionScoreboardTopic,
  sessionStateTopic,
  userTrackingTopic,
  type MqttTransportCandidate,
  type SessionScoreboard,
  type SessionStateMqttMessage,
  type TelemetryIngestPayload,
} from '@tracking/shared';
import { IS_PRODUCTION_BUILD, type EndpointConfig } from '../config/env';

interface NativeMqttSocketModule {
  connectTcp(
    connectionId: string,
    host: string,
    port: number,
    useTls: boolean,
    allowUntrustedCert: boolean,
    timeoutMs: number,
  ): Promise<boolean>;
  connectWebSocket(
    connectionId: string,
    url: string,
    allowUntrustedCert: boolean,
    timeoutMs: number,
  ): Promise<boolean>;
  send(connectionId: string, payloadBase64: string): Promise<boolean>;
  close(connectionId: string): void;
}

interface NativeSocketEvent {
  connectionId: string;
  type: 'open' | 'data' | 'error' | 'close';
  payloadBase64?: string;
  error?: string;
}

const NativeMqttSocket: NativeMqttSocketModule | undefined =
  Platform.OS === 'android'
    ? (NativeModules.TrackingMqttSocket as NativeMqttSocketModule | undefined)
    : undefined;

const NATIVE_SOCKET_EVENT = 'TrackingMqttSocketEvent';

/**
 * Derives the Mosquitto MQTT-over-WebSocket URL from the mobile endpoint config
 * (used for companion schedule sync & WebSocket fallback).
 */
export function resolveMobileMqttWsUrl(config: EndpointConfig): string {
  if (config.mqttWsUrl && config.mqttWsUrl.trim()) {
    return config.mqttWsUrl.trim();
  }
  const api = config.apiBaseUrl.trim().replace(/\/+$/, '');
  if (api.startsWith('https://')) {
    return `${api.replace(/^https:\/\//, 'wss://')}/mqtt`;
  }
  const match = /^https?:\/\/([^/:]+)/i.exec(api);
  const host = match?.[1] || 'localhost';
  return `ws://${host}/mqtt`;
}

/**
 * Builds the prioritized MQTT transport candidates for mobile devices:
 *  1. Direct TCP TLS (`mqtts://<host>:8883`) — allows self-signed certs outside production
 *  2. Direct TCP plain (`mqtt://<host>:1883`) — non-production fallback
 *  3. WebSocket TLS (`wss://<host>/mqtt`, port 443) — allows self-signed certs outside production
 *  4. WebSocket plain (`ws://<host>/mqtt`, port 80) — non-production fallback
 */
export function resolveMobileMqttTransportCandidates(
  config: EndpointConfig,
  productionMode: boolean = IS_PRODUCTION_BUILD,
): MqttTransportCandidate[] {
  return resolveMobileMqttCandidates({
    apiBaseUrl: config.apiBaseUrl,
    explicitUrl: config.mqttWsUrl,
    productionMode,
  });
}

interface PendingPubAck {
  timestampMs: number;
  resolve: (ackedTimestampMs: number) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveTransport {
  readonly candidate: MqttTransportCandidate;
  send(bytes: Uint8Array): void;
  close(): void;
}

function concatUint8(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * React Native MQTT 3.1.1 client with automatic transport fallback & QoS 1 PUBACK tracking:
 *
 * 1. Tries direct TCP over TLS (`mqtts://<host>:8883`) first (native Android socket),
 *    accepting self-signed certificates when NOT in production mode.
 * 2. Falls back to direct plain TCP (`mqtt://<host>:1883`) outside production.
 * 3. Falls back to WebSocket over TLS (`wss://<host>/mqtt`, accepting self-signed certs
 *    outside production via native OkHttp when available), then plain WS (`ws://<host>/mqtt`).
 * 4. Reconnects automatically with exponential backoff capped at 10 seconds
 *    (`1s -> 2s -> 4s -> 8s -> 10s`), re-subscribing to `session/<id>/state` topics.
 */
export class MobileMqttTrackingClient {
  private transport: ActiveTransport | null = null;
  private activeCandidate: MqttTransportCandidate | null = null;
  private connected = false;
  private connecting = false;
  private stopped = true;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private awaitingPingResp = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private nextPacketId = 1;
  private nextConnSeq = 1;
  private activeConnectionToken = 0;
  private rxBuffer: Uint8Array = new Uint8Array(0);
  private pendingPubAcks = new Map<number, PendingPubAck>();
  private desiredSessionIds = new Set<string>();
  private activeSubscribedSessionIds = new Set<string>();
  private desiredScoreboardSessionIds = new Set<string>();
  private activeSubscribedScoreboardSessionIds = new Set<string>();

  private candidates: MqttTransportCandidate[] = [];
  private currentUserId = '';
  private currentToken = '';
  private onStatusChange?: (connected: boolean, transportLabel?: string) => void;
  private onPubAck?: (timestampMs: number, packetId: number) => void;
  private onSessionState?: (msg: SessionStateMqttMessage) => void;
  private onSessionScoreboard?: (sessionId: string, scoreboard: SessionScoreboard) => void;

  get isConnected(): boolean {
    return this.connected && this.transport !== null;
  }

  get activeTransportLabel(): string | null {
    return this.connected ? (this.activeCandidate?.label ?? null) : null;
  }

  connect(opts: {
    url?: string;
    candidates?: MqttTransportCandidate[];
    productionMode?: boolean;
    userId: string;
    authToken: string;
    onStatusChange?: (connected: boolean, transportLabel?: string) => void;
    onPubAck?: (timestampMs: number, packetId: number) => void;
    onSessionState?: (msg: SessionStateMqttMessage) => void;
    onSessionScoreboard?: (sessionId: string, scoreboard: SessionScoreboard) => void;
  }): void {
    this.disconnect();
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.candidates =
      opts.candidates && opts.candidates.length > 0
        ? opts.candidates
        : resolveMobileMqttCandidates({
            explicitUrl: opts.url,
            productionMode: opts.productionMode ?? IS_PRODUCTION_BUILD,
          });
    this.currentUserId = opts.userId;
    this.currentToken = opts.authToken;
    this.onStatusChange = opts.onStatusChange;
    this.onPubAck = opts.onPubAck;
    this.onSessionState = opts.onSessionState;
    this.onSessionScoreboard = opts.onSessionScoreboard;
    void this.openWithFallback();
  }

  /**
   * Synchronizes MQTT QoS 0 subscriptions to `session/<sessionId>/state` for
   * all sessions scheduled or active for the current day.
   */
  syncSessionStateSubscriptions(sessionIds: string[]): void {
    const nextDesired = new Set(
      sessionIds
        .map((id) => id.trim())
        .filter((id) => Boolean(id) && !id.startsWith('local-')),
    );
    const toSubscribe: string[] = [];
    const toUnsubscribe: string[] = [];

    for (const id of nextDesired) {
      if (!this.activeSubscribedSessionIds.has(id)) {
        toSubscribe.push(id);
      }
    }
    for (const id of this.activeSubscribedSessionIds) {
      if (!nextDesired.has(id)) {
        toUnsubscribe.push(id);
      }
    }

    this.desiredSessionIds = nextDesired;
    if (!this.isConnected || !this.transport) return;

    if (toSubscribe.length > 0) {
      try {
        const pkt = encodeMqtt311Subscribe({
          packetId: this.allocatePacketId(),
          topics: toSubscribe.map((id) => ({
            topic: sessionStateTopic(id),
            qos: 0,
          })),
        });
        this.transport.send(pkt);
        for (const id of toSubscribe) {
          this.activeSubscribedSessionIds.add(id);
        }
      } catch {
        // Will re-subscribe on reconnect
      }
    }

    if (toUnsubscribe.length > 0) {
      try {
        const pkt = encodeMqtt311Unsubscribe({
          packetId: this.allocatePacketId(),
          topics: toUnsubscribe.map((id) => sessionStateTopic(id)),
        });
        this.transport.send(pkt);
        for (const id of toUnsubscribe) {
          this.activeSubscribedSessionIds.delete(id);
        }
      } catch {
        // Ignore unsubscribe send error
      }
    }
  }

  /**
   * Synchronizes MQTT QoS 0 subscriptions to `session/<sessionId>/scoreboard`
   * for the currently open session(s).
   */
  syncScoreboardSubscriptions(sessionIds: string[]): void {
    const nextDesired = new Set(
      sessionIds
        .map((id) => id.trim())
        .filter((id) => Boolean(id) && !id.startsWith('local-')),
    );
    const toSubscribe: string[] = [];
    const toUnsubscribe: string[] = [];

    for (const id of nextDesired) {
      if (!this.activeSubscribedScoreboardSessionIds.has(id)) {
        toSubscribe.push(id);
      }
    }
    for (const id of this.activeSubscribedScoreboardSessionIds) {
      if (!nextDesired.has(id)) {
        toUnsubscribe.push(id);
      }
    }

    this.desiredScoreboardSessionIds = nextDesired;
    if (!this.isConnected || !this.transport) return;

    if (toSubscribe.length > 0) {
      try {
        const pkt = encodeMqtt311Subscribe({
          packetId: this.allocatePacketId(),
          topics: toSubscribe.map((id) => ({
            topic: sessionScoreboardTopic(id),
            qos: 0,
          })),
        });
        this.transport.send(pkt);
        for (const id of toSubscribe) {
          this.activeSubscribedScoreboardSessionIds.add(id);
        }
      } catch {
        // Will re-subscribe on reconnect
      }
    }

    if (toUnsubscribe.length > 0) {
      try {
        const pkt = encodeMqtt311Unsubscribe({
          packetId: this.allocatePacketId(),
          topics: toUnsubscribe.map((id) => sessionScoreboardTopic(id)),
        });
        this.transport.send(pkt);
        for (const id of toUnsubscribe) {
          this.activeSubscribedScoreboardSessionIds.delete(id);
        }
      } catch {
        // Ignore unsubscribe send error
      }
    }
  }

  private flushSessionSubscriptions(): void {
    this.activeSubscribedSessionIds.clear();
    this.activeSubscribedScoreboardSessionIds.clear();
    if (!this.isConnected || !this.transport) return;

    const topics: Array<{ topic: string; qos: 0 | 1 }> = [];
    const stateIds = Array.from(this.desiredSessionIds);
    const sbIds = Array.from(this.desiredScoreboardSessionIds);
    for (const id of stateIds) {
      topics.push({ topic: sessionStateTopic(id), qos: 0 });
    }
    for (const id of sbIds) {
      topics.push({ topic: sessionScoreboardTopic(id), qos: 0 });
    }
    if (topics.length === 0) return;

    try {
      const pkt = encodeMqtt311Subscribe({
        packetId: this.allocatePacketId(),
        topics,
      });
      this.transport.send(pkt);
      for (const id of stateIds) {
        this.activeSubscribedSessionIds.add(id);
      }
      for (const id of sbIds) {
        this.activeSubscribedScoreboardSessionIds.add(id);
      }
    } catch {
      // Will retry on next reconnect
    }
  }

  /**
   * Forces an immediate reconnect attempt if not currently connected/connecting.
   */
  reconnectNow(): void {
    if (this.stopped || this.isConnected || this.connecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.openWithFallback();
  }

  disconnect(): void {
    this.stopped = true;
    this.connected = false;
    this.connecting = false;
    this.activeConnectionToken += 1;
    this.activeCandidate = null;
    this.rxBuffer = new Uint8Array(0);
    this.activeSubscribedSessionIds.clear();
    this.activeSubscribedScoreboardSessionIds.clear();
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllPending(new Error('MQTT socket disconnected'));
    if (this.transport) {
      const old = this.transport;
      this.transport = null;
      try {
        old.send(encodeMqtt311Disconnect());
        old.close();
      } catch {
        // ignore
      }
    }
    this.onStatusChange?.(false);
  }

  private rejectAllPending(err: Error): void {
    for (const [, pending] of this.pendingPubAcks) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingPubAcks.clear();
  }

  private allocatePacketId(): number {
    let attempts = 0;
    while (attempts < 65535) {
      const pid = this.nextPacketId;
      this.nextPacketId = pid >= 65535 ? 1 : pid + 1;
      if (!this.pendingPubAcks.has(pid)) {
        return pid;
      }
      attempts += 1;
    }
    return 1;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      this.reconnectAttempt,
      MQTT_RETRY_INITIAL_MS,
      MQTT_RETRY_MAX_MS,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.openWithFallback();
    }, delayMs);
  }

  private handleIncomingChunk(bytes: Uint8Array, connToken: number): void {
    if (connToken !== this.activeConnectionToken) return;
    this.rxBuffer = concatUint8(this.rxBuffer, bytes);
    const decoded = decodeMqtt311ControlPackets(this.rxBuffer);
    if (decoded.consumedBytes > 0) {
      this.rxBuffer = this.rxBuffer.subarray(decoded.consumedBytes);
    }

    if (decoded.hasPingResp) {
      this.awaitingPingResp = false;
    }

    for (const pid of decoded.pubAckPacketIds) {
      const pending = this.pendingPubAcks.get(pid);
      if (pending) {
        this.pendingPubAcks.delete(pid);
        clearTimeout(pending.timer);
        this.onPubAck?.(pending.timestampMs, pid);
        pending.resolve(pending.timestampMs);
      }
    }

    for (const pub of decoded.publishes) {
      const stateSid = parseSessionStateTopic(pub.topic);
      if (stateSid) {
        const parsed = parseSessionStateMqttMessage(pub.payloadText, stateSid);
        if (parsed) {
          this.onSessionState?.(parsed);
        }
        continue;
      }

      const sbSid = parseSessionScoreboardTopic(pub.topic);
      if (sbSid) {
        const parsed = parseSessionScoreboardMqttMessage(pub.payloadText);
        if (parsed) {
          this.onSessionScoreboard?.(
            sbSid,
            parsed as unknown as SessionScoreboard,
          );
        }
      }
    }
  }

  private handleActiveDrop(connToken: number): void {
    if (connToken !== this.activeConnectionToken) return;
    const wasConnected = this.connected;
    this.connected = false;
    this.connecting = false;
    this.activeCandidate = null;
    this.rxBuffer = new Uint8Array(0);
    this.activeSubscribedSessionIds.clear();
    this.activeSubscribedScoreboardSessionIds.clear();
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.transport) {
      const old = this.transport;
      this.transport = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.rejectAllPending(new Error('MQTT connection dropped before PUBACK'));
    if (wasConnected) {
      this.onStatusChange?.(false);
    }
    this.scheduleReconnect();
  }

  /**
   * Attempts a single transport candidate (native TCP/TLS, native WSS/WS, or JS WebSocket)
   * and resolves with the live `ActiveTransport` ONLY after MQTT `CONNACK (0x00)` succeeds.
   */
  private tryCandidate(
    candidate: MqttTransportCandidate,
    connToken: number,
    timeoutMs = 4500,
  ): Promise<ActiveTransport | null> {
    const isTcp = candidate.kind === 'tcp_tls' || candidate.kind === 'tcp';
    if (isTcp && !NativeMqttSocket) {
      return Promise.resolve(null);
    }

    const connectPkt = encodeMqtt311Connect({
      clientId: `mobile-${this.currentUserId}-${Date.now() % 10000}`,
      username: this.currentUserId,
      password: this.currentToken,
      keepAliveSeconds: 30,
      cleanSession: true,
    });

    // Prefer native Android socket for TCP/TLS AND for TLS WebSocket (so untrusted self-signed certs work!)
    if (NativeMqttSocket && (isTcp || candidate.tls || candidate.allowUntrustedCert)) {
      return this.tryNativeCandidate(candidate, connectPkt, connToken, timeoutMs);
    }

    return this.tryJsWebSocketCandidate(candidate, connectPkt, connToken, timeoutMs);
  }

  private tryNativeCandidate(
    candidate: MqttTransportCandidate,
    connectPkt: Uint8Array,
    connToken: number,
    timeoutMs: number,
  ): Promise<ActiveTransport | null> {
    const native = NativeMqttSocket;
    if (!native) return Promise.resolve(null);

    const connId = `mqtt-${this.nextConnSeq++}`;
    return new Promise<ActiveTransport | null>((resolve) => {
      let settled = false;
      let handshakeBuf: Uint8Array = new Uint8Array(0);
      let sub: EmitterSubscription | null = null;

      const transport: ActiveTransport = {
        candidate,
        send: (bytes) => {
          void native.send(connId, fromByteArray(bytes)).catch(() => {});
        },
        close: () => {
          sub?.remove();
          sub = null;
          native.close(connId);
        },
      };

      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        transport.close();
        resolve(null);
      };

      const timer = setTimeout(fail, timeoutMs);

      sub = DeviceEventEmitter.addListener(
        NATIVE_SOCKET_EVENT,
        (ev: NativeSocketEvent) => {
          if (!ev || ev.connectionId !== connId) return;
          if (ev.type === 'data' && ev.payloadBase64) {
            const chunk = toByteArray(ev.payloadBase64);
            if (!settled) {
              handshakeBuf = concatUint8(handshakeBuf, chunk);
              const decoded = decodeMqtt311ControlPackets(handshakeBuf);
              if (decoded.consumedBytes > 0) {
                handshakeBuf = handshakeBuf.subarray(decoded.consumedBytes);
              }
              if (decoded.connAckCode !== null) {
                if (decoded.connAckCode === 0x00) {
                  settled = true;
                  clearTimeout(timer);
                  if (handshakeBuf.length > 0) {
                    this.rxBuffer = concatUint8(this.rxBuffer, handshakeBuf);
                  }
                  resolve(transport);
                } else {
                  fail();
                }
              }
            } else {
              this.handleIncomingChunk(chunk, connToken);
            }
          } else if (ev.type === 'error' || ev.type === 'close') {
            if (!settled) {
              fail();
            } else {
              sub?.remove();
              sub = null;
              this.handleActiveDrop(connToken);
            }
          }
        },
      );

      const connectPromise =
        candidate.kind === 'tcp_tls' || candidate.kind === 'tcp'
          ? native.connectTcp(
              connId,
              candidate.host,
              candidate.port,
              candidate.tls,
              candidate.allowUntrustedCert,
              timeoutMs,
            )
          : native.connectWebSocket(
              connId,
              candidate.url,
              candidate.allowUntrustedCert,
              timeoutMs,
            );

      connectPromise
        .then(() => {
          if (settled || this.stopped || connToken !== this.activeConnectionToken) {
            fail();
            return;
          }
          transport.send(connectPkt);
        })
        .catch(() => {
          fail();
        });
    });
  }

  private tryJsWebSocketCandidate(
    candidate: MqttTransportCandidate,
    connectPkt: Uint8Array,
    connToken: number,
    timeoutMs: number,
  ): Promise<ActiveTransport | null> {
    return new Promise<ActiveTransport | null>((resolve) => {
      let settled = false;
      let handshakeBuf: Uint8Array = new Uint8Array(0);
      let sock: WebSocket;
      try {
        sock = new WebSocket(candidate.url, ['mqtt']);
        sock.binaryType = 'arraybuffer';
      } catch {
        resolve(null);
        return;
      }

      const transport: ActiveTransport = {
        candidate,
        send: (bytes) => {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(bytes);
          }
        },
        close: () => {
          try {
            sock.close();
          } catch {
            // ignore
          }
        },
      };

      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        transport.close();
        resolve(null);
      };

      const timer = setTimeout(fail, timeoutMs);

      sock.onopen = () => {
        if (settled || this.stopped || connToken !== this.activeConnectionToken) {
          fail();
          return;
        }
        try {
          sock.send(connectPkt);
        } catch {
          fail();
        }
      };

      sock.onmessage = (event) => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const chunk = new Uint8Array(event.data);
        if (!settled) {
          handshakeBuf = concatUint8(handshakeBuf, chunk);
          const decoded = decodeMqtt311ControlPackets(handshakeBuf);
          if (decoded.consumedBytes > 0) {
            handshakeBuf = handshakeBuf.subarray(decoded.consumedBytes);
          }
          if (decoded.connAckCode !== null) {
            if (decoded.connAckCode === 0x00) {
              settled = true;
              clearTimeout(timer);
              if (handshakeBuf.length > 0) {
                this.rxBuffer = concatUint8(this.rxBuffer, handshakeBuf);
              }
              resolve(transport);
            } else {
              fail();
            }
          }
        } else {
          this.handleIncomingChunk(chunk, connToken);
        }
      };

      const onDrop = () => {
        if (!settled) {
          fail();
        } else {
          this.handleActiveDrop(connToken);
        }
      };

      sock.onerror = onDrop;
      sock.onclose = onDrop;
    });
  }

  private async openWithFallback(): Promise<void> {
    if (
      this.stopped ||
      this.connecting ||
      this.candidates.length === 0 ||
      !this.currentUserId
    ) {
      return;
    }

    this.connecting = true;
    const connToken = ++this.activeConnectionToken;
    this.rxBuffer = new Uint8Array(0);

    for (const candidate of this.candidates) {
      if (this.stopped || connToken !== this.activeConnectionToken) {
        this.connecting = false;
        return;
      }
      const live = await this.tryCandidate(candidate, connToken);
      if (live) {
        if (this.stopped || connToken !== this.activeConnectionToken) {
          live.close();
          this.connecting = false;
          return;
        }
        this.transport = live;
        this.activeCandidate = candidate;
        this.connected = true;
        this.connecting = false;
        this.reconnectAttempt = 0;
        this.onStatusChange?.(true, candidate.label);
        this.startKeepAlive();
        this.flushSessionSubscriptions();
        return;
      }
    }

    if (connToken === this.activeConnectionToken) {
      this.connecting = false;
      this.connected = false;
      this.activeCandidate = null;
      this.onStatusChange?.(false);
      this.scheduleReconnect();
    }
  }

  private startKeepAlive(): void {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.awaitingPingResp = false;
    this.keepAliveTimer = setInterval(() => {
      if (!this.connected || !this.transport) return;
      if (this.awaitingPingResp) {
        this.handleActiveDrop(this.activeConnectionToken);
        return;
      }
      this.awaitingPingResp = true;
      try {
        this.transport.send(encodeMqtt311PingReq());
      } catch {
        this.handleActiveDrop(this.activeConnectionToken);
      }
    }, 20_000);
  }

  /**
   * Publishes a single telemetry sample as compact UTF-8 JSON `track_point` on
   * `usertracking/<userId>` with **MQTT QoS 1** and resolves with the sample's
   * timestamp (epoch ms) ONLY when the broker responds with a matching `PUBACK`.
   */
  publishTrackPointQos1(
    userId: string,
    sample: TelemetryIngestPayload,
    ackTimeoutMs = 5000,
  ): Promise<number> {
    if (!this.isConnected || !this.transport) {
      return Promise.reject(new Error('MQTT socket not connected'));
    }

    const topic = userTrackingTopic(userId);
    const parsedTs = sample.recordedAt ? new Date(sample.recordedAt).getTime() : Date.now();
    const tsMs = Number.isFinite(parsedTs) && parsedTs > 0 ? Math.round(parsedTs) : Date.now();

    const isKalman =
      sample.source === 'kf' ||
      (!sample.source && sample.metadata?.kalmanInterpolated === true);
    const resolvedSource = isKalman
      ? 'kf'
      : sample.source
        ? sample.source
        : sample.sourceType === 'ble_gnss' || sample.sourceType === 'ble_gps'
          ? 'ble'
          : 'gps';

    const jsonPayload = encodeUserTrackPointJson(
      {
        event_id:
          sample.sessionId && !sample.sessionId.startsWith('local-')
            ? sample.sessionId
            : undefined,
        user_id: userId,
        timestamp_ms: tsMs,
        lat: sample.latitude,
        lon: sample.longitude,
        alt_m: sample.altitudeMeters ?? 0,
        x: sample.x,
        y: sample.y,
        z: sample.z,
        accuracy_m: sample.accuracyMeters,
        fix_quality: 1,
        satellites: sample.satellites,
        speed_mps: sample.speedMetersPerSec,
        source: resolvedSource,
      },
      { compact: true },
    );

    const packetId = this.allocatePacketId();
    const publishPkt = encodeMqtt311Publish({
      topic,
      payload: jsonPayload,
      qos: 1,
      packetId,
    });

    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPubAcks.delete(packetId);
        reject(new Error(`MQTT QoS 1 PUBACK timeout (packetId=${packetId})`));
      }, ackTimeoutMs);

      this.pendingPubAcks.set(packetId, {
        timestampMs: tsMs,
        resolve,
        reject,
        timer,
      });

      try {
        this.transport!.send(publishPkt);
      } catch (err) {
        clearTimeout(timer);
        this.pendingPubAcks.delete(packetId);
        reject(err instanceof Error ? err : new Error('Failed sending MQTT PUBLISH'));
      }
    });
  }
}
