import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  formatRelativeEventTime,
  formatSourceLabel,
  getUserInitials,
  type FollowedUserEventsResponse,
  type TrackingSession,
} from '@tracking/shared';

interface FollowedUserEventsModalProps {
  visible: boolean;
  data: FollowedUserEventsResponse | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSelectSession: (session: TrackingSession) => void;
}

export function FollowedUserEventsModal({
  visible,
  data,
  loading,
  error,
  onClose,
  onSelectSession,
}: FollowedUserEventsModalProps) {
  const [activeTab, setActiveTab] = useState<'upcoming' | 'past'>('upcoming');

  useEffect(() => {
    if (!visible || !data) return;
    // Default to Upcoming tab if they have upcoming events, otherwise Past tab
    setActiveTab(data.upcoming.length > 0 ? 'upcoming' : 'past');
  }, [visible, data?.user.userId]);

  const upcoming = data?.upcoming ?? [];
  const past = data?.past ?? [];
  const displayed = activeTab === 'upcoming' ? upcoming : past;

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
            <View style={styles.identity}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>
                  {data
                    ? getUserInitials(data.user.firstName, data.user.lastName)
                    : '..'}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>
                  {data ? data.user.displayName : 'User Events'}
                </Text>
                <Text style={styles.subtitle}>
                  {data
                    ? `${data.user.email} • Following`
                    : 'Loading followed user events...'}
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.tabRow}>
            <TouchableOpacity
              accessibilityLabel="Followed user upcoming events tab"
              style={[
                styles.tabBtn,
                activeTab === 'upcoming' && styles.tabBtnActive,
              ]}
              onPress={() => setActiveTab('upcoming')}
            >
              <Text
                style={[
                  styles.tabText,
                  activeTab === 'upcoming' && styles.tabTextActive,
                ]}
              >
                Upcoming ({upcoming.length})
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="Followed user past events tab"
              style={[styles.tabBtn, activeTab === 'past' && styles.tabBtnActive]}
              onPress={() => setActiveTab('past')}
            >
              <Text
                style={[
                  styles.tabText,
                  activeTab === 'past' && styles.tabTextActive,
                ]}
              >
                Past ({past.length})
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
          >
            {loading && !data && (
              <View style={styles.centerBox}>
                <ActivityIndicator color="#38bdf8" />
                <Text style={styles.muted}>Loading sessions...</Text>
              </View>
            )}

            {error && <Text style={styles.errorText}>{error}</Text>}

            {!loading && displayed.length === 0 && !error && (
              <View style={styles.centerBox}>
                <Text style={styles.muted}>
                  {activeTab === 'upcoming'
                    ? `${data?.user.firstName ?? 'This user'} has no upcoming scheduled events.`
                    : `${data?.user.firstName ?? 'This user'} has no past events yet.`}
                </Text>
              </View>
            )}

            {displayed.map((session) => (
              <TouchableOpacity
                key={session.id}
                style={styles.sessionCard}
                onPress={() => {
                  onSelectSession(session);
                  onClose();
                }}
              >
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>{session.locationName}</Text>
                  <Text
                    style={[
                      styles.statusBadge,
                      {
                        color:
                          session.status === 'scheduled'
                            ? '#fbbf24'
                            : session.status === 'active'
                              ? '#34d399'
                              : '#94a3b8',
                      },
                    ]}
                  >
                    {session.status === 'scheduled'
                      ? formatRelativeEventTime(
                          session.scheduledStartAt ?? session.startedAt,
                        )
                      : session.status.toUpperCase()}
                  </Text>
                </View>

                <Text style={styles.cardMeta}>
                  {session.activityType} • Host: {session.ownerDisplayName} •{' '}
                  {formatSourceLabel(session.deviceMetadata.sourceType)}
                </Text>

                <Text style={styles.cardMeta}>
                  {session.status === 'scheduled' && session.scheduledStartAt
                    ? `Scheduled: ${new Date(session.scheduledStartAt).toLocaleString()}`
                    : new Date(session.startedAt).toLocaleString()}
                  {session.visibility === 'public_event'
                    ? ` • Event (${session.participantIds.length} joined)`
                    : ''}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.84)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#0f172a',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: '#334155',
    height: '82%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
    gap: 10,
  },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#0284c7',
    borderWidth: 2,
    borderColor: '#38bdf8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  title: { color: '#f8fafc', fontSize: 17, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
  closeBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  closeText: { color: '#38bdf8', fontSize: 13, fontWeight: '700' },
  tabRow: {
    flexDirection: 'row',
    padding: 12,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: '#0284c7',
    borderColor: '#38bdf8',
  },
  tabText: { color: '#cbd5e1', fontSize: 13, fontWeight: '700' },
  tabTextActive: { color: '#ffffff' },
  scroll: { flex: 1 },
  scrollContent: { padding: 14, gap: 10, paddingBottom: 28 },
  centerBox: { paddingVertical: 28, alignItems: 'center', gap: 8 },
  muted: { color: '#94a3b8', fontSize: 13, textAlign: 'center' },
  errorText: { color: '#f87171', fontSize: 12 },
  sessionCard: {
    backgroundColor: '#1e293b',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 12,
    gap: 4,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '700', flex: 1 },
  statusBadge: { fontSize: 11, fontWeight: '800' },
  cardMeta: { color: '#cbd5e1', fontSize: 12 },
});
