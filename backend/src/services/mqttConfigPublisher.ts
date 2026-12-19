import net from 'node:net';
import {
  deviceConfigTopic,
  sessionScoreboardTopic,
  sessionStateTopic,
  type SessionScoreboard,
  type SessionStateMqttMessage,
  type SessionStateMqttStatus,
} from '@tracking/shared';
import {
  encodeMqttConnect,
  encodeMqttDisconnect,
  encodeMqttPingReq,
  encodeMqttPublish,
  MqttPacketFramer,
} from '../ws/mqttCodec.js';

export interface MqttConfigPublisherOptions {
  host: string;
  port: number;
  clientId?: string;
  log?: {
    info: (obj: unknown, msg?: string) => void;
    warn: (obj: unknown, msg?: string) => void;
  };
}

/**
 * Lightweight MQTT 3.1.1 TCP client connecting the Node backend to Mosquitto (port 1883)
 * solely to push device configuration updates to `deviceconfig/<deviceProfileId>`.
 *
 * Tracking telemetry ingestion is handled separately by the Go `mqtt-router` service.
 */
export class MqttConfigPublisher {
  private readonly host: string;
  private readonly port: number;
  private readonly clientId: string;
  private readonly log?: MqttConfigPublisherOptions['log'];

  private socket: net.Socket | null = null;
  private connected = false;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private awaitingPingResp = false;
  private nextPacketId = 1;
  private pendingPubAcks = new Map<number, () => void>();

  constructor(opts: MqttConfigPublisherOptions) {
    this.host = opts.host;
    this.port = opts.port;
    this.clientId = opts.clientId ?? 'tracking-backend-config-publisher';
    this.log = opts.log;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  async close(): Promise<void> {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.write(encodeMqttDisconnect(4));
        this.socket.end();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2000);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  private connect(): void {
    if (this.stopped || this.socket) return;
    const sock = net.connect({ host: this.host, port: this.port });
    this.socket = sock;
    const framer = new MqttPacketFramer();

    sock.on('connect', () => {
      sock.write(
        encodeMqttConnect({
          protocolVersion: 4,
          clientId: this.clientId,
          keepAliveSeconds: 30,
          cleanSession: true,
        }),
      );
    });

    sock.on('data', (chunk: Buffer) => {
      try {
        const packets = framer.push(chunk);
        for (const pkt of packets) {
          if (pkt.type === 'connack') {
            if (pkt.returnCode === 0) {
              this.connected = true;
              this.log?.info(
                { host: this.host, port: this.port },
                'Connected to Mosquitto broker for device config publishing',
              );
              this.startKeepAlive();
            } else {
              this.log?.warn(
                { returnCode: pkt.returnCode },
                'Mosquitto CONNACK rejected backend config publisher',
              );
              sock.destroy();
            }
          } else if (pkt.type === 'puback') {
            const resolver = this.pendingPubAcks.get(pkt.packetId);
            if (resolver) {
              this.pendingPubAcks.delete(pkt.packetId);
              resolver();
            }
          } else if (pkt.type === 'pingresp') {
            this.awaitingPingResp = false;
          }
        }
      } catch (err) {
        this.log?.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Malformed packet from Mosquitto broker',
        );
      }
    });

    const cleanup = () => {
      this.connected = false;
      if (this.keepAliveTimer) {
        clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = null;
      }
      if (this.socket === sock) {
        this.socket = null;
      }
      this.pendingPubAcks.clear();
      this.scheduleReconnect();
    };

    sock.on('error', (err) => {
      this.log?.warn(
        { host: this.host, port: this.port, err: err.message },
        'Mosquitto config publisher socket error',
      );
      cleanup();
    });
    sock.on('close', cleanup);
  }

  private startKeepAlive(): void {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.awaitingPingResp = false;
    this.keepAliveTimer = setInterval(() => {
      if (!this.connected || !this.socket || this.socket.destroyed) return;
      if (this.awaitingPingResp) {
        this.log?.warn(
          { host: this.host, port: this.port },
          'Mosquitto PINGRESP timeout; forcing reconnect',
        );
        this.socket.destroy();
        return;
      }
      this.awaitingPingResp = true;
      this.socket.write(encodeMqttPingReq());
    }, 20_000);
    if (typeof this.keepAliveTimer.unref === 'function') {
      this.keepAliveTimer.unref();
    }
  }

