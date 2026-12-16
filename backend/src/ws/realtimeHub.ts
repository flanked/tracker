import type { WebSocket } from '@fastify/websocket';
import type {
  GeofenceAlertEvent,
  PositionHistorySample,
  SessionScoreboard,
  TrackedDeviceSnapshot,
  TrackingSession,
  WsServerMessage,
} from '@tracking/shared';

interface ClientSubscription {
  socket: WebSocket;
  userId?: string;
  entityIds?: Set<string>;
  deviceIds?: Set<string>;
  sessionIds?: Set<string>;
  liveSessionId?: string;
  liveUserIds?: Set<string>;
}

export class RealtimeHub {
  private clients = new Map<WebSocket, ClientSubscription>();

  register(socket: WebSocket, userId?: string): void {
    this.clients.set(socket, { socket, userId });
    this.send(socket, {
      type: 'ready',
      serverTime: new Date().toISOString(),
    });
  }

  unregister(socket: WebSocket): void {
    this.clients.delete(socket);
  }

  updateSubscription(
    socket: WebSocket,
    entityIds?: string[],
    deviceIds?: string[],
    sessionIds?: string[],
  ): void {
    const sub = this.clients.get(socket);
    if (!sub) return;
    sub.entityIds = entityIds?.length ? new Set(entityIds) : undefined;
    sub.deviceIds = deviceIds?.length ? new Set(deviceIds) : undefined;
    sub.sessionIds = sessionIds?.length ? new Set(sessionIds) : undefined;
  }

  /**
   * Subscribes a socket to receive real-time latest tracking positions for up to 20
   * prioritized participants in an active session.
   */
  subscribeLiveSession(
    socket: WebSocket,
    sessionId: string,
    allowedUserIds?: string[],
  ): void {
    const sub = this.clients.get(socket);
    if (!sub) return;
    sub.liveSessionId = sessionId;
    sub.liveUserIds = allowedUserIds?.length
      ? new Set(allowedUserIds.slice(0, 20))
      : undefined;
    sub.sessionIds = new Set([sessionId]);
  }

  /**
   * Removes the socket's live latest-position subscription (e.g. when the user
   * scrubs the timeline slider to inspect an earlier timestamp).
   */
  unsubscribeLiveSession(socket: WebSocket, sessionId?: string): void {
    const sub = this.clients.get(socket);
    if (!sub) return;
    if (!sessionId || sub.liveSessionId === sessionId) {
      sub.liveSessionId = undefined;
      sub.liveUserIds = undefined;
    }
    if (sessionId && sub.sessionIds) {
      sub.sessionIds.delete(sessionId);
    } else {
      sub.sessionIds = new Set();
    }
  }

  broadcastPosition(snapshot: TrackedDeviceSnapshot): void {
    const message: WsServerMessage = {
      type: 'position:update',
      data: snapshot,
    };
    this.broadcastFiltered(snapshot.deviceId, snapshot.entityId, snapshot.sessionId, message);
  }

