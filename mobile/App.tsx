import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import {
  filterSessionsByScope,
  getPastSessionsOrdered,
  getSessionTrackingWindowStartMs,
  getUpcomingSessionsOrdered,
  getUserInitials,
  GpsKalmanInterpolator,
  hasActiveScoreboard,
  IMU_FUSION_TARGET_HZ,
  isSessionEnded,
  isSessionScheduledForToday,
  isSuperuser,
  isUserPartOfSession,
  KALMAN_INTERPOLATION_TARGET_HZ,
  resolveActiveTrackingDevice,
  resolveEffectiveUpdateRate,
  shouldUseKalmanInterpolation,
  WATCH_NATIVE_GPS_MAX_RATE_HZ,
  type ActiveDeviceMetadata,
  type ActivityType,
  type DeviceProfile,
  type DeviceProfileWithTokenResponse,
  type DeviceSourceType,
  type EarlyNotificationMinutes,
  type FollowedUserEventsResponse,
  type InviteFriendResponse,
  type PreferredTrackingDevice,
  type RegisterRequest,
  type RevokeDeviceTokenResponse,
  type SessionDetailResponse,
  type SessionFeedQuery,
  type SessionFeedResponse,
  type SessionFilterScope,
  type SessionStateMqttMessage,
  type SocialUserSummary,
  type TelemetryIngestPayload,
  type TrackingRateMode,
  type TrackingSession,
  type UpdateProfileRequest,
  type UpdateSessionRequest,
  type UserProfile,
} from '@tracking/shared';
import {
  buildEndpointConfigFromHost,
  DEFAULT_ENDPOINT_CONFIG,
  DEV_AUTO_LOGIN_CONFIG,
  IS_PRODUCTION_BUILD,
  type EndpointConfig,
} from './src/config/env';
import {
  BleGpsService,
  type DiscoveredBleDevice,
} from './src/services/bleGpsService';
import {
  GpsBleFallbackController,
  type SignalFallbackStatus,
} from './src/services/gpsBleFallbackController';
import {
  isWearOsNativeBridgeAvailable,
  sendResponseToWearOsWatch,
  subscribeWearOsRelay,
  syncScheduleToWearOsWatch,
} from './src/services/wearOsBridge';
import { ImuSensorService } from './src/services/imuSensorService';
import {
  isAppleWatchBridgeAvailable,
  subscribeAppleWatchRelay,
} from './src/services/appleWatchBridge';
import { PhoneLocationService } from './src/services/phoneLocationService';
import {
  appendLocalSamples,
  getPendingCompletedLocalSessions,
  loadLocalSamples,
  loadLocalSessions,
  loadStoredAuth,
  loadStoredEndpointConfig,
  loadUserWidgetMinimized,
  promoteLocalSessionToRemote,
  removeLocalSession,
  saveLocalSession,
  saveStoredAuth,
  saveStoredEndpointConfig,
  saveUserWidgetMinimized,
  updateLocalSyncMeta,
} from './src/services/localSessionStore';
import {
  dispatchEventNotification,
  isAppBackgrounded,
  notifyEventEnded,
  notifyEventStarting,
  subscribeEventNotifications,
  syncScheduledEventNotifications,
  type EventNotificationRecord,
} from './src/services/eventNotificationService';
import { TrackingClient } from './src/services/trackingClient';
import {
  MobileMqttTrackingClient,
  resolveMobileMqttTransportCandidates,
  resolveMobileMqttWsUrl,
} from './src/services/mqttTrackingClient';
import { mobileSqliteTrackStore } from './src/services/sqliteTrackStore';
import {
  TrackingFifoManager,
  type TrackingFifoState,
} from './src/services/trackingFifoManager';
import { LoginPanel } from './src/components/LoginPanel';
import { TrackControlPanel } from './src/components/TrackControlPanel';
import { EventsFeedPanel } from './src/components/EventsFeedPanel';
import { SessionMapPanel } from './src/components/SessionMapPanel';
import { DeviceScannerPanel } from './src/components/DeviceScannerPanel';
import { SettingsPanel } from './src/components/SettingsPanel';
import { ProfileSettingsModal } from './src/components/ProfileSettingsModal';
import { EditEventModal } from './src/components/EditEventModal';
import { FollowedUserEventsModal } from './src/components/FollowedUserEventsModal';

type TabKey = 'events' | 'track' | 'devices' | 'settings';

