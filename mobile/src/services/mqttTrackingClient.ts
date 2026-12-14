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
  parseSessionStateMqttMessage,
  parseSessionStateTopic,
  sessionStateTopic,
  userTrackingTopic,
  type SessionStateMqttMessage,
  type TelemetryIngestPayload,
} from '@tracking/shared';
import type { EndpointConfig } from '../config/env';

/**
 * Derives the Mosquitto MQTT-over-WebSocket URL from the mobile endpoint config:
 * - Explicit `config.mqttWsUrl` if set.
 * - `wss://<host>/mqtt` (port 443) when `apiBaseUrl` uses HTTPS.
 * - `ws://<host>/mqtt` (port 80) when `apiBaseUrl` uses HTTP (proxied by Nginx to Mosquitto 9003).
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

interface PendingPubAck {
  timestampMs: number;
  resolve: (ackedTimestampMs: number) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * React Native MQTT 3.1.1 over WebSocket client with QoS 1 PUBACK tracking.
 *
 * - Publishes compact shortened-key UTF-8 JSON `track_point` payloads to `usertracking/<userId>`
 *   with **QoS 1** and tracks broker `PUBACK` acknowledgements by packet ID.
 * - Reconnects automatically with exponential backoff capped at 10 seconds
 *   (`1s -> 2s -> 4s -> 8s -> 10s`).
 */
export class MobileMqttTrackingClient {
  private ws: WebSocket | null = null;
  private connected = false;
  private connecting = false;
  private stopped = true;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private awaitingPingResp = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private nextPacketId = 1;
  private pendingPubAcks = new Map<number, PendingPubAck>();
  private desiredSessionIds = new Set<string>();
  private activeSubscribedSessionIds = new Set<string>();

  private currentUrl = '';
  private currentUserId = '';
  private currentToken = '';
  private onStatusChange?: (connected: boolean) => void;
  private onPubAck?: (timestampMs: number, packetId: number) => void;
  private onSessionState?: (msg: SessionStateMqttMessage) => void;

  get isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(opts: {
    url: string;
    userId: string;
    authToken: string;
    onStatusChange?: (connected: boolean) => void;
    onPubAck?: (timestampMs: number, packetId: number) => void;
    onSessionState?: (msg: SessionStateMqttMessage) => void;
  }): void {
    this.disconnect();
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.currentUrl = opts.url;
    this.currentUserId = opts.userId;
    this.currentToken = opts.authToken;
    this.onStatusChange = opts.onStatusChange;
    this.onPubAck = opts.onPubAck;
    this.onSessionState = opts.onSessionState;
    this.openSocket();
  }

  /**
   * Synchronizes MQTT QoS 0 subscriptions to `session/<sessionId>/state` for
   * all sessions scheduled or active for the current day.
   */
  syncSessionStateSubscriptions(sessionIds: string[]): void {
    const nextDesired = new Set(
      sessionIds.map((id) => id.trim()).filter((id) => Boolean(id) && !id.startsWith('local-')),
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
    if (!this.isConnected || !this.ws) return;

    if (toSubscribe.length > 0) {
      try {
        const pkt = encodeMqtt311Subscribe({
          packetId: this.allocatePacketId(),
          topics: toSubscribe.map((id) => ({
            topic: sessionStateTopic(id),
            qos: 0,
          })),
        });
        this.ws.send(pkt);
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
        this.ws.send(pkt);
        for (const id of toUnsubscribe) {
          this.activeSubscribedSessionIds.delete(id);
        }
      } catch {
        // Ignore unsubscribe send error
      }
    }
  }

  private flushSessionSubscriptions(): void {
    this.activeSubscribedSessionIds.clear();
    if (!this.isConnected || !this.ws || this.desiredSessionIds.size === 0) return;
    const ids = Array.from(this.desiredSessionIds);
    try {
      const pkt = encodeMqtt311Subscribe({
        packetId: this.allocatePacketId(),
        topics: ids.map((id) => ({
          topic: sessionStateTopic(id),
          qos: 0,
        })),
      });
      this.ws.send(pkt);
      for (const id of ids) {
        this.activeSubscribedSessionIds.add(id);
      }
    } catch {
      // Will retry on next reconnect
    }
  }

  /**
   * Forces an immediate socket reconnect attempt if not currently connected/connecting.
   */
  reconnectNow(): void {
    if (this.stopped || this.isConnected || this.connecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.connected = false;
    this.connecting = false;
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllPending(new Error('MQTT socket disconnected'));
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(encodeMqtt311Disconnect());
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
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
      this.openSocket();
    }, delayMs);
  }

  private openSocket(): void {
    if (this.stopped || !this.currentUrl || !this.currentUserId || this.connecting) return;
    this.connecting = true;
    try {
      const sock = new WebSocket(this.currentUrl, ['mqtt']);
      sock.binaryType = 'arraybuffer';
      this.ws = sock;

      sock.onopen = () => {
        const connectPkt = encodeMqtt311Connect({
          clientId: `mobile-${this.currentUserId}-${Date.now() % 10000}`,
          username: this.currentUserId,
          password: this.currentToken,
          keepAliveSeconds: 30,
          cleanSession: true,
        });
        sock.send(connectPkt);
      };

      sock.onmessage = (event) => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const bytes = new Uint8Array(event.data);
        const decoded = decodeMqtt311ControlPackets(bytes);

        if (decoded.hasPingResp) {
          this.awaitingPingResp = false;
        }

        if (decoded.connAckCode !== null) {
          this.connecting = false;
          if (decoded.connAckCode === 0x00) {
            this.connected = true;
            this.reconnectAttempt = 0;
            this.onStatusChange?.(true);
            this.startKeepAlive();
            this.flushSessionSubscriptions();
          } else {
            sock.close();
            return;
          }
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
          const sid = parseSessionStateTopic(pub.topic);
          if (!sid) continue;
          const parsed = parseSessionStateMqttMessage(pub.payloadText, sid);
          if (parsed) {
            this.onSessionState?.(parsed);
          }
        }
      };

      const handleDrop = () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.activeSubscribedSessionIds.clear();
        if (this.keepAliveTimer) {
          clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (this.ws === sock) {
          this.ws = null;
        }
        this.rejectAllPending(new Error('MQTT connection dropped before PUBACK'));
        if (wasConnected) {
          this.onStatusChange?.(false);
        }
        this.scheduleReconnect();
      };

      sock.onerror = handleDrop;
      sock.onclose = handleDrop;
    } catch {
      this.connecting = false;
      this.scheduleReconnect();
    }
  }

  private startKeepAlive(): void {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.awaitingPingResp = false;
    this.keepAliveTimer = setInterval(() => {
      if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.awaitingPingResp) {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
        return;
      }
      this.awaitingPingResp = true;
      try {
        this.ws.send(encodeMqtt311PingReq());
      } catch {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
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
    if (!this.isConnected || !this.ws) {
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
        this.ws!.send(publishPkt);
      } catch (err) {
        clearTimeout(timer);
        this.pendingPubAcks.delete(packetId);
        reject(err instanceof Error ? err : new Error('Failed sending MQTT PUBLISH'));
      }
    });
  }
}
