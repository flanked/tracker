package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func main() {
	mongoURI := envOr("MONGODB_URI", "mongodb://mongo:27017/tracking")
	mongoDBName := envOr("MONGODB_DB", "tracking")
	brokerURL := envOr("MQTT_BROKER_URL", "tcp://mosquitto:1883")
	clientID := envOr("MQTT_CLIENT_ID", "tracking-go-session-router")
	healthAddr := envOr("HEALTH_ADDR", ":8090")
	flushMs := envInt("BULK_FLUSH_MS", 150)
	maxBatch := envInt("BULK_MAX_SIZE", 500)
	cacheTtlMs := envInt("CACHE_TTL_MS", 3000)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	mongoClient, err := mongo.Connect(ctx, options.Client().ApplyURI(mongoURI))
	cancel()
	if err != nil {
		log.Fatalf("[mqtt-router] MongoDB connect failed: %v", err)
	}
	defer func() {
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutCancel()
		_ = mongoClient.Disconnect(shutCtx)
	}()

	pingCtx, pingCancel := context.WithTimeout(context.Background(), 10*time.Second)
	if err := mongoClient.Ping(pingCtx, nil); err != nil {
		pingCancel()
		log.Fatalf("[mqtt-router] MongoDB ping failed: %v", err)
	}
	pingCancel()
	log.Printf("[mqtt-router] Connected to MongoDB (%s)", mongoDBName)

	db := mongoClient.Database(mongoDBName)
	batcher := NewBulkBatcher(db, time.Duration(flushMs)*time.Millisecond, maxBatch)
	defer batcher.Close()

	router := NewSessionRouter(db, batcher, time.Duration(cacheTtlMs)*time.Millisecond)

	opts := mqtt.NewClientOptions().
		AddBroker(brokerURL).
		SetClientID(clientID).
		SetAutoReconnect(true).
		SetMaxReconnectInterval(10 * time.Second).
		SetConnectRetry(true).
		SetConnectRetryInterval(2 * time.Second).
		SetKeepAlive(30 * time.Second).
		SetOrderMatters(false)

	opts.OnConnect = func(c mqtt.Client) {
		log.Printf("[mqtt-router] Connected to Mosquitto broker %s", brokerURL)
		topics := map[string]byte{
			"devicetracking/+":      1,
			"devicetracking/+/+":    1,
			"usertracking/+":        1,
			"session/+/scoreboard":  1,
			"/session/+/scoreboard": 1,
		}
		tok := c.SubscribeMultiple(topics, func(_ mqtt.Client, msg mqtt.Message) {
			router.HandleMessage(msg.Topic(), msg.Payload())
		})
		if tok.Wait() && tok.Error() != nil {
			log.Printf("[mqtt-router] Subscribe failed: %v", tok.Error())
		} else {
			log.Printf("[mqtt-router] Subscribed to devicetracking/+, devicetracking/+/+, usertracking/+, session/+/scoreboard, /session/+/scoreboard")
		}
	}

	opts.OnConnectionLost = func(_ mqtt.Client, err error) {
		log.Printf("[mqtt-router] MQTT connection lost: %v (reconnecting...)", err)
	}

	mqttClient := mqtt.NewClient(opts)
	if tok := mqttClient.Connect(); tok.Wait() && tok.Error() != nil {
		log.Fatalf("[mqtt-router] Initial MQTT connect failed: %v", tok.Error())
	}
	defer mqttClient.Disconnect(250)

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		resp := map[string]any{
			"status":        "ok",
			"service":       "mqtt-router",
			"mqttConnected": mqttClient.IsConnected(),
			"stats":         router.Stats(),
			"timestamp":     time.Now().UTC().Format(time.RFC3339Nano),
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	mux.HandleFunc("/flush", func(w http.ResponseWriter, r *http.Request) {
		batcher.Flush(r.Context())
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"flushed": true, "stats": router.Stats()})
	})

	httpSrv := &http.Server{
		Addr:    healthAddr,
		Handler: mux,
	}
	go func() {
		log.Printf("[mqtt-router] Health/metrics server listening on %s", healthAddr)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Printf("[mqtt-router] Health server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	log.Printf("[mqtt-router] Received %s, flushing bulk writes and shutting down...", sig)

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	_ = httpSrv.Shutdown(shutCtx)
	shutCancel()
}