function parseInviteToken(rawUrlOrToken: string): string | null {
  const trimmed = rawUrlOrToken.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/join\/([^/?#]+)/);
  if (match) return decodeURIComponent(match[1]);
  return trimmed;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('events');
  const [feedRefreshKey, setFeedRefreshKey] = useState(0);
  const [starOverrides, setStarOverrides] = useState<
    Record<string, { starred: boolean; tags?: string[] }>
  >({});
  const [config, setConfig] = useState<EndpointConfig>(DEFAULT_ENDPOINT_CONFIG);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [rememberedSession, setRememberedSession] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [showServerSetupOnAuth, setShowServerSetupOnAuth] = useState(false);
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(null);
  const authTokenRef = useRef<string | null>(null);
  const authBootstrappedRef = useRef(false);

  const [wsConnected, setWsConnected] = useState(false);
  const [healthStatus, setHealthStatus] = useState('Not checked');

  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<TrackingSession | null>(
    null,
  );
  const [sessionFilterScope, setSessionFilterScope] =
    useState<SessionFilterScope>('all');
  const [followedModalVisible, setFollowedModalVisible] = useState(false);
  const [followedUserEvents, setFollowedUserEvents] =
    useState<FollowedUserEventsResponse | null>(null);
  const [followedEventsLoading, setFollowedEventsLoading] = useState(false);
  const [followedEventsError, setFollowedEventsError] = useState<string | null>(
    null,
  );
  const [simulatorOverride, setSimulatorOverride] = useState(false);
  const [manualSourceOverride, setManualSourceOverride] =
    useState<PreferredTrackingDevice | null>(null);
  const [wearOsAttached, setWearOsAttached] = useState(() =>
    isWearOsNativeBridgeAvailable(),
  );
  const [appleWatchAttached, setAppleWatchAttached] = useState(() =>
    isAppleWatchBridgeAvailable(),
  );

  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [following, setFollowing] = useState<SocialUserSummary[]>([]);
  const [followers, setFollowers] = useState<SocialUserSummary[]>([]);
  const [deviceProfiles, setDeviceProfiles] = useState<DeviceProfile[]>([]);
  const [activeSession, setActiveSession] = useState<TrackingSession | null>(null);
  const [locallyStoppedSessions, setLocallyStoppedSessions] = useState<
    Record<string, TrackingSession>
  >({});
  const [userWidgetMinimized, setUserWidgetMinimized] = useState<boolean>(false);
  const [trackingRateMode, setTrackingRateMode] =
    useState<TrackingRateMode>('normal_low_frequency');
  const [pendingUploadCount, setPendingUploadCount] = useState(0);
  const [syncStatusMessage, setSyncStatusMessage] = useState<string | null>(null);
  const [eventBanner, setEventBanner] = useState<EventNotificationRecord | null>(
    null,
  );
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<SessionDetailResponse | null>(null);
  const [isLiveMode, setIsLiveMode] = useState(false);
  const [localSampleCount, setLocalSampleCount] = useState(0);
  const [lastSample, setLastSample] = useState<TelemetryIngestPayload | null>(null);

  const [scanning, setScanning] = useState(false);
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredBleDevice[]>([]);
  const [connectedBleDevice, setConnectedBleDevice] = useState<{
    deviceId: string;
    deviceName: string;
  } | null>(null);
  const [bleError, setBleError] = useState<string | null>(null);
  const fallbackCtrlRef = useRef<GpsBleFallbackController>(
    new GpsBleFallbackController(),
  );
  const lastFallbackScanMsRef = useRef<number>(0);
  const [signalStatus, setSignalStatus] = useState<SignalFallbackStatus>(() =>
    fallbackCtrlRef.current.evaluateStatus(),
  );

  const connectedBleId = connectedBleDevice?.deviceId ?? null;

  useEffect(() => {
    const forceBle =
      manualSourceOverride === 'ble_gnss' ||
      (!manualSourceOverride && user?.preferredTrackingDevice === 'ble_gnss');
    fallbackCtrlRef.current.setForceBleOnly(forceBle);
    const next = fallbackCtrlRef.current.setBleConnected(Boolean(connectedBleDevice));
    setSignalStatus(next);
  }, [connectedBleDevice, manualSourceOverride, user?.preferredTrackingDevice]);

  const resolvedTracking = useMemo(() => {
    const ratePref = user?.preferredUpdateRate ?? 'auto';
    if (simulatorOverride) {
      const rateInfo = resolveEffectiveUpdateRate(ratePref, 'simulator');
      return {
        device: {
          deviceId: 'sim-ble-gnss-01',
          deviceName: 'Sim BLE GNSS (NMEA)',
          sourceType: 'simulator' as const,
          protocol: 'simulator' as const,
          sampleRateHz: rateInfo.sampleRateHz,
        },
        resolutionNote: 'Manual → GPS Simulator',
        sampleRateHz: rateInfo.sampleRateHz,
        sensorRateHz: rateInfo.sensorRateHz,
        kalmanInterpolationEnabled: rateInfo.kalmanInterpolationEnabled,
        rateResolutionNote: rateInfo.rateNote,
      };
    }

    const preference: PreferredTrackingDevice =
      manualSourceOverride ?? user?.preferredTrackingDevice ?? 'auto';
    const base = resolveActiveTrackingDevice({
      preference,
      sampleRateHz: 1,
      connectedBleGnss: connectedBleDevice,
      wearOsAttached,
      appleWatchAttached,
      gpsSignal: signalStatus.gpsEvaluation,
    });
    const rateInfo = resolveEffectiveUpdateRate(ratePref, base.device.sourceType);
    return {
      device: {
        ...base.device,
        sampleRateHz: rateInfo.sampleRateHz,
      },
      resolutionNote: base.resolutionNote,
      sampleRateHz: rateInfo.sampleRateHz,
      sensorRateHz: rateInfo.sensorRateHz,
      kalmanInterpolationEnabled: rateInfo.kalmanInterpolationEnabled,
      rateResolutionNote: rateInfo.rateNote,
    };
  }, [
    simulatorOverride,
    manualSourceOverride,
    user?.preferredTrackingDevice,
    user?.preferredUpdateRate,
    connectedBleDevice,
    wearOsAttached,
    appleWatchAttached,
    signalStatus.gpsEvaluation,
  ]);

  const activeDevice: ActiveDeviceMetadata = resolvedTracking.device;
  const deviceResolutionNote = resolvedTracking.resolutionNote;
  const sampleRateHz = resolvedTracking.sampleRateHz;
  const sensorRateHz = resolvedTracking.sensorRateHz;
  const kalmanInterpolationEnabled = resolvedTracking.kalmanInterpolationEnabled;
  const rateResolutionNote = resolvedTracking.rateResolutionNote;

  const kalmanInterpolatorRef = useRef<GpsKalmanInterpolator>(
    new GpsKalmanInterpolator({ targetRateHz: KALMAN_INTERPOLATION_TARGET_HZ }),
  );
  const targetRateHzRef = useRef<number>(sampleRateHz);
  targetRateHzRef.current = sampleRateHz;

  const clientRef = useRef<TrackingClient>(new TrackingClient(DEFAULT_ENDPOINT_CONFIG));
  const mqttTrackingClientRef = useRef<MobileMqttTrackingClient>(
    new MobileMqttTrackingClient(),
  );
  const [mqttConnected, setMqttConnected] = useState(false);
  const [mqttTransportLabel, setMqttTransportLabel] = useState<string | null>(null);
  const [fifoState, setFifoState] = useState<TrackingFifoState>({
    sessionId: null,
    ackedCursorMs: 0,
    pendingFifoCount: 0,
    unflushedSqliteCount: 0,
    sqliteStoredCount: 0,
    totalRecorded: 0,
    totalAcked: 0,
    retryAttempt: 0,
    nextRetryDelayMs: null,
    resyncingAll: false,
    lastError: null,
  });
  const fifoManagerRef = useRef<TrackingFifoManager | null>(null);
  if (!fifoManagerRef.current) {
    fifoManagerRef.current = new TrackingFifoManager({
      mqttTransport: mqttTrackingClientRef.current,
      sqliteStore: mobileSqliteTrackStore,
      onStateChange: (next) => setFifoState(next),
    });
  }
  const bleRef = useRef<BleGpsService>(new BleGpsService());
  const phoneLocRef = useRef<PhoneLocationService>(new PhoneLocationService());
  const imuRef = useRef<ImuSensorService>(new ImuSensorService());
  const activeSessionRef = useRef<TrackingSession | null>(null);
  const locallyStoppedRef = useRef<Record<string, TrackingSession>>({});
  const sessionsRef = useRef<TrackingSession[]>([]);
  const selectedSessionIdRef = useRef<string | null>(null);
  const isLiveModeRef = useRef<boolean>(false);
  const userRef = useRef<UserProfile | null>(null);
  const syncInFlightRef = useRef(false);
  const handledScheduleStartsRef = useRef<Set<string>>(new Set());
  const uploadedSampleCountRef = useRef<Record<string, number>>({});

  activeSessionRef.current = activeSession;
  locallyStoppedRef.current = locallyStoppedSessions;
  sessionsRef.current = sessions;
  selectedSessionIdRef.current = selectedSessionId;
  isLiveModeRef.current = isLiveMode;
  userRef.current = user;

  useEffect(() => {
    void loadUserWidgetMinimized().then((min) => setUserWidgetMinimized(min));
    return subscribeEventNotifications((record) => {
      setEventBanner(record);
    });
  }, []);

  const pendingNotifSessionRef = useRef<{ sessionId: string; autostart: boolean } | null>(null);

  // Capture deep links like tracking://join/<token> or tracking://session/<id>?autostart=1
  useEffect(() => {
    const handleIncomingUrl = (url: string | null) => {
      if (!url) return;
      const sessionMatch = /tracking:\/\/session\/([^/?#]+)(\?.*)?$/i.exec(url);
      if (sessionMatch) {
        const sid = decodeURIComponent(sessionMatch[1]);
        const autostart = /[?&]autostart=1/i.test(sessionMatch[2] ?? '');
        pendingNotifSessionRef.current = { sessionId: sid, autostart };
        setActiveTab('events');
        setSelectedSessionId(sid);
        const existing = sessionsRef.current.find((s) => s.id === sid);
        if (existing && autostart && !activeSessionRef.current) {
          pendingNotifSessionRef.current = null;
          void handleResumeTrackingRef.current(existing);
        }
        return;
      }
      const tok = parseInviteToken(url);
      if (tok && url.includes('/join/')) setPendingInviteToken(tok);
    };

    Linking.getInitialURL().then(handleIncomingUrl);
    const sub = Linking.addEventListener('url', ({ url }) => handleIncomingUrl(url));
    return () => sub.remove();
  }, []);

  const refreshSocial = useCallback(async () => {
    try {
      const [nextFollowing, nextFollowers] = await Promise.all([
        clientRef.current.listFollowing(),
        clientRef.current.listFollowers(),
      ]);
      setFollowing(nextFollowing);
      setFollowers(nextFollowers);
    } catch {
      // Offline or unauthenticated
    }
  }, []);

  const refreshPendingUploadCount = useCallback(async () => {
    const pending = await getPendingCompletedLocalSessions();
    setPendingUploadCount(pending.length);
    return pending;
  }, []);

  const refreshSessions = useCallback(async () => {
    const local = await loadLocalSessions();
    try {
      const remote = await clientRef.current.listSessions();
      const mergedMap = new Map<string, TrackingSession>();
      for (const s of [...remote, ...local]) {
        if (!mergedMap.has(s.id)) mergedMap.set(s.id, s);
      }
      const list = Array.from(mergedMap.values()).sort(
        (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      );
      setSessions(list);
    } catch {
      setSessions(local);
    }
    setFeedRefreshKey((k) => k + 1);
    await refreshPendingUploadCount();
  }, [refreshPendingUploadCount]);

  const handleCloseSession = useCallback(() => {
    if (selectedSessionIdRef.current) {
      clientRef.current.unsubscribeLiveSession(selectedSessionIdRef.current);
    }
    setSelectedSessionId(null);
    setSessionDetail(null);
    setIsLiveMode(false);
  }, []);

  // Android hardware/gesture Back button closes an opened session and returns to the feed
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (activeTab === 'events' && selectedSessionIdRef.current) {
        handleCloseSession();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [activeTab, handleCloseSession]);

  const handleQuerySessions = useCallback(
    async (query: SessionFeedQuery): Promise<SessionFeedResponse> => {
      try {
        const res = await clientRef.current.querySessions(query);
        // On page 0 with no starred/search filter, prepend any offline-only local sessions
        if ((query.offset ?? 0) === 0 && !query.starredOnly && !query.search && !query.dateFrom) {
          const localOnly = (await loadLocalSessions()).filter((s) =>
            s.id.startsWith('local-'),
          );
          if (localOnly.length > 0) {
            const seen = new Set(res.sessions.map((s) => s.id));
            const extras = localOnly.filter((s) => !seen.has(s.id));
            return {
              ...res,
              sessions: [...extras, ...res.sessions],
              total: res.total + extras.length,
            };
          }
        }
        return res;
      } catch {
        const local = await loadLocalSessions();
        const filtered = local.filter((s) => {
          if (query.starredOnly && !s.starred) return false;
          if (query.search) {
            const q = query.search.toLowerCase();
            if (
              !s.locationName.toLowerCase().includes(q) &&
              !s.activityType.toLowerCase().includes(q) &&
              !s.startedAt.toLowerCase().includes(q)
            ) {
              return false;
            }
          }
          return true;
        });
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 15;
        const slice = filtered.slice(offset, offset + limit);
        return {
          sessions: slice,
          total: filtered.length,
          hasMore: offset + slice.length < filtered.length,
          nextOffset: offset + slice.length,
        };
      }
    },
    [],
  );

  const handleToggleStarSession = useCallback(
    async (session: TrackingSession) => {
      if (session.id.startsWith('local-')) return;
      const currentStarred =
        starOverrides[session.id]?.starred ?? Boolean(session.starred);
      const optimisticStarred = !currentStarred;
      const baseTags = (session.tags ?? []).filter((t) => t !== 'starred');
      const optimisticTags = optimisticStarred
        ? [...baseTags, 'starred']
        : baseTags;

      setStarOverrides((prev) => ({
        ...prev,
        [session.id]: { starred: optimisticStarred, tags: optimisticTags },
      }));
      setSessions((prev) =>
        prev.map((s) =>
          s.id === session.id
            ? { ...s, starred: optimisticStarred, tags: optimisticTags }
            : s,
        ),
      );
      setSessionDetail((prev) =>
        prev && prev.session.id === session.id
          ? {
              ...prev,
              session: {
                ...prev.session,
                starred: optimisticStarred,
                tags: optimisticTags,
              },
            }
          : prev,
      );

      try {
        const res = await clientRef.current.toggleSessionStar(
          session.id,
          optimisticStarred,
        );
        setStarOverrides((prev) => ({
          ...prev,
          [res.session.id]: { starred: res.starred, tags: res.session.tags },
        }));
        setSessions((prev) =>
          prev.map((s) => (s.id === res.session.id ? res.session : s)),
        );
        setSessionDetail((prev) =>
          prev && prev.session.id === res.session.id
            ? { ...prev, session: res.session }
            : prev,
        );
      } catch {
        setStarOverrides((prev) => ({
          ...prev,
          [session.id]: { starred: currentStarred, tags: session.tags },
        }));
      }
    },
    [starOverrides],
  );

  /**
   * Checks locally stored completed sessions (`status === 'stopped'`) that were not
   * uploaded while offline and uploads them (and all their local GPS points) to the backend.
   */
  const syncPendingLocalSessions = useCallback(async () => {
    if (syncInFlightRef.current || !authTokenRef.current) return;
    const pending = await getPendingCompletedLocalSessions();
    setPendingUploadCount(pending.length);
    if (pending.length === 0) return;

    syncInFlightRef.current = true;
    setSyncStatusMessage(`Uploading ${pending.length} offline session(s)...`);
    let uploadedSessions = 0;

    try {
      for (const item of pending) {
        const { session, meta, samples } = item;
        const payloads: TelemetryIngestPayload[] = samples
          .filter((s) => Boolean(s.location?.coordinates))
          .map((s) => ({
            deviceId: s.deviceId,
            deviceName: s.deviceName,
            sourceType: s.sourceType,
            source: s.source,
            protocol: s.protocol,
            sessionId: session.id,
            userId: s.userId,
            userDisplayName: s.userDisplayName,
            activityType: session.activityType,
            entityId: s.entityId,
            latitude: s.location!.coordinates[1],
            longitude: s.location!.coordinates[0],
            altitudeMeters: s.altitudeMeters,
            x: s.x,
            y: s.y,
            z: s.z,
            accuracyMeters: s.accuracyMeters,
            speedMetersPerSec: s.speedMetersPerSec,
            headingDegrees: s.headingDegrees,
            satellites: s.satellites,
            hdop: s.hdop,
            recordedAt: s.recordedAt,
          }));

        if (session.id.startsWith('local-')) {
          const remote = await clientRef.current.createSession({
            locationName: session.locationName,
            activityType: session.activityType,
            visibility: session.visibility,
            inviteOnly: session.inviteOnly,
            sampleRateHz: session.sampleRateHz,
            deviceMetadata: session.deviceMetadata,
            invitedEmails: session.invitedEmails,
            startedAt: session.startedAt,
            endedAt: session.endedAt ?? new Date().toISOString(),
            scheduledStartAt: session.scheduledStartAt,
            scheduledEndAt: session.scheduledEndAt,
            status: 'finished',
          });

          const currentUid = userRef.current?.id;
          for (let i = 0; i < payloads.length; i += 400) {
            const chunk = payloads
              .slice(i, i + 400)
              .map((p) => ({ ...p, sessionId: remote.id }));
            if (currentUid && mqttTrackingClientRef.current.isConnected) {
              for (const p of chunk) {
                await mqttTrackingClientRef.current.publishTrackPointQos1(
                  currentUid,
                  p,
                );
              }
            } else {
              await clientRef.current.ingestSessionBatch(remote.id, chunk);
            }
          }

          await promoteLocalSessionToRemote(
            session.id,
            remote,
            samples.length,
          );
          uploadedSessions += 1;
        } else {
          if (meta.pendingStop) {
            await clientRef.current.stopSession(session.id).catch(() => {});
          }

          const currentUid = userRef.current?.id;
          const afterMs = meta.lastAckedTimestampMs ?? 0;
          const remainingPayloads =
            afterMs > 0
              ? payloads.filter(
                  (p) =>
                    !p.recordedAt || new Date(p.recordedAt).getTime() > afterMs,
                )
              : payloads;

          let latestAckMs = afterMs;
          if (currentUid && mqttTrackingClientRef.current.isConnected) {
            for (const p of remainingPayloads) {
              const ackMs = await mqttTrackingClientRef.current.publishTrackPointQos1(
                currentUid,
                p,
              );
              if (ackMs > latestAckMs) latestAckMs = ackMs;
            }
          } else {
            for (let i = 0; i < remainingPayloads.length; i += 400) {
              await clientRef.current.ingestSessionBatch(
                session.id,
                remainingPayloads.slice(i, i + 400),
              );
            }
            const last = remainingPayloads[remainingPayloads.length - 1];
            if (last?.recordedAt) {
              latestAckMs = Math.max(latestAckMs, new Date(last.recordedAt).getTime());
            }
          }

          await saveLocalSession(session, {
            syncStatus: 'synced',
            uploadedSampleCount: samples.length,
            lastAckedTimestampMs: latestAckMs,
            pendingStop: false,
            lastError: undefined,
          });
          uploadedSessions += 1;
        }
      }

      if (uploadedSessions > 0) {
        setSyncStatusMessage(
          `Synced ${uploadedSessions} offline session${uploadedSessions === 1 ? '' : 's'} to server.`,
        );
        await dispatchEventNotification({
          kind: 'offline_synced',
          sessionId: 'offline-sync',
          title: 'Offline History Uploaded',
          body: `Uploaded ${uploadedSessions} locally recorded session${uploadedSessions === 1 ? '' : 's'} to the backend.`,
        });
        await refreshSessions();
      }
    } catch (err) {
      setSyncStatusMessage(
        err instanceof Error
          ? `Sync paused (offline): ${err.message}`
          : 'Waiting for backend connectivity to upload local sessions.',
      );
    } finally {
      syncInFlightRef.current = false;
      await refreshPendingUploadCount();
    }
  }, [refreshPendingUploadCount, refreshSessions]);

  const loadSelectedSessionDetail = useCallback(
    async (sessionId: string) => {
      try {
        const detail = await clientRef.current.getSessionDetail(sessionId);
        setSessionDetail(detail);
      } catch {
        const localSess = sessions.find((s) => s.id === sessionId);
        const samples = await loadLocalSamples(sessionId);
        if (localSess) {
          const fallbackUser = userRef.current;
          const firstName = fallbackUser?.firstName ?? localSess.ownerDisplayName;
          const lastName = fallbackUser?.lastName ?? '';
          setSessionDetail({
            session: localSess,
            participants: [
              {
                userId: localSess.ownerUserId,
                firstName,
                lastName,
                displayName: localSess.ownerDisplayName,
                email: localSess.ownerEmail,
              },
            ],
            tracks: [
              {
                userId: localSess.ownerUserId,
                firstName,
                lastName,
                displayName: localSess.ownerDisplayName,
                deviceName: localSess.deviceMetadata.deviceName,
                sourceType: localSess.deviceMetadata.sourceType,
                samples,
              },
            ],
          });
        }
      }
    },
    [sessions],
  );

  // Maintain MQTT connection: Direct TCP TLS (:8883) -> TCP (:1883) -> WSS (:443) -> WS (:80)
  // (QoS 1 PUBACK cursor + 10s backoff retry + QoS 0 session/<id>/state; self-signed TLS allowed outside production)
  useEffect(() => {
    const authTok = authTokenRef.current;
    if (!user || !authTok) {
      mqttTrackingClientRef.current.disconnect();
      setMqttConnected(false);
      setMqttTransportLabel(null);
      return;
    }
    const candidates = resolveMobileMqttTransportCandidates(
      config,
      IS_PRODUCTION_BUILD,
    );
    mqttTrackingClientRef.current.connect({
      candidates,
      productionMode: IS_PRODUCTION_BUILD,
      userId: user.id,
      authToken: authTok,
      onStatusChange: (connected, label) => {
        setMqttConnected(connected);
        setMqttTransportLabel(connected ? (label ?? null) : null);
        if (connected) {
          fifoManagerRef.current?.onMqttConnected();
        }
      },
      onSessionState: (msg: SessionStateMqttMessage) => {
        const currentUser = userRef.current;
        if (!currentUser) return;
        const known = sessionsRef.current.find((s) => s.id === msg.sessionId);

        if (msg.status === 'active') {
          const nextSess: TrackingSession | null = known
            ? {
                ...known,
                status: 'active',
                startedAt: msg.timestamp || known.startedAt,
                updatedAt: msg.timestamp || new Date().toISOString(),
              }
            : null;
          if (nextSess) {
            setSessions((prev) =>
              prev.map((s) => (s.id === nextSess.id ? nextSess : s)),
            );
            setSessionDetail((prev) =>
              prev && prev.session.id === nextSess.id
                ? { ...prev, session: nextSess }
                : prev,
            );
            // Only auto-start tracking if the user is in participantIds (host-only users do not auto-start)
            const isParticipant = nextSess.participantIds.includes(currentUser.id);
            const wasStoppedLocally = Boolean(
              locallyStoppedRef.current[nextSess.id],
            );
            if (
              isParticipant &&
              !wasStoppedLocally &&
              activeSessionRef.current?.id !== nextSess.id &&
              !activeSessionRef.current
            ) {
              handledScheduleStartsRef.current.add(nextSess.id);
              void notifyEventStarting({
                session: nextSess,
                autoStarted: true,
                triggeredByName:
                  msg.startedByName && msg.startedByName !== 'auto'
                    ? msg.startedByName
                    : 'Scheduled Auto-Start',
              });
              void activateLocalTrackingRef.current(nextSess);
            }
          }
          return;
        }

        if (msg.status === 'complete') {
          const completedSess: TrackingSession | null = known
            ? {
                ...known,
                status: 'completed',
                endedAt: msg.timestamp || new Date().toISOString(),
                updatedAt: msg.timestamp || new Date().toISOString(),
              }
            : null;

          // Clear any locally stopped entry once the session is complete
          setLocallyStoppedSessions((prev) => {
            if (!prev[msg.sessionId]) return prev;
            const copy = { ...prev };
            delete copy[msg.sessionId];
            return copy;
          });

          if (completedSess) {
            setSessions((prev) =>
              prev.map((s) => (s.id === completedSess.id ? completedSess : s)),
            );
            setSessionDetail((prev) =>
              prev && prev.session.id === completedSess.id
                ? { ...prev, session: completedSess }
                : prev,
            );
          }

          if (activeSessionRef.current?.id === msg.sessionId) {
            void stopSessionRef.current(
              msg.endedBy === 'auto' ? 'scheduled_end' : 'remote_stop',
              completedSess ?? undefined,
            );
          }
        }
      },
      onSessionScoreboard: (incomingSessionId, scoreboard) => {
        setSessionDetail((prev) => {
          if (!prev || prev.session.id !== incomingSessionId) return prev;
          const prevRev = prev.session.scoreboard?.revision ?? -1;
          const nextRev = scoreboard.revision ?? 0;
          if (nextRev < prevRev) return prev;
          return {
            ...prev,
            session: {
              ...prev.session,
              scoreboard,
              updatedAt: scoreboard.updatedAt ?? prev.session.updatedAt,
            },
          };
        });
        setSessions((prev) =>
          prev.map((s) =>
            s.id === incomingSessionId ? { ...s, scoreboard } : s,
          ),
        );
      },
    });
    void fifoManagerRef.current?.restoreFromSqlite(user.id);
    return () => {
      mqttTrackingClientRef.current.disconnect();
      fifoManagerRef.current?.dispose();
    };
  }, [user?.id, config.apiBaseUrl, config.mqttWsUrl]);

  // Subscribe over MQTT WebSocket to `session/<sessionId>/state` for all current-day sessions
  useEffect(() => {
    if (!user) {
      mqttTrackingClientRef.current.syncSessionStateSubscriptions([]);
      return;
    }
    const todaySessionIds = sessions
      .filter(
        (s) =>
          !s.id.startsWith('local-') &&
          isUserPartOfSession(s, user.id) &&
          isSessionScheduledForToday(s),
      )
      .map((s) => s.id);
    mqttTrackingClientRef.current.syncSessionStateSubscriptions(todaySessionIds);
  }, [sessions, user, mqttConnected]);

  // Subscribe over MQTT to `session/<sessionId>/scoreboard` for the currently open session
  useEffect(() => {
    if (!user || !selectedSessionId || selectedSessionId.startsWith('local-')) {
      mqttTrackingClientRef.current.syncScoreboardSubscriptions([]);
      return;
    }
    mqttTrackingClientRef.current.syncScoreboardSubscriptions([selectedSessionId]);
  }, [selectedSessionId, user, mqttConnected]);

  const handleIncomingFixes = useCallback(async (payloads: TelemetryIngestPayload[]) => {
    const sess = activeSessionRef.current;
    const currentUser = userRef.current;
    if (!sess || payloads.length === 0) return;

    const enrichedList: TelemetryIngestPayload[] = payloads.map((payload) => ({
      ...payload,
      sessionId: sess.id,
      userId: currentUser?.id,
      userDisplayName: currentUser?.displayName,
      activityType: sess.activityType,
      recordedAt: payload.recordedAt ?? new Date().toISOString(),
    }));

    const latestEnriched = enrichedList[enrichedList.length - 1];
    setLastSample(latestEnriched);
    const localSamples = await appendLocalSamples(sess.id, enrichedList);
    setLocalSampleCount(localSamples.length);

    // Update live map state immediately for smooth local feedback
    setSessionDetail((prev) => {
      if (!prev || prev.session.id !== sess.id) return prev;
      const myKey = currentUser?.id ?? latestEnriched.deviceId;
      const addedLocal = localSamples.slice(localSamples.length - enrichedList.length);
      const idx = prev.tracks.findIndex((t) => t.userId === myKey);
      const nextTracks = [...prev.tracks];
      if (idx >= 0) {
        nextTracks[idx] = {
          ...nextTracks[idx],
          samples: [...nextTracks[idx].samples, ...addedLocal],
        };
      } else {
        const displayName =
          currentUser?.displayName ?? latestEnriched.deviceName ?? 'Me';
        nextTracks.push({
          userId: myKey,
          firstName: currentUser?.firstName ?? displayName,
          lastName: currentUser?.lastName ?? '',
          displayName,
          deviceName: latestEnriched.deviceName,
          sourceType: latestEnriched.sourceType,
          samples: addedLocal,
        });
      }
      return { ...prev, tracks: nextTracks };
    });

    void fifoManagerRef.current?.enqueue(enrichedList);
  }, []);

  const handleIncomingFix = useCallback(
    async (payload: TelemetryIngestPayload) => {
      await handleIncomingFixes([payload]);
    },
    [handleIncomingFixes],
  );

  const handleBleFix = useCallback(
    (payload: TelemetryIngestPayload) => {
      // External Bluetooth GNSS is assumed capable of native 10 Hz reading — stream directly without Kalman interpolation
      const { emit, status } = fallbackCtrlRef.current.handleBleFix(payload);
      setSignalStatus(status);
      if (emit) {
        kalmanInterpolatorRef.current.reset();
        void handleIncomingFix(emit);
      }
    },
    [handleIncomingFix],
  );

  const triggerBleFallbackDiscovery = useCallback(() => {
    const now = Date.now();
    if (now - lastFallbackScanMsRef.current < 15_000) return;
    lastFallbackScanMsRef.current = now;
    void bleRef.current
      .autoConnectBestAvailable(
        (blePayload) => handleBleFix(blePayload),
        (err) => setBleError(err),
      )
      .then((connected) => {
        if (connected) {
          setConnectedBleDevice(connected);
          setBleError(null);
        }
      })
      .catch(() => {
        // No BLE receiver nearby; continue monitoring GPS for recovery < 10m
      });
  }, [handleBleFix]);

  const handleGpsFix = useCallback(
    (payload: TelemetryIngestPayload) => {
      const { emit, status, shouldSeekBleFallback } =
        fallbackCtrlRef.current.handleGpsFix(payload);
      setSignalStatus(status);
      if (shouldSeekBleFallback) {
        triggerBleFallbackDiscovery();
      }
      if (emit) {
        const targetHz = targetRateHzRef.current;
        if (shouldUseKalmanInterpolation(emit.sourceType, targetHz)) {
          kalmanInterpolatorRef.current.setTargetRateHz(targetHz);
          const interpolatedBatch = kalmanInterpolatorRef.current.processFix(emit);
          void handleIncomingFixes(interpolatedBatch);
        } else {
          void handleIncomingFix(emit);
        }
      }
    },
    [handleIncomingFix, handleIncomingFixes, triggerBleFallbackDiscovery],
  );

  const stopActiveInputStreams = useCallback((returnToLowFreq = true) => {
    bleRef.current.stopSimulator();
    imuRef.current.stop();
    kalmanInterpolatorRef.current.reset();
    if (returnToLowFreq) {
      void phoneLocRef.current.enterNormalLowFrequencyMode();
    } else {
      phoneLocRef.current.stopWatching();
    }
    setTrackingRateMode('normal_low_frequency');
  }, []);

  // Watchdog while tracking: if GPS goes stale (> 5s without a strong < 10m fix),
  // transition immediately to Bluetooth LE fallback (or scan for a BLE receiver).
  useEffect(() => {
    if (!activeSession) return;
    const timer = setInterval(() => {
      const next = fallbackCtrlRef.current.evaluateStatus(Date.now());
      setSignalStatus(next);
      if (next.mode === 'gps_weak_no_ble') {
        triggerBleFallbackDiscovery();
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [activeSession, triggerBleFallbackDiscovery]);

  const startActiveInputStream = useCallback(
    async (device: ActiveDeviceMetadata, rateHz: number) => {
      phoneLocRef.current.stopWatching();
      bleRef.current.stopSimulator();
      imuRef.current.stop();
      fallbackCtrlRef.current.reset();
      kalmanInterpolatorRef.current.reset();
      kalmanInterpolatorRef.current.setTargetRateHz(rateHz);
      setTrackingRateMode('high_frequency');

      if (device.sourceType === 'simulator') {
        bleRef.current.startSimulator(
          (payload) => void handleIncomingFix(payload),
          rateHz,
        );
        return;
      }

      // Start 10 Hz IMU sensor fusion whenever Kalman interpolation is active
      // (Wear OS, Apple Watch, or Phone GPS at > 1 Hz)
      if (shouldUseKalmanInterpolation(device.sourceType, rateHz)) {
        void imuRef.current.start(IMU_FUSION_TARGET_HZ, (imuSample) => {
          kalmanInterpolatorRef.current.addImuSample(imuSample);
        });
      }

      // Always monitor GPS when not in simulator mode so we use GPS whenever
      // accuracy is better than 10m and automatically fall back to Bluetooth LE when weak.
      // Wear OS, Apple Watch, and Phone GPS sample GPS at 1 Hz and interpolate to 10 Hz
      // via our IMU-fused Kalman filter; external Bluetooth GNSS streams natively at 10 Hz.
      if (device.sourceType === 'wear_os' || device.sourceType === 'apple_watch') {
        try {
          await phoneLocRef.current.startWatching(
            WATCH_NATIVE_GPS_MAX_RATE_HZ,
            (payload) => {
              handleGpsFix({
                ...payload,
                sourceType: device.sourceType,
                deviceId: device.deviceId,
                deviceName: device.deviceName,
                protocol: device.protocol,
              });
            },
          );
        } catch {
          // Watch companion or BLE fallback can still stream directly
        }
      } else {
        const phoneSensorRateHz = shouldUseKalmanInterpolation('phone', rateHz)
          ? WATCH_NATIVE_GPS_MAX_RATE_HZ
          : rateHz;
        try {
          await phoneLocRef.current.startWatching(phoneSensorRateHz, (payload) => {
            handleGpsFix(payload);
          });
        } catch {
          // If phone GPS permission/hardware is unavailable, fall back to Bluetooth LE
          const next = fallbackCtrlRef.current.evaluateStatus(Date.now());
          setSignalStatus(next);
          if (next.mode === 'gps_weak_no_ble') {
            triggerBleFallbackDiscovery();
          }
        }
      }
    },
    [handleGpsFix, handleIncomingFix, triggerBleFallbackDiscovery],
  );

  const activateLocalTrackingForSession = useCallback(
    async (session: TrackingSession) => {
      const currentUser = userRef.current;
      if (!currentUser) return;

      const deviceMeta: ActiveDeviceMetadata = {
        ...activeDevice,
        sampleRateHz,
      };
      const liveSession: TrackingSession = {
        ...session,
        status: 'active',
        startedAt: session.status === 'scheduled' ? new Date().toISOString() : session.startedAt,
        updatedAt: new Date().toISOString(),
      };

      await fifoManagerRef.current?.startSession(liveSession.id, currentUser.id);
      await saveLocalSession(liveSession, {
        syncStatus: liveSession.id.startsWith('local-')
          ? 'pending_upload'
          : 'synced',
        uploadedSampleCount:
          uploadedSampleCountRef.current[liveSession.id] ?? 0,
      });

      setActiveSession(liveSession);
      setSelectedSessionId(liveSession.id);
      setLocalSampleCount(0);
      setLastSample(null);
      setSessions((prev) => [
        liveSession,
        ...prev.filter((s) => s.id !== liveSession.id),
      ]);
      clientRef.current.subscribeSessions([liveSession.id]);

      await startActiveInputStream(deviceMeta, sampleRateHz);
    },
    [activeDevice, sampleRateHz, startActiveInputStream],
  );

  const stopSessionTrackingWithReason = useCallback(
    async (
      reason: 'manual' | 'scheduled_end' | 'remote_stop',
      remoteStoppedSession?: TrackingSession,
    ) => {
      stopActiveInputStreams(true);
      const sess = activeSessionRef.current;
      if (!sess) return;

      // Flush remaining in-memory FIFO buffer to SQLite immediately on Stop
      const fifoResult = (await fifoManagerRef.current?.stopAndFlushToSqlite()) ?? {
        storedCount: 0,
        ackedCursorMs: 0,
      };
      const fifoSnapshot = fifoManagerRef.current?.getState();

      let hadUploadFailure = sess.id.startsWith('local-');
      let stopped: TrackingSession = remoteStoppedSession ?? {
        ...sess,
        status: 'finished',
        endedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      let pendingStop = false;
      if (!remoteStoppedSession && !sess.id.startsWith('local-')) {
        try {
          stopped = await clientRef.current.stopSession(sess.id);
        } catch {
          hadUploadFailure = true;
          pendingStop = true;
        }
      }

      const pendingInFifo = fifoSnapshot?.pendingFifoCount ?? 0;
      const needsSync = hadUploadFailure || pendingStop || pendingInFifo > 0;

      await saveLocalSession(stopped, {
        syncStatus: needsSync ? 'pending_upload' : 'synced',
        uploadedSampleCount: fifoSnapshot?.totalAcked ?? fifoResult.storedCount,
        lastAckedTimestampMs: fifoResult.ackedCursorMs,
        pendingStop,
      });

      setActiveSession(null);
      setSessions((prev) =>
        prev.map((s) => (s.id === stopped.id ? stopped : s)),
      );
      setSessionDetail((prev) =>
        prev && prev.session.id === stopped.id
          ? { ...prev, session: stopped }
          : prev,
      );
      await refreshPendingUploadCount();

      if (reason === 'scheduled_end' || reason === 'remote_stop' || isAppBackgrounded()) {
        await notifyEventEnded({
          session: stopped,
          reason: reason === 'scheduled_end' ? 'scheduled_end' : 'manual',
        });
      }
    },
    [refreshPendingUploadCount, stopActiveInputStreams],
  );

  const handleStartScheduledEvent = useCallback(
    async (session: TrackingSession) => {
      handledScheduleStartsRef.current.add(session.id);
      let startedSession = session;
      if (!session.id.startsWith('local-')) {
        try {
          startedSession = await clientRef.current.startSession(session.id);
        } catch {
          // Offline or creator not reachable — still start local tracking immediately
          startedSession = {
            ...session,
            status: 'active',
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        }
      }
      setSessions((prev) =>
        prev.map((s) => (s.id === startedSession.id ? startedSession : s)),
      );
      setSessionDetail((prev) =>
        prev && prev.session.id === startedSession.id
          ? { ...prev, session: startedSession }
          : prev,
      );
      // Only auto-start local tracking if the user is a participant; a host who opted out
      // can tap "Start Tracking" to become a participant and start recording.
      const currentUid = userRef.current?.id;
      if (currentUid && startedSession.participantIds.includes(currentUid)) {
        await activateLocalTrackingForSession(startedSession);
      } else {
        setSelectedSessionId(startedSession.id);
        setActiveTab('events');
      }
    },
    [activateLocalTrackingForSession],
  );

  const activateLocalTrackingRef = useRef(activateLocalTrackingForSession);
  const stopSessionRef = useRef(stopSessionTrackingWithReason);
  const syncPendingRef = useRef(syncPendingLocalSessions);
  const handleStartScheduledRef = useRef(handleStartScheduledEvent);
  activateLocalTrackingRef.current = activateLocalTrackingForSession;
  stopSessionRef.current = stopSessionTrackingWithReason;
  syncPendingRef.current = syncPendingLocalSessions;
  handleStartScheduledRef.current = handleStartScheduledEvent;

  const connectBackend = useCallback(
    (nextConfig: EndpointConfig, token: string | null) => {
      clientRef.current.updateConfig(nextConfig);
      clientRef.current.setAuthToken(token);
      if (!token) return;

      clientRef.current.connectWebSocket({
        onStatusChange: (connected) => {
          setWsConnected(connected);
          if (connected) {
            void syncPendingRef.current();
            if (isLiveModeRef.current && selectedSessionIdRef.current) {
              clientRef.current.subscribeLiveSession(
                selectedSessionIdRef.current,
              );
            }
          }
        },
        onPositionUpdate: () => {},
        onGeofenceAlert: () => {},
        onSessionPosition: (sessionId, sample) => {
          // Avoid duplicating our own freshly appended local point if we are recording
          if (
            activeSessionRef.current?.id === sessionId &&
            sample.userId === userRef.current?.id
          ) {
            return;
          }
          setSessionDetail((prev) => {
            if (!prev || prev.session.id !== sessionId) return prev;
            const key = sample.userId ?? sample.deviceId;
            const idx = prev.tracks.findIndex((t) => t.userId === key);
            const nextTracks = [...prev.tracks];
            if (idx >= 0) {
              const existing = nextTracks[idx].samples;
              const last = existing[existing.length - 1];
              if (last && last.id === sample.id && last.recordedAt === sample.recordedAt) {
                return prev;
              }
              nextTracks[idx] = {
                ...nextTracks[idx],
                samples: [...existing, sample],
              };
            } else {
              const fullName = sample.userDisplayName ?? sample.deviceName ?? key;
              const parts = fullName.split(/\s+/);
              nextTracks.push({
                userId: key,
                firstName: parts[0] ?? fullName,
                lastName: parts.slice(1).join(' '),
                displayName: fullName,
                deviceName: sample.deviceName,
                sourceType: sample.sourceType,
                samples: [sample],
              });
            }
            return { ...prev, tracks: nextTracks };
          });
        },
        onLiveSnapshot: ({ sessionId, positions }) => {
          if (positions.length === 0) return;
          setSessionDetail((prev) => {
            if (!prev || prev.session.id !== sessionId) return prev;
            const nextTracks = [...prev.tracks];
            for (const sample of positions) {
              const key = sample.userId ?? sample.deviceId;
              const idx = nextTracks.findIndex((t) => t.userId === key);
              if (idx >= 0) {
                const existing = nextTracks[idx].samples;
                const last = existing[existing.length - 1];
                if (last && last.id === sample.id && last.recordedAt === sample.recordedAt) {
                  continue;
                }
                nextTracks[idx] = {
                  ...nextTracks[idx],
                  samples: [...existing, sample],
                };
              } else {
                const fullName = sample.userDisplayName ?? sample.deviceName ?? key;
                const parts = fullName.split(/\s+/);
                nextTracks.push({
                  userId: key,
                  firstName: parts[0] ?? fullName,
                  lastName: parts.slice(1).join(' '),
                  displayName: fullName,
                  deviceName: sample.deviceName,
                  sourceType: sample.sourceType,
                  samples: [sample],
                });
              }
            }
            return { ...prev, tracks: nextTracks };
          });
        },
        onSessionStarted: ({ session, triggeredByUserId, triggeredByName }) => {
          setSessions((prev) => [
            session,
            ...prev.filter((s) => s.id !== session.id),
          ]);
          const currentUser = userRef.current;
          if (!currentUser) return;
          const isMember =
            session.ownerUserId === currentUser.id ||
            session.participantIds.includes(currentUser.id);
          if (!isMember || activeSessionRef.current?.id === session.id) return;

          const backgrounded = isAppBackgrounded();
          const shouldStartTracking =
            !backgrounded || Boolean(currentUser.autoStartStopEvents);

          if (triggeredByUserId !== currentUser.id) {
            void notifyEventStarting({
              session,
              autoStarted: shouldStartTracking,
              triggeredByName,
            });
          }

          if (
            shouldStartTracking &&
            !activeSessionRef.current &&
            !locallyStoppedRef.current[session.id]
          ) {
            handledScheduleStartsRef.current.add(session.id);
            void activateLocalTrackingRef.current(session);
          }
        },
        onSessionStopped: ({ session, reason }) => {
          setLocallyStoppedSessions((prev) => {
            if (!prev[session.id]) return prev;
            const copy = { ...prev };
            delete copy[session.id];
            return copy;
          });
          setSessions((prev) =>
            prev.map((s) => (s.id === session.id ? session : s)),
          );
          if (activeSessionRef.current?.id === session.id) {
            void stopSessionRef.current(
              reason === 'scheduled_end' ? 'scheduled_end' : 'remote_stop',
              session,
            );
          }
        },
        onSessionDeleted: (deletedSessionId) => {
          setLocallyStoppedSessions((prev) => {
            if (!prev[deletedSessionId]) return prev;
            const copy = { ...prev };
            delete copy[deletedSessionId];
            return copy;
          });
          void removeLocalSession(deletedSessionId);
          setSessions((prev) => prev.filter((s) => s.id !== deletedSessionId));
          setSessionDetail((prev) =>
            prev?.session.id === deletedSessionId ? null : prev,
          );
          setSelectedSessionId((prev) =>
            prev === deletedSessionId ? null : prev,
          );
          setFeedRefreshKey((k) => k + 1);
          if (activeSessionRef.current?.id === deletedSessionId) {
            stopActiveInputStreams(true);
            setActiveSession(null);
          }
        },
        onSessionStatus: (updated) => {
          setSessions((prev) => {
            const exists = prev.some((s) => s.id === updated.id);
            return exists
              ? prev.map((s) => (s.id === updated.id ? updated : s))
              : [updated, ...prev];
          });
          if (isSessionEnded(updated.status)) {
            setLocallyStoppedSessions((prev) => {
              if (!prev[updated.id]) return prev;
              const copy = { ...prev };
              delete copy[updated.id];
              return copy;
            });
          }
          if (
            activeSessionRef.current?.id === updated.id &&
            isSessionEnded(updated.status)
          ) {
            void stopSessionRef.current('remote_stop', updated);
          }
        },
        onError: (msg) => setHealthStatus(`WS error: ${msg}`),
      });
    },
    [],
  );

  // Battery-friendly socket lifecycle: keep WS & MQTT sockets open ONLY while the app is
  // foregrounded (unless actively recording). When backgrounded, close idle sockets so the
  // antenna isn't kept open draining battery; OS event notifications wake the user to reopen.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        if (authTokenRef.current) {
          clientRef.current.reconnectWebSocketNow();
          mqttTrackingClientRef.current.reconnectNow();
          void syncPendingRef.current();
        }
      } else if (!activeSessionRef.current) {
        clientRef.current.disconnectWebSocket();
        mqttTrackingClientRef.current.disconnect();
      }
    });
    return () => sub.remove();
  }, []);

  // Schedule native OS notifications for upcoming participant events (at game start or 5/15/30/60m early)
  useEffect(() => {
    if (!user) return;
    syncScheduledEventNotifications(sessions, user.id);

    // Fulfill any pending notification deep-link once sessions finish loading
    const pending = pendingNotifSessionRef.current;
    if (pending) {
      const target = sessions.find((s) => s.id === pending.sessionId);
      if (target) {
        pendingNotifSessionRef.current = null;
        setActiveTab('events');
        setSelectedSessionId(target.id);
        if (pending.autostart && !activeSessionRef.current) {
          void handleResumeTrackingRef.current(target);
        }
      }
    }
  }, [sessions, user]);

  useEffect(() => {
    if (!user || pendingUploadCount === 0) return;
    const timer = setInterval(() => {
      void syncPendingRef.current();
    }, 20_000);
    return () => clearInterval(timer);
  }, [user, pendingUploadCount]);

  // Scheduled Event Watcher: handles auto-start at scheduledStartAt & auto-stop at scheduledEndAt
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      const nowMs = Date.now();
      const currentUser = userRef.current;
      if (!currentUser) return;

      // 1. Auto-stop active session if it ran past its scheduled end time
      const live = activeSessionRef.current;
      if (live?.scheduledEndAt) {
        const endMs = new Date(live.scheduledEndAt).getTime();
        if (Number.isFinite(endMs) && nowMs >= endMs) {
          void stopSessionRef.current('scheduled_end');
          return;
        }
      }

      // 2. Check upcoming scheduled events whose tracking window (scheduledStartAt - earlyNotificationMinutes) has opened
      for (const s of sessionsRef.current) {
        if (s.status !== 'scheduled') continue;
        if (handledScheduleStartsRef.current.has(s.id)) continue;
        // Only auto-start for users who remain in participantIds
        if (!s.participantIds.includes(currentUser.id)) continue;

        const windowStartMs =
          getSessionTrackingWindowStartMs(s) ??
          new Date(s.scheduledStartAt ?? s.startedAt).getTime();
        const gameStartMs = new Date(s.scheduledStartAt ?? s.startedAt).getTime();
        const endMs = s.scheduledEndAt
          ? new Date(s.scheduledEndAt).getTime()
          : gameStartMs + 2 * 60 * 60 * 1000;

        if (nowMs >= windowStartMs && nowMs < endMs) {
          handledScheduleStartsRef.current.add(s.id);
          const autoStart = Boolean(currentUser.autoStartStopEvents);
          void notifyEventStarting({
            session: s,
            autoStarted: autoStart,
          });
          if (autoStart && !activeSessionRef.current) {
            void handleStartScheduledRef.current(s);
          }
        }
      }
    }, 5_000);
    return () => clearInterval(timer);
  }, [user]);

  const applyAndPersistConfig = useCallback(
    (next: EndpointConfig) => {
      setConfig(next);
      clientRef.current.updateConfig(next);
      if (!IS_PRODUCTION_BUILD) {
        void saveStoredEndpointConfig(next);
      }
      if (authTokenRef.current) {
        connectBackend(next, authTokenRef.current);
      }
    },
    [connectBackend],
  );

  const resetPersistedConfig = useCallback(() => {
    const fallback = { ...DEFAULT_ENDPOINT_CONFIG };
    setConfig(fallback);
    clientRef.current.updateConfig(fallback);
    if (!IS_PRODUCTION_BUILD) {
      void saveStoredEndpointConfig(null);
    }
    if (authTokenRef.current) {
      connectBackend(fallback, authTokenRef.current);
    }
  }, [connectBackend]);

  // Restore saved backend endpoint (non-prod) and remembered token on startup,
  // or auto-login test user in dev when login=true (without Remember Me)
  useEffect(() => {
    if (authBootstrappedRef.current) return;
    authBootstrappedRef.current = true;

    void (async () => {
      let activeConfig = DEFAULT_ENDPOINT_CONFIG;
      if (!IS_PRODUCTION_BUILD) {
        const savedEndpoint = await loadStoredEndpointConfig();
        if (savedEndpoint) {
          activeConfig = savedEndpoint;
          setConfig(savedEndpoint);
          clientRef.current.updateConfig(savedEndpoint);
        }
      }

      const stored = await loadStoredAuth();
      if (stored) {
        clientRef.current.setAuthToken(stored.token);
        try {
          const verifiedUser = await clientRef.current.me();
          authTokenRef.current = stored.token;
          setRememberedSession(true);
          setUser(verifiedUser);
          connectBackend(activeConfig, stored.token);
          await syncPendingRef.current();
          await Promise.all([refreshSessions(), refreshSocial()]);
          return;
        } catch {
          // Stored token expired or invalid — clear it and continue
          await saveStoredAuth(null);
          clientRef.current.setAuthToken(null);
        }
      }

      if (
        DEV_AUTO_LOGIN_CONFIG.enabled &&
        DEV_AUTO_LOGIN_CONFIG.email &&
        DEV_AUTO_LOGIN_CONFIG.password
      ) {
        setAuthBusy(true);
        try {
          const res = await clientRef.current.login(
            DEV_AUTO_LOGIN_CONFIG.email,
            DEV_AUTO_LOGIN_CONFIG.password,
          );
          // Explicitly do NOT save to local storage (rememberMe = false)
          authTokenRef.current = res.token;
          clientRef.current.setAuthToken(res.token);
          setRememberedSession(false);
          setUser(res.user);
          connectBackend(activeConfig, res.token);
          await syncPendingRef.current();
          await Promise.all([refreshSessions(), refreshSocial()]);
        } catch (err) {
          setAuthError(
            err instanceof Error ? err.message : 'Dev auto-login failed',
          );
        } finally {
          setAuthBusy(false);
        }
      }
    })();
  }, [config, connectBackend, refreshSessions, refreshSocial]);

  // Push user's event schedule + auth config to paired Wear OS watch over Bluetooth Data Layer / Bridge
  useEffect(() => {
    if (!user) return;
    const myEvents = filterSessionsByScope(
      sessions,
      user.id,
      following.map((f) => f.userId),
      'mine',
    );
    void syncScheduleToWearOsWatch(
      myEvents,
      user,
      config.apiBaseUrl,
      authTokenRef.current,
      resolveMobileMqttWsUrl(config),
    );
  }, [sessions, user, following, config.apiBaseUrl, config.mqttWsUrl]);

  // Subscribe to Wear OS & Apple Watch native relays (Bluetooth schedule sync + cursor-tracked BT telemetry relay)
  useEffect(() => {
    const unsubWearOs = subscribeWearOsRelay(
      (payload) => {
        setWearOsAttached(true);
        handleGpsFix(payload);
      },
      {
        onConnectionChange: (conn) => {
          setWearOsAttached(conn.connected);
        },
        onWatchMessage: (msg) => {
          setWearOsAttached(true);
          void (async () => {
            try {
              const body = msg.payloadJson ? JSON.parse(msg.payloadJson) : {};
              if (msg.path === '/tracking/schedule/request') {
                const currentUser = userRef.current;
                if (currentUser) {
                  const myEvents = sessionsRef.current.filter((s) =>
                    isUserPartOfSession(s, currentUser.id),
                  );
                  await syncScheduleToWearOsWatch(
                    myEvents,
                    currentUser,
                    config.apiBaseUrl,
                    authTokenRef.current,
                    resolveMobileMqttWsUrl(config),
                  );
                }
              } else if (
                msg.path === '/tracking/telemetry/stream' ||
                msg.path === '/tracking/telemetry/resync'
              ) {
                // Watch pushed telemetry over Bluetooth: persist/enqueue into phone's MQTT QoS 1 FIFO
                // and immediately return a Bluetooth ACK with the last received timestamp so the watch
                // advances its Bluetooth pair cursor.
                const sid = String(body.sessionId ?? '');
                const batchId = String(body.batchId ?? '');
                const samples = Array.isArray(body.samples)
                  ? (body.samples as TelemetryIngestPayload[])
                  : [];
                let lastReceivedMs = 0;
                if (sid && samples.length > 0) {
                  for (const s of samples) {
                    const t = s.recordedAt ? new Date(s.recordedAt).getTime() : 0;
                    if (Number.isFinite(t) && t > lastReceivedMs) lastReceivedMs = t;
                  }
                  const uid = userRef.current?.id;
                  if (uid && fifoManagerRef.current) {
                    if (fifoManagerRef.current.getState().sessionId !== sid) {
                      await fifoManagerRef.current.startSession(sid, uid);
                    }
                    await fifoManagerRef.current.enqueue(
                      samples.map((s) => ({ ...s, sessionId: sid, userId: s.userId ?? uid })),
                    );
                  } else {
                    await clientRef.current.ingestSessionBatch(sid, samples).catch(() => {});
                  }
                }
                await sendResponseToWearOsWatch('/tracking/telemetry/stream/ack', {
                  sessionId: sid,
                  batchId,
                  ok: true,
                  ackedCount: samples.length,
                  lastAckedTimestampMs: lastReceivedMs,
                });
              } else if (msg.path === '/tracking/session/start') {
                const sid = String(body.sessionId ?? '');
                if (sid) {
                  const started = await clientRef.current.startSession(sid);
                  setSessions((prev) =>
                    prev.map((s) => (s.id === started.id ? started : s)),
                  );
                  await sendResponseToWearOsWatch('/tracking/session/start/ack', {
                    sessionId: sid,
                    ok: true,
                    status: started.status,
                  });
                }
              } else if (msg.path === '/tracking/session/stop') {
                const sid = String(body.sessionId ?? '');
                if (sid) {
                  await fifoManagerRef.current?.stopAndFlushToSqlite();
                  const stopped = await clientRef.current.stopSession(sid);
                  setSessions((prev) =>
                    prev.map((s) => (s.id === stopped.id ? stopped : s)),
                  );
                  await sendResponseToWearOsWatch('/tracking/session/stop/ack', {
                    sessionId: sid,
                    ok: true,
                    status: stopped.status,
                  });
                }
              }
            } catch (err) {
              await sendResponseToWearOsWatch(`${msg.path}/ack`, {
                ok: false,
                error: err instanceof Error ? err.message : 'Phone relay error',
              });
            }
          })();
        },
      },
    );
    const unsubAppleWatch = subscribeAppleWatchRelay((payload) => {
      setAppleWatchAttached(true);
      handleGpsFix(payload);
    });
    return () => {
      unsubWearOs();
      unsubAppleWatch();
      imuRef.current.stop();
      phoneLocRef.current.stopWatching();
      bleRef.current.stopSimulator();
      void bleRef.current.disconnect();
      clientRef.current.disconnectWebSocket();
    };
  }, [config.apiBaseUrl, handleGpsFix, refreshSessions]);

  useEffect(() => {
    if (!selectedSessionId || !user) return;
    void loadSelectedSessionDetail(selectedSessionId);
    const selectedSess = sessionsRef.current.find(
      (s) => s.id === selectedSessionId,
    );
    if (selectedSess?.status === 'active') {
      setIsLiveMode(true);
      clientRef.current.subscribeLiveSession(selectedSessionId);
    } else {
      setIsLiveMode(false);
      clientRef.current.unsubscribeLiveSession(selectedSessionId);
    }
  }, [selectedSessionId, user, loadSelectedSessionDetail]);

  const handleStartTracking = async (opts: {
    locationName: string;
    activityType: ActivityType;
    isPublicEvent: boolean;
    invitedEmails: string[];
    scheduledStartAt?: string;
    scheduledEndAt?: string;
    earlyNotificationMinutes?: EarlyNotificationMinutes;
    includeCreatorAsParticipant?: boolean;
  }) => {
    if (!user) return;
    const isScheduled = Boolean(
      opts.scheduledStartAt &&
        new Date(opts.scheduledStartAt).getTime() > Date.now() + 5000,
    );
    const resolvedPlace =
      opts.locationName ||
      (await phoneLocRef.current.resolveCurrentLocationName()) ||
      'Field Session';
    const stampedName = `${resolvedPlace} (${new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })})`;

    const deviceMeta: ActiveDeviceMetadata = {
      ...activeDevice,
      sampleRateHz,
    };

    let created: TrackingSession;
    try {
      created = await clientRef.current.createSession({
        locationName: opts.locationName || stampedName,
        activityType: opts.activityType,
        visibility: opts.isPublicEvent ? 'public_event' : 'private',
        inviteOnly: true,
        sampleRateHz,
        deviceMetadata: deviceMeta,
        invitedEmails: opts.invitedEmails,
        scheduledStartAt: opts.scheduledStartAt,
        scheduledEndAt: opts.scheduledEndAt,
        earlyNotificationMinutes: opts.earlyNotificationMinutes,
        includeCreatorAsParticipant: opts.includeCreatorAsParticipant,
        status: isScheduled ? 'scheduled' : 'active',
      });
    } catch {
      // Offline fallback session stored locally for automatic upload once connectivity returns
      const nowIso = new Date().toISOString();
      created = {
        id: `local-${Date.now()}`,
        ownerUserId: user.id,
        ownerEmail: user.email,
        ownerDisplayName: user.displayName,
        locationName: opts.locationName || stampedName,
        activityType: opts.activityType,
        visibility: opts.isPublicEvent ? 'public_event' : 'private',
        inviteOnly: true,
        status: isScheduled ? 'scheduled' : 'active',
        sampleRateHz,
        deviceMetadata: deviceMeta,
        invitedEmails: opts.invitedEmails,
        participantIds: [user.id],
        scheduledStartAt: opts.scheduledStartAt,
        scheduledEndAt: opts.scheduledEndAt,
        startedAt: opts.scheduledStartAt ?? nowIso,
        updatedAt: nowIso,
      };
    }

    await saveLocalSession(created, {
      syncStatus: created.id.startsWith('local-') ? 'pending_upload' : 'synced',
      uploadedSampleCount: 0,
    });
    setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);

    if (created.status === 'scheduled') {
      setFeedRefreshKey((k) => k + 1);
      setActiveTab('events');
      return;
    }

    setActiveSession(created);
    setSelectedSessionId(created.id);
    setLocalSampleCount(0);
    setLastSample(null);
    setSessionDetail({
      session: created,
      participants: [
        {
          userId: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          displayName: user.displayName,
          email: user.email,
        },
      ],
      tracks: [
        {
          userId: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          displayName: user.displayName,
          email: user.email,
          deviceName: deviceMeta.deviceName,
          sourceType: deviceMeta.sourceType,
          samples: [],
        },
      ],
    });
    clientRef.current.subscribeSessions([created.id]);

    await startActiveInputStream(deviceMeta, sampleRateHz);
  };

  const handleToggleUserWidgetMinimized = useCallback(() => {
    setUserWidgetMinimized((prev) => {
      const next = !prev;
      void saveUserWidgetMinimized(next);
      return next;
    });
  }, []);

  /**
   * Stops tracking locally on this device (flushing buffered FIFO samples to SQLite)
   * without ending the event on the server — allowing the user to resume tracking
   * at any time until the event completes.
   */
  const handleStopTracking = async () => {
    const sess = activeSessionRef.current;
    if (!sess) return;
    stopActiveInputStreams(true);

    const fifoResult = (await fifoManagerRef.current?.stopAndFlushToSqlite()) ?? {
      storedCount: 0,
      ackedCursorMs: 0,
    };
    const fifoSnapshot = fifoManagerRef.current?.getState();

    await saveLocalSession(sess, {
      syncStatus:
        sess.id.startsWith('local-') || (fifoSnapshot?.pendingFifoCount ?? 0) > 0
          ? 'pending_upload'
          : 'synced',
      uploadedSampleCount: fifoSnapshot?.totalAcked ?? fifoResult.storedCount,
      lastAckedTimestampMs: fifoResult.ackedCursorMs,
      pendingStop: false,
    });

    setLocallyStoppedSessions((prev) => ({
      ...prev,
      [sess.id]: sess,
    }));
    setActiveSession(null);
    await refreshPendingUploadCount();
  };

  /**
   * Starts or resumes local tracking on an active/scheduled session.
   * If a host is not yet in `participantIds`, automatically joins them as a participant first.
   */
  const handleResumeTracking = async (session: TrackingSession) => {
    let latest = sessionsRef.current.find((s) => s.id === session.id) ?? session;
    if (isSessionEnded(latest.status)) {
      setLocallyStoppedSessions((prev) => {
        const copy = { ...prev };
        delete copy[session.id];
        return copy;
      });
      return;
    }
    const currentUid = userRef.current?.id;
    if (
      currentUid &&
      !latest.id.startsWith('local-') &&
      !latest.participantIds.includes(currentUid)
    ) {
      try {
        latest = await clientRef.current.joinSessionAsParticipant(latest.id);
        setSessions((prev) => prev.map((s) => (s.id === latest.id ? latest : s)));
        setSessionDetail((prev) =>
          prev && prev.session.id === latest.id
            ? { ...prev, session: latest }
            : prev,
        );
      } catch {
        // Proceed with local tracking even if offline
      }
    }
    setLocallyStoppedSessions((prev) => {
      const copy = { ...prev };
      delete copy[session.id];
      return copy;
    });
    await activateLocalTrackingForSession(latest);
  };

  const handleResumeTrackingRef = useRef(handleResumeTracking);
  handleResumeTrackingRef.current = handleResumeTracking;

  const handleRemoveParticipant = async (
    sessionId: string,
    targetUserId: string,
  ) => {
    if (sessionId.startsWith('local-')) return;
    try {
      const updated = await clientRef.current.removeSessionParticipant(
        sessionId,
        targetUserId,
      );
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setSessionDetail((prev) =>
        prev && prev.session.id === updated.id
          ? { ...prev, session: updated }
          : prev,
      );
      if (
        targetUserId === userRef.current?.id &&
        activeSessionRef.current?.id === sessionId
      ) {
        await handleStopTracking();
      }
    } catch {
      // Ignore error
    }
  };

  /**
   * Event creator action: marks the event complete on the backend and broadcasts
   * `session/<sessionId>/state` (`status: "complete"`) to all subscribed clients.
   */
  const handleEndEvent = async (session: TrackingSession) => {
    setLocallyStoppedSessions((prev) => {
      if (!prev[session.id]) return prev;
      const copy = { ...prev };
      delete copy[session.id];
      return copy;
    });

    if (activeSessionRef.current?.id === session.id) {
      await stopSessionTrackingWithReason('manual');
      return;
    }

    let ended: TrackingSession = {
      ...session,
      status: 'completed',
      endedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (!session.id.startsWith('local-')) {
      try {
        ended = await clientRef.current.stopSession(session.id);
      } catch {
        // Offline — mark completed locally with pendingStop
        await saveLocalSession(ended, {
          syncStatus: 'pending_upload',
          pendingStop: true,
        });
      }
    }
    setSessions((prev) => prev.map((s) => (s.id === ended.id ? ended : s)));
    setSessionDetail((prev) =>
      prev && prev.session.id === ended.id ? { ...prev, session: ended } : prev,
    );
    await refreshPendingUploadCount();
  };

  const handleJoinInvite = async (tokenOrUrl: string) => {
    const token = parseInviteToken(tokenOrUrl);
    if (!token || !user) return;
    try {
      const joined = await clientRef.current.joinEvent({ inviteToken: token });
      await saveLocalSession(joined, { syncStatus: 'synced' });
      setPendingInviteToken(null);
      await refreshSessions();
      if (joined.status === 'scheduled') {
        setSelectedSessionId(null);
        setActiveTab('events');
        return;
      }
      setActiveSession(joined);
      setSelectedSessionId(joined.id);
      setLocalSampleCount(0);
      clientRef.current.subscribeSessions([joined.id]);
      await startActiveInputStream({ ...activeDevice, sampleRateHz }, sampleRateHz);
    } catch (err) {
      setBleError(err instanceof Error ? err.message : 'Unable to join event');
    }
  };

  const handleLogin = async (
    email: string,
    password: string,
    rememberMe: boolean,
  ) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await clientRef.current.login(email, password);
      if (rememberMe) {
        await saveStoredAuth({ token: res.token, user: res.user });
      } else {
        await saveStoredAuth(null);
      }
      authTokenRef.current = res.token;
      setRememberedSession(rememberMe);
      clientRef.current.setAuthToken(res.token);
      setUser(res.user);
      connectBackend(config, res.token);
      await syncPendingRef.current();
      await Promise.all([refreshSessions(), refreshSocial()]);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRegister = async (input: RegisterRequest, rememberMe: boolean) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await clientRef.current.register(input);
      if (rememberMe) {
        await saveStoredAuth({ token: res.token, user: res.user });
      } else {
        await saveStoredAuth(null);
      }
      authTokenRef.current = res.token;
      setRememberedSession(rememberMe);
      clientRef.current.setAuthToken(res.token);
      setUser(res.user);
      connectBackend(config, res.token);
      await Promise.all([refreshSessions(), refreshSocial()]);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleToggleFollowUser = async (targetUserId: string) => {
    const isCurrentlyFollowing = following.some((f) => f.userId === targetUserId);
    try {
      if (isCurrentlyFollowing) {
        await clientRef.current.unfollowUser(targetUserId);
      } else {
        await clientRef.current.followUser(targetUserId);
      }
      await Promise.all([refreshSocial(), refreshSessions()]);
    } catch {
      // Ignore transient network errors
    }
  };

  const handleUnfollowUser = async (targetUserId: string) => {
    await clientRef.current.unfollowUser(targetUserId);
    setFollowing((prev) => prev.filter((u) => u.userId !== targetUserId));
    await refreshSessions();
  };

  const handleRemoveFollower = async (followerUserId: string) => {
    await clientRef.current.removeFollower(followerUserId);
    setFollowers((prev) => prev.filter((u) => u.userId !== followerUserId));
  };

  const handleInviteFriend = async (email: string): Promise<InviteFriendResponse> => {
    const res = await clientRef.current.inviteFriend(email);
    if (res.status === 'followed' || res.status === 'already_following') {
      await Promise.all([refreshSocial(), refreshSessions()]);
    }
    return res;
  };

  const handleUpdateProfile = async (input: UpdateProfileRequest) => {
    const res = await clientRef.current.updateProfile(input);
    authTokenRef.current = res.token;
    if (rememberedSession) {
      await saveStoredAuth({ token: res.token, user: res.user });
    }
    clientRef.current.setAuthToken(res.token);
    setUser(res.user);
    setManualSourceOverride(null);
    setSimulatorOverride(false);
    await refreshSessions();
    if (selectedSessionId) {
      await loadSelectedSessionDetail(selectedSessionId);
    }
  };

  const refreshDeviceProfiles = useCallback(async () => {
    try {
      const res = await clientRef.current.listDeviceProfiles();
      setDeviceProfiles(res.profiles);
    } catch {
      // Offline or unauthenticated
    }
  }, []);

  const handleCreateDeviceProfile = async (input: {
    name: string;
    description?: string;
  }): Promise<DeviceProfileWithTokenResponse> => {
    const res = await clientRef.current.createDeviceProfile(input);
    setDeviceProfiles((prev) => [res.profile, ...prev]);
    return res;
  };

  const handleRegenerateDeviceToken = async (
    profileId: string,
  ): Promise<DeviceProfileWithTokenResponse> => {
    const res = await clientRef.current.regenerateDeviceProfileToken(profileId);
    setDeviceProfiles((prev) =>
      prev.map((p) => (p.id === res.profile.id ? res.profile : p)),
    );
    return res;
  };

  const handleRevokeDeviceToken = async (
    profileId: string,
  ): Promise<RevokeDeviceTokenResponse> => {
    const res = await clientRef.current.revokeDeviceProfileToken(profileId);
    setDeviceProfiles((prev) =>
      prev.map((p) => (p.id === res.profile.id ? res.profile : p)),
    );
    return res;
  };

  const handleDeleteDeviceProfile = async (profileId: string): Promise<void> => {
    await clientRef.current.deleteDeviceProfile(profileId);
    setDeviceProfiles((prev) => prev.filter((p) => p.id !== profileId));
  };

  const handleClaimTracker = async (
    sessionId: string,
    trackerId: string,
  ): Promise<void> => {
    const res = await clientRef.current.claimSessionTracker(sessionId, trackerId);
    setSessions((prev) =>
      prev.map((s) => (s.id === res.session.id ? res.session : s)),
    );
    await loadSelectedSessionDetail(sessionId);
  };

  const handleOpenFollowedUserEvents = useCallback(
    async (targetUserId: string) => {
      const target = following.find((f) => f.userId === targetUserId);
      if (!target) return;

      // Instant client-side preview from currently loaded sessions
      const matchingLocal = sessionsRef.current.filter((s) =>
        isUserPartOfSession(s, targetUserId),
      );
      setFollowedUserEvents({
        user: {
          userId: target.userId,
          firstName: target.firstName,
          lastName: target.lastName,
          displayName: target.displayName,
          email: target.email,
        },
        upcoming: getUpcomingSessionsOrdered(matchingLocal),
        past: getPastSessionsOrdered(matchingLocal),
      });
      setFollowedEventsError(null);
      setFollowedModalVisible(true);
      setFollowedEventsLoading(true);

      try {
        const fresh = await clientRef.current.getFollowedUserEvents(targetUserId);
        setFollowedUserEvents(fresh);
      } catch (err) {
        setFollowedEventsError(
          err instanceof Error ? err.message : 'Unable to load user events',
        );
      } finally {
        setFollowedEventsLoading(false);
      }
    },
    [following],
  );

  const handleUpdateEvent = async (
    sessionId: string,
    input: UpdateSessionRequest,
  ) => {
    const updated = await clientRef.current.updateSession(sessionId, input);
    await saveLocalSession(updated);
    setSessions((prev) =>
      prev
        .map((s) => (s.id === updated.id ? updated : s))
        .sort(
          (a, b) =>
            new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        ),
    );
    setSessionDetail((prev) =>
      prev && prev.session.id === updated.id ? { ...prev, session: updated } : prev,
    );
    setFeedRefreshKey((k) => k + 1);
  };

  const handleDeleteEvent = async (sessionId: string) => {
    if (!sessionId.startsWith('local-')) {
      await clientRef.current.deleteSession(sessionId);
    }
    await removeLocalSession(sessionId);
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setSelectedSessionId((curr) => (curr === sessionId ? null : curr));
    setSessionDetail((prev) => (prev?.session.id === sessionId ? null : prev));
    setFeedRefreshKey((k) => k + 1);
    await refreshPendingUploadCount();
  };

  const handleSelectSource = (source: DeviceSourceType) => {
    if (source === 'simulator') {
      setSimulatorOverride(true);
      setManualSourceOverride(null);
      return;
    }
    setSimulatorOverride(false);
    if (source === 'wear_os' || source === 'apple_watch' || source === 'phone') {
      setManualSourceOverride(source);
    } else {
      setManualSourceOverride('ble_gnss');
    }
  };

  if (!user) {
    if (showServerSetupOnAuth) {
      return (
        <SafeAreaProvider>
          <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
            <StatusBar style="light" />
            <View style={styles.header}>
              <Text style={styles.headerTitle}>Server Configuration</Text>
              <TouchableOpacity onPress={() => setShowServerSetupOnAuth(false)}>
                <Text style={styles.linkText}>Back to Login</Text>
              </TouchableOpacity>
            </View>
            <SettingsPanel
              user={null}
              allowCustomBackend={!IS_PRODUCTION_BUILD}
              config={config}
              wsConnected={wsConnected}
              healthStatus={healthStatus}
              onApplyConfig={(next) => {
                applyAndPersistConfig(next);
              }}
              onResetConfig={resetPersistedConfig}
              onTestHealth={() =>
                void clientRef.current
                  .checkHealth()
                  .then((h) => setHealthStatus(`${h.status} (${h.database})`))
                  .catch((e) =>
                    setHealthStatus(e instanceof Error ? e.message : 'Error'),
                  )
              }
              onUpdateProfile={handleUpdateProfile}
              onLogout={() => {}}
            />
          </SafeAreaView>
        </SafeAreaProvider>
      );
    }

    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
          <StatusBar style="light" />
          <LoginPanel
            pendingInviteToken={pendingInviteToken}
            error={authError}
            busy={authBusy}
            allowCustomBackend={!IS_PRODUCTION_BUILD}
            currentApiBaseUrl={config.apiBaseUrl}
            onSaveBackendHost={(rawHost) => {
              const next = buildEndpointConfigFromHost(
                rawHost,
                '80',
                config.apiKey,
              );
              applyAndPersistConfig(next);
              setAuthError(null);
            }}
            onLogin={(e, p, rem) => void handleLogin(e, p, rem)}
            onRegister={(input, rem) => void handleRegister(input, rem)}
            onConfigureBackend={() => setShowServerSetupOnAuth(true)}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <StatusBar style="light" />
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.headerTitle}>Tracking</Text>
            <Text style={styles.headerSub}>
              ● Logged in: {user.displayName} ({user.email})
            </Text>
          </View>
          <View style={styles.headerRight}>
            <View style={{ alignItems: 'flex-end', gap: 2 }}>
              <Text
                style={[
                  styles.wsBadge,
                  { color: wsConnected ? '#34d399' : '#f87171' },
                ]}
              >
                {wsConnected ? '● WS LIVE' : '○ WS OFFLINE'}
              </Text>
              <Text
                style={[
                  styles.wsBadge,
                  { fontSize: 10, color: mqttConnected ? '#38bdf8' : '#f59e0b' },
                ]}
              >
                {mqttConnected
                  ? `● MQTT${mqttTransportLabel ? ` ${mqttTransportLabel}` : ''}`
                  : '○ MQTT'}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityLabel="Open profile settings"
              style={styles.avatarButton}
              onPress={() => {
                setProfileModalOpen(true);
                void refreshDeviceProfiles();
              }}
            >
              <Text style={styles.avatarText}>
                {getUserInitials(user.firstName, user.lastName)}
              </Text>
              <View style={styles.avatarOnlineDot} />
            </TouchableOpacity>
          </View>
        </View>

        <ProfileSettingsModal
          visible={profileModalOpen}
          user={user}
          rememberedSession={rememberedSession}
          deviceResolutionNote={deviceResolutionNote}
          rateResolutionNote={rateResolutionNote}
          deviceWsUrl={`${config.wsUrl.replace(/\/ws\/?$/, '')}/mqtt`}
          following={following}
          followers={followers}
          deviceProfiles={deviceProfiles}
          onClose={() => setProfileModalOpen(false)}
          onSave={handleUpdateProfile}
          onRefreshSocial={refreshSocial}
          onRefreshDeviceProfiles={refreshDeviceProfiles}
          onCreateDeviceProfile={handleCreateDeviceProfile}
          onRegenerateDeviceToken={handleRegenerateDeviceToken}
          onRevokeDeviceToken={handleRevokeDeviceToken}
          onDeleteDeviceProfile={handleDeleteDeviceProfile}
          onUnfollow={handleUnfollowUser}
          onRemoveFollower={handleRemoveFollower}
          onInviteFriend={handleInviteFriend}
          onViewFollowedUserEvents={(uid) =>
            void handleOpenFollowedUserEvents(uid)
          }
          onLogout={() => {
            stopActiveInputStreams(false);
            clientRef.current.disconnectWebSocket();
            clientRef.current.setAuthToken(null);
            authTokenRef.current = null;
            setRememberedSession(false);
            void saveStoredAuth(null);
            setUser(null);
            setFollowing([]);
            setFollowers([]);
            setDeviceProfiles([]);
            setActiveSession(null);
          }}
        />

        <EditEventModal
          visible={Boolean(editingSession)}
          session={editingSession}
          onClose={() => setEditingSession(null)}
          onSave={handleUpdateEvent}
          onDelete={handleDeleteEvent}
        />

        <FollowedUserEventsModal
          visible={followedModalVisible}
          data={followedUserEvents}
          loading={followedEventsLoading}
          error={followedEventsError}
          onClose={() => setFollowedModalVisible(false)}
          onSelectSession={(session) => {
            setSelectedSessionId(session.id);
            setActiveTab('events');
          }}
        />

        {eventBanner && (
          <View style={styles.eventBanner}>
            <View style={{ flex: 1 }}>
              <Text style={styles.eventBannerTitle}>{eventBanner.title}</Text>
              <Text style={styles.eventBannerBody}>{eventBanner.body}</Text>
            </View>
            <TouchableOpacity onPress={() => setEventBanner(null)}>
              <Text style={styles.eventBannerDismiss}>✕</Text>
            </TouchableOpacity>
          </View>
        )}

        {pendingInviteToken && (
          <View style={styles.invitePrompt}>
            <Text style={styles.invitePromptText}>
              Ready to join invited event!
            </Text>
            <TouchableOpacity
              style={styles.joinBtn}
              onPress={() => void handleJoinInvite(pendingInviteToken)}
            >
              <Text style={styles.joinBtnText}>Join Now</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.body}>
          {activeTab === 'events' && !selectedSessionId && (
            <EventsFeedPanel
              currentUserId={user.id}
              isCurrentUserSuperuser={isSuperuser(user)}
              followingUserIds={following.map((f) => f.userId)}
              filterScope={sessionFilterScope}
              onChangeFilterScope={setSessionFilterScope}
              autoStartStopEvents={Boolean(user.autoStartStopEvents)}
              refreshKey={feedRefreshKey}
              starOverrides={starOverrides}
              onQuerySessions={handleQuerySessions}
              onSessionsLoaded={(loaded) => {
                setSessions((prev) => {
                  const map = new Map(prev.map((s) => [s.id, s]));
                  for (const s of loaded) map.set(s.id, s);
                  return Array.from(map.values());
                });
              }}
              onSelectSession={(sessionId) => setSelectedSessionId(sessionId)}
              onToggleStar={(sess) => void handleToggleStarSession(sess)}
              onStartScheduledEvent={(session) => {
                void handleStartScheduledEvent(session);
                setActiveTab('track');
              }}
              onCreateScheduledEvent={(opts) => {
                void handleStartTracking({
                  locationName: opts.locationName,
                  activityType: opts.activityType,
                  isPublicEvent: opts.isPublicEvent,
                  invitedEmails: opts.invitedEmails,
                  scheduledStartAt: opts.scheduledStartAt,
                  scheduledEndAt: opts.scheduledEndAt,
                });
              }}
              onOpenProfileSettings={() => setProfileModalOpen(true)}
              onOpenFollowedUserEvents={(uid) =>
                void handleOpenFollowedUserEvents(uid)
              }
              onOpenEventMenu={(session) => setEditingSession(session)}
              onRefresh={() => {
                void syncPendingLocalSessions();
                void refreshSessions();
              }}
            />
          )}

          {activeTab === 'events' && selectedSessionId && (
            <>
              {hasActiveScoreboard(sessionDetail?.session.scoreboard) &&
                sessionDetail?.session.scoreboard && (
                  <View style={styles.mobileScorebugBar}>
                    {sessionDetail.session.scoreboard.mode === 'racing' ? (
                      <Text style={styles.mobileScorebugText} numberOfLines={1}>
                        🏁 {sessionDetail.session.scoreboard.period}
                        {'  •  '}
                        {sessionDetail.session.scoreboard.raceOrder
                          .slice(0, 3)
                          .map((uid, idx) => {
                            const track = sessionDetail.tracks.find((t) => t.userId === uid);
                            const name = track?.displayName ?? uid;
                            return `#${idx + 1} ${name}`;
                          })
                          .join('  •  ') || 'Race Order'}
                      </Text>
                    ) : (
                      <Text style={styles.mobileScorebugText} numberOfLines={1}>
                        {sessionDetail.session.scoreboard.homeTeamName}{' '}
                        <Text style={styles.mobileScorebugScore}>
                          {sessionDetail.session.scoreboard.homeScore}
                        </Text>
                        {' - '}
                        <Text style={styles.mobileScorebugScore}>
                          {sessionDetail.session.scoreboard.awayScore}
                        </Text>{' '}
                        {sessionDetail.session.scoreboard.awayTeamName}
                        {'  •  '}
                        {sessionDetail.session.scoreboard.period}
                      </Text>
                    )}
                  </View>
                )}
              <SessionMapPanel
              currentUserId={user.id}
              isCurrentUserSuperuser={isSuperuser(user)}
              followingUserIds={following.map((f) => f.userId)}
              selectedSessionId={selectedSessionId}
              sessionDetail={sessionDetail}
              activeSessionId={activeSession?.id ?? null}
              locallyStoppedSessionIds={new Set(Object.keys(locallyStoppedSessions))}
              userWidgetMinimized={userWidgetMinimized}
              onToggleUserWidgetMinimized={handleToggleUserWidgetMinimized}
              onStopLocalTracking={() => void handleStopTracking()}
              onResumeLocalTracking={(sess) => void handleResumeTracking(sess)}
              onEndEvent={(sess) => void handleEndEvent(sess)}
              onRemoveParticipant={(sid, uid) => void handleRemoveParticipant(sid, uid)}
              isLiveMode={isLiveMode}
              onActivateLive={() => {
                if (!selectedSessionId) return;
                setIsLiveMode(true);
                clientRef.current.subscribeLiveSession(selectedSessionId);
              }}
              onScrubAwayFromLive={() => {
                setIsLiveMode(false);
                clientRef.current.unsubscribeLiveSession(
                  selectedSessionId ?? undefined,
                );
              }}
              onCloseSession={handleCloseSession}
              onToggleStar={(sess) => void handleToggleStarSession(sess)}
              onToggleFollow={(targetId) => void handleToggleFollowUser(targetId)}
              onClaimTracker={handleClaimTracker}
              onOpenFollowedUserEvents={(uid) =>
                void handleOpenFollowedUserEvents(uid)
              }
              onOpenEventMenu={(session) => setEditingSession(session)}
              onRefresh={() => {
                void syncPendingLocalSessions();
                void refreshSessions();
                if (selectedSessionId) {
                  void loadSelectedSessionDetail(selectedSessionId);
                }
                void refreshSocial();
              }}
            />
            </>
          )}

          {activeTab === 'track' && (
            <TrackControlPanel
              currentUserId={user.id}
              isCurrentUserSuperuser={isSuperuser(user)}
              activeDevice={activeDevice}
              deviceResolutionNote={deviceResolutionNote}
              rateResolutionNote={rateResolutionNote}
              signalStatus={signalStatus}
              trackingRateMode={trackingRateMode}
              pendingUploadCount={pendingUploadCount}
              syncStatusMessage={syncStatusMessage}
              fifoState={fifoState}
              mqttConnected={mqttConnected}
              activeSession={activeSession}
              locallyStoppedSessions={Object.values(locallyStoppedSessions).filter(
                (s) => !isSessionEnded(s.status),
              )}
              localSampleCount={localSampleCount}
              lastSample={lastSample}
              sampleRateHz={sampleRateHz}
              sensorRateHz={sensorRateHz}
              kalmanInterpolationEnabled={kalmanInterpolationEnabled}
              onStartTracking={(opts) => void handleStartTracking(opts)}
              onStopTracking={() => void handleStopTracking()}
              onResumeTracking={(sess) => void handleResumeTracking(sess)}
              onEndEvent={(sess) => void handleEndEvent(sess)}
              onSyncPendingUploads={() => void syncPendingLocalSessions()}
              onResyncAllCached={() => {
                if (userRef.current) {
                  void fifoManagerRef.current?.resyncAllFromSqlite(userRef.current.id);
                }
              }}
              onJoinInviteToken={(tok) => void handleJoinInvite(tok)}
              onInviteEmailToActive={(email) => {
                if (!activeSession) return;
                void clientRef.current
                  .inviteToEvent(activeSession.id, [email])
                  .then((updated) => setActiveSession(updated));
              }}
              onOpenDevicesTab={() => setActiveTab('devices')}
            />
          )}

          {activeTab === 'devices' && (
            <DeviceScannerPanel
              activeDevice={activeDevice}
              signalStatus={signalStatus}
              scanning={scanning}
              discoveredDevices={discoveredDevices}
              connectedBleId={connectedBleId}
              lastError={bleError}
              onSelectSource={handleSelectSource}
              onToggleScan={() => {
                if (scanning) {
                  bleRef.current.stopScan();
                  setScanning(false);
                  return;
                }
                setBleError(null);
                setDiscoveredDevices([]);
                setScanning(true);
                bleRef.current.startScan(
                  (dev) =>
                    setDiscoveredDevices((prev) =>
                      prev.some((d) => d.id === dev.id) ? prev : [...prev, dev],
                    ),
                  (err) => {
                    setBleError(err);
                    setScanning(false);
                  },
                );
              }}
              onConnectBle={(id) =>
                void bleRef.current
                  .connectAndStream(
                    id,
                    (payload) => handleBleFix(payload),
                    (err) => setBleError(err),
                  )
                  .then(({ deviceId, deviceName }) => {
                    setConnectedBleDevice({ deviceId, deviceName });
                    setSimulatorOverride(false);
                  })
                  .catch((err) =>
                    setBleError(
                      err instanceof Error ? err.message : 'BLE GNSS connect failed',
                    ),
                  )
              }
              onDisconnectBle={() =>
                void bleRef.current
                  .disconnect()
                  .then(() => setConnectedBleDevice(null))
              }
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPanel
              user={user}
              rememberedSession={rememberedSession}
              allowCustomBackend={!IS_PRODUCTION_BUILD}
              deviceResolutionNote={deviceResolutionNote}
              rateResolutionNote={rateResolutionNote}
              config={config}
              wsConnected={wsConnected}
              healthStatus={healthStatus}
              onApplyConfig={applyAndPersistConfig}
              onResetConfig={resetPersistedConfig}
              onTestHealth={() =>
                void clientRef.current
                  .checkHealth()
                  .then((h) => setHealthStatus(`${h.status} (${h.database})`))
                  .catch((e) =>
                    setHealthStatus(e instanceof Error ? e.message : 'Error'),
                  )
              }
              onUpdateProfile={handleUpdateProfile}
              onLogout={() => {
                stopActiveInputStreams(false);
                clientRef.current.disconnectWebSocket();
                clientRef.current.setAuthToken(null);
                authTokenRef.current = null;
                setRememberedSession(false);
                void saveStoredAuth(null);
                setUser(null);
                setFollowing([]);
                setFollowers([]);
                setActiveSession(null);
              }}
            />
          )}
        </View>

        <View style={styles.tabBar}>
          {(
            [
              {
                key: 'events',
                label: selectedSessionId ? 'EVENTS (MAP)' : 'EVENTS',
              },
              { key: 'track', label: 'TRACK' },
              { key: 'devices', label: 'DEVICES' },
              { key: 'settings', label: 'SETTINGS' },
            ] as Array<{ key: TabKey; label: string }>
          ).map((tab) => (
            <TouchableOpacity
              key={tab.key}
              accessibilityLabel={`Tab ${tab.key}`}
              style={[styles.tabItem, activeTab === tab.key && styles.tabItemActive]}
              onPress={() => {
                if (tab.key === 'events' && activeTab === 'events' && selectedSessionId) {
                  handleCloseSession();
                } else {
                  setActiveTab(tab.key);
                }
              }}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  activeTab === tab.key && styles.tabLabelActive,
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#020617' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  headerLeft: { flex: 1, paddingRight: 8 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  headerSub: { color: '#94a3b8', fontSize: 11 },
  wsBadge: { fontSize: 12, fontWeight: '700' },
  avatarButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#0284c7',
    borderWidth: 2,
    borderColor: '#38bdf8',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  avatarText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  avatarOnlineDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#34d399',
    borderWidth: 2,
    borderColor: '#020617',
  },
  linkText: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
  invitePrompt: {
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  eventBanner: {
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    borderBottomWidth: 1,
    borderBottomColor: '#10b981',
    paddingHorizontal: 14,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  eventBannerTitle: { color: '#6ee7b7', fontSize: 12, fontWeight: '800' },
  eventBannerBody: { color: '#e2e8f0', fontSize: 11, marginTop: 2 },
  eventBannerDismiss: { color: '#94a3b8', fontSize: 16, fontWeight: '700', paddingHorizontal: 6 },
  invitePromptText: { color: '#e0f2fe', fontSize: 13, fontWeight: '600' },
  joinBtn: {
    backgroundColor: '#0284c7',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  joinBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  body: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
    backgroundColor: '#0f172a',
  },
  tabItem: {
    flex: 1,
    paddingVertical: 14,
    alignItems: 'center',
  },
  tabItemActive: {
    borderTopWidth: 2,
    borderTopColor: '#38bdf8',
  },
  tabLabel: { color: '#94a3b8', fontSize: 10, fontWeight: '700' },
  tabLabelActive: { color: '#38bdf8' },
  mobileScorebugBar: {
    backgroundColor: '#0f172a',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: 'center',
  },
  mobileScorebugText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '600',
  },
  mobileScorebugScore: {
    color: '#38bdf8',
    fontWeight: '800',
  },
});
