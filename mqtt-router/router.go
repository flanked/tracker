package main

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
)

type DeviceProfileDoc struct {
	ID          primitive.ObjectID `bson:"_id"`
	UserID      string             `bson:"userId"`
	Name        string             `bson:"name"`
	TokenHash   string             `bson:"tokenHash"`
	Description string             `bson:"description"`
}

type UserDoc struct {
	ID          primitive.ObjectID `bson:"_id"`
	Email       string             `bson:"email"`
	DisplayName string             `bson:"displayName"`
	FirstName   string             `bson:"firstName"`
	LastName    string             `bson:"lastName"`
}

type TrackerClaimDoc struct {
	TrackerID            string `bson:"trackerId"`
	DeviceProfileID      string `bson:"deviceProfileId,omitempty"`
	ClaimedByUserID      string `bson:"claimedByUserId,omitempty"`
	ClaimedByDisplayName string `bson:"claimedByDisplayName,omitempty"`
	ClaimedAt            string `bson:"claimedAt,omitempty"`
	FirstSeenAt          string `bson:"firstSeenAt"`
}

type SessionDoc struct {
	ID               primitive.ObjectID         `bson:"_id"`
	OwnerUserID      string                     `bson:"ownerUserId"`
	ParticipantIDs   []string                   `bson:"participantIds"`
	DeviceProfileIDs []string                   `bson:"deviceProfileIds"`
	Status           string                     `bson:"status"`
	StartedAt        time.Time                  `bson:"startedAt"`
	EndedAt          *time.Time                 `bson:"endedAt,omitempty"`
	ScheduledStartAt         *time.Time                 `bson:"scheduledStartAt,omitempty"`
	ScheduledEndAt           *time.Time                 `bson:"scheduledEndAt,omitempty"`
	EarlyNotificationMinutes int                        `bson:"earlyNotificationMinutes,omitempty"`
	TrackerClaims            map[string]TrackerClaimDoc `bson:"trackerClaims,omitempty"`
}

type cachedItem[T any] struct {
	val       T
	expiresAt time.Time
}

type RouterStats struct {
	ReceivedMessages  int64            `json:"receivedMessages"`
	RoutedPoints      int64            `json:"routedPoints"`
	ScoreboardUpdates int64            `json:"scoreboardUpdates"`
	UnmatchedPoints   int64            `json:"unmatchedPoints"`
	RejectedPoints    int64            `json:"rejectedPoints"`
	Batcher           BulkBatcherStats `json:"batcher"`
}

// SessionRouter routes MQTT messages from `devicetracking/<deviceId>[/<trackerId>]`
// and `usertracking/<userId>` into matching MongoDB sessions by time range.
type SessionRouter struct {
	db       *mongo.Database
	batcher  *BulkBatcher
	cacheTTL time.Duration

	mu              sync.RWMutex
	profileCache    map[string]cachedItem[*DeviceProfileDoc]
	userCache       map[string]cachedItem[*UserDoc]
	deviceSessCache map[string]cachedItem[[]SessionDoc]
	userSessCache   map[string]cachedItem[[]SessionDoc]
	knownTrackers   map[string]bool // "sessionId:trackerId"

	receivedMessages  atomic.Int64
	routedPoints      atomic.Int64
	scoreboardUpdates atomic.Int64
	unmatchedPoints   atomic.Int64
	rejectedPoints    atomic.Int64
}

func NewSessionRouter(db *mongo.Database, batcher *BulkBatcher, cacheTTL time.Duration) *SessionRouter {
	if cacheTTL < 500*time.Millisecond {
		cacheTTL = 3 * time.Second
	}
	return &SessionRouter{
		db:              db,
		batcher:         batcher,
		cacheTTL:        cacheTTL,
		profileCache:    make(map[string]cachedItem[*DeviceProfileDoc]),
		userCache:       make(map[string]cachedItem[*UserDoc]),
		deviceSessCache: make(map[string]cachedItem[[]SessionDoc]),
		userSessCache:   make(map[string]cachedItem[[]SessionDoc]),
		knownTrackers:   make(map[string]bool),
	}
}

