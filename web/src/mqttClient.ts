import {
  computeRetryBackoffMs,
  decodeMqtt311ControlPackets,
  encodeMqtt311Connect,
  encodeMqtt311Disconnect,
  encodeMqtt311PingReq,
  encodeMqtt311Publish,
  encodeMqtt311Subscribe,
  encodeMqtt311Unsubscribe,
  MQTT_RETRY_INITIAL_MS,
  MQTT_RETRY_MAX_MS,
  parseSessionScoreboardMqttMessage,
  parseSessionScoreboardTopic,
  parseSessionStateMqttMessage,
  parseSessionStateTopic,
  sessionScoreboardTopic,
  sessionStateTopic,
  type SessionScoreboard,
  type SessionStateMqttMessage,
} from '@tracking/shared';

/**
 * Browser MQTT 3.1.1 over WebSocket client (`/mqtt`) for:
 * - Subscribing to QoS 0 `session/<sessionId>/state` lifecycle updates
 * - Subscribing to `session/<sessionId>/scoreboard` live scorebug updates
 * - Publishing scorebug/scoreboard updates to `session/<sessionId>/scoreboard`
 * Supports both authenticated users and anonymous public shared-link viewers.
 */
export class WebMqttSessionStateClient {
  private ws: WebSocket | null = null;
  private connected = false;
  private connecting = false;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private keepAliveTimer: number | null = null;
  private awaitingPingResp = false;
  private nextPacketId = 1;
  private lifecycleBound = false;