  /**
   * Publishes a device configuration JSON payload to `deviceconfig/<deviceProfileId>`.
   * Registered devices subscribe to this same topic to receive live configuration updates.
   */
  async publishDeviceConfig(
    deviceProfileId: string,
    payload: Record<string, unknown>,
    retain = true,
  ): Promise<{ published: boolean; topic: string }> {
    const topic = deviceConfigTopic(deviceProfileId);
    if (!this.connected || !this.socket || this.socket.destroyed) {
      this.log?.warn(
        { topic },
        'Mosquitto client not connected; skipping device config publish',
      );
      return { published: false, topic };
    }

    const packetId = this.nextPacketId++;
    if (this.nextPacketId > 65000) this.nextPacketId = 1;

    const jsonBody = JSON.stringify({
      deviceId: deviceProfileId,
      topic,
      pushedAt: new Date().toISOString(),
      ...payload,
    });

    const pkt = encodeMqttPublish({
      protocolVersion: 4,
      topic,
      payload: jsonBody,
      qos: 1,
      packetId,
      retain,
    });

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPubAcks.delete(packetId);
        resolve();
      }, 3000);
      this.pendingPubAcks.set(packetId, () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket?.write(pkt);
    });

    return { published: true, topic };
  }

  /**
   * Publishes a session lifecycle state notification to `session/<sessionId>/state`
   * using **MQTT QoS 0** for low-overhead broadcast to many subscribed mobile clients.
   *
   * - On start: `{ sessionId, status: "active", timestamp, timestamp_ms, startedBy, startedByName }`
   *   (`startedBy: "auto"` when started automatically by schedule).
   * - On end: `{ sessionId, status: "complete", timestamp, timestamp_ms, endedBy, endedByName }`
   *   (`endedBy: "auto"` when ended automatically at scheduled end time).
   */
  publishSessionState(
    sessionId: string,
    opts: {
      status: SessionStateMqttStatus;
      timestamp?: string;
      startedBy?: string;
      startedByName?: string;
      endedBy?: string;
      endedByName?: string;
    },
  ): { published: boolean; topic: string; payload: SessionStateMqttMessage } {
    const topic = sessionStateTopic(sessionId);
    const tsIso = opts.timestamp ?? new Date().toISOString();
    const tsMs = Date.parse(tsIso) || Date.now();

    const payload: SessionStateMqttMessage = {
      sessionId,
      status: opts.status,
      timestamp: tsIso,
      timestamp_ms: tsMs,
      ...(opts.status === 'active'
        ? {
            startedBy: opts.startedBy ?? 'auto',
            startedByName: opts.startedByName ?? opts.startedBy ?? 'auto',
          }
        : {
            endedBy: opts.endedBy ?? 'auto',
            endedByName: opts.endedByName ?? opts.endedBy ?? 'auto',
          }),
    };

    if (!this.connected || !this.socket || this.socket.destroyed) {
      this.log?.warn(
        { topic, status: opts.status },
        'Mosquitto client not connected; skipping session state publish',
      );
      return { published: false, topic, payload };
    }

    const pkt = encodeMqttPublish({
      protocolVersion: 4,
      topic,
      payload: JSON.stringify(payload),
      qos: 0,
      retain: false,
    });
    this.socket.write(pkt);
    return { published: true, topic, payload };
  }

  /**
   * Publishes a session scoreboard snapshot to `session/<sessionId>/scoreboard`
   * so MQTT subscribers (web, mobile, public share links) receive live updates.
   */
  publishSessionScoreboard(
    sessionId: string,
    scoreboard: SessionScoreboard,
  ): { published: boolean; topic: string } {
    const topic = sessionScoreboardTopic(sessionId);
    if (!this.connected || !this.socket || this.socket.destroyed) {
      this.log?.warn(
        { topic },
        'Mosquitto client not connected; skipping session scoreboard publish',
      );
      return { published: false, topic };
    }

    const pkt = encodeMqttPublish({
      protocolVersion: 4,
      topic,
      payload: JSON.stringify(scoreboard),
      qos: 0,
      retain: false,
    });
    this.socket.write(pkt);
    return { published: true, topic };
  }
}