func (r *SessionRouter) HandleMessage(topic string, payload []byte) {
	r.receivedMessages.Add(1)
	parts := strings.Split(strings.Trim(topic, "/"), "/")
	if len(parts) < 2 {
		r.rejectedPoints.Add(1)
		return
	}

	switch parts[0] {
	case "usertracking":
		userID := strings.TrimSpace(parts[1])
		r.handleUserTracking(userID, payload)
	case "devicetracking":
		deviceID := strings.TrimSpace(parts[1])
		topicTrackerID := ""
		if len(parts) >= 3 {
			topicTrackerID = strings.TrimSpace(parts[2])
		}
		r.handleDeviceTracking(deviceID, topicTrackerID, payload)
	case "session":
		if len(parts) >= 3 && parts[2] == "scoreboard" {
			sessionID := strings.TrimSpace(parts[1])
			r.handleScoreboardUpdate(sessionID, payload)
		} else {
			r.rejectedPoints.Add(1)
		}
	default:
		r.rejectedPoints.Add(1)
	}
}

// handleScoreboardUpdate persists incoming scoreboard updates from
// `session/<sessionId>/scoreboard` directly onto the matching session document.
// Authorization is intentionally delegated to the MQTT broker.
func (r *SessionRouter) handleScoreboardUpdate(sessionID string, payload []byte) {
	oid, err := primitive.ObjectIDFromHex(sessionID)
	if err != nil {
		log.Printf("[router] invalid sessionId in scoreboard topic (%q): %v", sessionID, err)
		r.rejectedPoints.Add(1)
		return
	}

	var raw map[string]any
	if err := json.Unmarshal(payload, &raw); err != nil || raw == nil {
		log.Printf("[router] invalid JSON scoreboard payload for session %s: %v", sessionID, err)
		r.rejectedPoints.Add(1)
		return
	}

	// Support either a direct SessionScoreboard JSON object or a { "scoreboard": { ... } } envelope.
	scoreboardDoc := raw
	if nested, ok := raw["scoreboard"].(map[string]any); ok && nested != nil {
		scoreboardDoc = nested
	}

	now := time.Now().UTC()
	if _, hasUpdatedAt := scoreboardDoc["updatedAt"]; !hasUpdatedAt {
		scoreboardDoc["updatedAt"] = now.Format(time.RFC3339Nano)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	res, err := r.db.Collection("sessions").UpdateOne(
		ctx,
		bson.M{"_id": oid},
		bson.M{"$set": bson.M{
			"scoreboard": scoreboardDoc,
			"updatedAt":  now,
		}},
	)
	if err != nil {
		log.Printf("[router] failed to save scoreboard for session %s: %v", sessionID, err)
		r.rejectedPoints.Add(1)
		return
	}
	if res.MatchedCount == 0 {
		r.unmatchedPoints.Add(1)
		return
	}
	r.scoreboardUpdates.Add(1)
}

func (r *SessionRouter) handleUserTracking(userID string, payload []byte) {
	points, err := DecodeTrackingPayload(payload, userID, true)
	if err != nil || len(points) == 0 {
		r.rejectedPoints.Add(1)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	for _, pt := range points {
		effectiveUID := pt.ID
		if effectiveUID == "" {
			effectiveUID = userID
		}
		userDoc, err := r.lookupUser(ctx, effectiveUID)
		if err != nil || userDoc == nil {
			r.rejectedPoints.Add(1)
			continue
		}

		sessions, err := r.lookupSessionsForUser(ctx, effectiveUID)
		if err != nil {
			log.Printf("[router] user session lookup error (%s): %v", effectiveUID, err)
			r.unmatchedPoints.Add(1)
			continue
		}

		matched := matchSessionsByTimeRange(sessions, pt.RecordedAt)
		if len(matched) == 0 {
			r.unmatchedPoints.Add(1)
			continue
		}

		displayName := userDoc.DisplayName
		if displayName == "" {
			displayName = strings.TrimSpace(userDoc.FirstName + " " + userDoc.LastName)
		}
		now := time.Now().UTC()

		for _, sess := range matched {
			sessIDHex := sess.ID.Hex()
			var loc *GeoJSONPoint
			if pt.HasGeo {
				loc = &GeoJSONPoint{
					Type:        "Point",
					Coordinates: [2]float64{pt.Longitude, pt.Latitude},
				}
			}
			devID := "mqtt-user-" + effectiveUID
			srcType := mapSourceToSourceType(pt.Source, "phone")
			pos := PositionDoc{
				SessionID:         sessIDHex,
				UserID:            effectiveUID,
				UserDisplayName:   displayName,
				DeviceID:          devID,
				DeviceName:        "Mobile MQTT",
				EntityID:          effectiveUID,
				SourceType:        srcType,
				Protocol:          "mqtt_ws",
				Location:          loc,
				AltitudeMeters:    pt.AltitudeMeters,
				X:                 pt.X,
				Y:                 pt.Y,
				Z:                 pt.Z,
				AccuracyMeters:    pt.AccuracyMeters,
				SpeedMetersPerSec: pt.SpeedMetersPerSec,
				Satellites:        pt.Satellites,
				FixQuality:        pt.FixQuality,
				RSSI:              pt.RSSI,
				ReceiverID:        pt.ReceiverID,
				Source:            pt.Source,
				EventID:           pt.EventID,
				SeenBy:            pt.SeenBy,
				ReceivedAt:        pt.ReceivedAt,
				RecordedAt:        pt.RecordedAt,
			}
			dev := DeviceDoc{
				ID:                devID,
				DeviceName:        "Mobile MQTT",
				SourceType:        srcType,
				Source:            pt.Source,
				Protocol:          "mqtt_ws",
				SessionID:         sessIDHex,
				UserID:            effectiveUID,
				UserDisplayName:   displayName,
				EntityID:          effectiveUID,
				EntityKind:        "person",
				LastLocation:      loc,
				AltitudeMeters:    pt.AltitudeMeters,
				X:                 pt.X,
				Y:                 pt.Y,
				Z:                 pt.Z,
				AccuracyMeters:    pt.AccuracyMeters,
				SpeedMetersPerSec: pt.SpeedMetersPerSec,
				Satellites:        pt.Satellites,
				RecordedAt:        pt.RecordedAt,
				UpdatedAt:         now,
			}
			r.batcher.Enqueue(pos, dev, sess.ID, now)
			r.routedPoints.Add(1)
		}
	}
}

func (r *SessionRouter) handleDeviceTracking(deviceID, topicTrackerID string, payload []byte) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// 1. Verify registered device profile in MongoDB & resolve owning user
	profile, err := r.lookupDeviceProfile(ctx, deviceID)
	if err != nil || profile == nil || strings.TrimSpace(profile.TokenHash) == "" {
		r.rejectedPoints.Add(1)
		return
	}

	points, err := DecodeTrackingPayload(payload, topicTrackerID, false)
	if err != nil || len(points) == 0 {
		r.rejectedPoints.Add(1)
		return
	}

	// 2. Query sessions where this device is attached/assigned
	sessions, err := r.lookupSessionsForDevice(ctx, deviceID)
	if err != nil {
		log.Printf("[router] device session lookup error (%s): %v", deviceID, err)
		r.unmatchedPoints.Add(int64(len(points)))
		return
	}

	now := time.Now().UTC()

	for _, pt := range points {
		trackerID := strings.TrimSpace(pt.ID)
		if trackerID == "" {
			r.rejectedPoints.Add(1)
			continue
		}

		matched := matchSessionsByTimeRange(sessions, pt.RecordedAt)
		if len(matched) == 0 {
			r.unmatchedPoints.Add(1)
			continue
		}

		for _, sess := range matched {
			sessIDHex := sess.ID.Hex()
			claim, hasClaim := sess.TrackerClaims[trackerID]

			attributedUserID := "tracker:" + trackerID
			attributedName := trackerID
			isAnonymous := true
			if hasClaim && strings.TrimSpace(claim.ClaimedByUserID) != "" {
				attributedUserID = claim.ClaimedByUserID
				attributedName = claim.ClaimedByDisplayName
				isAnonymous = false
			} else if !hasClaim {
				r.ensureTrackerClaimRegistered(ctx, sess.ID, sessIDHex, trackerID, deviceID, now)
			}

			var loc *GeoJSONPoint
			if pt.HasGeo {
				loc = &GeoJSONPoint{
					Type:        "Point",
					Coordinates: [2]float64{pt.Longitude, pt.Latitude},
				}
			}
			meta := map[string]any{
				"trackerId":        trackerID,
				"deviceProfileId":  deviceID,
				"ownerUserId":      profile.UserID,
				"anonymousTracker": isAnonymous,
			}
			if pt.ReceiverID != "" {
				meta["receiverId"] = pt.ReceiverID
			}
			if pt.Source != "" {
				meta["source"] = pt.Source
			}
			if pt.RSSI != nil {
				meta["rssi"] = *pt.RSSI
			}
			pos := PositionDoc{
				SessionID:         sessIDHex,
				UserID:            attributedUserID,
				UserDisplayName:   attributedName,
				DeviceID:          trackerID,
				DeviceName:        trackerID,
				TrackerID:         trackerID,
				DeviceProfileID:   deviceID,
				EntityID:          attributedUserID,
				SourceType:        "mqtt_tracker",
				Protocol:          "mqtt_tcp",
				Location:          loc,
				AltitudeMeters:    pt.AltitudeMeters,
				X:                 pt.X,
				Y:                 pt.Y,
				Z:                 pt.Z,
				AccuracyMeters:    pt.AccuracyMeters,
				SpeedMetersPerSec: pt.SpeedMetersPerSec,
				Satellites:        pt.Satellites,
				FixQuality:        pt.FixQuality,
				RSSI:              pt.RSSI,
				ReceiverID:        pt.ReceiverID,
				Source:            pt.Source,
				EventID:           pt.EventID,
				SeenBy:            pt.SeenBy,
				ReceivedAt:        pt.ReceivedAt,
				RecordedAt:        pt.RecordedAt,
			}
			dev := DeviceDoc{
				ID:                deviceID + ":" + sessIDHex + ":" + trackerID,
				DeviceName:        trackerID,
				SourceType:        "mqtt_tracker",
				Source:            pt.Source,
				Protocol:          "mqtt_tcp",
				SessionID:         sessIDHex,
				UserID:            attributedUserID,
				UserDisplayName:   attributedName,
				EntityID:          attributedUserID,
				EntityKind:        "person",
				LastLocation:      loc,
				AltitudeMeters:    pt.AltitudeMeters,
				X:                 pt.X,
				Y:                 pt.Y,
				Z:                 pt.Z,
				AccuracyMeters:    pt.AccuracyMeters,
				SpeedMetersPerSec: pt.SpeedMetersPerSec,
				Satellites:        pt.Satellites,
				Metadata:          meta,
				RecordedAt:        pt.RecordedAt,
				UpdatedAt:         now,
			}
			r.batcher.Enqueue(pos, dev, sess.ID, now)
			r.routedPoints.Add(1)
		}
	}
}

func (r *SessionRouter) ensureTrackerClaimRegistered(
	ctx context.Context,
	sessObjID primitive.ObjectID,
	sessIDHex, trackerID, deviceProfileID string,
	now time.Time,
) {
	key := sessIDHex + ":" + trackerID
	r.mu.RLock()
	seen := r.knownTrackers[key]
	r.mu.RUnlock()
	if seen {
		return
	}

	claimKey := "trackerClaims." + trackerID
	filter := bson.M{
		"_id":    sessObjID,
		claimKey: bson.M{"$exists": false},
	}
	update := bson.M{
		"$set": bson.M{
			claimKey: TrackerClaimDoc{
				TrackerID:       trackerID,
				DeviceProfileID: deviceProfileID,
				FirstSeenAt:     now.Format(time.RFC3339Nano),
			},
			"updatedAt": now,
		},
	}
	if _, err := r.db.Collection("sessions").UpdateOne(ctx, filter, update); err != nil {
		log.Printf("[router] failed registering trackerClaim %s on session %s: %v", trackerID, sessIDHex, err)
		return
	}

	r.mu.Lock()
	r.knownTrackers[key] = true
	r.mu.Unlock()
}

// matchSessionsByTimeRange selects every session whose [start, end] time range
// contains `ts` (with a 1-second inclusive boundary tolerance). Active sessions
// without an end timestamp are treated as open-ended (`ts >= start`).
func matchSessionsByTimeRange(sessions []SessionDoc, ts time.Time) []SessionDoc {
	const tolerance = time.Second
	var matched []SessionDoc

	for _, s := range sessions {
		rangeStart := s.StartedAt
		if s.ScheduledStartAt != nil && !s.ScheduledStartAt.IsZero() {
			if rangeStart.IsZero() || s.ScheduledStartAt.Before(rangeStart) {
				rangeStart = *s.ScheduledStartAt
			}
		}
		if rangeStart.IsZero() {
			continue
		}
		if s.EarlyNotificationMinutes > 0 {
			rangeStart = rangeStart.Add(-time.Duration(s.EarlyNotificationMinutes) * time.Minute)
		}

		var rangeEnd time.Time
		if s.EndedAt != nil && !s.EndedAt.IsZero() {
			rangeEnd = *s.EndedAt
		}
		if s.ScheduledEndAt != nil && !s.ScheduledEndAt.IsZero() {
			if rangeEnd.IsZero() || s.ScheduledEndAt.After(rangeEnd) {
				rangeEnd = *s.ScheduledEndAt
			}
		}

		if ts.Before(rangeStart.Add(-tolerance)) {
			continue
		}
		if !rangeEnd.IsZero() {
			if ts.After(rangeEnd.Add(tolerance)) {
				continue
			}
		} else if s.Status != "active" {
			continue
		}

		matched = append(matched, s)
	}
	return matched
}

func (r *SessionRouter) lookupDeviceProfile(ctx context.Context, deviceID string) (*DeviceProfileDoc, error) {
	now := time.Now()
	r.mu.RLock()
	if entry, ok := r.profileCache[deviceID]; ok && now.Before(entry.expiresAt) {
		r.mu.RUnlock()
		return entry.val, nil
	}
	r.mu.RUnlock()

	objID, err := primitive.ObjectIDFromHex(deviceID)
	if err != nil {
		return nil, err
	}
	var doc DeviceProfileDoc
	err = r.db.Collection("device_profiles").FindOne(ctx, bson.M{"_id": objID}).Decode(&doc)
	var result *DeviceProfileDoc
	if err == nil {
		result = &doc
	} else if err != mongo.ErrNoDocuments {
		return nil, err
	}

	r.mu.Lock()
	r.profileCache[deviceID] = cachedItem[*DeviceProfileDoc]{
		val:       result,
		expiresAt: now.Add(r.cacheTTL),
	}
	r.mu.Unlock()
	return result, nil
}

func (r *SessionRouter) lookupUser(ctx context.Context, userID string) (*UserDoc, error) {
	now := time.Now()
	r.mu.RLock()
	if entry, ok := r.userCache[userID]; ok && now.Before(entry.expiresAt) {
		r.mu.RUnlock()
		return entry.val, nil
	}
	r.mu.RUnlock()

	objID, err := primitive.ObjectIDFromHex(userID)
	if err != nil {
		return nil, err
	}
	var doc UserDoc
	err = r.db.Collection("users").FindOne(ctx, bson.M{"_id": objID}).Decode(&doc)
	var result *UserDoc
	if err == nil {
		result = &doc
	} else if err != mongo.ErrNoDocuments {
		return nil, err
	}

	r.mu.Lock()
	r.userCache[userID] = cachedItem[*UserDoc]{
		val:       result,
		expiresAt: now.Add(r.cacheTTL * 2),
	}
	r.mu.Unlock()
	return result, nil
}

func (r *SessionRouter) lookupSessionsForDevice(ctx context.Context, deviceID string) ([]SessionDoc, error) {
	now := time.Now()
	r.mu.RLock()
	if entry, ok := r.deviceSessCache[deviceID]; ok && now.Before(entry.expiresAt) {
		r.mu.RUnlock()
		return entry.val, nil
	}
	r.mu.RUnlock()

	cur, err := r.db.Collection("sessions").Find(ctx, bson.M{"deviceProfileIds": deviceID})
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)

	var sessions []SessionDoc
	if err := cur.All(ctx, &sessions); err != nil {
		return nil, err
	}

	r.mu.Lock()
	r.deviceSessCache[deviceID] = cachedItem[[]SessionDoc]{
		val:       sessions,
		expiresAt: now.Add(r.cacheTTL),
	}
	r.mu.Unlock()
	return sessions, nil
}

