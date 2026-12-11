package main

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"
)

// TrackingPoint is the normalized telemetry record decoded from a UTF-8 JSON
// `track_point` MQTT payload matching `mqtt.md` & `multitracking/mqtt.md`.
// Supports both full keys and shortened compact keys seamlessly.
type TrackingPoint struct {
	Type              string
	EventID           string
	ID                string // user_id (usertracking) or device_id / tracker ID (devicetracking)
	RecordedAt        time.Time
	Longitude         float64
	Latitude          float64
	AltitudeMeters    float64
	AccuracyMeters    float64
	FixQuality        int
	Satellites        int
	SpeedMetersPerSec float64
	RSSI              *int
	ReceiverID        string
	Source            string
	ReceivedAt        *time.Time
	SeenBy            []string
}

// DecodeTrackingPayload parses UTF-8 JSON `track_point` payloads (single object,
// JSON array, or wrapper with `devices`/`samples`) accepting BOTH full keys
// (`type`, `event_id`, `device_id`, `user_id`, `timestamp_ms`, `lat`, `lon`,
// `alt_m`, `accuracy_m`, `fix_quality`, `satellites`, `speed_mps`, `rssi`,
// `receiver_id`, `source`, `received_at_ms`, `seen_by`) and shortened compact keys
// (`tp`, `ev`, `d`, `u`, `t`, `la`, `lo`, `al`, `ac`, `fq`, `sa`, `sp`, `rs`,
// `rx`, `sr`, `rt`, `sb`).
func DecodeTrackingPayload(payload []byte, fallbackID string, isUserTopic bool) ([]TrackingPoint, error) {
	trimmed := strings.TrimSpace(string(payload))
	if trimmed == "" {
		return nil, errors.New("empty MQTT payload")
	}
	if trimmed[0] != '{' && trimmed[0] != '[' {
		return nil, errors.New("expected UTF-8 JSON track_point payload")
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
			for _, key := range []string{"devices", "trackers", "samples", "points", "messages"} {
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
				if _, ok := floatField(node, "lat", "la", "latitude"); !ok {
					return
				}
			}

			msgType := strField(node, "type", "tp")
			if msgType != "" && msgType != "track_point" && msgType != "tp" {
				return
			}

			lat, okLat := floatField(node, "lat", "la", "latitude")
			lon, okLon := floatField(node, "lon", "lo", "longitude", "lng")
			if !okLat || !okLon || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
				return
			}

			id := fallbackID
			if isUserTopic {
				if u := strField(node, "user_id", "u", "userId", "uid"); u != "" {
					id = u
				}
			} else {
				if d := strField(node, "device_id", "d", "tracker_id", "trackerId", "deviceId", "id"); d != "" {
					id = d
				}
			}
			if id == "" {
				return
			}

			alt, _ := floatField(node, "alt_m", "al", "altitudeMeters", "altitude", "alt")
			acc, okAcc := floatField(node, "accuracy_m", "ac", "accuracyMeters", "accuracy")
			if !okAcc {
				acc = 5.0
			}
			spd, _ := floatField(node, "speed_mps", "sp", "speedMetersPerSec", "speed")
			fqVal, _ := floatField(node, "fix_quality", "fq", "fixQuality")
			satVal, _ := floatField(node, "satellites", "sa", "sats")

			var rssiPtr *int
			if rssiVal, ok := floatField(node, "rssi", "rs"); ok {
				v := int(math.Round(rssiVal))
				rssiPtr = &v
			}

			ts := timeField(node, "timestamp_ms", "t", "recordedAt", "timestamp")
			var receivedAtPtr *time.Time
			if rtVal, ok := floatField(node, "received_at_ms", "rt"); ok && rtVal > 0 {
				var rt time.Time
				if rtVal > 1e12 {
					rt = time.UnixMilli(int64(rtVal)).UTC()
				} else {
					rt = time.Unix(int64(rtVal), 0).UTC()
				}
				receivedAtPtr = &rt
			}

			seenBy := strSliceField(node, "seen_by", "sb")

			points = append(points, TrackingPoint{
				Type:              "track_point",
				EventID:           strField(node, "event_id", "ev", "sessionId"),
				ID:                id,
				RecordedAt:        ts,
				Longitude:         lon,
				Latitude:          lat,
				AltitudeMeters:    alt,
				AccuracyMeters:    acc,
				FixQuality:        int(math.Round(fqVal)),
				Satellites:        int(math.Round(satVal)),
				SpeedMetersPerSec: spd,
				RSSI:              rssiPtr,
				ReceiverID:        strField(node, "receiver_id", "rx", "receiverId"),
				Source:            strField(node, "source", "sr"),
				ReceivedAt:        receivedAtPtr,
				SeenBy:            seenBy,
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

func strSliceField(m map[string]any, keys ...string) []string {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if arr, ok := v.([]any); ok && len(arr) > 0 {
				out := make([]string, 0, len(arr))
				for _, item := range arr {
					if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
						out = append(out, strings.TrimSpace(s))
					}
				}
				if len(out) > 0 {
					return out
				}
			}
		}
	}
	return nil
}

func floatField(m map[string]any, keys ...string) (float64, bool) {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if n, ok := v.(float64); ok && !math.IsNaN(n) && !math.IsInf(n, 0) {
				return n, true
			}
		}
	}
	return 0, false
}

func timeField(m map[string]any, keys ...string) time.Time {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			switch t := v.(type) {
			case float64:
				if t > 1e12 {
					return time.UnixMilli(int64(t)).UTC()
				}
				return time.Unix(int64(t), 0).UTC()
			case string:
				if parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(t)); err == nil {
					return parsed.UTC()
				}
			}
		}
	}
	return time.Now().UTC()
}
