import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, NativeModules, Platform } from 'react-native';
import {
  getSessionTrackingWindowStartMs,
  normalizeEarlyNotificationMinutes,
  type TrackingSession,
} from '@tracking/shared';

const NOTIFICATION_LOG_KEY = 'tracking.event_notifications.v1';

export interface EventNotificationRecord {
  id: string;
  kind: 'event_starting' | 'event_ended' | 'offline_synced';
  sessionId: string;
  title: string;
  body: string;
  dispatchedWhileBackgrounded: boolean;
  createdAt: string;
}

type NotificationListener = (record: EventNotificationRecord) => void;

const listeners = new Set<NotificationListener>();

export function subscribeEventNotifications(
  listener: NotificationListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isAppBackgrounded(): boolean {
  const state = AppState.currentState;
  return state === 'background' || state === 'inactive';
}

async function persistNotification(record: EventNotificationRecord): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(NOTIFICATION_LOG_KEY);
    const existing = raw ? (JSON.parse(raw) as EventNotificationRecord[]) : [];
    const next = [record, ...existing].slice(0, 30);
    await AsyncStorage.setItem(NOTIFICATION_LOG_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

interface TrackingNotificationsNativeBridge {
  showNotification?: (title: string, body: string, sessionId?: string | null) => void;
  scheduleEventNotification?: (
    sessionId: string,
    triggerAtMs: number,
    title: string,
    body: string,
  ) => void;
  cancelEventNotification?: (sessionId: string) => void;
}

const scheduledSessionIds = new Set<string>();

function getNativeNotificationBridge(): TrackingNotificationsNativeBridge | undefined {
  return NativeModules.TrackingNotifications as
    | TrackingNotificationsNativeBridge
    | undefined;
}

function tryNativeOsNotification(title: string, body: string, sessionId?: string): void {
  const bridge = getNativeNotificationBridge();
  if (bridge?.showNotification) {
    bridge.showNotification(title, body, sessionId ?? null);
  } else {
    console.info(`[Notification][${Platform.OS}] ${title}: ${body}`);
  }
}

/**
 * Schedules OS-level local notifications for upcoming events the user is a
 * participant in (at `scheduledStartAt - earlyNotificationMinutes`, or at
 * `scheduledStartAt`). Tapping the notification opens the app to that session
 * and starts tracking, allowing sockets to stay closed while backgrounded.
 */
export function syncScheduledEventNotifications(
  sessions: TrackingSession[],
  userId: string,
): void {
  const bridge = getNativeNotificationBridge();
  if (!bridge?.scheduleEventNotification) return;

  const nowMs = Date.now();
  const nextActiveIds = new Set<string>();

  for (const s of sessions) {
    if (s.status !== 'scheduled' || !s.scheduledStartAt) continue;
    if (!s.participantIds.includes(userId)) continue;

    const triggerAtMs = getSessionTrackingWindowStartMs(s);
    if (!triggerAtMs || triggerAtMs <= nowMs) continue;

    nextActiveIds.add(s.id);
    const earlyMin = normalizeEarlyNotificationMinutes(s.earlyNotificationMinutes);
    const gameTimeStr = new Date(s.scheduledStartAt).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    const title =
      earlyMin > 0
        ? `${s.locationName} starts in ${earlyMin} min`
        : `${s.locationName} is starting`;
    const body =
      earlyMin > 0
        ? `Tap to open and start early tracking (game starts at ${gameTimeStr}).`
        : `Tap to open Tracking and begin recording.`;

    try {
      bridge.scheduleEventNotification(s.id, triggerAtMs, title, body);
    } catch {
      // Ignore alarm scheduling error
    }
  }

  for (const oldId of Array.from(scheduledSessionIds)) {
    if (!nextActiveIds.has(oldId)) {
      try {
        bridge.cancelEventNotification?.(oldId);
      } catch {
        // ignore
      }
      scheduledSessionIds.delete(oldId);
    }
  }
  for (const id of nextActiveIds) {
    scheduledSessionIds.add(id);
  }
}

export async function dispatchEventNotification(input: {
  kind: EventNotificationRecord['kind'];
  sessionId: string;
  title: string;
  body: string;
}): Promise<EventNotificationRecord> {
  const backgrounded = isAppBackgrounded();
  const record: EventNotificationRecord = {
    id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: input.kind,
    sessionId: input.sessionId,
    title: input.title,
    body: input.body,
    dispatchedWhileBackgrounded: backgrounded,
    createdAt: new Date().toISOString(),
  };

  if (backgrounded) {
    tryNativeOsNotification(record.title, record.body, record.sessionId);
  }

  await persistNotification(record);
  for (const listener of listeners) {
    listener(record);
  }
  return record;
}

export async function notifyEventStarting(opts: {
  session: TrackingSession;
  autoStarted: boolean;
  triggeredByName?: string;
}): Promise<EventNotificationRecord> {
  const actor = opts.triggeredByName ? ` (${opts.triggeredByName})` : '';
  const body = opts.autoStarted
    ? `"${opts.session.locationName}" is starting${actor}. High-frequency tracking started automatically.`
    : `"${opts.session.locationName}" is starting${actor}. Open Tracking to start recording.`;
  return dispatchEventNotification({
    kind: 'event_starting',
    sessionId: opts.session.id,
    title: 'Event Starting',
    body,
  });
}

export async function notifyEventEnded(opts: {
  session: TrackingSession;
  reason: 'manual' | 'scheduled_end';
}): Promise<EventNotificationRecord> {
  const body =
    opts.reason === 'scheduled_end'
      ? `"${opts.session.locationName}" reached its scheduled end time. Tracking stopped and returned to low-frequency mode.`
      : `"${opts.session.locationName}" has ended. Tracking stopped and returned to low-frequency mode.`;
  return dispatchEventNotification({
    kind: 'event_ended',
    sessionId: opts.session.id,
    title: 'Event Ended',
    body,
  });
}
