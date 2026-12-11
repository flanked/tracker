package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
)

const (
	binaryVersionUser          byte = 0x01
	binaryVersionDeviceTracker byte = 0x02
	binaryVersionDeviceBatch   byte = 0x03
)

// TrackingPoint is the normalized telemetry record decoded from either the
// 4-byte integer binary multitracker format or a JSON MQTT payload.
type TrackingPoint struct {
	ID                string // userId (usertracking) or trackerId (devicetracking)
	RecordedAt        time.Time
	Longitude         float64
	Latitude          float64
	AltitudeMeters    float64
	AccuracyMeters    float64
	SpeedMetersPerSec float64
}

func decodeBinaryRecord(buf []byte, expectedVersion byte) (TrackingPoint, int, error) {
	if len(buf) < 22 {
		return TrackingPoint{}, 0, errors.New("binary tracking record too short")
	}
	ver := buf[0]
	if expectedVersion != 0 && ver != expectedVersion {
		return TrackingPoint{}, 0, fmt.Errorf("unexpected binary version 0x%02x", ver)
	}
	idLen := int(buf[1])
	if idLen == 0 || len(buf) < 2+idLen+20 {
		return TrackingPoint{}, 0, errors.New("truncated binary tracking record")
	}
	id := strings.TrimSpace(string(buf[2 : 2+idLen]))
	base := 2 + idLen

	tsSec := binary.BigEndian.Uint32(buf[base : base+4])
	lonE7 := int32(binary.BigEndian.Uint32(buf[base+4 : base+8]))
	latE7 := int32(binary.BigEndian.Uint32(buf[base+8 : base+12]))
	altCm := int32(binary.BigEndian.Uint32(buf[base+12 : base+16]))
	accCm := binary.BigEndian.Uint32(buf[base+16 : base+20])

	consumed := base + 20
	var speedMps float64
	var millis uint16
	if len(buf) >= base+24 {
		speedCmps := binary.BigEndian.Uint16(buf[base+20 : base+22])
		millis = binary.BigEndian.Uint16(buf[base+22 : base+24])
		if millis > 999 {
			millis = 999
		}
		speedMps = float64(speedCmps) / 100.0
		consumed = base + 24
	}

	ts := time.Unix(int64(tsSec), int64(millis)*int64(time.Millisecond)).UTC()
	lon := float64(lonE7) / 1e7
	lat := float64(latE7) / 1e7
	if lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return TrackingPoint{}, 0, errors.New("invalid lat/lon in binary tracking record")
	}

	return TrackingPoint{
		ID:                id,
		RecordedAt:        ts,
		Longitude:         lon,
		Latitude:          lat,
		AltitudeMeters:    float64(altCm) / 100.0,
		AccuracyMeters:    float64(accCm) / 100.0,
		SpeedMetersPerSec: speedMps,
	}, consumed, nil
}

// DecodeTrackingPayload parses binary multitracker payloads (0x01 user, 0x02 single
// device tracker, 0x03 multi-tracker batch) as well as JSON payloads.
func DecodeTrackingPayload(payload []byte, fallbackID string, isUserTopic bool) ([]TrackingPoint, error) {
	if len(payload) == 0 {
		return nil, errors.New("empty MQTT payload")
	}

	// Binary multitracker format (0x01 user, 0x02 device tracker, 0x03 multi-record batch)
	if payload[0] == binaryVersionUser || payload[0] == binaryVersionDeviceTracker {
		pt, _, err := decodeBinaryRecord(payload, 0)
		if err != nil {
			return nil, err
		}
		if pt.ID == "" {
			pt.ID = fallbackID
		}
		return []TrackingPoint{pt}, nil
	}
	if payload[0] == binaryVersionDeviceBatch {
		if len(payload) < 2 {
			return nil, errors.New("truncated binary batch header")
		}
		count := int(payload[1])
		cursor := 2
		out := make([]TrackingPoint, 0, count)
		for i := 0; i < count && cursor < len(payload); i++ {
			pt, n, err := decodeBinaryRecord(payload[cursor:], binaryVersionDeviceTracker)
			if err != nil {
				return nil, err
			}
			if pt.ID == "" {
				pt.ID = fallbackID
			}
			out = append(out, pt)
			cursor += n
		}
		return out, nil
	}

	// JSON fallback (single object, array, or { devices: [...] } envelope)
	trimmed := strings.TrimSpace(string(payload))
	if trimmed == "" || (trimmed[0] != '{' && trimmed[0] != '[') {
		return nil, fmt.Errorf("unrecognized MQTT payload header byte 0x%02x", payload[0])
	}

	var raw any
	if err := json.Unmarshal([]byte(trimmed), &raw); err != nil {
		return nil, err
	}

	var points []TrackingPoint
	var walk func(v any)
	walk = func(v any) {
		switch node := v.(type) {
		case []any:
			for _, item := range node {
				walk(item)
			}
		case map[string]any:
			hadNested := false
			for _, key := range []string{"devices", "trackers", "samples", "values", "messages"} {
				if arr, ok := node[key].([]any); ok {
					hadNested = true
					for _, item := range arr {
						walk(item)
					}
				}
			}
			if sub, ok := node["payload"]; ok {
				hadNested = true
				walk(sub)
			}
			if hadNested {
				if _, hasLat := node["latitude"]; !hasLat {
					if _, hasLat2 := node["lat"]; !hasLat2 {
						return
					}
				}
			}

			// For device topics with explicit deviceType, ignore non-tracker devices
			if !isUserTopic {
				if dt := strField(node, "deviceType", "device_type", "kind"); dt != "" && strings.ToLower(dt) != "tracker" {
					return
				}
			}

			lat, okLat := floatField(node, "latitude", "lat")
			lon, okLon := floatField(node, "longitude", "lon", "lng")
			if !okLat || !okLon || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
				return
			}

			id := fallbackID
			if isUserTopic {
				if u := strField(node, "userId", "user_id", "uid"); u != "" {
					id = u
				}
			} else {
				if t := strField(node, "trackerId", "tracker_id", "deviceId", "device_id", "id"); t != "" {
					id = t
				}
			}
			if id == "" {
				return
			}

			alt, _ := floatField(node, "altitudeMeters", "altitude", "alt")
			acc, okAcc := floatField(node, "accuracyMeters", "accuracy", "fixAccuracy")
			if !okAcc {
				acc = 5.0
			}
			spd, _ := floatField(node, "speedMetersPerSec", "speed", "speedMps")
			ts := timeField(node, "recordedAt", "timestamp", "ts")

			points = append(points, TrackingPoint{
				ID:                id,
				RecordedAt:        ts,
				Longitude:         lon,
				Latitude:          lat,
				AltitudeMeters:    alt,
				AccuracyMeters:    acc,
				SpeedMetersPerSec: spd,
			})
		}
	}
	walk(raw)
	return points, nil
}

func strField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func floatField(m map[string]any, keys ...string) (float64, bool) {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			switch n := v.(type) {
			case float64:
				if !math.IsNaN(n) && !math.IsInf(n, 0) {
					return n, true
				}
			}
		}
	}
	return 0, false
}

func timeField(m map[string]any, keys ...string) time.Time {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			switch t := v.(type) {
			case string:
				if parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(t)); err == nil {
					return parsed.UTC()
				}
			case float64:
				// Distinguish seconds vs milliseconds epoch
				if t > 1e12 {
					return time.UnixMilli(int64(t)).UTC()
				}
				return time.Unix(int64(t), 0).UTC()
			}
		}
	}
	return time.Now().UTC()
}
