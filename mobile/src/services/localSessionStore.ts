import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  isSessionEnded,
  toGeoJsonPoint,
  type PositionHistorySample,
  type TelemetryIngestPayload,
  type TrackingSession,
  type UserProfile,
} from '@tracking/shared';

import type { EndpointConfig } from '../config/env';

const AUTH_KEY = 'tracking.auth.v1';
const ENDPOINT_CONFIG_KEY = 'tracking.endpoint_config.v1';
const LOCAL_SESSIONS_KEY = 'tracking.local_sessions.v1';
const LOCAL_SYNC_META_KEY = 'tracking.local_sync_meta.v1';
const LOCAL_SAMPLES_PREFIX = 'tracking.local_samples.v1.';
const USER_WIDGET_MINIMIZED_KEY = 'tracking.user_widget_minimized.v1';

export interface StoredAuthState {
  token: string;
  user: UserProfile;
}

export interface LocalSessionSyncMeta {
  sessionId: string;
  syncStatus: 'synced' | 'pending_upload';
  uploadedSampleCount: number;
  lastAckedTimestampMs?: number;
  pendingStop?: boolean;
  remoteSessionId?: string;
  lastError?: string;
  updatedAt: string;
}

export interface PendingLocalSessionUpload {
  session: TrackingSession;
  meta: LocalSessionSyncMeta;
  samples: PositionHistorySample[];
}

export async function loadUserWidgetMinimized(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(USER_WIDGET_MINIMIZED_KEY);
    return raw === 'true';
  } catch {
    return false;
  }
}

export async function saveUserWidgetMinimized(minimized: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(
      USER_WIDGET_MINIMIZED_KEY,
      minimized ? 'true' : 'false',
    );
  } catch {
    // Ignore storage errors
  }
}

export async function loadStoredAuth(): Promise<StoredAuthState | null> {
  const raw = await AsyncStorage.getItem(AUTH_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredAuthState;
  } catch {
    return null;
  }
}

export async function saveStoredAuth(state: StoredAuthState | null): Promise<void> {
  if (!state) {
    await AsyncStorage.removeItem(AUTH_KEY);
    return;
  }
  await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(state));
}

export async function loadStoredEndpointConfig(): Promise<EndpointConfig | null> {
  const raw = await AsyncStorage.getItem(ENDPOINT_CONFIG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EndpointConfig>;
    if (!parsed.apiBaseUrl || !parsed.wsUrl) return null;
    return {
      apiBaseUrl: String(parsed.apiBaseUrl),
      wsUrl: String(parsed.wsUrl),
      mqttWsUrl: typeof parsed.mqttWsUrl === 'string' ? parsed.mqttWsUrl : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return null;
  }
}

export async function saveStoredEndpointConfig(
  config: EndpointConfig | null,
): Promise<void> {
  if (!config) {
    await AsyncStorage.removeItem(ENDPOINT_CONFIG_KEY);
    return;
  }
  await AsyncStorage.setItem(ENDPOINT_CONFIG_KEY, JSON.stringify(config));
}

export async function loadLocalSessions(): Promise<TrackingSession[]> {
  const raw = await AsyncStorage.getItem(LOCAL_SESSIONS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as TrackingSession[];
  } catch {
    return [];
  }
}

export async function loadLocalSyncMetaMap(): Promise<
  Record<string, LocalSessionSyncMeta>
> {
  const raw = await AsyncStorage.getItem(LOCAL_SYNC_META_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, LocalSessionSyncMeta>;
  } catch {
    return {};
  }
}

async function writeLocalSyncMetaMap(
  map: Record<string, LocalSessionSyncMeta>,
): Promise<void> {
  await AsyncStorage.setItem(LOCAL_SYNC_META_KEY, JSON.stringify(map));
}

export async function updateLocalSyncMeta(
  sessionId: string,
  patch: Partial<LocalSessionSyncMeta>,
): Promise<void> {
  const map = await loadLocalSyncMetaMap();
  const prev: LocalSessionSyncMeta = map[sessionId] ?? {
    sessionId,
    syncStatus: 'synced',
    uploadedSampleCount: 0,
    updatedAt: new Date().toISOString(),
  };
  map[sessionId] = {
    ...prev,
    ...patch,
    sessionId,
    updatedAt: new Date().toISOString(),
  };
  await writeLocalSyncMetaMap(map);
}

export async function saveLocalSession(
  session: TrackingSession,
  syncPatch?: Partial<LocalSessionSyncMeta>,
): Promise<void> {
  const current = await loadLocalSessions();
  const next = [session, ...current.filter((s) => s.id !== session.id)].slice(0, 150);
  await AsyncStorage.setItem(LOCAL_SESSIONS_KEY, JSON.stringify(next));
  if (syncPatch) {
    await updateLocalSyncMeta(session.id, syncPatch);
  }
}

export async function loadLocalSamples(
  sessionId: string,
): Promise<PositionHistorySample[]> {
  const raw = await AsyncStorage.getItem(`${LOCAL_SAMPLES_PREFIX}${sessionId}`);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as PositionHistorySample[];
  } catch {
    return [];
  }
}

