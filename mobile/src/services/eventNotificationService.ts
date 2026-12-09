import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, NativeModules, Platform } from 'react-native';
import type { TrackingSession } from '@tracking/shared';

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

function tryNativeOsNotification(title: string, body: string): void {
  // If a native Android/iOS notification bridge is linked, invoke it cleanly.
  const bridge = NativeModules.TrackingNotifications as
    | { showNotification?: (t: string, b: string) => void }
    | undefined;
  if (bridge?.showNotification) {
    bridge.showNotification(title, body);
  } else {
    // Structured diagnostic log for background notification delivery
    console.info(`[Notification][${Platform.OS}] ${title}: ${body}`);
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
    tryNativeOsNotification(record.title, record.body);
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
