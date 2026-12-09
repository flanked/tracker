import React, { useEffect, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  GENDER_OPTIONS,
  getUserInitials,
  isAtLeastAge,
  MINIMUM_USER_AGE_YEARS,
  parseDateOfBirth,
  PREFERRED_TRACKING_DEVICE_OPTIONS,
  PREFERRED_UPDATE_RATE_OPTIONS,
  type DeviceProfile,
  type DeviceProfileWithTokenResponse,
  type InviteFriendResponse,
  type PreferredTrackingDevice,
  type PreferredUpdateRate,
  type RevokeDeviceTokenResponse,
  type SocialUserSummary,
  type UpdateProfileRequest,
  type UserGender,
  type UserProfile,
} from '@tracking/shared';

type ProfileModalPage = 'profile' | 'following' | 'followers' | 'devices';

interface ProfileSettingsModalProps {
  visible: boolean;
  user: UserProfile;
  rememberedSession: boolean;
  deviceResolutionNote: string;
  rateResolutionNote: string;
  deviceWsUrl?: string;
  following: SocialUserSummary[];
  followers: SocialUserSummary[];
  deviceProfiles?: DeviceProfile[];
  onClose: () => void;
  onSave: (input: UpdateProfileRequest) => Promise<void>;
  onRefreshSocial: () => Promise<void>;
  onRefreshDeviceProfiles?: () => Promise<void>;
  onCreateDeviceProfile?: (input: {
    name: string;
    description?: string;
  }) => Promise<DeviceProfileWithTokenResponse>;
  onRegenerateDeviceToken?: (
    profileId: string,
  ) => Promise<DeviceProfileWithTokenResponse>;
  onRevokeDeviceToken?: (
    profileId: string,
  ) => Promise<RevokeDeviceTokenResponse>;
  onDeleteDeviceProfile?: (profileId: string) => Promise<void>;
  onUnfollow: (targetUserId: string) => Promise<void>;
  onRemoveFollower: (followerUserId: string) => Promise<void>;
  onInviteFriend: (email: string) => Promise<InviteFriendResponse>;
  onViewFollowedUserEvents: (targetUserId: string) => void;
  onLogout: () => void;
}

