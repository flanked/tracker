import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  GENDER_OPTIONS,
  isAtLeastAge,
  MINIMUM_USER_AGE_YEARS,
  parseDateOfBirth,
  PREFERRED_TRACKING_DEVICE_OPTIONS,
  PREFERRED_UPDATE_RATE_OPTIONS,
  type PreferredTrackingDevice,
  type PreferredUpdateRate,
  type UpdateProfileRequest,
  type UserGender,
  type UserProfile,
} from '@tracking/shared';
import {
  buildEndpointConfigFromHost,
  extractBackendHostDisplay,
  type EndpointConfig,
} from '../config/env';

interface SettingsPanelProps {
  user: UserProfile | null;
  rememberedSession?: boolean;
  allowCustomBackend?: boolean;
  deviceResolutionNote?: string;
  rateResolutionNote?: string;
  config: EndpointConfig;
  wsConnected: boolean;
  healthStatus: string;
  onApplyConfig: (next: EndpointConfig) => void;
  onResetConfig?: () => void;
  onTestHealth: () => void;
  onUpdateProfile?: (input: UpdateProfileRequest) => Promise<void>;
  onLogout: () => void;
}

export function SettingsPanel({
  user,
  rememberedSession = false,
  allowCustomBackend = true,
  deviceResolutionNote,
  rateResolutionNote,
  config,
  wsConnected,
  healthStatus,
  onApplyConfig,
  onResetConfig,
  onTestHealth,
  onUpdateProfile,
  onLogout,
}: SettingsPanelProps) {
  const [backendHost, setBackendHost] = useState(() =>
    extractBackendHostDisplay(config.apiBaseUrl),
  );
  const [apiBaseUrl, setApiBaseUrl] = useState(config.apiBaseUrl);
  const [wsUrl, setWsUrl] = useState(config.wsUrl);
  const [mqttWsUrl, setMqttWsUrl] = useState(config.mqttWsUrl ?? '');
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [endpointSavedMsg, setEndpointSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    setBackendHost(extractBackendHostDisplay(config.apiBaseUrl));
    setApiBaseUrl(config.apiBaseUrl);
    setWsUrl(config.wsUrl);
    setMqttWsUrl(config.mqttWsUrl ?? '');
    setApiKey(config.apiKey);
  }, [config]);

  const [firstName, setFirstName] = useState(user?.firstName ?? '');
  const [lastName, setLastName] = useState(user?.lastName ?? '');
  const [gender, setGender] = useState<UserGender>(user?.gender ?? 'not_specified');
  const [dateOfBirth, setDateOfBirth] = useState(user?.dateOfBirth ?? '');
  const [preferredDevice, setPreferredDevice] = useState<PreferredTrackingDevice>(
    user?.preferredTrackingDevice ?? 'auto',
  );
  const [preferredUpdateRate, setPreferredUpdateRate] =
    useState<PreferredUpdateRate>(user?.preferredUpdateRate ?? 'auto');
  const [profileStatus, setProfileStatus] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    if (!user) return;
    setFirstName(user.firstName);
    setLastName(user.lastName);
    setGender(user.gender);
    setDateOfBirth(user.dateOfBirth);
    setPreferredDevice(user.preferredTrackingDevice ?? 'auto');
    setPreferredUpdateRate(user.preferredUpdateRate ?? 'auto');
  }, [user]);

  const handleSaveProfile = async () => {
    if (!onUpdateProfile) return;
    setProfileError(null);
    setProfileStatus(null);

    if (!firstName.trim() || !lastName.trim()) {
      setProfileError('First name and last name are required.');
      return;
    }
    if (!parseDateOfBirth(dateOfBirth.trim())) {
      setProfileError('Enter date of birth in YYYY-MM-DD format.');
      return;
    }
    if (!isAtLeastAge(dateOfBirth.trim(), MINIMUM_USER_AGE_YEARS)) {
      setProfileError(`You must be at least ${MINIMUM_USER_AGE_YEARS} years old.`);
      return;
    }

    setSavingProfile(true);
    try {
      await onUpdateProfile({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        gender,
        dateOfBirth: dateOfBirth.trim(),
        preferredTrackingDevice: preferredDevice,
        preferredUpdateRate,
      });
      setProfileStatus('Personal settings updated.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to save profile');
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {user && (
        <View style={styles.card}>
          <View style={styles.loggedInRow}>
            <View style={styles.dot} />
            <Text style={styles.loggedInText}>
              Logged in as {user.displayName} ({user.email})
            </Text>
          </View>
          <Text style={styles.helper}>
            Auth persistence:{' '}
            {rememberedSession
              ? 'Remembered on this device (saved token)'
              : 'Session-only (Remember me off)'}
          </Text>

          <Text style={styles.title}>Personal Settings</Text>
          <Text style={styles.helper}>
            Your first and last name appear on tracked trails and session
            participant lists. Must be 18 or older.
          </Text>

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

          <Text style={styles.label}>Gender</Text>
          <View style={styles.genderRow}>
            {GENDER_OPTIONS.map((g) => (
              <TouchableOpacity
                key={g.id}
                style={[
                  styles.genderChip,
                  gender === g.id && styles.genderChipActive,
                ]}
                onPress={() => setGender(g.id)}
              >
                <Text
                  style={[
                    styles.genderText,
                    gender === g.id && styles.genderTextActive,
                  ]}
                >
                  {g.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>Date of Birth (YYYY-MM-DD, 18+ required)</Text>
          <TextInput
            style={styles.input}
            value={dateOfBirth}
            onChangeText={setDateOfBirth}
            placeholder="YYYY-MM-DD"
            placeholderTextColor="#64748b"
            autoCapitalize="none"
          />

          <Text style={styles.label}>Active Tracking Device</Text>
          {deviceResolutionNote && (
            <Text style={styles.successText}>{deviceResolutionNote}</Text>
          )}
          <View style={styles.genderRow}>
            {PREFERRED_TRACKING_DEVICE_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt.id}
                style={[
                  styles.genderChip,
                  preferredDevice === opt.id && styles.genderChipActive,
                ]}
                onPress={() => setPreferredDevice(opt.id)}
              >
                <Text
                  style={[
                    styles.genderText,
                    preferredDevice === opt.id && styles.genderTextActive,
                  ]}
                >
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>Realtime Update Rate</Text>
          {rateResolutionNote && (
            <Text style={styles.successText}>{rateResolutionNote}</Text>
          )}
          <View style={styles.genderRow}>
            {PREFERRED_UPDATE_RATE_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={String(opt.id)}
                style={[
                  styles.genderChip,
                  preferredUpdateRate === opt.id && styles.genderChipActive,
                ]}
                onPress={() => setPreferredUpdateRate(opt.id)}
              >
                <Text
                  style={[
                    styles.genderText,
                    preferredUpdateRate === opt.id && styles.genderTextActive,
                  ]}
                >
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {profileError && <Text style={styles.errorText}>{profileError}</Text>}
          {profileStatus && <Text style={styles.successText}>{profileStatus}</Text>}

          <View style={styles.buttonRow}>
            <TouchableOpacity
              style={styles.primaryBtn}
              disabled={savingProfile}
              onPress={() => void handleSaveProfile()}
            >
              <Text style={styles.btnText}>
                {savingProfile ? 'Saving...' : 'Save Personal Settings'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.logoutBtn} onPress={onLogout}>
              <Text style={styles.btnText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.title}>Backend Service Connection</Text>
        {allowCustomBackend ? (
          <>
            <Text style={styles.helper}>
              Outside of production, enter your backend host IP (e.g. 192.168.1.50)
              to reach a local server. This setting is saved on your device and
              remembered on future launches.
            </Text>

            <Text style={styles.label}>Quick Backend IP Address / Host</Text>
            <View style={styles.nameRow}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={backendHost}
                onChangeText={(txt) => {
                  setBackendHost(txt);
                  setEndpointSavedMsg(null);
                  const derived = buildEndpointConfigFromHost(txt, '80', apiKey);
                  setApiBaseUrl(derived.apiBaseUrl);
                  setWsUrl(derived.wsUrl);
                  setMqttWsUrl(derived.mqttWsUrl ?? '');
                }}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="192.168.1.50"
                placeholderTextColor="#64748b"
              />
            </View>

            <Text style={styles.label}>REST API Base URL</Text>
            <TextInput
              style={styles.input}
              value={apiBaseUrl}
              onChangeText={(txt) => {
                setApiBaseUrl(txt);
                setEndpointSavedMsg(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="http://192.168.1.50 (or https://...)"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>WebSocket URL</Text>
            <TextInput
              style={styles.input}
              value={wsUrl}
              onChangeText={(txt) => {
                setWsUrl(txt);
                setEndpointSavedMsg(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="ws://192.168.1.50/ws (or wss://.../ws)"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>MQTT WebSocket URL (optional)</Text>
            <TextInput
              style={styles.input}
              value={mqttWsUrl}
              onChangeText={(txt) => {
                setMqttWsUrl(txt);
                setEndpointSavedMsg(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="ws://192.168.1.50/mqtt (or wss://.../mqtt)"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>API Key (optional)</Text>
            <TextInput
              style={styles.input}
              value={apiKey}
              onChangeText={(txt) => {
                setApiKey(txt);
                setEndpointSavedMsg(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              placeholder="Leave blank if using account login"
              placeholderTextColor="#64748b"
            />

            {endpointSavedMsg && (
              <Text style={styles.successText}>{endpointSavedMsg}</Text>
            )}

            <View style={styles.buttonRow}>
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => {
                  const nextCfg: EndpointConfig = {
                    apiBaseUrl: apiBaseUrl.trim().replace(/\/+$/, ''),
                    wsUrl: wsUrl.trim(),
                    mqttWsUrl: mqttWsUrl.trim(),
                    apiKey: apiKey.trim(),
                  };
                  onApplyConfig(nextCfg);
                  setEndpointSavedMsg('Saved backend IP & endpoints on device.');
                }}
              >
                <Text style={styles.btnText}>Save &amp; Reconnect</Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.secondaryBtn} onPress={onTestHealth}>
                <Text style={styles.btnText}>Check /health</Text>
              </TouchableOpacity>
            </View>

            {onResetConfig && (
              <TouchableOpacity
                style={[styles.secondaryBtn, { marginTop: 4 }]}
                onPress={() => {
                  onResetConfig();
                  setEndpointSavedMsg('Reset to default build endpoint.');
                }}
              >
                <Text style={styles.btnText}>Reset to Build Default</Text>
              </TouchableOpacity>
            )}
          </>
        ) : (
          <>
            <Text style={styles.helper}>
              Production build — locked to configured backend endpoint.
            </Text>
            <Text style={styles.statusText}>API: {config.apiBaseUrl}</Text>
            <View style={styles.buttonRow}>
              <TouchableOpacity style={styles.secondaryBtn} onPress={onTestHealth}>
                <Text style={styles.btnText}>Check /health</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Connection Diagnostics</Text>
        <Text style={styles.statusText}>
          WebSocket: {wsConnected ? 'Connected' : 'Disconnected'}
        </Text>
        <Text style={styles.statusText}>MongoDB GIS Health: {healthStatus}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#020617' },
  content: { padding: 16, gap: 14 },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 8,
  },
  loggedInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(52, 211, 153, 0.4)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#34d399',
  },
  loggedInText: { color: '#ecfdf5', fontSize: 12, fontWeight: '700', flex: 1 },
  title: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  helper: { color: '#94a3b8', fontSize: 12, lineHeight: 18 },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '600', marginTop: 2 },
  nameRow: { flexDirection: 'row', gap: 8 },
  genderRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  genderChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  genderChipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38bdf8',
  },
  genderText: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
  genderTextActive: { color: '#38bdf8', fontWeight: '700' },
  input: {
    backgroundColor: '#020617',
    color: '#f8fafc',
    borderWidth: 1,
    borderColor: '#475569',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  errorText: { color: '#f87171', fontSize: 12 },
  successText: { color: '#34d399', fontSize: 12, fontWeight: '600' },
  buttonRow: { flexDirection: 'row', gap: 10, marginTop: 6 },
  primaryBtn: {
    flex: 1,
    backgroundColor: '#0284c7',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  secondaryBtn: {
    flex: 1,
    backgroundColor: '#334155',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  logoutBtn: {
    backgroundColor: '#dc2626',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  statusText: { color: '#e2e8f0', fontSize: 13 },
});
