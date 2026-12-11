package main

import (
	"context"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

type GeoJSONPoint struct {
	Type        string     `bson:"type"`
	Coordinates [2]float64 `bson:"coordinates"`
}

type PositionDoc struct {
	ID                primitive.ObjectID `bson:"_id,omitempty"`
	SessionID         string             `bson:"sessionId,omitempty"`
	UserID            string             `bson:"userId,omitempty"`
	UserDisplayName   string             `bson:"userDisplayName,omitempty"`
	DeviceID          string             `bson:"deviceId"`
	DeviceName        string             `bson:"deviceName,omitempty"`
	TrackerID         string             `bson:"trackerId,omitempty"`
	DeviceProfileID   string             `bson:"deviceProfileId,omitempty"`
	EntityID          string             `bson:"entityId"`
	SourceType        string             `bson:"sourceType"`
	Protocol          string             `bson:"protocol,omitempty"`
	Location          *GeoJSONPoint      `bson:"location,omitempty"`
	AltitudeMeters    *float64           `bson:"altitudeMeters,omitempty"`
	X                 *float64           `bson:"x,omitempty"`
	Y                 *float64           `bson:"y,omitempty"`
	Z                 *float64           `bson:"z,omitempty"`
	AccuracyMeters    *float64           `bson:"accuracyMeters,omitempty"`
	SpeedMetersPerSec *float64           `bson:"speedMetersPerSec,omitempty"`
	Satellites        *int               `bson:"satellites,omitempty"`
	FixQuality        *int               `bson:"fixQuality,omitempty"`
	RSSI              *int               `bson:"rssi,omitempty"`
	ReceiverID        string             `bson:"receiverId,omitempty"`
	Source            string             `bson:"source,omitempty"`
	EventID           string             `bson:"eventId,omitempty"`
	SeenBy            []string           `bson:"seenBy,omitempty"`
	ReceivedAt        *time.Time         `bson:"receivedAt,omitempty"`
	RecordedAt        time.Time          `bson:"recordedAt"`
}

type DeviceDoc struct {
	ID                string         `bson:"_id"`
	DeviceName        string         `bson:"deviceName"`
	SourceType        string         `bson:"sourceType"`
	Source            string         `bson:"source,omitempty"`
	Protocol          string         `bson:"protocol,omitempty"`
	SessionID         string         `bson:"sessionId,omitempty"`
	UserID            string         `bson:"userId,omitempty"`
	UserDisplayName   string         `bson:"userDisplayName,omitempty"`
	EntityID          string         `bson:"entityId"`
	EntityKind        string         `bson:"entityKind"`
	LastLocation      *GeoJSONPoint  `bson:"lastLocation,omitempty"`
	AltitudeMeters    *float64       `bson:"altitudeMeters,omitempty"`
	X                 *float64       `bson:"x,omitempty"`
	Y                 *float64       `bson:"y,omitempty"`
	Z                 *float64       `bson:"z,omitempty"`
	AccuracyMeters    *float64       `bson:"accuracyMeters,omitempty"`
	SpeedMetersPerSec *float64       `bson:"speedMetersPerSec,omitempty"`
	Satellites        *int           `bson:"satellites,omitempty"`
	Metadata          map[string]any `bson:"metadata,omitempty"`
	RecordedAt        time.Time      `bson:"recordedAt"`
	UpdatedAt         time.Time      `bson:"updatedAt"`
}

type BulkBatcherStats struct {
	BufferedPositions    int    `json:"bufferedPositions"`
	TotalFlushes         int64  `json:"totalFlushes"`
	TotalPositionsBulk   int64  `json:"totalPositionsWritten"`
	TotalDeviceUpserts   int64  `json:"totalDeviceUpserts"`
	TotalSessionTouches  int64  `json:"totalSessionTouches"`
	LastFlushDurationMs  int64  `json:"lastFlushDurationMs"`
	FlushIntervalMs      int64  `json:"flushIntervalMs"`
	MaxBatchSize         int    `json:"maxBatchSize"`
}

// BulkBatcher buffers positions, latest device snapshots, and session touches
// and writes them via MongoDB BulkWrite (unordered insertBulk) for high throughput.
type BulkBatcher struct {
	positionsCol *mongo.Collection
	devicesCol   *mongo.Collection
	sessionsCol  *mongo.Collection

	flushInterval time.Duration
	maxBatchSize  int

	mu             sync.Mutex
	positionBuf    []PositionDoc
	deviceUpserts  map[string]DeviceDoc
	sessionTouches map[primitive.ObjectID]time.Time

	flushCh chan struct{}
	stopCh  chan struct{}
	wg      sync.WaitGroup

	totalFlushes        atomic.Int64
	totalPositionsBulk  atomic.Int64
	totalDeviceUpserts  atomic.Int64
	totalSessionTouches atomic.Int64
	lastFlushDurationMs atomic.Int64
}

func NewBulkBatcher(db *mongo.Database, flushInterval time.Duration, maxBatchSize int) *BulkBatcher {
	if flushInterval < 25*time.Millisecond {
		flushInterval = 150 * time.Millisecond
	}
	if maxBatchSize < 10 {
		maxBatchSize = 500
	}
	b := &BulkBatcher{
		positionsCol:   db.Collection("positions"),
		devicesCol:     db.Collection("devices"),
		sessionsCol:    db.Collection("sessions"),
		flushInterval:  flushInterval,
		maxBatchSize:   maxBatchSize,
		positionBuf:    make([]PositionDoc, 0, maxBatchSize),
		deviceUpserts:  make(map[string]DeviceDoc),
		sessionTouches: make(map[primitive.ObjectID]time.Time),
		flushCh:        make(chan struct{}, 1),
		stopCh:         make(chan struct{}),
	}
	b.wg.Add(1)
	go b.loop()
	return b
}

func (b *BulkBatcher) Enqueue(pos PositionDoc, dev DeviceDoc, sessionObjID primitive.ObjectID, touchAt time.Time) {
	b.mu.Lock()
	b.positionBuf = append(b.positionBuf, pos)
	b.deviceUpserts[dev.ID] = dev
	if existing, ok := b.sessionTouches[sessionObjID]; !ok || touchAt.After(existing) {
		b.sessionTouches[sessionObjID] = touchAt
	}
	shouldTrigger := len(b.positionBuf) >= b.maxBatchSize
	b.mu.Unlock()

	if shouldTrigger {
		select {
		case b.flushCh <- struct{}{}:
		default:
		}
	}
}

func (b *BulkBatcher) loop() {
	defer b.wg.Done()
	ticker := time.NewTicker(b.flushInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			b.Flush(context.Background())
		case <-b.flushCh:
			b.Flush(context.Background())
		case <-b.stopCh:
			b.Flush(context.Background())
			return
		}
	}
}

