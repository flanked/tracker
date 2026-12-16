import React, { useRef } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Slider from '@react-native-community/slider';

interface TimelineSliderProps {
  value: number; // 0..1000
  playing: boolean;
  isLiveMode?: boolean;
  timestampLabel: string;
  onChange: (nextValue: number) => void;
  onTogglePlay: () => void;
  onPressLive?: () => void;
}

const SLIDER_MIN = 0;
const SLIDER_MAX = 1000;

function clampSliderValue(raw: number): number {
  if (!Number.isFinite(raw)) return SLIDER_MIN;
  return Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, Math.round(raw)));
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
  const clampedValue = clampSliderValue(value);
  // Keep the native SeekBar/UISlider free of async JS value-prop echo while the
  // user is actively dragging, and only re-sync programmatically once released.
  const isSlidingRef = useRef(false);
  const lockedValueRef = useRef(clampedValue);
  const lastEmittedRef = useRef(clampedValue);

  if (!isSlidingRef.current) {
    lockedValueRef.current = clampedValue;
  }

  const emitChange = (raw: number) => {
    const next = clampSliderValue(raw);
    if (next !== lastEmittedRef.current || isLiveMode) {
      lastEmittedRef.current = next;
      onChange(next);
    }
  };

  return (
    <View style={styles.container}>
      <TouchableOpacity style={styles.playBtn} onPress={onTogglePlay}>
        <Text style={styles.playText}>{playing ? 'Pause' : 'Play'}</Text>
      </TouchableOpacity>

      <View style={styles.sliderWrap}>
        <Slider
          accessibilityLabel="Timeline scrubber"
          style={styles.slider}
          minimumValue={SLIDER_MIN}
          maximumValue={SLIDER_MAX}
          step={1}
          tapToSeek
          value={lockedValueRef.current}
          minimumTrackTintColor="#38bdf8"
          maximumTrackTintColor="#334155"
          thumbTintColor="#38bdf8"
          onSlidingStart={(startVal) => {
            isSlidingRef.current = true;
            lockedValueRef.current = clampSliderValue(startVal);
          }}
          onValueChange={(nextVal) => {
            emitChange(nextVal);
          }}
          onSlidingComplete={(finalVal) => {
            const clamped = clampSliderValue(finalVal);
            isSlidingRef.current = false;
            lockedValueRef.current = clamped;
            lastEmittedRef.current = clamped;
            onChange(clamped);
          }}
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
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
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
  sliderWrap: {
    flex: 1,
    justifyContent: 'center',
    height: 40,
  },
  slider: {
    width: '100%',
    height: 40,
  },
  timeLabel: {
    color: '#e2e8f0',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    minWidth: 68,
    textAlign: 'right',
  },
});
