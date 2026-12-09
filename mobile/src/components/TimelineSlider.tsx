import React, { useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

interface TimelineSliderProps {
  value: number; // 0..1000
  playing: boolean;
  isLiveMode?: boolean;
  timestampLabel: string;
  onChange: (nextValue: number) => void;
  onTogglePlay: () => void;
  onPressLive?: () => void;
}

export function TimelineSlider({
  value,
  playing,
  isLiveMode = false,
  timestampLabel,
  onChange,
  onTogglePlay,
  onPressLive,
}: TimelineSliderProps) {
  const [trackWidth, setTrackWidth] = useState(1);
  const trackWidthRef = useRef(1);

  const updateFromX = (x: number) => {
    const ratio = Math.min(1, Math.max(0, x / Math.max(1, trackWidthRef.current)));
    onChange(Math.round(ratio * 1000));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => updateFromX(evt.nativeEvent.locationX),
      onPanResponderMove: (evt) => updateFromX(evt.nativeEvent.locationX),
    }),
  ).current;

  const progressPct = Math.min(100, Math.max(0, (value / 1000) * 100));

  return (
    <View style={styles.container}>
      <TouchableOpacity style={styles.playBtn} onPress={onTogglePlay}>
        <Text style={styles.playText}>{playing ? 'Pause' : 'Play'}</Text>
      </TouchableOpacity>

      <View
        style={styles.trackArea}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          trackWidthRef.current = w;
          setTrackWidth(w);
        }}
        {...panResponder.panHandlers}
      >
        <View style={styles.trackBg}>
          <View style={[styles.trackFill, { width: `${progressPct}%` }]} />
        </View>
        <View
          style={[
            styles.thumb,
            {
              left: Math.max(0, Math.min(trackWidth - 18, (progressPct / 100) * trackWidth - 9)),
            },
          ]}
        />
      </View>

      {onPressLive && (
        <TouchableOpacity
          accessibilityLabel="Jump to Live positions"
          style={[styles.liveBtn, isLiveMode && styles.liveBtnActive]}
          onPress={onPressLive}
        >
          <Text
            style={[styles.liveBtnText, isLiveMode && styles.liveBtnTextActive]}
          >
            {isLiveMode ? '● Live' : 'Live'}
          </Text>
        </TouchableOpacity>
      )}

      <Text style={styles.timeLabel}>{timestampLabel}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#0f172a',
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
  },
  playBtn: {
    backgroundColor: '#1e293b',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  playText: { color: '#f8fafc', fontSize: 12, fontWeight: '700' },
  liveBtn: {
    backgroundColor: '#1e293b',
    borderColor: '#475569',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  liveBtnActive: {
    backgroundColor: '#dc2626',
    borderColor: '#f87171',
  },
  liveBtnText: { color: '#cbd5e1', fontSize: 11, fontWeight: '800' },
  liveBtnTextActive: { color: '#ffffff' },
  trackArea: {
    flex: 1,
    height: 30,
    justifyContent: 'center',
    position: 'relative',
  },
  trackBg: {
    height: 6,
    borderRadius: 999,
    backgroundColor: '#334155',
    overflow: 'hidden',
  },
  trackFill: {
    height: 6,
    backgroundColor: '#38bdf8',
  },
  thumb: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#ffffff',
    borderWidth: 3,
    borderColor: '#38bdf8',
  },
  timeLabel: {
    color: '#e2e8f0',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    minWidth: 68,
    textAlign: 'right',
  },
});