  broadcastSessionPosition(sessionId: string, sample: PositionHistorySample): void {
    const message: WsServerMessage = {
      type: 'session:position',
      sessionId,
      data: sample,
    };
    const serialized = JSON.stringify(message);
    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;

      if (sub.liveSessionId !== undefined) {
        if (sub.liveSessionId !== sessionId) continue;
        if (
          sub.liveUserIds &&
          sub.liveUserIds.size >= 20 &&
          sample.userId &&
          !sub.liveUserIds.has(sample.userId)
        ) {
          continue;
        }
        sub.socket.send(serialized);
        continue;
      }

      // Only sockets explicitly subscribed to this session receive session positions
      if (sub.sessionIds && sub.sessionIds.has(sessionId)) {
        sub.socket.send(serialized);
      }
    }
  }

  broadcastSessionStatus(session: TrackingSession): void {
    const message: WsServerMessage = {
      type: 'session:status',
      data: session,
    };
    const participantSet = new Set([session.ownerUserId, ...session.participantIds]);
    const serialized = JSON.stringify(message);
    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;
      const isParticipant = Boolean(sub.userId && participantSet.has(sub.userId));
      if (isParticipant || !sub.sessionIds || sub.sessionIds.has(session.id)) {
        sub.socket.send(serialized);
      }
    }
  }

  /**
   * Broadcasts collaborative scoreboard updates to every WebSocket client viewing
   * or collaborating on this session (Scoreboard links, Fan views, Kiosk displays,
   * Web Portal, and Mobile).
   */
  broadcastSessionScoreboard(
    sessionId: string,
    scoreboard: SessionScoreboard,
  ): void {
    const message: WsServerMessage = {
      type: 'session:scoreboard',
      sessionId,
      scoreboard,
    };
    const serialized = JSON.stringify(message);
    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;
      const isLiveTarget = sub.liveSessionId === sessionId;
      const isSubscribed = Boolean(sub.sessionIds?.has(sessionId));
      const isUnfiltered = sub.liveSessionId === undefined && !sub.sessionIds;
      if (isLiveTarget || isSubscribed || isUnfiltered) {
        sub.socket.send(serialized);
      }
    }
  }

  /**
   * Pushes an immediate session-start notification over WebSocket to all connected
   * participants of the session (and active subscribers) so their devices enable tracking.
   */
  notifySessionStarted(
    session: TrackingSession,
    triggeredByUserId: string,
    triggeredByName: string,
  ): void {
    const startMsg: WsServerMessage = {
      type: 'session:started',
      session,
      triggeredByUserId,
      triggeredByName,
    };
    const statusMsg: WsServerMessage = {
      type: 'session:status',
      data: session,
    };
    const participantSet = new Set([session.ownerUserId, ...session.participantIds]);
    const startSerialized = JSON.stringify(startMsg);
    const statusSerialized = JSON.stringify(statusMsg);

    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;
      const isParticipant = Boolean(sub.userId && participantSet.has(sub.userId));
      const isSubscribed = Boolean(sub.sessionIds?.has(session.id));
      if (isParticipant || isSubscribed) {
        sub.socket.send(startSerialized);
        sub.socket.send(statusSerialized);
      }
    }
  }

  /**
   * Pushes an immediate session-stop notification over WebSocket to all connected
   * participants (manual creator stop or scheduled end-time reached).
   */
  notifySessionStopped(
    session: TrackingSession,
    reason: 'manual' | 'scheduled_end',
    triggeredByName?: string,
  ): void {
    const stopMsg: WsServerMessage = {
      type: 'session:stopped',
      session,
      reason,
      triggeredByName,
    };
    const statusMsg: WsServerMessage = {
      type: 'session:status',
      data: session,
    };
    const participantSet = new Set([session.ownerUserId, ...session.participantIds]);
    const stopSerialized = JSON.stringify(stopMsg);
    const statusSerialized = JSON.stringify(statusMsg);

    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;
      const isParticipant = Boolean(sub.userId && participantSet.has(sub.userId));
      const isSubscribed = Boolean(sub.sessionIds?.has(session.id));
      if (isParticipant || isSubscribed) {
        sub.socket.send(stopSerialized);
        sub.socket.send(statusSerialized);
      }
    }
  }

  notifySessionDeleted(sessionId: string, participantIds: string[]): void {
    const msg: WsServerMessage = {
      type: 'session:deleted',
      sessionId,
    };
    const participantSet = new Set(participantIds);
    const serialized = JSON.stringify(msg);

    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;
      const isParticipant = Boolean(sub.userId && participantSet.has(sub.userId));
      const isSubscribed = Boolean(sub.sessionIds?.has(sessionId));
      if (isParticipant || isSubscribed) {
        sub.socket.send(serialized);
      }
    }
  }

  broadcastGeofenceAlert(alert: GeofenceAlertEvent): void {
    const message: WsServerMessage = {
      type: 'geofence:alert',
      data: alert,
    };
    this.broadcastFiltered(alert.deviceId, alert.entityId, undefined, message);
  }

  send(socket: WebSocket, message: WsServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  get connectionCount(): number {
    return this.clients.size;
  }

  private broadcastFiltered(
    deviceId: string,
    entityId: string,
    sessionId: string | undefined,
    message: WsServerMessage,
  ): void {
    const serialized = JSON.stringify(message);
    for (const sub of this.clients.values()) {
      if (sub.socket.readyState !== sub.socket.OPEN) continue;

      if (sub.sessionIds) {
        if (!sessionId || !sub.sessionIds.has(sessionId)) continue;
      }
      if (sub.deviceIds && !sub.deviceIds.has(deviceId)) continue;
      if (sub.entityIds && !sub.entityIds.has(entityId)) continue;

      sub.socket.send(serialized);
    }
  }
}
