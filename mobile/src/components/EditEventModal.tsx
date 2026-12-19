import React, { useEffect, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ACTIVITY_TYPES,
  EARLY_NOTIFICATION_OPTIONS,
  isSessionEnded,
  normalizeEarlyNotificationMinutes,
  type ActivityType,
  type EarlyNotificationMinutes,
  type TrackingSession,
  type UpdateSessionRequest,
} from '@tracking/shared';

interface EditEventModalProps {
  visible: boolean;
  session: TrackingSession | null;
  onClose: () => void;
  onSave: (sessionId: string, input: UpdateSessionRequest) => Promise<void>;
  onDelete: (sessionId: string) => Promise<void>;
}

function formatLocalDateTimeInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseLocalDateTimeInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.includes('T')
    ? trimmed
    : trimmed.replace(' ', 'T');
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(
      `Invalid date/time "${trimmed}". Use YYYY-MM-DD HH:mm format.`,
    );
  }
  return parsed.toISOString();
}

export function EditEventModal({
  visible,
  session,
  onClose,
  onSave,
  onDelete,
}: EditEventModalProps) {
  const [locationName, setLocationName] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('running');
  const [scheduledStartText, setScheduledStartText] = useState('');
  const [scheduledEndText, setScheduledEndText] = useState('');
  const [earlyNotificationMinutes, setEarlyNotificationMinutes] =
    useState<EarlyNotificationMinutes>(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || !session) return;
    setLocationName(session.locationName);
    setActivityType(session.activityType);
    setScheduledStartText(
      formatLocalDateTimeInput(session.scheduledStartAt ?? session.startedAt),
    );
    setScheduledEndText(
      formatLocalDateTimeInput(session.scheduledEndAt ?? session.endedAt),
    );
    setEarlyNotificationMinutes(
      normalizeEarlyNotificationMinutes(session.earlyNotificationMinutes),
    );
    setConfirmDelete(false);
    setError(null);
  }, [visible, session]);

  if (!session) return null;

  const handleSave = async () => {
    setError(null);
    if (!locationName.trim()) {
      setError('Event name is required.');
      return;
    }

    let scheduledStartAt: string | null;
    let scheduledEndAt: string | null;
    try {
      scheduledStartAt = parseLocalDateTimeInput(scheduledStartText);
      scheduledEndAt = parseLocalDateTimeInput(scheduledEndText);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid date/time');
      return;
    }

    if (
      scheduledStartAt &&
      scheduledEndAt &&
      new Date(scheduledEndAt).getTime() <= new Date(scheduledStartAt).getTime()
    ) {
      setError('Scheduled end time must be after scheduled start time.');
      return;
    }

    setSaving(true);
    try {
      await onSave(session.id, {
        locationName: locationName.trim(),
        activityType,
        scheduledStartAt,
        scheduledEndAt,
        earlyNotificationMinutes,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save event');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    setError(null);
    setDeleting(true);
    try {
      await onDelete(session.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete event');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Manage Event</Text>
              <Text style={styles.subtitle}>
                {session.status === 'scheduled'
                  ? 'Upcoming Event'
                  : session.status === 'completed'
                    ? 'Completed Event'
                    : session.status === 'finished'
                      ? 'Finished Event'
                      : isSessionEnded(session.status)
                        ? 'Past Event'
                        : 'Active Event'}{' '}
                • {session.participantIds.length} participant
                {session.participantIds.length === 1 ? '' : 's'}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.label}>Event Name</Text>
            <TextInput
              style={styles.input}
              value={locationName}
              onChangeText={setLocationName}
              placeholder="Event name"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>Activity Type</Text>
            <View style={styles.chipRow}>
              {ACTIVITY_TYPES.map((act) => (
                <TouchableOpacity
                  key={act.id}
                  style={[
                    styles.chip,
                    activityType === act.id && styles.chipActive,
                  ]}
                  onPress={() => setActivityType(act.id)}
                >
                  <Text
                    style={[
                      styles.chipText,
                      activityType === act.id && styles.chipTextActive,
                    ]}
                  >
                    {act.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.label}>
              Scheduled Start Time (YYYY-MM-DD HH:mm)
            </Text>
            <TextInput
              style={styles.input}
              value={scheduledStartText}
              onChangeText={setScheduledStartText}
              placeholder="YYYY-MM-DD HH:mm"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
            />

            <Text style={styles.label}>
              Scheduled End Time (YYYY-MM-DD HH:mm)
            </Text>
            <TextInput
              style={styles.input}
              value={scheduledEndText}
              onChangeText={setScheduledEndText}
              placeholder="YYYY-MM-DD HH:mm"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
            />

            <Text style={styles.label}>
              Early Notification &amp; Tracking Window
            </Text>
            <View style={styles.chipRow}>
              {EARLY_NOTIFICATION_OPTIONS.map((mins) => (
                <TouchableOpacity
                  key={mins}
                  style={[
                    styles.chip,
                    earlyNotificationMinutes === mins && styles.chipActive,
                  ]}
                  onPress={() => setEarlyNotificationMinutes(mins)}
                >
                  <Text
                    style={[
                      styles.chipText,
                      earlyNotificationMinutes === mins && styles.chipTextActive,
                    ]}
                  >
                    {mins === 0 ? 'Off' : `${mins}m early`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {error && <Text style={styles.errorText}>{error}</Text>}

            <TouchableOpacity
              style={styles.saveBtn}
              disabled={saving || deleting}
              onPress={() => void handleSave()}
            >
              <Text style={styles.btnText}>
                {saving ? 'Saving...' : 'Save Event Changes'}
              </Text>
            </TouchableOpacity>

            <View style={styles.dangerBox}>
              <Text style={styles.dangerTitle}>Delete Event</Text>
              <Text style={styles.dangerDesc}>
                Permanently removes this event and all associated tracking data
                for all users who participated.
              </Text>

              {!confirmDelete ? (
                <TouchableOpacity
                  style={styles.deleteBtn}
                  disabled={saving || deleting}
                  onPress={() => setConfirmDelete(true)}
                >
                  <Text style={styles.btnText}>
                    Delete Event &amp; All Tracking Data
                  </Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.confirmRow}>
                  <TouchableOpacity
                    style={styles.cancelDeleteBtn}
                    disabled={deleting}
                    onPress={() => setConfirmDelete(false)}
                  >
                    <Text style={styles.cancelDeleteText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.confirmDeleteBtn}
                    disabled={deleting}
                    onPress={() => void handleConfirmDelete()}
                  >
                    <Text style={styles.btnText}>
                      {deleting ? 'Deleting...' : 'Confirm Permanent Delete'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.82)',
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
  title: { color: '#f8fafc', fontSize: 17, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  closeBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  closeText: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
  scroll: { flexGrow: 0 },
  scrollContent: { padding: 16, gap: 10, paddingBottom: 28 },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '700', marginTop: 4 },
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
  errorText: { color: '#f87171', fontSize: 12 },
  saveBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 6,
  },
  dangerBox: {
    marginTop: 10,
    backgroundColor: 'rgba(239, 68, 68, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.4)',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  dangerTitle: { color: '#fca5a5', fontSize: 14, fontWeight: '800' },
  dangerDesc: { color: '#cbd5e1', fontSize: 12, lineHeight: 17 },
  deleteBtn: {
    backgroundColor: '#dc2626',
    borderRadius: 9,
    paddingVertical: 11,
    alignItems: 'center',
  },
  confirmRow: { flexDirection: 'row', gap: 8 },
  cancelDeleteBtn: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#475569',
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 11,
    justifyContent: 'center',
  },
  cancelDeleteText: { color: '#e2e8f0', fontSize: 13, fontWeight: '700' },
  confirmDeleteBtn: {
    flex: 1,
    backgroundColor: '#b91c1c',
    borderRadius: 9,
    paddingVertical: 11,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
});
