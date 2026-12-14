import React, { useEffect, useState } from 'react';
import {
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
  isAtLeastAge,
  MINIMUM_USER_AGE_YEARS,
  parseDateOfBirth,
  type RegisterRequest,
  type UserGender,
} from '@tracking/shared';
import { extractBackendHostDisplay } from '../config/env';

interface LoginPanelProps {
  pendingInviteToken: string | null;
  error: string | null;
  busy: boolean;
  allowCustomBackend: boolean;
  currentApiBaseUrl: string;
  onSaveBackendHost: (rawHostOrUrl: string) => void;
  onLogin: (email: string, password: string, rememberMe: boolean) => void;
  onRegister: (input: RegisterRequest, rememberMe: boolean) => void;
  onConfigureBackend: () => void;
}

export function LoginPanel({
  pendingInviteToken,
  error,
  busy,
  allowCustomBackend,
  currentApiBaseUrl,
  onSaveBackendHost,
  onLogin,
  onRegister,
  onConfigureBackend,
}: LoginPanelProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [gender, setGender] = useState<UserGender>('not_specified');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [backendIpInput, setBackendIpInput] = useState(() =>
    extractBackendHostDisplay(currentApiBaseUrl),
  );
  const [backendSavedNotice, setBackendSavedNotice] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setBackendIpInput(extractBackendHostDisplay(currentApiBaseUrl));
  }, [currentApiBaseUrl]);

  const handleSubmit = () => {
    setLocalError(null);
    if (mode === 'login') {
      onLogin(email.trim(), password, rememberMe);
      return;
    }

    if (!firstName.trim() || !lastName.trim()) {
      setLocalError('First name and last name are required.');
      return;
    }
    if (!parseDateOfBirth(dateOfBirth.trim())) {
      setLocalError('Enter your date of birth in YYYY-MM-DD format (e.g. 1995-06-15).');
      return;
    }
    if (!isAtLeastAge(dateOfBirth.trim(), MINIMUM_USER_AGE_YEARS)) {
      setLocalError(`You must be at least ${MINIMUM_USER_AGE_YEARS} years old to register.`);
      return;
    }

    onRegister(
      {
        email: email.trim(),
        password,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        gender,
        dateOfBirth: dateOfBirth.trim(),
      },
      rememberMe,
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.card}>
        <Text style={styles.title}>Tracking Account</Text>
        <Text style={styles.subtitle}>
          Sign in with your email and password (shared with the Tracking web portal).
          Users must be 18 or older.
        </Text>

        {pendingInviteToken && (
          <View style={styles.inviteBanner}>
            <Text style={styles.inviteTitle}>Event Invite Detected</Text>
            <Text style={styles.inviteBody}>
              Sign in or register below to join this public event.
            </Text>
          </View>
        )}

        <View style={styles.modeRow}>
          <TouchableOpacity
            style={[styles.modeBtn, mode === 'login' && styles.modeBtnActive]}
            onPress={() => {
              setMode('login');
              setLocalError(null);
            }}
          >
            <Text style={styles.modeText}>Login</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, mode === 'register' && styles.modeBtnActive]}
            onPress={() => {
              setMode('register');
              setLocalError(null);
            }}
          >
            <Text style={styles.modeText}>Register</Text>
          </TouchableOpacity>
        </View>

        {mode === 'register' && (
          <>
            <View style={styles.nameRow}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                placeholder="First Name"
                placeholderTextColor="#64748b"
                value={firstName}
                onChangeText={setFirstName}
              />
              <TextInput
                style={[styles.input, { flex: 1 }]}
                placeholder="Last Name"
                placeholderTextColor="#64748b"
                value={lastName}
                onChangeText={setLastName}
              />
            </View>

            <Text style={styles.fieldLabel}>Gender</Text>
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

            <Text style={styles.fieldLabel}>Date of Birth (YYYY-MM-DD, 18+ required)</Text>
            <TextInput
              style={styles.input}
              placeholder="YYYY-MM-DD (e.g. 1995-06-15)"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              keyboardType="numbers-and-punctuation"
              value={dateOfBirth}
              onChangeText={setDateOfBirth}
            />
          </>
        )}

        <TextInput
          style={styles.input}
          placeholder="Email address"
          placeholderTextColor="#64748b"
          autoCapitalize="none"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
        />

        <TextInput
          style={styles.input}
          placeholder="Password (min 6 chars)"
          placeholderTextColor="#64748b"
          secureTextEntry
          value={password}
          onChangeText={setPassword}
        />

        <View style={styles.rememberRow}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={styles.rememberTitle}>Remember me</Text>
            <Text style={styles.rememberSub}>
              Save token on this device to sign in without re-entering credentials
            </Text>
          </View>
          <Switch value={rememberMe} onValueChange={setRememberMe} />
        </View>

        {(localError || error) && (
          <Text style={styles.errorText}>{localError ?? error}</Text>
        )}

        <TouchableOpacity
          style={styles.primaryBtn}
          disabled={busy}
          onPress={handleSubmit}
        >
          <Text style={styles.primaryText}>
            {busy ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </Text>
        </TouchableOpacity>

        {allowCustomBackend && (
          <View style={styles.backendBox}>
            <Text style={styles.backendTitle}>
              Backend Service IP (Local / Non-Production)
            </Text>
            <Text style={styles.backendSub}>
              Saved on this device for future launches. Active: {currentApiBaseUrl}
            </Text>
            <View style={styles.backendRow}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                placeholder="e.g. 192.168.1.50 or https://tracking.example.com"
                placeholderTextColor="#64748b"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={backendIpInput}
                onChangeText={(txt) => {
                  setBackendIpInput(txt);
                  setBackendSavedNotice(null);
                }}
              />
              <TouchableOpacity
                style={styles.saveIpBtn}
                onPress={() => {
                  if (!backendIpInput.trim()) return;
                  onSaveBackendHost(backendIpInput.trim());
                  setBackendSavedNotice('Backend IP saved on device.');
                }}
              >
                <Text style={styles.saveIpText}>Save IP</Text>
              </TouchableOpacity>
            </View>
            {backendSavedNotice && (
              <Text style={styles.backendSavedText}>{backendSavedNotice}</Text>
            )}
            <TouchableOpacity style={styles.linkBtn} onPress={onConfigureBackend}>
              <Text style={styles.linkText}>
                Advanced Server URLs &amp; Connection Test
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#020617' },
  content: { flexGrow: 1, justifyContent: 'center', padding: 20 },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 20,
    gap: 10,
  },
  title: { color: '#f8fafc', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 13, lineHeight: 19 },
  inviteBanner: {
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderColor: '#38bdf8',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  inviteTitle: { color: '#38bdf8', fontWeight: '700', fontSize: 13 },
  inviteBody: { color: '#e0f2fe', fontSize: 12, marginTop: 2 },
  modeRow: { flexDirection: 'row', gap: 8 },
  nameRow: { flexDirection: 'row', gap: 8 },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#1e293b',
    alignItems: 'center',
  },
  modeBtnActive: {
    backgroundColor: '#0284c7',
  },
  modeText: { color: '#f8fafc', fontWeight: '700', fontSize: 13 },
  fieldLabel: { color: '#cbd5e1', fontSize: 12, fontWeight: '600', marginTop: 2 },
  genderRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  genderChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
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
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  errorText: { color: '#f87171', fontSize: 12 },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  rememberTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  rememberSub: { color: '#94a3b8', fontSize: 11 },
  primaryBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryText: { color: '#ffffff', fontWeight: '800', fontSize: 15 },
  linkBtn: { alignItems: 'center', paddingVertical: 6 },
  linkText: { color: '#38bdf8', fontSize: 12, fontWeight: '600' },
  backendBox: {
    marginTop: 8,
    padding: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderWidth: 1,
    borderColor: '#334155',
    gap: 6,
  },
  backendTitle: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  backendSub: { color: '#94a3b8', fontSize: 11 },
  backendRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  saveIpBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveIpText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  backendSavedText: { color: '#34d399', fontSize: 11, fontWeight: '600' },
});
