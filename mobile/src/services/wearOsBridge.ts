import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { TelemetryIngestPayload, TrackingSession, UserProfile } from '@tracking/shared';

export interface WatchSchedulePayload {
  backendBaseUrl: string;
  mqttWsUrl?: string;
  authToken: string | null;
  user: {
    id: string;
    displayName: string;
    email: string;
  };
  events: Array<{
    id: string;
    locationName: string;
    activityType: string;
    status: string;
    scheduledStartAt?: string;
    scheduledEndAt?: string;
    startedAt: string;
    endedAt?: string;
    ownerUserId?: string;
    ownerDisplayName: string;
    isHost?: boolean;
  }>;
  syncedAt: string;
}

export interface WatchIncomingMessage {
  path: string;
  payloadJson: string;
  transport: 'wearable_bt' | 'emulator_bt_bridge';
}

export interface WatchConnectionState {
  connected: boolean;
  nodeName: string;
  transport: string;
}

interface WearOsNativeModule {
  isSupported?: () => Promise<boolean>;
  requestWatchSync?: (sampleRateHz?: number) => Promise<void>;
  syncScheduleToWatch?: (scheduleJson: string) => Promise<boolean>;
  sendResponseToWatch?: (path: string, payloadJson: string) => Promise<boolean>;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

const WearOsModule = NativeModules.WearOsTrackingBridge as WearOsNativeModule | undefined;

export function subscribeWearOsRelay(
  onTelemetry: (payload: TelemetryIngestPayload) => void,
  handlers?: {
    onWatchMessage?: (msg: WatchIncomingMessage) => void;
    onConnectionChange?: (state: WatchConnectionState) => void;
  },
): () => void {
  if (Platform.OS !== 'android' || !WearOsModule) {
    return () => {};
  }

  const emitter = new NativeEventEmitter(WearOsModule as never);
  const subs: Array<{ remove: () => void }> = [];

  subs.push(
    emitter.addListener('wearOsLocationUpdate', (event: TelemetryIngestPayload) => {
      onTelemetry({
        ...event,
        sourceType: 'wear_os',
        protocol: 'wearable_data_layer',
        entityKind: event.entityKind ?? 'person',
      });
    }),
  );

  subs.push(
    emitter.addListener('wearOsWatchMessage', (msg: WatchIncomingMessage) => {
      if (msg.path === '/tracking/location') {
        try {
          const parsed = JSON.parse(msg.payloadJson) as TelemetryIngestPayload;
          onTelemetry({
            ...parsed,
            sourceType: 'wear_os',
            protocol: 'wearable_data_layer',
            entityKind: parsed.entityKind ?? 'person',
          });
        } catch {
          // ignore malformed payload
        }
      }
      handlers?.onWatchMessage?.(msg);
    }),
  );

  subs.push(
    emitter.addListener('wearOsConnectionState', (state: WatchConnectionState) => {
      handlers?.onConnectionChange?.(state);
    }),
  );

  return () => {
    for (const s of subs) s.remove();
  };
}

export async function syncScheduleToWearOsWatch(
  sessions: TrackingSession[],
  user: UserProfile,
  backendBaseUrl: string,
  authToken: string | null,
  mqttWsUrl?: string,
): Promise<boolean> {
  if (Platform.OS !== 'android' || !WearOsModule?.syncScheduleToWatch) {
    return false;
  }
  const payload: WatchSchedulePayload = {
    backendBaseUrl,
    mqttWsUrl,
    authToken,
    user: {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
    },
    events: sessions.map((s) => ({
      id: s.id,
      locationName: s.locationName,
      activityType: s.activityType,
      status: s.status,
      scheduledStartAt: s.scheduledStartAt,
      scheduledEndAt: s.scheduledEndAt,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      ownerUserId: s.ownerUserId,
      ownerDisplayName: s.ownerDisplayName,
      isHost: s.ownerUserId === user.id,
    })),
    syncedAt: new Date().toISOString(),
  };
  try {
    return await WearOsModule.syncScheduleToWatch(JSON.stringify(payload));
  } catch {
    return false;
  }
}

export async function sendResponseToWearOsWatch(
  path: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  if (Platform.OS !== 'android' || !WearOsModule?.sendResponseToWatch) {
    return false;
  }
  try {
    return await WearOsModule.sendResponseToWatch(path, JSON.stringify(data));
  } catch {
    return false;
  }
}

export function isWearOsNativeBridgeAvailable(): boolean {
  return Platform.OS === 'android' && Boolean(WearOsModule);
}

export function getWearOsTransportMode(): string {
  if (Platform.OS === 'android') {
    return WearOsModule
      ? 'Bluetooth Wearable Data Layer + LTE Direct'
      : 'Wear OS Companion App (Direct + Relay)';
  }
  return 'Not supported on iOS (use Apple Watch or BLE GNSS)';
}