  private readonly handleBrowserOnline = () => {
    if (this.stopped || this.isConnected || this.connecting) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.openSocket();
  };

  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      this.handleBrowserOnline();
    }
  };

  private currentUrl = '';
  private currentUserId = '';
  private currentToken = '';
  private desiredSessionIds = new Set<string>();
  private activeSubscribedSessionIds = new Set<string>();
  private desiredScoreboardSessionIds = new Set<string>();
  private activeSubscribedScoreboardSessionIds = new Set<string>();
  private onStatusChange?: (connected: boolean) => void;
  private onSessionState?: (msg: SessionStateMqttMessage) => void;
  private onSessionScoreboard?: (sessionId: string, scoreboard: SessionScoreboard) => void;

  get isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(opts: {
    url: string;
    userId?: string;
    authToken?: string;
    onStatusChange?: (connected: boolean) => void;
    onSessionState?: (msg: SessionStateMqttMessage) => void;
    onSessionScoreboard?: (sessionId: string, scoreboard: SessionScoreboard) => void;
  }): void {
    this.disconnect();
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.currentUrl = opts.url;
    this.currentUserId = opts.userId ?? '';
    this.currentToken = opts.authToken ?? '';
    this.onStatusChange = opts.onStatusChange;
    this.onSessionState = opts.onSessionState;
    this.onSessionScoreboard = opts.onSessionScoreboard;
    if (!this.lifecycleBound && typeof window !== 'undefined') {
      window.addEventListener('online', this.handleBrowserOnline);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.lifecycleBound = true;
    }
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.connected = false;
    this.connecting = false;
    this.awaitingPingResp = false;
    this.activeSubscribedSessionIds.clear();
    this.activeSubscribedScoreboardSessionIds.clear();
    if (this.lifecycleBound && typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleBrowserOnline);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.lifecycleBound = false;
    }
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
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

  syncSessionStateSubscriptions(sessionIds: string[]): void {
    const nextDesired = new Set(
      sessionIds.map((id) => id.trim()).filter(Boolean),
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
        this.ws.send(
          encodeMqtt311Subscribe({
            packetId: this.allocatePacketId(),
            topics: toSubscribe.map((id) => ({
              topic: sessionStateTopic(id),
              qos: 0,
            })),
          }),
        );
        for (const id of toSubscribe) {
          this.activeSubscribedSessionIds.add(id);
        }
      } catch {
        // will retry on reconnect
      }
    }

    if (toUnsubscribe.length > 0) {
      try {
        this.ws.send(
          encodeMqtt311Unsubscribe({
            packetId: this.allocatePacketId(),
            topics: toUnsubscribe.map((id) => sessionStateTopic(id)),
          }),
        );
        for (const id of toUnsubscribe) {
          this.activeSubscribedSessionIds.delete(id);
        }
      } catch {
        // ignore
      }
    }
  }

  syncScoreboardSubscriptions(sessionIds: string[]): void {
    const nextDesired = new Set(
      sessionIds.map((id) => id.trim()).filter(Boolean),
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
    if (!this.isConnected || !this.ws) return;

    if (toSubscribe.length > 0) {
      try {
        this.ws.send(
          encodeMqtt311Subscribe({
            packetId: this.allocatePacketId(),
            topics: toSubscribe.map((id) => ({
              topic: sessionScoreboardTopic(id),
              qos: 0,
            })),
          }),
        );
        for (const id of toSubscribe) {
          this.activeSubscribedScoreboardSessionIds.add(id);
        }
      } catch {
        // will retry on reconnect
      }
    }

    if (toUnsubscribe.length > 0) {
      try {
        this.ws.send(
          encodeMqtt311Unsubscribe({
            packetId: this.allocatePacketId(),
            topics: toUnsubscribe.map((id) => sessionScoreboardTopic(id)),
          }),
        );
        for (const id of toUnsubscribe) {
          this.activeSubscribedScoreboardSessionIds.delete(id);
        }
      } catch {
        // ignore
      }
    }
  }

  publishSessionScoreboard(
    sessionId: string,
    scoreboard: SessionScoreboard,
  ): boolean {
    if (!this.isConnected || !this.ws) return false;
    try {
      const pkt = encodeMqtt311Publish({
        topic: sessionScoreboardTopic(sessionId),
        payload: JSON.stringify(scoreboard),
        qos: 1,
        packetId: this.allocatePacketId(),
      });
      this.ws.send(pkt);
      return true;
    } catch {
      return false;
    }
  }

  private allocatePacketId(): number {
    const pid = this.nextPacketId;
    this.nextPacketId = pid >= 65535 ? 1 : pid + 1;
    return pid;
  }

  private flushSessionSubscriptions(): void {
    this.activeSubscribedSessionIds.clear();
    this.activeSubscribedScoreboardSessionIds.clear();
    if (!this.isConnected || !this.ws) return;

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
      this.ws.send(
        encodeMqtt311Subscribe({
          packetId: this.allocatePacketId(),
          topics,
        }),
      );
      for (const id of stateIds) {
        this.activeSubscribedSessionIds.add(id);
      }
      for (const id of sbIds) {
        this.activeSubscribedScoreboardSessionIds.add(id);
      }
    } catch {
      // retry on reconnect
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    this.reconnectAttempt += 1;
    const delayMs = computeRetryBackoffMs(
      this.reconnectAttempt,
      MQTT_RETRY_INITIAL_MS,
      MQTT_RETRY_MAX_MS,
    );
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delayMs);
  }

  private openSocket(): void {
    if (this.stopped || !this.currentUrl || this.connecting) return;
    this.connecting = true;
    try {
      const sock = new WebSocket(this.currentUrl, ['mqtt']);
      sock.binaryType = 'arraybuffer';
      this.ws = sock;

      sock.onopen = () => {
        const clientTag = this.currentUserId
          ? `web-${this.currentUserId}`
          : `web-share-${Math.random().toString(36).slice(2, 8)}`;
        sock.send(
          encodeMqtt311Connect({
            clientId: `${clientTag}-${Date.now() % 100000}`,
            username: this.currentUserId || undefined,
            password: this.currentToken || undefined,
            keepAliveSeconds: 30,
            cleanSession: true,
          }),
        );
      };

      sock.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        const decoded = decodeMqtt311ControlPackets(new Uint8Array(ev.data));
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
      };

      const handleDrop = () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.activeSubscribedSessionIds.clear();
        this.activeSubscribedScoreboardSessionIds.clear();
        if (this.keepAliveTimer !== null) {
          window.clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (this.ws === sock) {
          this.ws = null;
        }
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
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
    }
    this.awaitingPingResp = false;
    this.keepAliveTimer = window.setInterval(() => {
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
}