export async function appendLocalSamples(
  sessionId: string,
  payloads: TelemetryIngestPayload[],
): Promise<PositionHistorySample[]> {
  const existing = await loadLocalSamples(sessionId);
  const converted: PositionHistorySample[] = payloads.map((p, i) => ({
    id: `local-${Date.now()}-${i}`,
    sessionId,
    userId: p.userId,
    userDisplayName: p.userDisplayName,
    deviceId: p.deviceId,
    deviceName: p.deviceName,
    entityId: p.entityId ?? p.deviceId,
    sourceType: p.sourceType,
    source:
      p.source ??
      (p.metadata?.kalmanFiltered === true || p.metadata?.kalmanInterpolated === true
        ? 'kf'
        : undefined),
    protocol: p.protocol,
    location: toGeoJsonPoint(p.latitude, p.longitude),
    altitudeMeters: p.altitudeMeters,
    x: p.x,
    y: p.y,
    z: p.z,
    accuracyMeters: p.accuracyMeters,
    speedMetersPerSec: p.speedMetersPerSec,
    headingDegrees: p.headingDegrees,
    satellites: p.satellites,
    hdop: p.hdop,
    recordedAt: p.recordedAt ?? new Date().toISOString(),
  }));

  const merged = [...existing, ...converted];
  await AsyncStorage.setItem(
    `${LOCAL_SAMPLES_PREFIX}${sessionId}`,
    JSON.stringify(merged),
  );
  return merged;
}

/**
 * Returns locally stored sessions that have started and ended (`status === 'stopped'`)
 * and have not yet been completely uploaded to the backend.
 */
export async function getPendingCompletedLocalSessions(): Promise<
  PendingLocalSessionUpload[]
> {
  const [sessions, metaMap] = await Promise.all([
    loadLocalSessions(),
    loadLocalSyncMetaMap(),
  ]);

  const pending: PendingLocalSessionUpload[] = [];
  for (const session of sessions) {
    if (!isSessionEnded(session.status) || session.status === 'completed') continue;
    const meta = metaMap[session.id];
    const samples = await loadLocalSamples(session.id);
    const uploadedCount = meta?.uploadedSampleCount ?? 0;
    const isOfflineCreated = session.id.startsWith('local-');
    const needsUpload =
      isOfflineCreated ||
      session.status === 'finished' ||
      meta?.syncStatus === 'pending_upload' ||
      Boolean(meta?.pendingStop) ||
      samples.length > uploadedCount;

    if (needsUpload) {
      pending.push({
        session,
        meta: meta ?? {
          sessionId: session.id,
          syncStatus: 'pending_upload',
          uploadedSampleCount: 0,
          updatedAt: session.updatedAt,
        },
        samples,
      });
    }
  }
  return pending;
}

/**
 * Replaces an offline-created `local-...` session record with the newly synced
 * backend session ID so local history matches the server without duplicates.
 */
export async function promoteLocalSessionToRemote(
  localId: string,
  remoteSession: TrackingSession,
  totalUploadedSamples: number,
): Promise<void> {
  const [sessions, metaMap, localSamples] = await Promise.all([
    loadLocalSessions(),
    loadLocalSyncMetaMap(),
    loadLocalSamples(localId),
  ]);

  const nextSessions = [
    remoteSession,
    ...sessions.filter((s) => s.id !== localId && s.id !== remoteSession.id),
  ].slice(0, 150);
  await AsyncStorage.setItem(LOCAL_SESSIONS_KEY, JSON.stringify(nextSessions));

  if (localSamples.length > 0) {
    const rewritten = localSamples.map((s) => ({
      ...s,
      sessionId: remoteSession.id,
    }));
    await AsyncStorage.setItem(
      `${LOCAL_SAMPLES_PREFIX}${remoteSession.id}`,
      JSON.stringify(rewritten),
    );
    await AsyncStorage.removeItem(`${LOCAL_SAMPLES_PREFIX}${localId}`);
  }

  delete metaMap[localId];
  metaMap[remoteSession.id] = {
    sessionId: remoteSession.id,
    syncStatus: 'synced',
    uploadedSampleCount: totalUploadedSamples,
    pendingStop: false,
    remoteSessionId: remoteSession.id,
    updatedAt: new Date().toISOString(),
  };
  await writeLocalSyncMetaMap(metaMap);
}

/**
 * Removes a deleted event and all locally cached tracking samples for it.
 */
export async function removeLocalSession(sessionId: string): Promise<void> {
  const [sessions, metaMap] = await Promise.all([
    loadLocalSessions(),
    loadLocalSyncMetaMap(),
  ]);
  const next = sessions.filter((s) => s.id !== sessionId);
  await AsyncStorage.setItem(LOCAL_SESSIONS_KEY, JSON.stringify(next));
  await AsyncStorage.removeItem(`${LOCAL_SAMPLES_PREFIX}${sessionId}`);
  if (metaMap[sessionId]) {
    delete metaMap[sessionId];
    await writeLocalSyncMetaMap(metaMap);
  }
}