func (r *SessionRouter) lookupSessionsForUser(ctx context.Context, userID string) ([]SessionDoc, error) {
	now := time.Now()
	r.mu.RLock()
	if entry, ok := r.userSessCache[userID]; ok && now.Before(entry.expiresAt) {
		r.mu.RUnlock()
		return entry.val, nil
	}
	r.mu.RUnlock()

	filter := bson.M{
		"$or": []bson.M{
			{"ownerUserId": userID},
			{"participantIds": userID},
		},
	}
	cur, err := r.db.Collection("sessions").Find(ctx, filter)
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)

	var sessions []SessionDoc
	if err := cur.All(ctx, &sessions); err != nil {
		return nil, err
	}

	r.mu.Lock()
	r.userSessCache[userID] = cachedItem[[]SessionDoc]{
		val:       sessions,
		expiresAt: now.Add(r.cacheTTL),
	}
	r.mu.Unlock()
	return sessions, nil
}

func mapSourceToSourceType(source, fallback string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "ble":
		return "ble_gnss"
	case "wear_os":
		return "wear_os"
	case "apple_watch":
		return "apple_watch"
	case "gps", "phone", "kf", "kalman":
		return "phone"
	case "uwb":
		return fallback
	default:
		return fallback
	}
}

func (r *SessionRouter) Stats() RouterStats {
	return RouterStats{
		ReceivedMessages:  r.receivedMessages.Load(),
		RoutedPoints:      r.routedPoints.Load(),
		ScoreboardUpdates: r.scoreboardUpdates.Load(),
		UnmatchedPoints:   r.unmatchedPoints.Load(),
		RejectedPoints:    r.rejectedPoints.Load(),
		Batcher:           r.batcher.Stats(),
	}
}
