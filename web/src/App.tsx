import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTIVITY_TYPES,
  canUserClaimTracker,
  DEFAULT_SPEED_WINDOW_SECONDS,
  EARLY_NOTIFICATION_OPTIONS,
  formatGenderLabel,
  formatRelativeEventTime,
  formatSourceLabel,
  GENDER_OPTIONS,
  getPastSessionsOrdered,
  getUpcomingSessionsOrdered,
  getUserInitials,
  isAtLeastAge,
  isSessionEnded,
  isSessionScheduledForToday,
  isSuperuser,
  isUserPartOfSession,
  MAX_LIVE_POSITION_USERS,
  MINIMUM_USER_AGE_YEARS,
  normalizeEarlyNotificationMinutes,
  PREFERRED_TRACKING_DEVICE_OPTIONS,
  PREFERRED_UPDATE_RATE_OPTIONS,
  selectPrioritizedLiveParticipants,
  TRACK_COLORS,
  type ActivityType,
  type DeviceProfile,
  type EarlyNotificationMinutes,
  type EventPreview,
  type FollowedUserEventsResponse,
  type MapLayerMode,
  type PreferredTrackingDevice,
  type PreferredUpdateRate,
  type SessionDetailResponse,
  type SessionFilterScope,
  type SessionStateMqttMessage,
  type SocialUserSummary,
  type TrackingSession,
  type UserGender,
  type UserProfile,
} from '@tracking/shared';
import {
  buildDeviceMqttTcpUrl,
  buildDeviceWsUrl,
  connectSessionSocket,
  webApi,
  type SessionSocketController,
} from './api';
import { SessionMap } from './components/SessionMap';
import { SpeedTelemetryCard } from './components/SpeedTelemetryCard';
import { SuperuserCatalogTab } from './components/SuperuserCatalogTab';
import { ShareLinkModal } from './components/ShareLinkModal';
import { PublicShareKioskPage } from './components/PublicShareKioskPage';
import { PrivateScoreboardPage } from './components/PrivateScoreboardPage';
import { ScorebugWidget } from './components/ScorebugWidget';
import { SessionsFeedView } from './components/SessionsFeedView';
import { WebMqttSessionStateClient } from './mqttClient';

const TOKEN_STORAGE_KEY = 'tracking_web_token';
const USER_WIDGET_MINIMIZED_KEY = 'tracking_web_user_widget_minimized';

function getShareRouteFromUrl(): {
  shareToken: string;
  mode: 'fan' | 'kiosk' | 'scoreboard';
} | null {
  const params = new URLSearchParams(window.location.search);
  const kioskQuery =
    params.get('kiosk') === '1' || params.get('kiosk') === 'true';
  const scoreboardQuery =
    params.get('scoreboard') === '1' || params.get('scoreboard') === 'true';
  const match = window.location.pathname.match(
    /^\/share\/([^/]+)(\/kiosk|\/scoreboard)?\/?$/,
  );
  if (match) {
    const suffix = match[2];
    const mode =
      suffix === '/scoreboard' || scoreboardQuery
        ? 'scoreboard'
        : suffix === '/kiosk' || kioskQuery
          ? 'kiosk'
          : 'fan';
    return {
      shareToken: decodeURIComponent(match[1]),
      mode,
    };
  }
  const tokenParam = params.get('share');
  if (tokenParam) {
    const mode = scoreboardQuery ? 'scoreboard' : kioskQuery ? 'kiosk' : 'fan';
    return { shareToken: tokenParam, mode };
  }
  return null;
}

function getInviteTokenFromUrl(): string | null {
  const match = window.location.pathname.match(/^\/join\/([^/]+)/);
  if (match) return decodeURIComponent(match[1]);
  const params = new URLSearchParams(window.location.search);
  return params.get('invite');
}

function toDateTimeLocalValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getMaxAdultDateIso(): string {
  const now = new Date();
  const y = now.getUTCFullYear() - MINIMUM_USER_AGE_YEARS;
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function App() {
  const shareRoute = getShareRouteFromUrl();
  if (shareRoute) {
    if (shareRoute.mode === 'scoreboard') {
      return <PrivateScoreboardPage shareToken={shareRoute.shareToken} />;
    }
    return <PublicShareKioskPage shareToken={shareRoute.shareToken} />;
  }
  return <PortalApp />;
}

function PortalApp() {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem(TOKEN_STORAGE_KEY),
  );
  const [user, setUser] = useState<UserProfile | null>(null);
  const [mainTab, setMainTab] = useState<'workspace' | 'superuser'>('workspace');
  const [shareLinkSession, setShareLinkSession] = useState<TrackingSession | null>(
    null,
  );
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [gender, setGender] = useState<UserGender>('not_specified');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [rememberedOnDevice, setRememberedOnDevice] = useState<boolean>(() =>
    Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)),
  );
  const [authError, setAuthError] = useState<string | null>(null);

  // Personal Settings modal & Social / Device Profiles sub-pages
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profilePage, setProfilePage] = useState<
    'main' | 'following' | 'followers' | 'devices'
  >('main');
  const [following, setFollowing] = useState<SocialUserSummary[]>([]);
  const [followers, setFollowers] = useState<SocialUserSummary[]>([]);
  const [deviceProfiles, setDeviceProfiles] = useState<DeviceProfile[]>([]);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceDescription, setNewDeviceDescription] = useState('');
  const [revealedDat, setRevealedDat] = useState<{
    profileName: string;
    token: string;
  } | null>(null);
  const [deviceProfileBusy, setDeviceProfileBusy] = useState(false);
  const [deviceProfileError, setDeviceProfileError] = useState<string | null>(null);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [inviteFriendEmail, setInviteFriendEmail] = useState('');
  const [inviteFriendBusy, setInviteFriendBusy] = useState(false);
  const [inviteFriendFeedback, setInviteFriendFeedback] = useState<string | null>(
    null,
  );
  const [socialError, setSocialError] = useState<string | null>(null);
  const [editFirstName, setEditFirstName] = useState('');
  const [editLastName, setEditLastName] = useState('');
  const [editGender, setEditGender] = useState<UserGender>('not_specified');
  const [editDateOfBirth, setEditDateOfBirth] = useState('');
  const [editPreferredDevice, setEditPreferredDevice] =
    useState<PreferredTrackingDevice>('auto');
  const [editPreferredUpdateRate, setEditPreferredUpdateRate] =
    useState<PreferredUpdateRate>('auto');
  const [editAutoStartStop, setEditAutoStartStop] = useState<boolean>(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);

  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(() =>
    getInviteTokenFromUrl(),
  );
  const [invitePreview, setInvitePreview] = useState<EventPreview | null>(null);

  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [feedRefreshKey, setFeedRefreshKey] = useState(0);
  const [starOverrides, setStarOverrides] = useState<
    Record<string, { starred: boolean; tags?: string[] }>
  >({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetailResponse | null>(null);
  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(null);
  const [hoveredParticipantId, setHoveredParticipantId] = useState<string | null>(null);
  const [layerMode, setLayerMode] = useState<MapLayerMode>('positions');
  const [speedWindowSeconds, setSpeedWindowSeconds] = useState<number>(
    DEFAULT_SPEED_WINDOW_SECONDS,
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [mqttConnected, setMqttConnected] = useState(false);
  const [followLive, setFollowLive] = useState(true);
  const [isLiveMode, setIsLiveMode] = useState(false);
  const [locallyStoppedSessionIds, setLocallyStoppedSessionIds] = useState<
    Record<string, boolean>
  >({});
  const [userWidgetMinimized, setUserWidgetMinimized] = useState<boolean>(
    () => localStorage.getItem(USER_WIDGET_MINIMIZED_KEY) === 'true',
  );
  const [liveClockMs, setLiveClockMs] = useState(() => Date.now());
  const socketCtrlRef = useRef<SessionSocketController | null>(null);
  const mqttClientRef = useRef<WebMqttSessionStateClient>(
    new WebMqttSessionStateClient(),
  );
  const selectedIdRef = useRef<string | null>(null);
  const locallyStoppedRef = useRef<Record<string, boolean>>({});
  const sessionsRef = useRef<TrackingSession[]>([]);
  selectedIdRef.current = selectedId;
  locallyStoppedRef.current = locallyStoppedSessionIds;
  sessionsRef.current = sessions;
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
  const inviteCopiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setInviteLinkCopied(false);
    if (inviteCopiedTimerRef.current !== null) {
      window.clearTimeout(inviteCopiedTimerRef.current);
      inviteCopiedTimerRef.current = null;
    }
    return () => {
      if (inviteCopiedTimerRef.current !== null) {
        window.clearTimeout(inviteCopiedTimerRef.current);
        inviteCopiedTimerRef.current = null;
      }
    };
  }, [selectedId]);

  const toggleUserWidgetMinimized = useCallback(() => {
    setUserWidgetMinimized((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(USER_WIDGET_MINIMIZED_KEY, next ? 'true' : 'false');
      } catch {
        // ignore storage error
      }
      return next;
    });
  }, []);

  // Connect to Mosquitto over WebSocket (/mqtt) and handle QoS 0 `session/<id>/state` broadcasts
  useEffect(() => {
    if (!user || !token) {
      mqttClientRef.current.disconnect();
      setMqttConnected(false);
      return;
    }

    mqttClientRef.current.connect({
      url: buildDeviceWsUrl(),
      userId: user.id,
      authToken: token,
      onStatusChange: setMqttConnected,
      onSessionState: (msg: SessionStateMqttMessage) => {
        const known = sessionsRef.current.find((s) => s.id === msg.sessionId);
        const label = known?.locationName ?? msg.sessionId;

        if (msg.status === 'active') {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === msg.sessionId
                ? {
                    ...s,
                    status: 'active',
                    startedAt: msg.timestamp || s.startedAt,
                    updatedAt: msg.timestamp || new Date().toISOString(),
                  }
                : s,
            ),
          );
          setDetail((prev) =>
            prev && prev.session.id === msg.sessionId
              ? {
                  ...prev,
                  session: {
                    ...prev.session,
                    status: 'active',
                    startedAt: msg.timestamp || prev.session.startedAt,
                    updatedAt: msg.timestamp || new Date().toISOString(),
                  },
                }
              : prev,
          );
          if (
            selectedIdRef.current === msg.sessionId &&
            !locallyStoppedRef.current[msg.sessionId]
          ) {
            setIsLiveMode(true);
            setSliderValue(1000);
            socketCtrlRef.current?.subscribeLive(msg.sessionId);
          }
          const byLabel =
            msg.startedByName && msg.startedByName !== 'auto'
              ? msg.startedByName
              : 'scheduled auto-start';
          setFeedRefreshKey((k) => k + 1);
          setStatusMessage(`MQTT: "${label}" is now active (started by ${byLabel}).`);
          return;
        }

        if (msg.status === 'complete') {
          const endTs = msg.timestamp || new Date().toISOString();
          setLocallyStoppedSessionIds((prev) => {
            if (!prev[msg.sessionId]) return prev;
            const copy = { ...prev };
            delete copy[msg.sessionId];
            return copy;
          });
          setSessions((prev) =>
            prev.map((s) =>
              s.id === msg.sessionId
                ? { ...s, status: 'completed', endedAt: endTs, updatedAt: endTs }
                : s,
            ),
          );
          setDetail((prev) =>
            prev && prev.session.id === msg.sessionId
              ? {
                  ...prev,
                  session: {
                    ...prev.session,
                    status: 'completed',
                    endedAt: endTs,
                    updatedAt: endTs,
                  },
                }
              : prev,
          );
          if (selectedIdRef.current === msg.sessionId) {
            setIsLiveMode(false);
            socketCtrlRef.current?.unsubscribeLive(msg.sessionId);
          }
          setFeedRefreshKey((k) => k + 1);
          const byLabel =
            msg.endedByName && msg.endedByName !== 'auto'
              ? msg.endedByName
              : 'scheduled auto-end';
          setStatusMessage(`MQTT: "${label}" completed (${byLabel}).`);
        }
      },
      onSessionScoreboard: (incomingSessionId, scoreboard) => {
        setDetail((prev) => {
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

    return () => {
      mqttClientRef.current.disconnect();
    };
  }, [user?.id, token]);

  // Subscribe to `session/<sessionId>/state` (QoS 0) for all sessions occurring today
  useEffect(() => {
    if (!user) {
      mqttClientRef.current.syncSessionStateSubscriptions([]);
      return;
    }
    const todayIds = sessions
      .filter((s) => isSessionScheduledForToday(s))
      .map((s) => s.id);
    mqttClientRef.current.syncSessionStateSubscriptions(todayIds);
  }, [sessions, user, mqttConnected]);

  // Subscribe to `session/<sessionId>/scoreboard` for the currently open session
  useEffect(() => {
    if (!user || !selectedId) {
      mqttClientRef.current.syncScoreboardSubscriptions([]);
      return;
    }
    mqttClientRef.current.syncScoreboardSubscriptions([selectedId]);
  }, [selectedId, user, mqttConnected]);

  const handleStopTrackingLocally = useCallback((sessionId: string) => {
    setLocallyStoppedSessionIds((prev) => ({ ...prev, [sessionId]: true }));
    setIsLiveMode(false);
    setFollowLive(false);
    socketCtrlRef.current?.unsubscribeLive(sessionId);
    setStatusMessage(
      'Stopped tracking updates locally for this event. Click Resume to continue until the event ends.',
    );
  }, []);

  const handleResumeTrackingLocally = useCallback((session: TrackingSession) => {
    if (isSessionEnded(session.status)) return;
    setLocallyStoppedSessionIds((prev) => {
      if (!prev[session.id]) return prev;
      const copy = { ...prev };
      delete copy[session.id];
      return copy;
    });
    setFollowLive(true);
    setIsLiveMode(true);
    setSliderValue(1000);
    socketCtrlRef.current?.subscribeLive(session.id);
    setStatusMessage(`Resumed live tracking for "${session.locationName}".`);
  }, []);

  const handleEndEvent = useCallback(
    async (sessionId: string) => {
      if (!token) return;
      try {
        const res = await webApi.stopSession(token, sessionId);
        setLocallyStoppedSessionIds((prev) => {
          if (!prev[sessionId]) return prev;
          const copy = { ...prev };
          delete copy[sessionId];
          return copy;
        });
        setSessions((prev) =>
          prev.map((s) => (s.id === res.session.id ? res.session : s)),
        );
        setDetail((prev) =>
          prev && prev.session.id === res.session.id
            ? { ...prev, session: res.session }
            : prev,
        );
        setIsLiveMode(false);
        socketCtrlRef.current?.unsubscribeLive(sessionId);
        setFeedRefreshKey((k) => k + 1);
        setStatusMessage(
          `Ended event "${res.session.locationName}" and notified all participants.`,
        );
      } catch (err) {
        setStatusMessage(
          err instanceof Error ? err.message : 'Unable to end event',
        );
      }
    },
    [token],
  );

  // Timeline slider state (0..1000 normalized range mapped to session timestamps)
  const [sliderValue, setSliderValue] = useState(1000);
  const [playing, setPlaying] = useState(false);

  // Public event creation & join-by-token forms
  const [sessionFilterScope, setSessionFilterScope] =
    useState<SessionFilterScope>('all');
  const [followedModalData, setFollowedModalData] =
    useState<FollowedUserEventsResponse | null>(null);
  const [followedModalTab, setFollowedModalTab] = useState<'upcoming' | 'past'>(
    'upcoming',
  );
  const [followedModalLoading, setFollowedModalLoading] = useState(false);
  const [followedModalError, setFollowedModalError] = useState<string | null>(
    null,
  );
  const [showEventForm, setShowEventForm] = useState(false);
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [joinTokenInput, setJoinTokenInput] = useState('');
  const [eventLocationName, setEventLocationName] = useState('');
  const [eventActivity, setEventActivity] = useState<ActivityType>('soccer');
  const [eventSampleHz, setEventSampleHz] = useState(1);
  const [eventScheduledStart, setEventScheduledStart] = useState('');
  const [eventDurationMinutes, setEventDurationMinutes] = useState(60);
  const [eventEarlyNotificationMinutes, setEventEarlyNotificationMinutes] =
    useState<EarlyNotificationMinutes>(0);
  const [eventIncludeCreator, setEventIncludeCreator] = useState(true);
  const [eventInvitesText, setEventInvitesText] = useState('');
  const [additionalInviteEmail, setAdditionalInviteEmail] = useState('');

  // Creator Event Edit/Delete modal
  const [editingSession, setEditingSession] = useState<TrackingSession | null>(
    null,
  );
  const [editEventName, setEditEventName] = useState('');
  const [editEventActivity, setEditEventActivity] =
    useState<ActivityType>('running');
  const [editEventStart, setEditEventStart] = useState('');
  const [editEventEnd, setEditEventEnd] = useState('');
  const [editEventEarlyMinutes, setEditEventEarlyMinutes] =
    useState<EarlyNotificationMinutes>(0);
  const [participantActionBusy, setParticipantActionBusy] = useState(false);
  const [editEventError, setEditEventError] = useState<string | null>(null);
  const [editEventBusy, setEditEventBusy] = useState(false);
  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState(false);

  const maxAdultDob = useMemo(() => getMaxAdultDateIso(), []);

  useEffect(() => {
    if (!pendingInviteToken) return;
    webApi
      .previewEvent(pendingInviteToken)
      .then((res) => setInvitePreview(res.event))
      .catch(() => setInvitePreview(null));
  }, [pendingInviteToken]);

  const loadSessions = useCallback(async (activeToken: string) => {
    const res = await webApi.listSessions(activeToken);
    const sorted = [...res.sessions].sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );
    setSessions(sorted);
    setFeedRefreshKey((k) => k + 1);
  }, []);

  const closeSessionStateOnly = useCallback(() => {
    if (selectedIdRef.current) {
      socketCtrlRef.current?.unsubscribeLive(selectedIdRef.current);
    }
    setSelectedId(null);
    setDetail(null);
    setPlaying(false);
    setIsLiveMode(false);
    setClaimError(null);
  }, []);

  const handleCloseSession = useCallback(() => {
    closeSessionStateOnly();
    const state = window.history.state as { trackingSessionId?: string } | null;
    if (state?.trackingSessionId) {
      window.history.back();
    }
  }, [closeSessionStateOnly]);

  // Sync open session with browser history so the browser Back button exits back to the feed
  useEffect(() => {
    const state = window.history.state as { trackingSessionId?: string } | null;
    if (selectedId && state?.trackingSessionId !== selectedId) {
      window.history.pushState(
        { ...(state ?? {}), trackingSessionId: selectedId },
        '',
        window.location.href,
      );
    }
  }, [selectedId]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as { trackingSessionId?: string } | null;
      const historySid = state?.trackingSessionId ?? null;
      if (!historySid && selectedIdRef.current) {
        closeSessionStateOnly();
      } else if (historySid && historySid !== selectedIdRef.current) {
        setSelectedId(historySid);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [closeSessionStateOnly]);

  const handleToggleStarSession = useCallback(
    async (session: TrackingSession) => {
      if (!token) return;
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
      setDetail((prev) =>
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
        const res = await webApi.toggleSessionStar(
          token,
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
        setDetail((prev) =>
          prev && prev.session.id === res.session.id
            ? { ...prev, session: res.session }
            : prev,
        );
      } catch (err) {
        // Revert optimistic update on failure
        setStarOverrides((prev) => ({
          ...prev,
          [session.id]: { starred: currentStarred, tags: session.tags },
        }));
        setStatusMessage(
          err instanceof Error ? err.message : 'Unable to update session star',
        );
      }
    },
    [token, starOverrides],
  );

  const loadSocial = useCallback(async (activeToken: string) => {
    const [followingRes, followersRes] = await Promise.all([
      webApi.listFollowing(activeToken),
      webApi.listFollowers(activeToken),
    ]);
    setFollowing(followingRes.following);
    setFollowers(followersRes.followers);
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setFollowing([]);
      setFollowers([]);
      return;
    }
    webApi
      .me(token)
      .then((res) => {
        setUser(res.user);
        return Promise.all([
          loadSessions(token),
          loadSocial(token),
          webApi
            .listDeviceProfiles(token)
            .then((dp) => setDeviceProfiles(dp.profiles))
            .catch(() => {}),
        ]);
      })
      .catch(() => {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
      });
  }, [token, loadSessions, loadSocial]);

  const openProfileSettings = () => {
    if (!user) return;
    setEditFirstName(user.firstName);
    setEditLastName(user.lastName);
    setEditGender(user.gender);
    setEditDateOfBirth(user.dateOfBirth);
    setEditPreferredDevice(user.preferredTrackingDevice ?? 'auto');
    setEditPreferredUpdateRate(user.preferredUpdateRate ?? 'auto');
    setEditAutoStartStop(Boolean(user.autoStartStopEvents));
    setProfileError(null);
    setSocialError(null);
    setInviteFriendFeedback(null);
    setProfilePage('main');
    setShowProfileModal(true);
    if (token) {
      void loadSocial(token).catch(() => {});
      void webApi
        .listDeviceProfiles(token)
        .then((res) => setDeviceProfiles(res.profiles))
        .catch(() => {});
    }
  };

  const followingIdSet = useMemo(
    () => new Set(following.map((f) => f.userId)),
    [following],
  );

  const handleToggleFollowUser = async (targetUserId: string, displayName: string) => {
    if (!token) return;
    setSocialError(null);
    try {
      if (followingIdSet.has(targetUserId)) {
        await webApi.unfollowUser(token, targetUserId);
        setStatusMessage(`Unfollowed ${displayName}.`);
      } else {
        await webApi.followUser(token, targetUserId);
        setStatusMessage(
          `Now following ${displayName}. Their events now appear in your sessions list.`,
        );
      }
      await Promise.all([loadSocial(token), loadSessions(token)]);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Unable to update follow status',
      );
    }
  };

  const handleUnfollowFromList = async (target: SocialUserSummary) => {
    if (!token) return;
    setSocialError(null);
    try {
      await webApi.unfollowUser(token, target.userId);
      setFollowing((prev) => prev.filter((u) => u.userId !== target.userId));
      await loadSessions(token);
      setStatusMessage(`Unfollowed ${target.displayName}.`);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Unable to unfollow user');
    }
  };

  const handleRemoveFollowerFromList = async (follower: SocialUserSummary) => {
    if (!token) return;
    setSocialError(null);
    try {
      await webApi.removeFollower(token, follower.userId);
      setFollowers((prev) => prev.filter((u) => u.userId !== follower.userId));
      setStatusMessage(
        `Removed ${follower.displayName} from your followers. They can follow you again later.`,
      );
    } catch (err) {
      setSocialError(
        err instanceof Error ? err.message : 'Unable to remove follower',
      );
    }
  };

  const handleInviteFriendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !inviteFriendEmail.trim()) return;
    setSocialError(null);
    setInviteFriendFeedback(null);
    setInviteFriendBusy(true);
    try {
      const res = await webApi.inviteFriend(token, inviteFriendEmail.trim());
      setInviteFriendEmail('');
      setInviteFriendFeedback(res.message);
      if (res.status === 'followed' || res.status === 'already_following') {
        await Promise.all([loadSocial(token), loadSessions(token)]);
      }
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Unable to invite friend');
    } finally {
      setInviteFriendBusy(false);
    }
  };

  useEffect(() => {
    if (!token || !selectedId) {
      setDetail(null);
      setSelectedParticipantId(null);
      return;
    }

    let cancelled = false;
    webApi
      .getSessionDetail(token, selectedId)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          const activeUserInSession =
            user && res.tracks.some((t) => t.userId === user.id);
          setSelectedParticipantId(
            activeUserInSession ? user.id : (res.tracks[0]?.userId ?? null),
          );
          const isActive = res.session.status === 'active';
          setLayerMode('positions');
          setIsLiveMode(isActive);
          setSliderValue(1000);
          if (isActive) {
            socketCtrlRef.current?.subscribeLive(res.session.id);
          } else {
            socketCtrlRef.current?.unsubscribeLive(res.session.id);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusMessage(err instanceof Error ? err.message : 'Unable to load session');
        }
      });

    const mergeLiveSamples = (incoming: import('@tracking/shared').PositionHistorySample[]) => {
      if (incoming.length === 0) return;
      setDetail((prev) => {
        if (!prev || prev.session.id !== selectedId) return prev;
        const nextTracks = [...prev.tracks];
        for (const sample of incoming) {
          const key = sample.userId ?? sample.deviceId;
          const idx = nextTracks.findIndex((t) => t.userId === key);
          if (idx >= 0) {
            const existingSamples = nextTracks[idx].samples;
            const last = existingSamples[existingSamples.length - 1];
            if (
              last &&
              last.id === sample.id &&
              last.recordedAt === sample.recordedAt
            ) {
              continue;
            }
            nextTracks[idx] = {
              ...nextTracks[idx],
              deviceName: sample.deviceName ?? nextTracks[idx].deviceName,
              sourceType: sample.sourceType,
              samples: [...existingSamples, sample],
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
    };

    const socketCtrl = connectSessionSocket(token, selectedId, {
      initialSubscribeLive: false,
      onStatusChange: setWsConnected,
      onPosition: (sample) => {
        mergeLiveSamples([sample]);
      },
      onLiveSnapshot: ({ positions }) => {
        mergeLiveSamples(positions);
      },
      onSessionStarted: ({ session, triggeredByName }) => {
        setSessions((prev) => [
          session,
          ...prev.filter((s) => s.id !== session.id),
        ]);
        setStatusMessage(
          `Event "${session.locationName}" started by ${triggeredByName} — tracking enabled.`,
        );
      },
      onSessionStopped: ({ session, reason }) => {
        setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
        if (session.id === selectedId) {
          setIsLiveMode(false);
          socketCtrlRef.current?.unsubscribeLive(session.id);
        }
        setStatusMessage(
          reason === 'scheduled_end'
            ? `Event "${session.locationName}" reached its scheduled end time and stopped.`
            : `Event "${session.locationName}" has ended.`,
        );
      },
      onSessionDeleted: (deletedSessionId) => {
        setSessions((prev) => prev.filter((s) => s.id !== deletedSessionId));
        setSelectedId((curr) => (curr === deletedSessionId ? null : curr));
        setDetail((prev) =>
          prev?.session.id === deletedSessionId ? null : prev,
        );
        setFeedRefreshKey((k) => k + 1);
      },
      onScoreboard: (scoreboard) => {
        setDetail((prev) =>
          prev && prev.session.id === selectedId
            ? {
                ...prev,
                session: {
                  ...prev.session,
                  scoreboard,
                  updatedAt: scoreboard.updatedAt ?? prev.session.updatedAt,
                },
              }
            : prev,
        );
        setSessions((prev) =>
          prev.map((s) =>
            s.id === selectedId ? { ...s, scoreboard } : s,
          ),
        );
      },
      onSessionStatus: (updated) => {
        setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        if (updated.id === selectedId) {
          void webApi
            .getSessionDetail(token, selectedId)
            .then((fresh) => setDetail(fresh))
            .catch(() => {});
        }
      },
    });
    socketCtrlRef.current = socketCtrl;

    return () => {
      cancelled = true;
      socketCtrl.disconnect();
      socketCtrlRef.current = null;
    };
  }, [token, selectedId, user?.id]);

  // Grow timeline end time smoothly while viewing an active session
  useEffect(() => {
    if (detail?.session.status !== 'active') return;
    setLiveClockMs(Date.now());
    const timer = setInterval(() => setLiveClockMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [detail?.session.status, detail?.session.id]);

  const timeBounds = useMemo(() => {
    const allSamples = detail?.tracks.flatMap((t) => t.samples) ?? [];
    if (allSamples.length === 0) {
      if (detail?.session.status === 'active') {
        const startMs = new Date(detail.session.startedAt).getTime();
        return { minMs: startMs, maxMs: Math.max(liveClockMs, startMs + 1000) };
      }
      return null;
    }
    let minMs = Infinity;
    let maxMs = -Infinity;
    for (const s of allSamples) {
      const ms = new Date(s.recordedAt).getTime();
      if (ms < minMs) minMs = ms;
      if (ms > maxMs) maxMs = ms;
    }
    if (detail?.session.status === 'active') {
      maxMs = Math.max(maxMs, liveClockMs);
    }
    return { minMs, maxMs: Math.max(maxMs, minMs + 1000) };
  }, [detail, liveClockMs]);

  const cursorTimestampMs = useMemo(() => {
    if (!timeBounds) return null;
    if (isLiveMode) return timeBounds.maxMs;
    const ratio = sliderValue / 1000;
    return Math.round(timeBounds.minMs + (timeBounds.maxMs - timeBounds.minMs) * ratio);
  }, [timeBounds, sliderValue, isLiveMode]);

  const handleActivateLive = () => {
    if (!selectedId) return;
    setPlaying(false);
    setSliderValue(1000);
    setIsLiveMode(true);
    socketCtrlRef.current?.subscribeLive(selectedId);
  };

  const handleTimelineScrub = (nextValue: number) => {
    setPlaying(false);
    setSliderValue(nextValue);
    if (isLiveMode) {
      setIsLiveMode(false);
      socketCtrlRef.current?.unsubscribeLive(selectedId ?? undefined);
    }
  };

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      setSliderValue((prev) => {
        if (prev >= 1000) {
          setPlaying(false);
          return 1000;
        }
        return Math.min(1000, prev + 15);
      });
    }, 150);
    return () => clearInterval(timer);
  }, [playing]);

  const trackColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    (detail?.tracks ?? []).forEach((track, idx) => {
      map[track.userId] = TRACK_COLORS[idx % TRACK_COLORS.length];
    });
    return map;
  }, [detail]);

  const selectedTrack = useMemo(() => {
    if (!detail || detail.tracks.length === 0) return null;
    if (selectedParticipantId) {
      const found = detail.tracks.find((t) => t.userId === selectedParticipantId);
      if (found) return found;
    }
    if (user) {
      const selfTrack = detail.tracks.find((t) => t.userId === user.id);
      if (selfTrack) return selfTrack;
    }
    return detail.tracks[0] ?? null;
  }, [detail, selectedParticipantId, user]);

  // Live Positions layer shows up to 20 prioritized participants (followed first, then by userId);
  // Track / Heat Graph layers show only the selected user's tracking data
  const prioritizedLiveTracks = useMemo(
    () =>
      detail
        ? selectPrioritizedLiveParticipants(
            detail.tracks,
            following.map((f) => f.userId),
            MAX_LIVE_POSITION_USERS,
          )
        : [],
    [detail, following],
  );

  const visibleMapTracks = useMemo(() => {
    if (layerMode === 'positions') return prioritizedLiveTracks;
    return selectedTrack ? [selectedTrack] : [];
  }, [layerMode, prioritizedLiveTracks, selectedTrack]);

  const activeUserTrack = useMemo(
    () =>
      detail && user
        ? (detail.tracks.find((t) => t.userId === user.id) ?? null)
        : null,
    [detail, user],
  );

  const otherParticipantTracks = useMemo(
    () =>
      detail
        ? detail.tracks.filter((t) => !user || t.userId !== user.id)
        : [],
    [detail, user],
  );

  const handleJoinByTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !joinTokenInput.trim()) return;
    const raw = joinTokenInput.trim();
    const match = raw.match(/\/join\/([^/?#]+)/);
    const parsedToken = match ? decodeURIComponent(match[1]) : raw;
    try {
      const res = await webApi.joinEvent(token, { inviteToken: parsedToken });
      setStatusMessage(`Joined event "${res.session.locationName}"`);
      setJoinTokenInput('');
      setShowJoinForm(false);
      await loadSessions(token);
      setSelectedId(res.session.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to join event');
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      if (authMode === 'register') {
        if (!firstName.trim() || !lastName.trim()) {
          setAuthError('First name and last name are required.');
          return;
        }
        if (!isAtLeastAge(dateOfBirth, MINIMUM_USER_AGE_YEARS)) {
          setAuthError(
            `You must be at least ${MINIMUM_USER_AGE_YEARS} years old to register.`,
          );
          return;
        }
      }

      const res =
        authMode === 'login'
          ? await webApi.login(email, password)
          : await webApi.register({
              email,
              password,
              firstName: firstName.trim(),
              lastName: lastName.trim(),
              gender,
              dateOfBirth,
            });
      if (rememberMe) {
        localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
        setRememberedOnDevice(true);
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        setRememberedOnDevice(false);
      }
      setToken(res.token);
      setUser(res.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setProfileError(null);
    if (!editFirstName.trim() || !editLastName.trim()) {
      setProfileError('First name and last name are required.');
      return;
    }
    if (!isAtLeastAge(editDateOfBirth, MINIMUM_USER_AGE_YEARS)) {
      setProfileError(`You must be at least ${MINIMUM_USER_AGE_YEARS} years old.`);
      return;
    }

    setProfileSaving(true);
    try {
      const res = await webApi.updateProfile(token, {
        firstName: editFirstName.trim(),
        lastName: editLastName.trim(),
        gender: editGender,
        dateOfBirth: editDateOfBirth,
        preferredTrackingDevice: editPreferredDevice,
        preferredUpdateRate: editPreferredUpdateRate,
        autoStartStopEvents: editAutoStartStop,
      });
      if (rememberedOnDevice) {
        localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      }
      setToken(res.token);
      setUser(res.user);
      setShowProfileModal(false);
      setStatusMessage(`Personal settings saved (${res.user.displayName}).`);
      await loadSessions(res.token);
      if (selectedId) {
        const refreshed = await webApi.getSessionDetail(res.token, selectedId);
        setDetail(refreshed);
      }
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to save settings');
    } finally {
      setProfileSaving(false);
    }
  };

  const handleJoinPendingInvite = async () => {
    if (!token || !pendingInviteToken) return;
    try {
      const res = await webApi.joinEvent(token, { inviteToken: pendingInviteToken });
      setStatusMessage(`Joined event "${res.session.locationName}"`);
      setPendingInviteToken(null);
      setInvitePreview(null);
      window.history.replaceState({}, '', '/');
      await loadSessions(token);
      setSelectedId(res.session.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to join event');
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    try {
      const invitedEmails = eventInvitesText
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.includes('@'));
      let scheduledStartAt: string | undefined;
      let scheduledEndAt: string | undefined;
      if (eventScheduledStart) {
        const parsedStart = new Date(eventScheduledStart);
        if (!Number.isNaN(parsedStart.getTime())) {
          scheduledStartAt = parsedStart.toISOString();
          scheduledEndAt = new Date(
            parsedStart.getTime() + Math.max(5, eventDurationMinutes) * 60 * 1000,
          ).toISOString();
        }
      }
      const res = await webApi.createPublicEvent(token, {
        locationName: eventLocationName || 'Team Event',
        activityType: eventActivity,
        sampleRateHz: eventSampleHz,
        invitedEmails,
        scheduledStartAt,
        scheduledEndAt,
        earlyNotificationMinutes: eventEarlyNotificationMinutes,
        includeCreatorAsParticipant: eventIncludeCreator,
      });
      setShowEventForm(false);
      setEventLocationName('');
      setEventInvitesText('');
      setEventScheduledStart('');
      setEventEarlyNotificationMinutes(0);
      setEventIncludeCreator(true);
      await loadSessions(token);
      if (res.session.status === 'scheduled') {
        setStatusMessage(`Scheduled upcoming event "${res.session.locationName}".`);
      } else {
        setSelectedId(res.session.id);
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to create event');
    }
  };

  const followingUserIds = useMemo(
    () => following.map((f) => f.userId),
    [following],
  );

  const openFollowedUserEvents = async (targetUserId: string) => {
    if (!token) return;
    const person = following.find((f) => f.userId === targetUserId);
    if (!person) return;

    setShowProfileModal(false);
    const localMatches = sessions.filter((s) =>
      isUserPartOfSession(s, targetUserId),
    );
    const localUpcoming = getUpcomingSessionsOrdered(localMatches);
    const localPast = getPastSessionsOrdered(localMatches);
    setFollowedModalData({
      user: {
        userId: person.userId,
        firstName: person.firstName,
        lastName: person.lastName,
        displayName: person.displayName,
        email: person.email,
      },
      upcoming: localUpcoming,
      past: localPast,
    });
    setFollowedModalTab(localUpcoming.length > 0 ? 'upcoming' : 'past');
    setFollowedModalError(null);
    setFollowedModalLoading(true);

    try {
      const fresh = await webApi.getFollowedUserEvents(token, targetUserId);
      setFollowedModalData(fresh);
      setFollowedModalTab(fresh.upcoming.length > 0 ? 'upcoming' : 'past');
    } catch (err) {
      setFollowedModalError(
        err instanceof Error ? err.message : 'Unable to load user events',
      );
    } finally {
      setFollowedModalLoading(false);
    }
  };

  const handleStartScheduledSession = async (sessionId: string) => {
    if (!token) return;
    try {
      const res = await webApi.startSession(token, sessionId);
      setSessions((prev) =>
        prev.map((s) => (s.id === res.session.id ? res.session : s)),
      );
      setDetail((prev) =>
        prev && prev.session.id === res.session.id
          ? { ...prev, session: res.session }
          : prev,
      );
      setStatusMessage(
        `Started "${res.session.locationName}" and notified connected participants via WebSocket.`,
      );
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Unable to start event',
      );
    }
  };

  const openEditEventModal = (
    session: TrackingSession,
    startInDeleteConfirm = false,
  ) => {
    setEditingSession(session);
    setEditEventName(session.locationName);
    setEditEventActivity(session.activityType);
    setEditEventStart(
      toDateTimeLocalValue(session.scheduledStartAt ?? session.startedAt),
    );
    setEditEventEnd(
      toDateTimeLocalValue(session.scheduledEndAt ?? session.endedAt),
    );
    setEditEventEarlyMinutes(
      normalizeEarlyNotificationMinutes(session.earlyNotificationMinutes),
    );
    setEditEventError(null);
    setConfirmDeleteEvent(startInDeleteConfirm);
  };

  const handleSaveEditedEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !editingSession) return;
    setEditEventError(null);

    if (!editEventName.trim()) {
      setEditEventError('Event name is required.');
      return;
    }

    const scheduledStartAt = editEventStart
      ? new Date(editEventStart).toISOString()
      : null;
    const scheduledEndAt = editEventEnd
      ? new Date(editEventEnd).toISOString()
      : null;

    if (
      scheduledStartAt &&
      scheduledEndAt &&
      new Date(scheduledEndAt).getTime() <= new Date(scheduledStartAt).getTime()
    ) {
      setEditEventError(
        'Scheduled end time must be after scheduled start time.',
      );
      return;
    }

    setEditEventBusy(true);
    try {
      const res = await webApi.updateSession(token, editingSession.id, {
        locationName: editEventName.trim(),
        activityType: editEventActivity,
        scheduledStartAt,
        scheduledEndAt,
        earlyNotificationMinutes: editEventEarlyMinutes,
      });
      setSessions((prev) =>
        prev
          .map((s) => (s.id === res.session.id ? res.session : s))
          .sort(
            (a, b) =>
              new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
          ),
      );
      setDetail((prev) =>
        prev && prev.session.id === res.session.id
          ? { ...prev, session: res.session }
          : prev,
      );
      setEditingSession(null);
      setFeedRefreshKey((k) => k + 1);
      setStatusMessage(`Updated event "${res.session.locationName}".`);
    } catch (err) {
      setEditEventError(
        err instanceof Error ? err.message : 'Unable to save event changes',
      );
    } finally {
      setEditEventBusy(false);
    }
  };

  const handleDeleteEditedEvent = async () => {
    if (!token || !editingSession) return;
    setEditEventError(null);
    setEditEventBusy(true);
    try {
      const res = await webApi.deleteSession(token, editingSession.id);
      const deletedId = editingSession.id;
      const deletedName = editingSession.locationName;
      setEditingSession(null);
      setSessions((prev) => prev.filter((s) => s.id !== deletedId));
      setSelectedId((curr) => (curr === deletedId ? null : curr));
      setDetail((prev) => (prev?.session.id === deletedId ? null : prev));
      setFeedRefreshKey((k) => k + 1);
      setStatusMessage(
        `Deleted "${deletedName}" and ${res.deletedPositionsCount} associated tracking points across all users.`,
      );
    } catch (err) {
      setEditEventError(
        err instanceof Error ? err.message : 'Unable to delete event',
      );
    } finally {
      setEditEventBusy(false);
    }
  };

  const handleInviteMore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !detail || !additionalInviteEmail.trim()) return;
    try {
      const res = await webApi.inviteEmails(token, detail.session.id, [
        additionalInviteEmail.trim(),
      ]);
      setDetail((prev) => (prev ? { ...prev, session: res.session } : prev));
      setAdditionalInviteEmail('');
      setStatusMessage('Invitation added.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Invite failed');
    }
  };

  if (!user || !token) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <h1>Tracking Portal</h1>
          <p className="muted">
            Sign in with the same email &amp; password used in the Android and iOS
            mobile apps. Users must be 18 or older.
          </p>

          {invitePreview && (
            <div className="invite-banner">
              <strong>Invited Event: {invitePreview.locationName}</strong>
              <div>
                Activity: {invitePreview.activityType} • Host:{' '}
                {invitePreview.ownerDisplayName}
              </div>
              <small>Register or sign in below to join this event.</small>
            </div>
          )}

          <div className="auth-tabs">
            <button
              type="button"
              className={authMode === 'login' ? 'active' : ''}
              onClick={() => {
                setAuthMode('login');
                setAuthError(null);
              }}
            >
              Login
            </button>
            <button
              type="button"
              className={authMode === 'register' ? 'active' : ''}
              onClick={() => {
                setAuthMode('register');
                setAuthError(null);
              }}
            >
              Register
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="auth-form">
            {authMode === 'register' && (
              <>
                <div className="form-row-2">
                  <input
                    type="text"
                    required
                    placeholder="First Name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                  />
                  <input
                    type="text"
                    required
                    placeholder="Last Name"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                  />
                </div>
                <label className="field-label">
                  Gender
                  <select
                    required
                    value={gender}
                    onChange={(e) => setGender(e.target.value as UserGender)}
                  >
                    {GENDER_OPTIONS.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field-label">
                  Date of Birth (must be 18+)
                  <input
                    type="date"
                    required
                    max={maxAdultDob}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                  />
                </label>
              </>
            )}
            <input
              type="email"
              required
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <input
              type="password"
              required
              minLength={6}
              placeholder="Password (min 6 chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <label className="follow-toggle">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
              />
              Remember me on this device (save login token)
            </label>
            {authError && <div className="error-box">{authError}</div>}
            <button type="submit" className="btn-primary">
              {authMode === 'login' ? 'Sign In' : 'Create Account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <strong>Tracking</strong>
          <span className="muted">MongoDB GIS + Realtime Replay</span>
        </div>
        {isSuperuser(user) && (
          <nav className="topbar-tabs" aria-label="Main workspace navigation">
            <button
              type="button"
              className={`topbar-tab-btn ${mainTab === 'workspace' ? 'active' : ''}`}
              onClick={() => setMainTab('workspace')}
            >
              Events &amp; Map
            </button>
            <button
              type="button"
              className={`topbar-tab-btn superuser-tab ${mainTab === 'superuser' ? 'active' : ''}`}
              onClick={() => setMainTab('superuser')}
            >
              ★ Superuser Catalog
            </button>
          </nav>
        )}
        <div className="topbar-right">
          <span className={wsConnected ? 'badge live' : 'badge'}>
            {wsConnected ? '● WS LIVE' : '○ WS IDLE'}
          </span>
          <span
            className={mqttConnected ? 'badge live' : 'badge'}
            title="MQTT WebSocket session state subscription status"
          >
            {mqttConnected ? '● MQTT' : '○ MQTT'}
          </span>
          <button
            type="button"
            className="avatar-trigger"
            title="Open Profile Settings"
            onClick={openProfileSettings}
          >
            <span className="avatar-circle">
              {getUserInitials(user.firstName, user.lastName)}
              <span className="avatar-online-dot" />
            </span>
            <span className="avatar-meta">
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {user.displayName}
                {isSuperuser(user) && <span className="superuser-pill">★ SU</span>}
              </strong>
              <small>{user.email}</small>
            </span>
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              localStorage.removeItem(TOKEN_STORAGE_KEY);
              setRememberedOnDevice(false);
              setMainTab('workspace');
              setToken(null);
            }}
          >
            Sign Out
          </button>
        </div>
      </header>

      {showProfileModal && (
        <div className="modal-backdrop">
          <div className="modal-card modal-card-scrollable">
            {profilePage === 'main' && (
              <>
                <div className="sidebar-header">
                  <h2>Personal Settings</h2>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowProfileModal(false)}
                  >
                    Close
                  </button>
                </div>
                <div className="modal-scroll-body">
                  <p className="muted">
                    Account: <strong>{user.email}</strong> • Must be 18 or older. Your
                    first and last name are shown to teammates on shared trails and
                    session lists.
                  </p>

                  <div className="social-nav-group">
                    <button
                      type="button"
                      className="social-nav-btn"
                      onClick={() => {
                        setSocialError(null);
                        setInviteFriendFeedback(null);
                        setProfilePage('following');
                        void loadSocial(token).catch(() => {});
                      }}
                    >
                      <div className="social-nav-meta">
                        <strong>Following ({following.length})</strong>
                        <span className="muted">
                          Manage people you follow &amp; invite a friend by email
                        </span>
                      </div>
                      <span className="social-nav-chevron">→</span>
                    </button>

                    <button
                      type="button"
                      className="social-nav-btn"
                      onClick={() => {
                        setSocialError(null);
                        setProfilePage('followers');
                        void loadSocial(token).catch(() => {});
                      }}
                    >
                      <div className="social-nav-meta">
                        <strong>Followers ({followers.length})</strong>
                        <span className="muted">
                          View who follows you &amp; remove follow attachments
                        </span>
                      </div>
                      <span className="social-nav-chevron">→</span>
                    </button>

                    <button
                      type="button"
                      className="social-nav-btn"
                      onClick={() => {
                        setDeviceProfileError(null);
                        setRevealedDat(null);
                        setProfilePage('devices');
                        void webApi
                          .listDeviceProfiles(token)
                          .then((res) => setDeviceProfiles(res.profiles))
                          .catch((err) =>
                            setDeviceProfileError(
                              err instanceof Error
                                ? err.message
                                : 'Unable to load device profiles',
                            ),
                          );
                      }}
                    >
                      <div className="social-nav-meta">
                        <strong>Device Profiles &amp; MQTT ({deviceProfiles.length})</strong>
                        <span className="muted">
                          Generate Device Access Tokens (DAT) &amp; connect on-premise MQTT brokers
                        </span>
                      </div>
                      <span className="social-nav-chevron">→</span>
                    </button>
                  </div>

                  <form className="auth-form" onSubmit={handleSaveProfile}>
                    <div className="form-row-2">
                      <label className="field-label">
                        First Name
                        <input
                          type="text"
                          required
                          value={editFirstName}
                          onChange={(e) => setEditFirstName(e.target.value)}
                        />
                      </label>
                      <label className="field-label">
                        Last Name
                        <input
                          type="text"
                          required
                          value={editLastName}
                          onChange={(e) => setEditLastName(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="field-label">
                      Gender
                      <select
                        value={editGender}
                        onChange={(e) => setEditGender(e.target.value as UserGender)}
                      >
                        {GENDER_OPTIONS.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field-label">
                      Date of Birth (18+ required)
                      <input
                        type="date"
                        required
                        max={maxAdultDob}
                        value={editDateOfBirth}
                        onChange={(e) => setEditDateOfBirth(e.target.value)}
                      />
                    </label>
                    <label className="field-label">
                      Active Tracking Device
                      <select
                        value={editPreferredDevice}
                        onChange={(e) =>
                          setEditPreferredDevice(
                            e.target.value as PreferredTrackingDevice,
                          )
                        }
                      >
                        {PREFERRED_TRACKING_DEVICE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <span className="muted">
                        {
                          PREFERRED_TRACKING_DEVICE_OPTIONS.find(
                            (o) => o.id === editPreferredDevice,
                          )?.description
                        }
                      </span>
                    </label>
                    <label className="field-label">
                      Realtime Update Rate
                      <select
                        value={String(editPreferredUpdateRate)}
                        onChange={(e) => {
                          const v = e.target.value;
                          setEditPreferredUpdateRate(
                            v === 'auto'
                              ? 'auto'
                              : (Number(v) as PreferredUpdateRate),
                          );
                        }}
                      >
                        {PREFERRED_UPDATE_RATE_OPTIONS.map((opt) => (
                          <option key={String(opt.id)} value={String(opt.id)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <span className="muted">
                        {
                          PREFERRED_UPDATE_RATE_OPTIONS.find(
                            (o) => o.id === editPreferredUpdateRate,
                          )?.description
                        }
                      </span>
                    </label>
                    <label className="auto-start-setting">
                      <input
                        type="checkbox"
                        checked={editAutoStartStop}
                        onChange={(e) => setEditAutoStartStop(e.target.checked)}
                      />
                      <div>
                        <strong>Auto-Start / Auto-Stop Events</strong>
                        <div className="muted">
                          Automatically enable high-frequency tracking (1–10 Hz)
                          when a scheduled event begins and return to low-frequency
                          mode when it ends.
                        </div>
                      </div>
                    </label>
                    {profileError && <div className="error-box">{profileError}</div>}
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={profileSaving}
                    >
                      {profileSaving ? 'Saving...' : 'Save Personal Settings'}
                    </button>
                  </form>
                  <div className="muted">
                    Current saved profile: {user.firstName} {user.lastName} •{' '}
                    {formatGenderLabel(user.gender)} • DOB {user.dateOfBirth}
                  </div>
                </div>
              </>
            )}

            {profilePage === 'following' && (
              <>
                <div className="sidebar-header">
                  <div className="modal-back-title">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setProfilePage('main')}
                    >
                      ← Back
                    </button>
                    <h2>Following ({following.length})</h2>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowProfileModal(false)}
                  >
                    Close
                  </button>
                </div>

                <div className="modal-scroll-body">
                  <form
                    className="invite-friend-box"
                    onSubmit={handleInviteFriendSubmit}
                  >
                    <strong>Invite a Friend</strong>
                    <span className="muted">
                      Enter an email address. If they already have an account, you will
                      immediately follow them. Otherwise, a mock invite email will be
                      dispatched.
                    </span>
                    <div className="invite-friend-row">
                      <input
                        type="email"
                        required
                        placeholder="friend@example.com"
                        value={inviteFriendEmail}
                        onChange={(e) => setInviteFriendEmail(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn-primary"
                        disabled={inviteFriendBusy}
                      >
                        {inviteFriendBusy ? 'Sending...' : 'Invite / Follow'}
                      </button>
                    </div>
                    {inviteFriendFeedback && (
                      <div className="success-box">{inviteFriendFeedback}</div>
                    )}
                    {socialError && <div className="error-box">{socialError}</div>}
                  </form>

                  <div className="social-list">
                    {following.length === 0 ? (
                      <div className="muted">
                        You are not following anyone yet. Follow teammates from an
                        event or invite a friend above.
                      </div>
                    ) : (
                      following.map((person) => (
                        <div key={person.userId} className="social-user-row">
                          <button
                            type="button"
                            className="social-user-link-btn"
                            title={`View ${person.displayName}'s upcoming and past events`}
                            onClick={() =>
                              void openFollowedUserEvents(person.userId)
                            }
                          >
                            <span className="avatar-circle small">
                              {getUserInitials(person.firstName, person.lastName)}
                            </span>
                            <div className="social-user-info">
                              <strong>{person.displayName} ›</strong>
                              <span className="muted">{person.email}</span>
                            </div>
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => void handleUnfollowFromList(person)}
                          >
                            Unfollow
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            {profilePage === 'followers' && (
              <>
                <div className="sidebar-header">
                  <div className="modal-back-title">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setProfilePage('main')}
                    >
                      ← Back
                    </button>
                    <h2>Followers ({followers.length})</h2>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowProfileModal(false)}
                  >
                    Close
                  </button>
                </div>

                <div className="modal-scroll-body">
                  <p className="muted">
                    People who follow your activity. Removing a follower detaches
                    their follow connection without permanently blocking them from
                    following you again later.
                  </p>
                  {socialError && <div className="error-box">{socialError}</div>}
                  <div className="social-list">
                    {followers.length === 0 ? (
                      <div className="muted">No one is following you yet.</div>
                    ) : (
                      followers.map((person) => (
                        <div key={person.userId} className="social-user-row">
                          <div className="social-user-left">
                            <span className="avatar-circle small">
                              {getUserInitials(person.firstName, person.lastName)}
                            </span>
                            <div className="social-user-info">
                              <strong>{person.displayName}</strong>
                              <span className="muted">{person.email}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn-danger-outline"
                            onClick={() => void handleRemoveFollowerFromList(person)}
                          >
                            Remove
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            {profilePage === 'devices' && (
              <>
                <div className="sidebar-header">
                  <div className="social-subpage-title">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setProfilePage('main')}
                    >
                      ← Back
                    </button>
                    <h2>Device Profiles ({deviceProfiles.length})</h2>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowProfileModal(false)}
                  >
                    Done
                  </button>
                </div>

                <div className="modal-scroll-body">
                  <div className="device-profile-card">
                    <strong>MQTT Login Credentials &amp; Endpoints</strong>
                    <span className="muted">
                      Configure target devices with your User UID as the MQTT{' '}
                      <strong>username</strong> and a Device Access Token (DAT) below as
                      the MQTT <strong>password</strong>. Connect via WebSocket (
                      <code>/mqtt</code>) or TLS TCP (port <code>8883</code> →{' '}
                      <code>1883</code>).
                    </span>
                    <label className="field-label">
                      Your User UID (MQTT Username)
                      <div className="device-profile-actions">
                        <input
                          type="text"
                          readOnly
                          value={user.id}
                          aria-label="User UID"
                          onFocus={(e) => e.currentTarget.select()}
                          style={{ flex: 1, fontFamily: 'monospace' }}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void navigator.clipboard.writeText(user.id)}
                        >
                          Copy UID
                        </button>
                      </div>
                    </label>
                    <div className="dat-code-block">{buildDeviceWsUrl()}</div>
                    <div className="dat-code-block">{buildDeviceMqttTcpUrl()}</div>
                    <div className="device-profile-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() =>
                          void navigator.clipboard.writeText(buildDeviceWsUrl())
                        }
                      >
                        Copy /mqtt WS URL
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() =>
                          void navigator.clipboard.writeText(buildDeviceMqttTcpUrl())
                        }
                      >
                        Copy mqtts://:8883 URL
                      </button>
                    </div>
                  </div>

                  {revealedDat && (
                    <div className="dat-reveal-box">
                      <strong>
                        Device Access Token — {revealedDat.profileName}
                      </strong>
                      <span className="muted">
                        Copy and configure this DAT on your compatible device now. It
                        will not be displayed in full again (regenerate or revoke anytime).
                      </span>
                      <div className="dat-code-block">{revealedDat.token}</div>
                      <div className="dat-code-block">
                        {`MQTT CONNECT → username: ${user.id} | password: ${revealedDat.token}`}
                      </div>
                      <div className="dat-code-block">
                        {`JSON handshake → {"type":"handshake","userId":"${user.id}","token":"${revealedDat.token}"}`}
                      </div>
                      <div className="device-profile-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() =>
                            void navigator.clipboard.writeText(revealedDat.token)
                          }
                        >
                          Copy DAT
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => setRevealedDat(null)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  <form
                    className="auth-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newDeviceName.trim()) {
                        setDeviceProfileError('Device profile name is required.');
                        return;
                      }
                      setDeviceProfileBusy(true);
                      setDeviceProfileError(null);
                      void webApi
                        .createDeviceProfile(token, {
                          name: newDeviceName.trim(),
                          description: newDeviceDescription.trim(),
                        })
                        .then((created) => {
                          setDeviceProfiles((prev) => [created.profile, ...prev]);
                          setRevealedDat({
                            profileName: created.profile.name,
                            token: created.deviceAccessToken,
                          });
                          setNewDeviceName('');
                          setNewDeviceDescription('');
                        })
                        .catch((err) =>
                          setDeviceProfileError(
                            err instanceof Error
                              ? err.message
                              : 'Unable to create device profile',
                          ),
                        )
                        .finally(() => setDeviceProfileBusy(false));
                    }}
                  >
                    <label className="field-label">
                      New Device Profile Name
                      <input
                        type="text"
                        required
                        placeholder="e.g. Field MQTT Gateway #1"
                        value={newDeviceName}
                        onChange={(e) => setNewDeviceName(e.target.value)}
                      />
                    </label>
                    <label className="field-label">
                      Description (optional)
                      <input
                        type="text"
                        placeholder="e.g. On-premise Mosquitto bridge for BMO Field vests"
                        value={newDeviceDescription}
                        onChange={(e) => setNewDeviceDescription(e.target.value)}
                      />
                    </label>
                    {deviceProfileError && (
                      <div className="error-banner">{deviceProfileError}</div>
                    )}
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={deviceProfileBusy}
                    >
                      {deviceProfileBusy
                        ? 'Generating DAT...'
                        : 'Create Device Profile & Generate DAT'}
                    </button>
                  </form>

                  <div className="social-list">
                    {deviceProfiles.length === 0 ? (
                      <p className="muted">
                        No device profiles yet. Create one above to generate a Device
                        Access Token (DAT).
                      </p>
                    ) : (
                      deviceProfiles.map((prof) => (
                        <div key={prof.id} className="device-profile-card">
                          <div className="session-row">
                            <strong>{prof.name}</strong>
                            <span className="pill">
                              {prof.hasActiveToken ? prof.tokenPreview : 'Token Revoked'}
                            </span>
                          </div>
                          {prof.description && (
                            <span className="muted">{prof.description}</span>
                          )}
                          <span className="muted">
                            Publish: <code>{prof.trackingTopic ?? `devicetracking/${prof.id}`}</code> • Config sub:{' '}
                            <code>{prof.configTopic ?? `deviceconfig/${prof.id}`}</code>
                            {prof.tokenRevokedAt && !prof.hasActiveToken
                              ? ` • Revoked: ${new Date(prof.tokenRevokedAt).toLocaleString()}`
                              : prof.lastConfigPushedAt
                                ? ` • Config pushed: ${new Date(prof.lastConfigPushedAt).toLocaleString()}`
                                : ''}
                          </span>
                          <div className="device-profile-actions">
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={deviceProfileBusy}
                              onClick={() => {
                                setDeviceProfileBusy(true);
                                setDeviceProfileError(null);
                                void webApi
                                  .regenerateDeviceProfileToken(token, prof.id)
                                  .then((rot) => {
                                    setDeviceProfiles((prev) =>
                                      prev.map((p) =>
                                        p.id === rot.profile.id ? rot.profile : p,
                                      ),
                                    );
                                    setRevealedDat({
                                      profileName: rot.profile.name,
                                      token: rot.deviceAccessToken,
                                    });
                                  })
                                  .catch((err) =>
                                    setDeviceProfileError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to regenerate DAT',
                                    ),
                                  )
                                  .finally(() => setDeviceProfileBusy(false));
                              }}
                            >
                              {prof.hasActiveToken ? 'Regenerate DAT' : 'Generate New DAT'}
                            </button>
                            <button
                              type="button"
                              className="btn-danger-outline"
                              disabled={deviceProfileBusy || !prof.hasActiveToken}
                              onClick={() => {
                                setDeviceProfileBusy(true);
                                setDeviceProfileError(null);
                                void webApi
                                  .revokeDeviceProfileToken(token, prof.id)
                                  .then((rev) => {
                                    setDeviceProfiles((prev) =>
                                      prev.map((p) =>
                                        p.id === rev.profile.id ? rev.profile : p,
                                      ),
                                    );
                                    setRevealedDat((curr) =>
                                      curr?.profileName === rev.profile.name ? null : curr,
                                    );
                                  })
                                  .catch((err) =>
                                    setDeviceProfileError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to revoke DAT',
                                    ),
                                  )
                                  .finally(() => setDeviceProfileBusy(false));
                              }}
                            >
                              Revoke DAT
                            </button>
                            <button
                              type="button"
                              className="btn-danger-outline"
                              disabled={deviceProfileBusy}
                              onClick={() => {
                                setDeviceProfileBusy(true);
                                setDeviceProfileError(null);
                                void webApi
                                  .deleteDeviceProfile(token, prof.id)
                                  .then(() => {
                                    setDeviceProfiles((prev) =>
                                      prev.filter((p) => p.id !== prof.id),
                                    );
                                  })
                                  .catch((err) =>
                                    setDeviceProfileError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to delete device profile',
                                    ),
                                  )
                                  .finally(() => setDeviceProfileBusy(false));
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {followedModalData && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="sidebar-header">
              <div className="social-user-left">
                <span className="avatar-circle">
                  {getUserInitials(
                    followedModalData.user.firstName,
                    followedModalData.user.lastName,
                  )}
                </span>
                <div className="social-user-info">
                  <h2>{followedModalData.user.displayName}</h2>
                  <span className="muted">
                    {followedModalData.user.email} • Following
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setFollowedModalData(null)}
              >
                Close
              </button>
            </div>

            <div className="sidebar-tabs">
              <button
                type="button"
                className={followedModalTab === 'upcoming' ? 'active' : ''}
                onClick={() => setFollowedModalTab('upcoming')}
              >
                Upcoming ({followedModalData.upcoming.length})
              </button>
              <button
                type="button"
                className={followedModalTab === 'past' ? 'active' : ''}
                onClick={() => setFollowedModalTab('past')}
              >
                Past ({followedModalData.past.length})
              </button>
            </div>

            <div className="modal-scroll-body">
              {followedModalLoading && (
                <div className="muted">Refreshing events...</div>
              )}
              {followedModalError && (
                <div className="error-box">{followedModalError}</div>
              )}
              {(followedModalTab === 'upcoming'
                ? followedModalData.upcoming
                : followedModalData.past
              ).length === 0 ? (
                <div className="muted">
                  {followedModalTab === 'upcoming'
                    ? `${followedModalData.user.firstName} has no upcoming scheduled events.`
                    : `${followedModalData.user.firstName} has no past events yet.`}
                </div>
              ) : (
                (followedModalTab === 'upcoming'
                  ? followedModalData.upcoming
                  : followedModalData.past
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="session-item"
                    onClick={() => {
                      setSelectedId(s.id);
                      setFollowedModalData(null);
                    }}
                  >
                    <div className="session-row">
                      <strong>{s.locationName}</strong>
                      <span
                        className={
                          s.status === 'scheduled'
                            ? 'pill upcoming'
                            : s.status === 'active'
                              ? 'pill active'
                              : 'pill'
                        }
                      >
                        {s.status === 'scheduled'
                          ? formatRelativeEventTime(
                              s.scheduledStartAt ?? s.startedAt,
                            )
                          : s.status}
                      </span>
                    </div>
                    <div className="session-meta">
                      {s.activityType} • Host: {s.ownerDisplayName} •{' '}
                      {s.sampleRateHz}Hz
                    </div>
                    <div className="session-meta">
                      {s.status === 'scheduled' && s.scheduledStartAt
                        ? `Scheduled: ${new Date(s.scheduledStartAt).toLocaleString()}`
                        : new Date(s.startedAt).toLocaleString()}
                      {s.visibility === 'public_event'
                        ? ` • Event (${s.participantIds.length} joined)`
                        : ''}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {editingSession && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="sidebar-header">
              <div>
                <h2>Manage Event</h2>
                <span className="muted">
                  {editingSession.status === 'scheduled'
                    ? 'Upcoming Event'
                    : 'Past Event'}{' '}
                  • {editingSession.participantIds.length} participant
                  {editingSession.participantIds.length === 1 ? '' : 's'}
                </span>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingSession(null)}
              >
                Close
              </button>
            </div>

            <div className="modal-scroll-body">
              <form className="auth-form" onSubmit={handleSaveEditedEvent}>
                <label className="field-label">
                  Event Name
                  <input
                    type="text"
                    required
                    value={editEventName}
                    onChange={(e) => setEditEventName(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  Activity Type
                  <select
                    value={editEventActivity}
                    onChange={(e) =>
                      setEditEventActivity(e.target.value as ActivityType)
                    }
                  >
                    {ACTIVITY_TYPES.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field-label">
                  Scheduled Start Time
                  <input
                    type="datetime-local"
                    value={editEventStart}
                    onChange={(e) => setEditEventStart(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  Scheduled End Time
                  <input
                    type="datetime-local"
                    value={editEventEnd}
                    onChange={(e) => setEditEventEnd(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  Early Notification &amp; Tracking Window
                  <select
                    value={editEventEarlyMinutes}
                    onChange={(e) =>
                      setEditEventEarlyMinutes(
                        Number(e.target.value) as EarlyNotificationMinutes,
                      )
                    }
                  >
                    {EARLY_NOTIFICATION_OPTIONS.map((mins) => (
                      <option key={mins} value={mins}>
                        {mins === 0 ? 'Off (at game start)' : `${mins} min early`}
                      </option>
                    ))}
                  </select>
                </label>

                {editEventError && (
                  <div className="error-box">{editEventError}</div>
                )}

                <button
                  type="submit"
                  className="btn-primary"
                  disabled={editEventBusy}
                >
                  {editEventBusy ? 'Saving...' : 'Save Event Changes'}
                </button>
              </form>

              <div className="danger-box">
                <strong>Delete Event</strong>
                <span className="muted">
                  Permanently deletes this event and all associated tracking data
                  for all users who participated.
                </span>
                {!confirmDeleteEvent ? (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={editEventBusy}
                    onClick={() => setConfirmDeleteEvent(true)}
                  >
                    Delete Event &amp; All Tracking Data
                  </button>
                ) : (
                  <div className="confirm-delete-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={editEventBusy}
                      onClick={() => setConfirmDeleteEvent(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={editEventBusy}
                      onClick={() => void handleDeleteEditedEvent()}
                    >
                      {editEventBusy
                        ? 'Deleting...'
                        : 'Confirm Permanent Delete'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingInviteToken && invitePreview && (
        <div className="join-bar">
          <span>
            You have an invite to <strong>{invitePreview.locationName}</strong> (
            {invitePreview.activityType}) hosted by {invitePreview.ownerDisplayName}.
          </span>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleJoinPendingInvite()}
          >
            Join Event
          </button>
        </div>
      )}

      {statusMessage && <div className="status-bar">{statusMessage}</div>}

      {mainTab === 'superuser' && isSuperuser(user) ? (
        <SuperuserCatalogTab
          token={token}
          currentUser={user}
          onOpenSessionOnMap={(sess) => {
            setSessions((prev) =>
              prev.some((s) => s.id === sess.id)
                ? prev.map((s) => (s.id === sess.id ? sess : s))
                : [sess, ...prev],
            );
            setSelectedId(sess.id);
            setMainTab('workspace');
          }}
          onSessionMutated={(updated) => {
            setSessions((prev) =>
              prev.map((s) => (s.id === updated.id ? updated : s)),
            );
            setDetail((prev) =>
              prev && prev.session.id === updated.id
                ? { ...prev, session: updated }
                : prev,
            );
          }}
          onSessionDeleted={(deletedId) => {
            setSessions((prev) => prev.filter((s) => s.id !== deletedId));
            setSelectedId((prev) => (prev === deletedId ? null : prev));
            setDetail((prev) =>
              prev && prev.session.id === deletedId ? null : prev,
            );
          }}
        />
      ) : !selectedId ? (
        <SessionsFeedView
          token={token}
          user={user}
          scope={sessionFilterScope}
          onChangeScope={setSessionFilterScope}
          followingIdSet={followingIdSet}
          refreshKey={feedRefreshKey}
          starOverrides={starOverrides}
          onSessionsLoaded={(loaded) => {
            setSessions((prev) => {
              const map = new Map(prev.map((s) => [s.id, s]));
              for (const s of loaded) map.set(s.id, s);
              return Array.from(map.values());
            });
          }}
          onSelectSession={(id) => setSelectedId(id)}
          onToggleStar={(s) => void handleToggleStarSession(s)}
          onRefreshAll={() => {
            void loadSessions(token);
            void loadSocial(token);
          }}
          onStartScheduledSession={(id) => void handleStartScheduledSession(id)}
          onOpenFollowedUserEvents={(uid) => void openFollowedUserEvents(uid)}
          onOpenEditEventModal={openEditEventModal}
          showEventForm={showEventForm}
          setShowEventForm={setShowEventForm}
          showJoinForm={showJoinForm}
          setShowJoinForm={setShowJoinForm}
          joinTokenInput={joinTokenInput}
          setJoinTokenInput={setJoinTokenInput}
          onJoinByTokenSubmit={handleJoinByTokenSubmit}
          eventLocationName={eventLocationName}
          setEventLocationName={setEventLocationName}
          eventActivity={eventActivity}
          setEventActivity={setEventActivity}
          eventSampleHz={eventSampleHz}
          setEventSampleHz={setEventSampleHz}
          eventScheduledStart={eventScheduledStart}
          setEventScheduledStart={setEventScheduledStart}
          eventDurationMinutes={eventDurationMinutes}
          setEventDurationMinutes={setEventDurationMinutes}
          eventEarlyNotificationMinutes={eventEarlyNotificationMinutes}
          setEventEarlyNotificationMinutes={setEventEarlyNotificationMinutes}
          eventIncludeCreator={eventIncludeCreator}
          setEventIncludeCreator={setEventIncludeCreator}
          eventInvitesText={eventInvitesText}
          setEventInvitesText={setEventInvitesText}
          onCreateEvent={handleCreateEvent}
        />
      ) : (
      <div className="workspace workspace-session-open">
        <main className="main-panel">
          {detail ? (
            <>
              <div className="session-header">
                <div className="session-header-left">
                  <div className="session-title-row">
                    <button
                      type="button"
                      className="btn-secondary btn-compact"
                      title="Close session and return to Events Feed"
                      onClick={handleCloseSession}
                    >
                      ← Back to Feed
                    </button>
                    <h2>{detail.session.locationName}</h2>
                    <button
                      type="button"
                      className={`star-btn ${detail.session.starred ? 'starred' : ''}`}
                      title={
                        detail.session.starred ? 'Remove star' : 'Star this session'
                      }
                      aria-label={
                        detail.session.starred ? 'Unstar session' : 'Star session'
                      }
                      onClick={() => void handleToggleStarSession(detail.session)}
                    >
                      {detail.session.starred ? '★' : '☆'}
                    </button>
                    <ScorebugWidget
                      scoreboard={detail.session.scoreboard}
                      participantNames={Object.fromEntries(
                        detail.tracks.map((t) => [
                          t.userId,
                          t.isAnonymousTracker
                            ? `Tracker ${t.trackerId ?? t.displayName}`
                            : t.displayName,
                        ]),
                      )}
                    />
                    {detail.session.tags &&
                      detail.session.tags.length > 0 && (
                        <div className="session-tags-row">
                          {detail.session.tags.map((tag) => (
                            <span
                              key={tag}
                              className={`tag-chip ${
                                tag === 'starred' ? 'tag-chip-starred' : ''
                              }`}
                            >
                              {tag === 'starred' ? '★ starred' : `#${tag}`}
                            </span>
                          ))}
                        </div>
                      )}
                  </div>
                  <div className="muted">
                    {detail.session.activityType} • Host:{' '}
                    <strong>{detail.session.ownerDisplayName}</strong> • Device:{' '}
                    <strong>{detail.session.deviceMetadata.deviceName}</strong> (
                    {formatSourceLabel(detail.session.deviceMetadata.sourceType)}) •{' '}
                    {detail.session.scheduledStartAt
                      ? `Game Start: ${new Date(detail.session.scheduledStartAt).toLocaleString()}`
                      : `Started ${new Date(detail.session.startedAt).toLocaleString()}`}
                    {detail.session.earlyNotificationMinutes &&
                    detail.session.earlyNotificationMinutes > 0
                      ? ` • 🔔 ${detail.session.earlyNotificationMinutes}m early tracking`
                      : ''}
                  </div>
                </div>

                <div className="header-actions">
                  {detail.session.status === 'active' &&
                    detail.session.participantIds.includes(user.id) &&
                    !locallyStoppedSessionIds[detail.session.id] && (
                      <label className="follow-toggle">
                        <input
                          type="checkbox"
                          checked={followLive}
                          onChange={(e) => setFollowLive(e.target.checked)}
                        />
                        Follow Live
                      </label>
                    )}

                  {detail.session.status === 'active' &&
                    (detail.session.participantIds.includes(user.id) &&
                    !locallyStoppedSessionIds[detail.session.id] ? (
                      <button
                        type="button"
                        className="btn-warn"
                        title="Stop tracking locally without ending the event for other participants"
                        onClick={() => handleStopTrackingLocally(detail.session.id)}
                      >
                        Stop Tracking
                      </button>
                    ) : detail.session.ownerUserId === user.id ||
                      isSuperuser(user) ||
                      detail.session.participantIds.includes(user.id) ? (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={participantActionBusy}
                        title={
                          detail.session.participantIds.includes(user.id)
                            ? 'Start/resume live tracking updates until this event completes'
                            : 'Join this event as a participant and start live tracking'
                        }
                        onClick={() => {
                          if (!token) return;
                          const sess = detail.session;
                          if (!sess.participantIds.includes(user.id)) {
                            setParticipantActionBusy(true);
                            void webApi
                              .joinSessionAsParticipant(token, sess.id)
                              .then((res) => {
                                setSessions((prev) =>
                                  prev.map((s) =>
                                    s.id === res.session.id ? res.session : s,
                                  ),
                                );
                                setDetail((prev) =>
                                  prev ? { ...prev, session: res.session } : prev,
                                );
                                handleResumeTrackingLocally(res.session);
                                void webApi
                                  .getSessionDetail(token, sess.id)
                                  .then((fresh) => setDetail(fresh))
                                  .catch(() => {});
                              })
                              .catch((err) =>
                                setStatusMessage(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to join event as participant',
                                ),
                              )
                              .finally(() => setParticipantActionBusy(false));
                          } else {
                            handleResumeTrackingLocally(sess);
                          }
                        }}
                      >
                        ▶ Start Tracking
                      </button>
                    ) : null)}

                  {detail.session.status === 'scheduled' &&
                    (detail.session.ownerUserId === user.id ||
                      isSuperuser(user) ||
                      detail.session.participantIds.includes(user.id)) && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() =>
                          void handleStartScheduledSession(detail.session.id)
                        }
                      >
                        {detail.session.ownerUserId === user.id || isSuperuser(user)
                          ? 'Start Event & Notify'
                          : 'Start Manually'}
                      </button>
                    )}

                  {detail.session.status === 'active' &&
                    (detail.session.ownerUserId === user.id || isSuperuser(user)) && (
                      <button
                        type="button"
                        className="btn-danger"
                        title="Mark this event complete and notify all subscribed clients"
                        onClick={() => void handleEndEvent(detail.session.id)}
                      >
                        End Event
                      </button>
                    )}

                  {(detail.session.ownerUserId === user.id || isSuperuser(user)) &&
                    (detail.session.status === 'stopped' ||
                      detail.session.status === 'finished' ||
                      detail.session.status === 'completed' ||
                      detail.session.status === 'scheduled') && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => openEditEventModal(detail.session, false)}
                      >
                        ⋯ Manage Event
                      </button>
                    )}

                  {(detail.session.ownerUserId === user.id || isSuperuser(user)) && (
                    <button
                      type="button"
                      className="btn-secondary"
                      title="Generate an expiring public Kiosk & Scoreboard link"
                      onClick={() => setShareLinkSession(detail.session)}
                    >
                      📺 Share Link
                    </button>
                  )}

                  {detail.session.inviteUrl && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        void navigator.clipboard.writeText(detail.session.inviteUrl!);
                        setInviteLinkCopied(true);
                        if (inviteCopiedTimerRef.current !== null) {
                          window.clearTimeout(inviteCopiedTimerRef.current);
                        }
                        inviteCopiedTimerRef.current = window.setTimeout(() => {
                          setInviteLinkCopied(false);
                          inviteCopiedTimerRef.current = null;
                        }, 3000);
                      }}
                    >
                      {inviteLinkCopied ? 'Copied' : 'Copy Invite Link'}
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn-secondary"
                    title="Close session and return to feed"
                    onClick={handleCloseSession}
                  >
                    ✕ Close
                  </button>
                </div>
              </div>

              {(detail.session.ownerUserId === user.id ||
                detail.session.participantIds.includes(user.id)) &&
                deviceProfiles.length > 0 && (
                  <div className="invite-inline" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <span className="muted">
                      <strong>MQTT Devices for Session:</strong>
                    </span>
                    {deviceProfiles.map((prof) => {
                      const attached = (detail.session.deviceProfileIds ?? []).includes(
                        prof.id,
                      );
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          className={attached ? 'btn-primary' : 'btn-secondary'}
                          disabled={deviceProfileBusy}
                          title={
                            attached
                              ? 'Click to detach this MQTT device from this session'
                              : 'Click to attach this MQTT device so incoming tracker data routes to this session'
                          }
                          onClick={() => {
                            setDeviceProfileBusy(true);
                            const op = attached
                              ? webApi.detachSessionDeviceProfile(
                                  token,
                                  detail.session.id,
                                  prof.id,
                                )
                              : webApi.attachSessionDeviceProfile(
                                  token,
                                  detail.session.id,
                                  prof.id,
                                );
                            void op
                              .then((res) => {
                                setDetail((prev) =>
                                  prev ? { ...prev, session: res.session } : prev,
                                );
                                setSessions((prev) =>
                                  prev.map((s) =>
                                    s.id === res.session.id ? res.session : s,
                                  ),
                                );
                                setStatusMessage(
                                  attached
                                    ? `Detached MQTT device "${prof.name}" from session.`
                                    : `Attached MQTT device "${prof.name}" — incoming tracker telemetry will route to this session.`,
                                );
                              })
                              .catch((err) =>
                                setStatusMessage(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to update session devices',
                                ),
                              )
                              .finally(() => setDeviceProfileBusy(false));
                          }}
                        >
                          {attached ? `✓ ${prof.name}` : `+ ${prof.name}`}
                        </button>
                      );
                    })}
                  </div>
                )}

              {detail.session.visibility === 'public_event' &&
                detail.session.ownerUserId === user.id && (
                  <form className="invite-inline" onSubmit={handleInviteMore}>
                    <input
                      type="email"
                      placeholder="Invite participant by email..."
                      value={additionalInviteEmail}
                      onChange={(e) => setAdditionalInviteEmail(e.target.value)}
                    />
                    <button type="submit" className="btn-secondary">
                      Invite
                    </button>
                    <span className="muted">
                      Invited: {detail.session.invitedEmails.join(', ') || 'None yet'}
                    </span>
                  </form>
                )}

              <div className="session-content-grid">
                <div className="map-column">
                  <div className="map-stage">
                    <div className="map-layer-bar">
                      <div className="layer-toggle-group">
                        <button
                          type="button"
                          className={`layer-btn ${layerMode === 'positions' ? 'active' : ''}`}
                          onClick={() => setLayerMode('positions')}
                        >
                          Live Positions
                        </button>
                        <button
                          type="button"
                          className={`layer-btn ${layerMode === 'track' ? 'active' : ''}`}
                          onClick={() => setLayerMode('track')}
                        >
                          Track Overlay
                        </button>
                        <button
                          type="button"
                          className={`layer-btn ${layerMode === 'heatmap' ? 'active' : ''}`}
                          onClick={() => setLayerMode('heatmap')}
                        >
                          Heat Graph
                        </button>
                      </div>
                      {layerMode === 'positions' ? (
                        <span className="layer-count">
                          Players: {prioritizedLiveTracks.length}/{MAX_LIVE_POSITION_USERS} max
                        </span>
                      ) : (
                        selectedTrack && (
                          <span className="layer-count">
                            Showing: {selectedTrack.displayName}
                          </span>
                        )
                      )}
                      {layerMode === 'heatmap' && (
                        <div className="heat-legend">
                          <span>Low</span>
                          <span className="heat-gradient-bar" />
                          <span>High</span>
                        </div>
                      )}
                    </div>

                    <SessionMap
                      sessionId={detail.session.id}
                      tracks={visibleMapTracks}
                      trackColorMap={trackColorMap}
                      layerMode={layerMode}
                      cursorTimestampMs={cursorTimestampMs}
                      isLiveMode={isLiveMode}
                      followLive={followLive}
                      isActiveSession={detail.session.status === 'active'}
                      selectedParticipantId={selectedTrack?.userId ?? null}
                      hoveredParticipantId={hoveredParticipantId}
                      onSelectParticipant={setSelectedParticipantId}
                      onHoverParticipant={setHoveredParticipantId}
                    />
                  </div>

                  <div className="timeline-panel">
                    <div className="timeline-controls">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          if (isLiveMode) {
                            setIsLiveMode(false);
                            socketCtrlRef.current?.unsubscribeLive(
                              selectedId ?? undefined,
                            );
                          }
                          if (sliderValue >= 1000) setSliderValue(0);
                          setPlaying((p) => !p);
                        }}
                      >
                        {playing ? 'Pause' : 'Play'}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1000}
                        value={isLiveMode ? 1000 : sliderValue}
                        onChange={(e) =>
                          handleTimelineScrub(Number(e.target.value))
                        }
                      />
                      <button
                        type="button"
                        className={`live-slider-btn ${isLiveMode ? 'active' : ''}`}
                        title="Jump to latest live positions and subscribe to real-time participant updates"
                        onClick={handleActivateLive}
                      >
                        {isLiveMode ? '● Live' : 'Live'}
                      </button>
                      <span className="timeline-time">
                        {cursorTimestampMs
                          ? new Date(cursorTimestampMs).toLocaleTimeString()
                          : '--:--:--'}
                      </span>
                    </div>
                  </div>
                </div>

                <aside className="inspector-column">
                  <div className="participants-card">
                    <div className="participants-header">
                      <strong>Participants ({detail.session.participantIds.length})</strong>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {detail.session.participantIds.includes(user.id) && (
                          <button
                            type="button"
                            className="btn-danger-outline btn-compact"
                            disabled={participantActionBusy}
                            title={
                              detail.session.ownerUserId === user.id
                                ? 'Remove yourself from participants (you will remain host and will not auto-start tracking)'
                                : 'Remove yourself from this event'
                            }
                            onClick={() => {
                              if (!token) return;
                              setParticipantActionBusy(true);
                              void webApi
                                .removeSessionParticipant(token, detail.session.id, user.id)
                                .then((res) => {
                                  setSessions((prev) =>
                                    prev.map((s) =>
                                      s.id === res.session.id ? res.session : s,
                                    ),
                                  );
                                  setDetail((prev) =>
                                    prev ? { ...prev, session: res.session } : prev,
                                  );
                                  handleStopTrackingLocally(detail.session.id);
                                  setStatusMessage(
                                    detail.session.ownerUserId === user.id
                                      ? 'Removed yourself from participants (still hosting event).'
                                      : 'Removed yourself from event participants.',
                                  );
                                })
                                .catch((err) =>
                                  setStatusMessage(
                                    err instanceof Error
                                      ? err.message
                                      : 'Unable to leave event',
                                  ),
                                )
                                .finally(() => setParticipantActionBusy(false));
                            }}
                          >
                            Leave
                          </button>
                        )}
                        {selectedTrack && (
                          <span className="viewing-pill">
                            Viewing: {selectedTrack.firstName}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="participant-avatar-grid">
                      {activeUserTrack && (
                        <button
                          type="button"
                          className={`participant-avatar-item ${
                            selectedTrack?.userId === activeUserTrack.userId
                              ? 'selected'
                              : ''
                          }`}
                          title={`${activeUserTrack.displayName} (You)`}
                          onClick={() =>
                            setSelectedParticipantId(activeUserTrack.userId)
                          }
                        >
                          <span
                            className="participant-avatar-circle"
                            style={{
                              backgroundColor:
                                trackColorMap[activeUserTrack.userId] ??
                                TRACK_COLORS[0],
                            }}
                          >
                            {getUserInitials(
                              activeUserTrack.firstName,
                              activeUserTrack.lastName,
                            )}
                            <span className="avatar-you-badge">YOU</span>
                          </span>
                          <span className="participant-avatar-name">
                            {activeUserTrack.firstName}
                          </span>
                        </button>
                      )}

                      {activeUserTrack && otherParticipantTracks.length > 0 && (
                        <div className="participant-avatar-divider" />
                      )}

                      {otherParticipantTracks.map((track) => {
                        const color =
                          trackColorMap[track.userId] ?? TRACK_COLORS[0];
                        const isSelected = selectedTrack?.userId === track.userId;
                        const isTracker = Boolean(track.isAnonymousTracker);
                        const isFollowingPerson =
                          !isTracker && followingIdSet.has(track.userId);
                        return (
                          <div
                            key={track.userId}
                            className={`participant-avatar-item ${
                              isSelected ? 'selected' : ''
                            }`}
                          >
                            <button
                              type="button"
                              className="participant-avatar-btn"
                              title={
                                isTracker
                                  ? `Anonymous Tracker ${track.trackerId ?? track.displayName}`
                                  : `Show ${track.displayName} on map`
                              }
                              onClick={() => setSelectedParticipantId(track.userId)}
                            >
                              <span
                                className={`participant-avatar-circle ${
                                  isTracker ? 'tracker-avatar' : ''
                                }`}
                                style={{ backgroundColor: color }}
                              >
                                {isTracker
                                  ? (track.trackerId ?? track.firstName)
                                      .slice(0, 3)
                                      .toUpperCase()
                                  : getUserInitials(track.firstName, track.lastName)}
                                {isTracker && (
                                  <span className="avatar-tracker-badge">TRK</span>
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className={`participant-avatar-name-btn ${
                                isFollowingPerson ? 'followed-link' : ''
                              }`}
                              title={
                                isTracker
                                  ? `Unclaimed tracker ${track.trackerId ?? track.displayName}`
                                  : isFollowingPerson
                                    ? `View ${track.displayName}'s upcoming & past events`
                                    : track.displayName
                              }
                              onClick={() =>
                                isFollowingPerson
                                  ? void openFollowedUserEvents(track.userId)
                                  : setSelectedParticipantId(track.userId)
                              }
                            >
                              <span className="participant-avatar-name">
                                {track.firstName}
                              </span>
                            </button>
                            {!isTracker &&
                              (detail.session.ownerUserId === user.id ||
                                isSuperuser(user)) &&
                              detail.session.participantIds.includes(track.userId) && (
                                <button
                                  type="button"
                                  className="btn-danger-outline btn-compact"
                                  style={{ fontSize: 10, padding: '1px 6px', marginTop: 2 }}
                                  disabled={participantActionBusy}
                                  title={`Remove ${track.displayName} from participants`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!token) return;
                                    setParticipantActionBusy(true);
                                    void webApi
                                      .removeSessionParticipant(
                                        token,
                                        detail.session.id,
                                        track.userId,
                                      )
                                      .then((res) => {
                                        setSessions((prev) =>
                                          prev.map((s) =>
                                            s.id === res.session.id ? res.session : s,
                                          ),
                                        );
                                        setDetail((prev) =>
                                          prev ? { ...prev, session: res.session } : prev,
                                        );
                                        setStatusMessage(
                                          `Removed ${track.displayName} from event participants.`,
                                        );
                                      })
                                      .catch((err) =>
                                        setStatusMessage(
                                          err instanceof Error
                                            ? err.message
                                            : 'Unable to remove participant',
                                        ),
                                      )
                                      .finally(() => setParticipantActionBusy(false));
                                  }}
                                >
                                  Remove
                                </button>
                              )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {selectedTrack && (() => {
                    const claimCheck =
                      selectedTrack.isAnonymousTracker && selectedTrack.trackerId
                        ? canUserClaimTracker(
                            detail.session,
                            user.id,
                            selectedTrack.trackerId,
                          )
                        : null;
                    return (
                      <>
                        {claimError && (
                          <div className="error-banner">{claimError}</div>
                        )}
                        <SpeedTelemetryCard
                          track={selectedTrack}
                          isHost={selectedTrack.userId === detail.session.ownerUserId}
                          isCurrentUser={selectedTrack.userId === user.id}
                          isFollowing={
                            !selectedTrack.isAnonymousTracker &&
                            followingIdSet.has(selectedTrack.userId)
                          }
                          canClaimTracker={claimCheck?.allowed ?? false}
                          claimDisabledReason={claimCheck?.reason}
                          claimBusy={claimBusy}
                          onClaimTracker={
                            selectedTrack.isAnonymousTracker && selectedTrack.trackerId
                              ? () => {
                                  const tId = selectedTrack.trackerId!;
                                  setClaimBusy(true);
                                  setClaimError(null);
                                  void webApi
                                    .claimSessionTracker(token, detail.session.id, tId)
                                    .then(async (res) => {
                                      setSessions((prev) =>
                                        prev.map((s) =>
                                          s.id === res.session.id ? res.session : s,
                                        ),
                                      );
                                      const refreshed = await webApi.getSessionDetail(
                                        token,
                                        detail.session.id,
                                      );
                                      setDetail(refreshed);
                                      setSelectedParticipantId(user.id);
                                    })
                                    .catch((err) =>
                                      setClaimError(
                                        err instanceof Error
                                          ? err.message
                                          : 'Unable to claim tracker',
                                      ),
                                    )
                                    .finally(() => setClaimBusy(false));
                                }
                              : undefined
                          }
                          onToggleFollow={() =>
                            void handleToggleFollowUser(
                              selectedTrack.userId,
                              selectedTrack.displayName,
                            )
                          }
                          onClickFollowedUser={() =>
                            void openFollowedUserEvents(selectedTrack.userId)
                          }
                          cursorTimestampMs={cursorTimestampMs}
                          windowSeconds={speedWindowSeconds}
                          onChangeWindowSeconds={setSpeedWindowSeconds}
                          color={
                            trackColorMap[selectedTrack.userId] ?? TRACK_COLORS[0]
                          }
                          minimized={userWidgetMinimized}
                          onToggleMinimized={toggleUserWidgetMinimized}
                        />
                      </>
                    );
                  })()}
                </aside>
              </div>
            </>
          ) : (
            <div className="empty-state">
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                <span>Loading session map &amp; telemetry…</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleCloseSession}
                >
                  ← Back to Feed
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
      )}

      {shareLinkSession && token && (
        <ShareLinkModal
          token={token}
          session={shareLinkSession}
          onClose={() => setShareLinkSession(null)}
        />
      )}
    </div>
  );
}
