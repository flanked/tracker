import {
  encodeMqtt311Connect,
  encodeMqtt311Disconnect,
  encodeMqtt311PingReq,
  encodeMqtt311Publish,
  encodeUserTrackPointJson,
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

/**
 * React Native MQTT 3.1.1 over WebSocket client.
 * Publishes binary 4-byte-integer multitracker payloads to `usertracking/<userId>`
 * on the Mosquitto broker for the Go session tracking router.
 */
export class MobileMqttTrackingClient {
  private ws: WebSocket | null = null;
  private connected = false;
  private stopped = true;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private currentUrl = '';
  private currentUserId = '';
  private currentToken = '';
  private onStatusChange?: (connected: boolean) => void;

  get isConnected(): boolean {
    return this.connected;
  }

  connect(opts: {
    url: string;
    userId: string;
    authToken: string;
    onStatusChange?: (connected: boolean) => void;
  }): void {
    this.disconnect();
    this.stopped = false;
    this.currentUrl = opts.url;
    this.currentUserId = opts.userId;
    this.currentToken = opts.authToken;
    this.onStatusChange = opts.onStatusChange;
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.connected = false;
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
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

  private openSocket(): void {
    if (this.stopped || !this.currentUrl || !this.currentUserId) return;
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
        // CONNACK (0x20, remLen=2, flags, returnCode)
        if (bytes.length >= 4 && bytes[0] === 0x20) {
          if (bytes[3] === 0x00) {
            this.connected = true;
            this.onStatusChange?.(true);
            this.startKeepAlive();
          } else {
            sock.close();
          }
        }
      };

      const handleDrop = () => {
        const wasConnected = this.connected;
        this.connected = false;
        if (this.keepAliveTimer) {
          clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (this.ws === sock) {
          this.ws = null;
        }
        if (wasConnected) {
          this.onStatusChange?.(false);
        }
        if (!this.stopped && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.openSocket();
          }, 3000);
        }
      };

      sock.onerror = handleDrop;
      sock.onclose = handleDrop;
    } catch {
      // Retry via reconnect timer if WebSocket construction throws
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
   * Publishes a batch of mobile telemetry samples as compact shortened-key UTF-8 JSON
   * `track_point` payloads (see `mqtt.md`) on `usertracking/<userId>`.
   * Tags Kalman-derived points with `source: "kf"`.
   * Returns true if published over the live MQTT WebSocket, false if disconnected.
   */
  publishUserTrackingSamples(
    userId: string,
    samples: TelemetryIngestPayload[],
  ): boolean {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const topic = userTrackingTopic(userId);
    for (const s of samples) {
      const tsMs = s.recordedAt ? new Date(s.recordedAt).getTime() : Date.now();
      const isKalman =
        s.source === 'kf' ||
        s.metadata?.kalmanFiltered === true ||
        s.metadata?.kalmanInterpolated === true;
      const resolvedSource = isKalman
        ? 'kf'
        : s.source
          ? s.source
          : s.sourceType === 'ble_gnss' || s.sourceType === 'ble_gps'
            ? 'ble'
            : 'gps';

      const jsonPayload = encodeUserTrackPointJson(
        {
          event_id: s.sessionId && !s.sessionId.startsWith('local-') ? s.sessionId : undefined,
          user_id: userId,
          timestamp_ms: Number.isFinite(tsMs) ? tsMs : Date.now(),
          lat: s.latitude,
          lon: s.longitude,
          alt_m: s.altitudeMeters ?? 0,
          x: s.x,
          y: s.y,
          z: s.z,
          accuracy_m: s.accuracyMeters,
          fix_quality: 1,
          satellites: s.satellites,
          speed_mps: s.speedMetersPerSec,
          source: resolvedSource,
        },
        { compact: true },
      );
      const publishPkt = encodeMqtt311Publish({
        topic,
        payload: jsonPayload,
        qos: 0,
      });
      this.ws.send(publishPkt);
    }
    return true;
  }
}