export function ProfileSettingsModal({
  visible,
  user,
  rememberedSession,
  deviceResolutionNote,
  rateResolutionNote,
  deviceWsUrl,
  following,
  followers,
  deviceProfiles = [],
  onClose,
  onSave,
  onRefreshSocial,
  onRefreshDeviceProfiles,
  onCreateDeviceProfile,
  onRegenerateDeviceToken,
  onRevokeDeviceToken,
  onDeleteDeviceProfile,
  onUnfollow,
  onRemoveFollower,
  onInviteFriend,
  onViewFollowedUserEvents,
  onLogout,
}: ProfileSettingsModalProps) {
  const [page, setPage] = useState<ProfileModalPage>('profile');
  const [firstName, setFirstName] = useState(user.firstName);
  const [lastName, setLastName] = useState(user.lastName);
  const [gender, setGender] = useState<UserGender>(user.gender);
  const [dateOfBirth, setDateOfBirth] = useState(user.dateOfBirth);
  const [preferredDevice, setPreferredDevice] = useState<PreferredTrackingDevice>(
    user.preferredTrackingDevice ?? 'auto',
  );
  const [preferredUpdateRate, setPreferredUpdateRate] =
    useState<PreferredUpdateRate>(user.preferredUpdateRate ?? 'auto');
  const [autoStartStopEvents, setAutoStartStopEvents] = useState<boolean>(
    Boolean(user.autoStartStopEvents),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  // Social sub-page state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Device Profiles (MQTT / DAT) sub-page state
  const [devName, setDevName] = useState('');
  const [devDesc, setDevDesc] = useState('');
  const [devBusy, setDevBusy] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);
  const [revealedDat, setRevealedDat] = useState<{
    name: string;
    token: string;
  } | null>(null);

  useEffect(() => {
    if (!visible) return;
    setPage('profile');
    setFirstName(user.firstName);
    setLastName(user.lastName);
    setGender(user.gender);
    setDateOfBirth(user.dateOfBirth);
    setPreferredDevice(user.preferredTrackingDevice ?? 'auto');
    setPreferredUpdateRate(user.preferredUpdateRate ?? 'auto');
    setAutoStartStopEvents(Boolean(user.autoStartStopEvents));
    setError(null);
    setSavedMsg(null);
    setInviteEmail('');
    setInviteMsg(null);
    setSocialError(null);
    void onRefreshSocial();
  }, [visible, user, onRefreshSocial]);

  const handleOpenSubPage = (nextPage: 'following' | 'followers' | 'devices') => {
    setSocialError(null);
    setInviteMsg(null);
    setDevError(null);
    setRevealedDat(null);
    setPage(nextPage);
    if (nextPage === 'devices') {
      void onRefreshDeviceProfiles?.();
    } else {
      void onRefreshSocial();
    }
  };

  const handleInviteSubmit = async () => {
    const trimmed = inviteEmail.trim();
    if (!trimmed) {
      setSocialError('Please enter a friend email address.');
      return;
    }
    setSocialError(null);
    setInviteMsg(null);
    setInviteBusy(true);
    try {
      const res = await onInviteFriend(trimmed);
      setInviteEmail('');
      setInviteMsg(res.message);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Unable to invite friend');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleUnfollowPress = async (person: SocialUserSummary) => {
    setSocialError(null);
    setBusyUserId(person.userId);
    try {
      await onUnfollow(person.userId);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Unable to unfollow');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRemoveFollowerPress = async (person: SocialUserSummary) => {
    setSocialError(null);
    setBusyUserId(person.userId);
    try {
      await onRemoveFollower(person.userId);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Unable to remove follower');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSave = async () => {
    setError(null);
    setSavedMsg(null);

    if (!firstName.trim() || !lastName.trim()) {
      setError('First name and last name are required.');
      return;
    }
    if (!parseDateOfBirth(dateOfBirth.trim())) {
      setError('Enter date of birth in YYYY-MM-DD format.');
      return;
    }
    if (!isAtLeastAge(dateOfBirth.trim(), MINIMUM_USER_AGE_YEARS)) {
      setError(`You must be at least ${MINIMUM_USER_AGE_YEARS} years old.`);
      return;
    }

    setSaving(true);
    try {
      await onSave({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        gender,
        dateOfBirth: dateOfBirth.trim(),
        preferredTrackingDevice: preferredDevice,
        preferredUpdateRate,
        autoStartStopEvents,
      });
      setSavedMsg('Profile settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={() => {
        if (page !== 'profile') {
          setPage('profile');
        } else {
          onClose();
        }
      }}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {page === 'profile' && (
            <>
              <View style={styles.header}>
                <View style={styles.headerIdentity}>
                  <View style={styles.bigAvatar}>
                    <Text style={styles.bigAvatarText}>
                      {getUserInitials(user.firstName, user.lastName)}
                    </Text>
                  </View>
                  <View>
                    <Text style={styles.title}>Profile Settings</Text>
                    <Text style={styles.subtitle}>{user.email}</Text>
                  </View>
                </View>
                <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                  <Text style={styles.closeText}>Done</Text>
                </TouchableOpacity>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={styles.helper}>
                  Auth:{' '}
                  {rememberedSession
                    ? 'Remembered on this device (saved token)'
                    : 'Session-only (Remember me off)'}
                </Text>

                <Text style={styles.label}>Connections</Text>
                <View style={styles.socialNavCol}>
                  <TouchableOpacity
                    style={styles.socialNavRow}
                    onPress={() => handleOpenSubPage('following')}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.socialNavTitle}>
                        Following ({following.length})
                      </Text>
                      <Text style={styles.socialNavDesc}>
                        See who you follow, unfollow, or Invite a Friend
                      </Text>
                    </View>
                    <Text style={styles.socialNavArrow}>›</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.socialNavRow}
                    onPress={() => handleOpenSubPage('followers')}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.socialNavTitle}>
                        Followers ({followers.length})
                      </Text>
                      <Text style={styles.socialNavDesc}>
                        See who follows you &amp; remove follow attachments
                      </Text>
                    </View>
                    <Text style={styles.socialNavArrow}>›</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.socialNavRow}
                    onPress={() => handleOpenSubPage('devices')}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.socialNavTitle}>
                        Device Profiles &amp; MQTT ({deviceProfiles.length})
                      </Text>
                      <Text style={styles.socialNavDesc}>
                        Generate Device Access Tokens (DAT) for MQTT brokers
                      </Text>
                    </View>
                    <Text style={styles.socialNavArrow}>›</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.nameRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>First Name</Text>
                    <TextInput
                      style={styles.input}
                      value={firstName}
                      onChangeText={setFirstName}
                      placeholder="First Name"
                      placeholderTextColor="#64748b"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>Last Name</Text>
                    <TextInput
                      style={styles.input}
                      value={lastName}
                      onChangeText={setLastName}
                      placeholder="Last Name"
                      placeholderTextColor="#64748b"
                    />
                  </View>
                </View>

                <Text style={styles.label}>
                  Date of Birth (YYYY-MM-DD, 18+ required)
                </Text>
                <TextInput
                  style={styles.input}
                  value={dateOfBirth}
                  onChangeText={setDateOfBirth}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#64748b"
                  autoCapitalize="none"
                />

                <Text style={styles.label}>Gender</Text>
                <View style={styles.chipRow}>
                  {GENDER_OPTIONS.map((g) => (
                    <TouchableOpacity
                      key={g.id}
                      style={[styles.chip, gender === g.id && styles.chipActive]}
                      onPress={() => setGender(g.id)}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          gender === g.id && styles.chipTextActive,
                        ]}
                      >
                        {g.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.label}>Active Tracking Device</Text>
                <Text style={styles.resolvedText}>
                  Current: {deviceResolutionNote}
                </Text>
                <View style={styles.deviceList}>
                  {PREFERRED_TRACKING_DEVICE_OPTIONS.map((opt) => (
                    <TouchableOpacity
                      key={opt.id}
                      style={[
                        styles.deviceOption,
                        preferredDevice === opt.id && styles.deviceOptionActive,
                      ]}
                      onPress={() => setPreferredDevice(opt.id)}
                    >
                      <Text
                        style={[
                          styles.deviceOptionTitle,
                          preferredDevice === opt.id && styles.chipTextActive,
                        ]}
                      >
                        {opt.label}
                      </Text>
                      <Text style={styles.deviceOptionDesc}>{opt.description}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.label}>Realtime Update Rate</Text>
                <Text style={styles.resolvedText}>
                  Current: {rateResolutionNote}
                </Text>
                <View style={styles.chipRow}>
                  {PREFERRED_UPDATE_RATE_OPTIONS.map((opt) => (
                    <TouchableOpacity
                      key={String(opt.id)}
                      style={[
                        styles.chip,
                        preferredUpdateRate === opt.id && styles.chipActive,
                      ]}
                      onPress={() => setPreferredUpdateRate(opt.id)}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          preferredUpdateRate === opt.id && styles.chipTextActive,
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.helper}>
                  {
                    PREFERRED_UPDATE_RATE_OPTIONS.find(
                      (o) => o.id === preferredUpdateRate,
                    )?.description
                  }
                </Text>

                <View style={styles.autoToggleCard}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={styles.autoToggleTitle}>
                      Auto-Start / Auto-Stop Events
                    </Text>
                    <Text style={styles.deviceOptionDesc}>
                      Automatically start high-frequency tracking (1–10 Hz) when a
                      scheduled event begins and return to low-frequency mode when
                      it ends.
                    </Text>
                  </View>
                  <Switch
                    value={autoStartStopEvents}
                    onValueChange={setAutoStartStopEvents}
                  />
                </View>

                {error && <Text style={styles.errorText}>{error}</Text>}
                {savedMsg && <Text style={styles.successText}>{savedMsg}</Text>}

                <TouchableOpacity
                  style={styles.saveBtn}
                  disabled={saving}
                  onPress={() => void handleSave()}
                >
                  <Text style={styles.btnText}>
                    {saving ? 'Saving...' : 'Save Profile Settings'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.logoutBtn}
                  onPress={() => {
                    onClose();
                    onLogout();
                  }}
                >
                  <Text style={styles.btnText}>Sign Out</Text>
                </TouchableOpacity>
              </ScrollView>
            </>
          )}

          {page === 'following' && (
            <>
              <View style={styles.header}>
                <View style={styles.subHeaderLeft}>
                  <TouchableOpacity
                    style={styles.backBtn}
                    onPress={() => setPage('profile')}
                  >
                    <Text style={styles.backBtnText}>← Back</Text>
                  </TouchableOpacity>
                  <Text style={styles.title}>Following ({following.length})</Text>
                </View>
                <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                  <Text style={styles.closeText}>Done</Text>
                </TouchableOpacity>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
              >
                <View style={styles.inviteCard}>
                  <Text style={styles.inviteTitle}>Invite a Friend</Text>
                  <Text style={styles.helper}>
                    Enter an email address. Existing accounts are followed
                    immediately; new emails receive a mocked invite email.
                  </Text>
                  <View style={styles.inviteRow}>
                    <TextInput
                      style={[styles.input, { flex: 1 }]}
                      value={inviteEmail}
                      onChangeText={setInviteEmail}
                      placeholder="friend@example.com"
                      placeholderTextColor="#64748b"
                      autoCapitalize="none"
                      keyboardType="email-address"
                    />
                    <TouchableOpacity
                      style={styles.inviteSubmitBtn}
                      disabled={inviteBusy}
                      onPress={() => void handleInviteSubmit()}
                    >
                      <Text style={styles.inviteSubmitText}>
                        {inviteBusy ? '...' : 'Invite'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  {inviteMsg && <Text style={styles.successText}>{inviteMsg}</Text>}
                  {socialError && (
                    <Text style={styles.errorText}>{socialError}</Text>
                  )}
                </View>

                {following.length === 0 ? (
                  <Text style={styles.emptySocialText}>
                    You are not following anyone yet. Follow teammates from an
                    event or use Invite a Friend above.
                  </Text>
                ) : (
                  following.map((person) => (
                    <View key={person.userId} style={styles.socialPersonRow}>
                      <TouchableOpacity
                        accessibilityLabel={`View events for ${person.displayName}`}
                        style={styles.socialPersonClickable}
                        onPress={() => {
                          onClose();
                          onViewFollowedUserEvents(person.userId);
                        }}
                      >
                        <View style={styles.smallAvatar}>
                          <Text style={styles.smallAvatarText}>
                            {getUserInitials(person.firstName, person.lastName)}
                          </Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.personNameLink}>
                            {person.displayName} ›
                          </Text>
                          <Text style={styles.personEmail}>{person.email}</Text>
                        </View>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.unfollowBtn}
                        disabled={busyUserId === person.userId}
                        onPress={() => void handleUnfollowPress(person)}
                      >
                        <Text style={styles.unfollowBtnText}>
                          {busyUserId === person.userId ? '...' : 'Unfollow'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ))
                )}
              </ScrollView>
            </>
          )}

          {page === 'followers' && (
            <>
              <View style={styles.header}>
                <View style={styles.subHeaderLeft}>
                  <TouchableOpacity
                    style={styles.backBtn}
                    onPress={() => setPage('profile')}
                  >
                    <Text style={styles.backBtnText}>← Back</Text>
                  </TouchableOpacity>
                  <Text style={styles.title}>Followers ({followers.length})</Text>
                </View>
                <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                  <Text style={styles.closeText}>Done</Text>
                </TouchableOpacity>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
              >
                <Text style={styles.helper}>
                  Removing a follower detaches their follow connection without
                  permanently blocking them from following you again later.
                </Text>
                {socialError && <Text style={styles.errorText}>{socialError}</Text>}

                {followers.length === 0 ? (
                  <Text style={styles.emptySocialText}>
                    No one is following you yet.
                  </Text>
                ) : (
                  followers.map((person) => (
                    <View key={person.userId} style={styles.socialPersonRow}>
                      <View style={styles.smallAvatar}>
                        <Text style={styles.smallAvatarText}>
                          {getUserInitials(person.firstName, person.lastName)}
                        </Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.personName}>{person.displayName}</Text>
                        <Text style={styles.personEmail}>{person.email}</Text>
                      </View>
                      <TouchableOpacity
                        style={styles.removeFollowerBtn}
                        disabled={busyUserId === person.userId}
                        onPress={() => void handleRemoveFollowerPress(person)}
                      >
                        <Text style={styles.removeFollowerText}>
                          {busyUserId === person.userId ? '...' : 'Remove'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ))
                )}
              </ScrollView>
            </>
          )}

          {page === 'devices' && (
            <>
              <View style={styles.header}>
                <TouchableOpacity
                  style={styles.closeBtn}
                  onPress={() => setPage('profile')}
                >
                  <Text style={styles.closeText}>← Back</Text>
                </TouchableOpacity>
                <Text style={styles.title}>
                  Device Profiles ({deviceProfiles.length})
                </Text>
                <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                  <Text style={styles.closeText}>Done</Text>
                </TouchableOpacity>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={styles.label}>Your User UID (MQTT Username)</Text>
                <TextInput
                  style={styles.input}
                  value={user.id}
                  editable={false}
                  selectTextOnFocus
                />
                <Text style={styles.helper}>
                  MQTT WebSocket: {deviceWsUrl ?? '/mqtt'} • MQTT TLS TCP: port 8883 → 1883
                </Text>

                {revealedDat && (
                  <View style={styles.datRevealBox}>
                    <Text style={styles.datRevealTitle}>
                      DAT Generated — {revealedDat.name}
                    </Text>
                    <Text selectable style={styles.datCode}>
                      {revealedDat.token}
                    </Text>
                    <Text style={styles.helper}>
                      MQTT CONNECT username: {user.id} • password: DAT above (supports MQTT 3.1.1, MQTT 5.0, or JSON handshake).
                    </Text>
                  </View>
                )}

                <Text style={styles.label}>New Device Profile Name</Text>
                <TextInput
                  style={styles.input}
                  value={devName}
                  onChangeText={setDevName}
                  placeholder="e.g. Field MQTT Broker"
                  placeholderTextColor="#64748b"
                />
                <Text style={styles.label}>Description (optional)</Text>
                <TextInput
                  style={styles.input}
                  value={devDesc}
                  onChangeText={setDevDesc}
                  placeholder="On-premise multitracking gateway"
                  placeholderTextColor="#64748b"
                />
                {devError && <Text style={styles.errorText}>{devError}</Text>}
                <TouchableOpacity
                  style={styles.saveBtn}
                  disabled={devBusy || !onCreateDeviceProfile}
                  onPress={() => {
                    if (!devName.trim() || !onCreateDeviceProfile) {
                      setDevError('Device profile name is required.');
                      return;
                    }
                    setDevBusy(true);
                    setDevError(null);
                    void onCreateDeviceProfile({
                      name: devName.trim(),
                      description: devDesc.trim(),
                    })
                      .then((res) => {
                        setRevealedDat({
                          name: res.profile.name,
                          token: res.deviceAccessToken,
                        });
                        setDevName('');
                        setDevDesc('');
                      })
                      .catch((err) =>
                        setDevError(
                          err instanceof Error ? err.message : 'Failed to create',
                        ),
                      )
                      .finally(() => setDevBusy(false));
                  }}
                >
                  <Text style={styles.btnText}>
                    {devBusy ? 'Generating...' : 'Create Profile & Generate DAT'}
                  </Text>
                </TouchableOpacity>

                {deviceProfiles.map((prof) => (
                  <View key={prof.id} style={styles.socialPersonRow}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.personName}>{prof.name}</Text>
                      {!!prof.description && (
                        <Text style={styles.personEmail}>{prof.description}</Text>
                      )}
                      <Text style={styles.personEmail}>
                        {prof.hasActiveToken ? prof.tokenPreview : 'TOKEN REVOKED'} • {prof.wsPath}
                      </Text>
                    </View>
                    <View style={{ gap: 6 }}>
                      {onRegenerateDeviceToken && (
                        <TouchableOpacity
                          style={styles.closeBtn}
                          disabled={devBusy}
                          onPress={() => {
                            setDevBusy(true);
                            setDevError(null);
                            void onRegenerateDeviceToken(prof.id)
                              .then((res) =>
                                setRevealedDat({
                                  name: res.profile.name,
                                  token: res.deviceAccessToken,
                                }),
                              )
                              .catch((err) =>
                                setDevError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Regenerate failed',
                                ),
                              )
                              .finally(() => setDevBusy(false));
                          }}
                        >
                          <Text style={styles.closeText}>
                            {prof.hasActiveToken ? 'Regen' : 'New DAT'}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {onRevokeDeviceToken && prof.hasActiveToken && (
                        <TouchableOpacity
                          style={styles.removeFollowerBtn}
                          disabled={devBusy}
                          onPress={() => {
                            setDevBusy(true);
                            setDevError(null);
                            void onRevokeDeviceToken(prof.id)
                              .then((res) => {
                                if (revealedDat?.name === res.profile.name) {
                                  setRevealedDat(null);
                                }
                              })
                              .catch((err) =>
                                setDevError(
                                  err instanceof Error ? err.message : 'Revoke failed',
                                ),
                              )
                              .finally(() => setDevBusy(false));
                          }}
                        >
                          <Text style={styles.removeFollowerText}>Revoke</Text>
                        </TouchableOpacity>
                      )}
                      {onDeleteDeviceProfile && (
                        <TouchableOpacity
                          style={styles.removeFollowerBtn}
                          disabled={devBusy}
                          onPress={() => {
                            setDevBusy(true);
                            void onDeleteDeviceProfile(prof.id).finally(() =>
                              setDevBusy(false),
                            );
                          }}
                        >
                          <Text style={styles.removeFollowerText}>Delete</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                ))}
              </ScrollView>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.8)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#0f172a',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: '#334155',
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  headerIdentity: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bigAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#0284c7',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#38bdf8',
  },
  bigAvatarText: { color: '#ffffff', fontSize: 16, fontWeight: '800' },
  title: { color: '#f8fafc', fontSize: 17, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 12 },
  closeBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  closeText: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
  datRevealBox: {
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(52, 211, 153, 0.5)',
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  datRevealTitle: { color: '#34d399', fontSize: 13, fontWeight: '800' },
  datCode: {
    color: '#e2e8f0',
    backgroundColor: '#020617',
    padding: 8,
    borderRadius: 6,
    fontSize: 11,
  },
  scroll: { flexGrow: 0 },
  scrollContent: { padding: 16, gap: 10, paddingBottom: 28 },
  helper: { color: '#94a3b8', fontSize: 12 },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '700', marginTop: 4 },
  resolvedText: { color: '#34d399', fontSize: 12, fontWeight: '600' },
  nameRow: { flexDirection: 'row', gap: 8 },
  input: {
    backgroundColor: '#020617',
    color: '#f8fafc',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  chipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38bdf8',
  },
  chipText: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: '#38bdf8', fontWeight: '700' },
  deviceList: { gap: 8 },
  deviceOption: {
    backgroundColor: '#1e293b',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 10,
    gap: 2,
  },
  deviceOptionActive: {
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
  },
  deviceOptionTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  deviceOptionDesc: { color: '#94a3b8', fontSize: 11 },
  autoToggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#1e293b',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 12,
    marginTop: 4,
  },
  autoToggleTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700', marginBottom: 2 },
  errorText: { color: '#f87171', fontSize: 12 },
  successText: { color: '#34d399', fontSize: 12, fontWeight: '700' },
  saveBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 6,
  },
  logoutBtn: {
    backgroundColor: '#dc2626',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  socialNavCol: { gap: 8 },
  socialNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: '#1e293b',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  socialNavTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '700' },
  socialNavDesc: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
  socialNavArrow: { color: '#38bdf8', fontSize: 22, fontWeight: '700' },
  subHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  backBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  backBtnText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  inviteCard: {
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  inviteTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '800' },
  inviteRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  inviteSubmitBtn: {
    backgroundColor: '#0284c7',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 8,
  },
  inviteSubmitText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  emptySocialText: {
    color: '#94a3b8',
    fontSize: 13,
    paddingVertical: 12,
  },
  socialPersonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    padding: 10,
  },
  smallAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#0284c7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallAvatarText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  personName: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  personNameLink: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
  socialPersonClickable: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  personEmail: { color: '#94a3b8', fontSize: 11 },
  unfollowBtn: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#475569',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  unfollowBtnText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  removeFollowerBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.5)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  removeFollowerText: { color: '#fca5a5', fontSize: 12, fontWeight: '700' },
});
