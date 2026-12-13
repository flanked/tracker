import {
  computeRetryBackoffMs,
  decodeMqtt311ControlPackets,
  encodeMqtt311Connect,
  encodeMqtt311Disconnect,
  encodeMqtt311PingReq,
  encodeMqtt311Publish,
  encodeUserTrackPointJson,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  userTrackingTopic,
  type TelemetryIngestPayload,
} from '@tracking/shared';
import type { EndpointConfig } from '../config/env';

/**
 * Derives the Mosquitto MQTT-over-WebSocket URL from the mobile endpoint config:
 * - Explicit `config.mqttWsUrl` if set.
 * - `wss://<host>/mqtt` when `apiBaseUrl` uses HTTPS (Nginx port 443 -> Mosquitto 9003).
 * - `ws://<hostname>:9003/mqtt` when `apiBaseUrl` uses plain HTTP in local Wi-Fi dev.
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
  return `ws://${host}:9003/mqtt`;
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
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private nextPacketId = 1;
  private pendingPubAcks = new Map<number, PendingPubAck>();

  private currentUrl = '';
  private currentUserId = '';
  private currentToken = '';
  private onStatusChange?: (connected: boolean) => void;
  private onPubAck?: (timestampMs: number, packetId: number) => void;

  get isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(opts: {
    url: string;
    userId: string;
    authToken: string;
    onStatusChange?: (connected: boolean) => void;
    onPubAck?: (timestampMs: number, packetId: number) => void;
  }): void {
    this.disconnect();
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.currentUrl = opts.url;
    this.currentUserId = opts.userId;
    this.currentToken = opts.authToken;
    this.onStatusChange = opts.onStatusChange;
    this.onPubAck = opts.onPubAck;
    this.openSocket();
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

        if (decoded.connAckCode !== null) {
          this.connecting = false;
          if (decoded.connAckCode === 0x00) {
            this.connected = true;
            this.reconnectAttempt = 0;
            this.onStatusChange?.(true);
            this.startKeepAlive();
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
      };

      const handleDrop = () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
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
    this.keepAliveTimer = setInterval(() => {
      if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(encodeMqtt311PingReq());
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
      sample.metadata?.kalmanFiltered === true ||
      sample.metadata?.kalmanInterpolated === true;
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