func (b *BulkBatcher) Flush(parentCtx context.Context) {
	b.mu.Lock()
	if len(b.positionBuf) == 0 && len(b.deviceUpserts) == 0 && len(b.sessionTouches) == 0 {
		b.mu.Unlock()
		return
	}
	positions := b.positionBuf
	b.positionBuf = make([]PositionDoc, 0, b.maxBatchSize)
	devices := b.deviceUpserts
	b.deviceUpserts = make(map[string]DeviceDoc)
	touches := b.sessionTouches
	b.sessionTouches = make(map[primitive.ObjectID]time.Time)
	b.mu.Unlock()

	ctx, cancel := context.WithTimeout(parentCtx, 10*time.Second)
	defer cancel()

	start := time.Now()
	unordered := options.BulkWrite().SetOrdered(false)

	if len(positions) > 0 {
		// Deduplicate replayed (sessionId, userId, deviceId, recordedAt) entries via unordered BulkWrite upsert
		models := make([]mongo.WriteModel, len(positions))
		for i := range positions {
			p := positions[i]
			p.ID = primitive.NilObjectID
			models[i] = mongo.NewUpdateOneModel().
				SetFilter(bson.M{
					"sessionId":  p.SessionID,
					"userId":     p.UserID,
					"deviceId":   p.DeviceID,
					"recordedAt": p.RecordedAt,
				}).
				SetUpdate(bson.M{"$set": p}).
				SetUpsert(true)
		}
		if _, err := b.positionsCol.BulkWrite(ctx, models, unordered); err != nil {
			log.Printf("[bulk-batcher] positions BulkWrite error (%d docs): %v", len(positions), err)
		} else {
			b.totalPositionsBulk.Add(int64(len(positions)))
		}
	}

	if len(devices) > 0 {
		models := make([]mongo.WriteModel, 0, len(devices))
		for _, dev := range devices {
			models = append(models,
				mongo.NewReplaceOneModel().
					SetFilter(bson.M{"_id": dev.ID}).
					SetReplacement(dev).
					SetUpsert(true),
			)
		}
		if _, err := b.devicesCol.BulkWrite(ctx, models, unordered); err != nil {
			log.Printf("[bulk-batcher] devices BulkWrite error (%d docs): %v", len(devices), err)
		} else {
			b.totalDeviceUpserts.Add(int64(len(devices)))
		}
	}

	if len(touches) > 0 {
		models := make([]mongo.WriteModel, 0, len(touches))
		for sid, ts := range touches {
			models = append(models,
				mongo.NewUpdateOneModel().
					SetFilter(bson.M{"_id": sid}).
					SetUpdate(bson.M{"$set": bson.M{"updatedAt": ts}}),
			)
		}
		if _, err := b.sessionsCol.BulkWrite(ctx, models, unordered); err != nil {
			log.Printf("[bulk-batcher] sessions BulkWrite error (%d docs): %v", len(touches), err)
		} else {
			b.totalSessionTouches.Add(int64(len(touches)))
		}
	}

	b.totalFlushes.Add(1)
	b.lastFlushDurationMs.Store(time.Since(start).Milliseconds())
}

func (b *BulkBatcher) Close() {
	close(b.stopCh)
	b.wg.Wait()
}

func (b *BulkBatcher) Stats() BulkBatcherStats {
	b.mu.Lock()
	bufLen := len(b.positionBuf)
	b.mu.Unlock()
	return BulkBatcherStats{
		BufferedPositions:   bufLen,
		TotalFlushes:        b.totalFlushes.Load(),
		TotalPositionsBulk:  b.totalPositionsBulk.Load(),
		TotalDeviceUpserts:  b.totalDeviceUpserts.Load(),
		TotalSessionTouches: b.totalSessionTouches.Load(),
		LastFlushDurationMs: b.lastFlushDurationMs.Load(),
		FlushIntervalMs:     b.flushInterval.Milliseconds(),
		MaxBatchSize:        b.maxBatchSize,
	}
}
