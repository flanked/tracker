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
// Supports partial payloads as well as both full keys and shortened compact keys.
// Required metrics:
//   - Identity: `user_id` (`u`) or `device_id` (`d`) (or topic fallback)
//   - Timestamp: `timestamp_ms` (`t`)
//   - Location: EITHER (`lat`/`la`, `lon`/`lo`, `alt_m`/`al`) OR (`x`, `y`, `z`)
type TrackingPoint struct {
	Type              string
	EventID           string
	ID                string // user_id (usertracking) or device_id / tracker ID (devicetracking)
	RecordedAt        time.Time
	HasGeo            bool
	Longitude         float64
	Latitude          float64
	AltitudeMeters    *float64
	HasLocal          bool
	X                 *float64
	Y                 *float64
	Z                 *float64
	AccuracyMeters    *float64
	FixQuality        *int
	Satellites        *int
	SpeedMetersPerSec *float64
	RSSI              *int
	ReceiverID        string
	Source            string
	ReceivedAt        *time.Time
	SeenBy            []string
}

// DecodeTrackingPayload parses UTF-8 JSON `track_point` payloads (single object,
// JSON array, or wrapper with `devices`/`samples`) accepting BOTH full keys
// and shortened compact keys. Partial payloads are accepted as long as they
// include identity (`user_id`/`u` or `device_id`/`d`), `timestamp_ms`/`t`, and
// either (`lat`/`la`, `lon`/`lo`, `alt_m`/`al`) or (`x`, `y`, `z`).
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
				_, hasLat := floatField(node, "lat", "la", "latitude")
				_, hasX := floatField(node, "x", "x_m")
				if !hasLat && !hasX {
					return
				}
			}

			msgType := strField(node, "type", "tp")
			if msgType != "" && msgType != "track_point" && msgType != "tp" {
				return
			}

			ts, okTs := timeField(node, "timestamp_ms", "t", "recordedAt", "timestamp")
			if !okTs {
				return
			}

			lat, okLat := floatField(node, "lat", "la", "latitude")
			lon, okLon := floatField(node, "lon", "lo", "longitude", "lng")
			alt, okAlt := floatField(node, "alt_m", "al", "altitudeMeters", "altitude", "alt")
			hasGeo := okLat && okLon && okAlt && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180

			xVal, okX := floatField(node, "x", "x_m")
			yVal, okY := floatField(node, "y", "y_m")
			zVal, okZ := floatField(node, "z", "z_m")
			hasLocal := okX && okY && okZ

			if !hasGeo && !hasLocal {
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

			var altPtr *float64
			if hasGeo {
				v := alt
				altPtr = &v
			}
			var xPtr, yPtr, zPtr *float64
			if hasLocal {
				vx, vy, vz := xVal, yVal, zVal
				xPtr, yPtr, zPtr = &vx, &vy, &vz
			}

			var accPtr *float64
			if acc, ok := floatField(node, "accuracy_m", "ac", "accuracyMeters", "accuracy"); ok && acc >= 0 {
				v := acc
				accPtr = &v
			}
			var spdPtr *float64
			if spd, ok := floatField(node, "speed_mps", "sp", "speedMetersPerSec", "speed"); ok && spd >= 0 {
				v := spd
				spdPtr = &v
			}
			var fqPtr *int
			if fqVal, ok := floatField(node, "fix_quality", "fq", "fixQuality"); ok {
				v := int(math.Round(fqVal))
				fqPtr = &v
			}
			var satPtr *int
			if satVal, ok := floatField(node, "satellites", "sa", "sats"); ok && satVal >= 0 {
				v := int(math.Round(satVal))
				satPtr = &v
			}
			var rssiPtr *int
			if rssiVal, ok := floatField(node, "rssi", "rs"); ok {
				v := int(math.Round(rssiVal))
				rssiPtr = &v
			}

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
				HasGeo:            hasGeo,
				Longitude:         lon,
				Latitude:          lat,
				AltitudeMeters:    altPtr,
				HasLocal:          hasLocal,
				X:                 xPtr,
				Y:                 yPtr,
				Z:                 zPtr,
				AccuracyMeters:    accPtr,
				FixQuality:        fqPtr,
				Satellites:        satPtr,
				SpeedMetersPerSec: spdPtr,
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

func timeField(m map[string]any, keys ...string) (time.Time, bool) {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			switch t := v.(type) {
			case float64:
				if !math.IsNaN(t) && !math.IsInf(t, 0) && t > 0 {
					if t > 1e12 {
						return time.UnixMilli(int64(t)).UTC(), true
					}
					return time.Unix(int64(t), 0).UTC(), true
				}
			case string:
				if parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(t)); err == nil {
					return parsed.UTC(), true
				}
			}
		}
	}
	return time.Time{}, false
}
