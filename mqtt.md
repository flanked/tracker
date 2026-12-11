# Tracking MQTT Protocol & Payload Reference

All MQTT messages exchanged with the **Tracking** Mosquitto broker (`tracking-mosquitto`) use **UTF-8 JSON** payloads. Both **full descriptive keys** (matching `multitracking/mqtt.md`) and **shortened compact keys** are supported interchangeably by the Go session tracking router (`mqtt-router`) so bandwidth-constrained mobile and field links can send smaller payloads without changing semantics.

*(In the companion `multitracking` edge network, the 31-byte BT4 / extended BT5 binary codec is used strictly over BLE advertisements; edge receivers decode BLE advertisements into UTF-8 JSON before publishing to Central and upstream to this broker.)*

---

## 1. Transports, Ports & Topics

| Client / Hop | Endpoint | Proxy / Target | Auth (`CONNECT`) | Topics |
| --- | --- | --- | --- | --- |
| **Central Receiver → Tracking Broker (Device Trackers)** | `mqtts://<host>:8883` (TLS TCP) | Nginx `stream {}` `:8883` → `mosquitto:1883` | `username` = User UID, `password` = Device Access Token (DAT) | Publish: `devicetracking/<device_profile_id>` (or `devicetracking/<device_profile_id>/<device_id>`)<br>Subscribe: `deviceconfig/<device_profile_id>` |
| **Mobile App → Tracking Broker (User Tracking)** | `wss://<host>:443/mqtt` (or `ws://<lan-ip>:9003/mqtt` in plain HTTP LAN dev) | Nginx HTTPS `:443 /mqtt` → `mosquitto:9003` | `username` = User UID, `password` = Auth JWT | Publish: `usertracking/<user_id>` |
| **Node Backend → Mosquitto (Config Push)** | `tcp://mosquitto:1883` (internal trusted network) | Direct internal TCP | Internal client | Publish: `deviceconfig/<device_profile_id>` |
| **Go `mqtt-router` → Mosquitto (Session Router)** | `tcp://mosquitto:1883` (internal trusted network) | Direct internal TCP | Internal client | Subscribe: `devicetracking/+`, `devicetracking/+/+`, `usertracking/+` |

- **Production TLS (`PRODUCTION_MODE=true` / `MT_PRODUCTION=true`):** Upstream connections from Central Receiver enforce TLS (`mqtts://` or `wss://`) and strict certificate validation against the OS trust store.
- **Development TLS (`PRODUCTION_MODE=false` / `MT_PRODUCTION=false`):** Self-signed Nginx certificates are permitted; internal container traffic runs over plain HTTP/TCP inside `tracking_net`.

---

## 2. Device Tracking Payload (Central Receiver → Tracking Broker)

Encapsulates the upstream `EchoPayload` / `TrackPoint` format defined in `multitracking/mqtt.md`:

- **Topic:** `devicetracking/<device_profile_id>` (or `devicetracking/<device_profile_id>/<device_id>`)
- **QoS:** `1` (Central Receiver waits for `PUBACK` before acknowledging and removing the entry from its Redis `mt:zset:upstream_outbox`)
- **Central Merge & Replay Behavior:**
  - Live points wait `echo_delay_ms` (default `1000 ms`) on Central so duplicate BLE reports for the same `(device_id, timestamp_ms)` from multiple edge receivers merge into `seen_by`, keeping the strongest `rssi` and corresponding `receiver_id`.
  - Unsent points remain queued in Central's outbox across disconnects/restarts and drain chronologically on reconnect. Manual replays re-send `(device_id, timestamp_ms)` records; the Go `mqtt-router` deduplicates replayed points in MongoDB using `(sessionId, deviceId, recordedAt)`.
- **Go `mqtt-router` Routing:**
  1. Verifies `<device_profile_id>` exists in MongoDB `device_profiles` with an active (non-revoked) `tokenHash` and resolves the owning user.
  2. Finds sessions where `<device_profile_id>` is attached (`deviceProfileIds`) and whose `[start, end]` time range contains `timestamp_ms`.
  3. Writes each tracker's GPS fix via MongoDB unordered **`BulkWrite`** (`positions`, coalesced `devices`, `sessions.updatedAt`). If `<device_id>` (the tracker hardware ID) has been claimed by a user in that session, points are stored under the claiming user's `userId`; otherwise they are stored under anonymous `tracker:<device_id>` so an eligible user can claim it in the web/mobile UI.

### Full-Key JSON Example (Device Tracking)

```json
{
  "type": "track_point",
  "event_id": "evt-race-2026",
  "device_id": "DCA6321F4E9B",
  "timestamp_ms": 1765421001000,
  "lat": 37.774939,
  "lon": -122.419428,
  "alt_m": 12.4,
  "accuracy_m": 1.8,
  "fix_quality": 1,
  "satellites": 9,
  "rssi": -61,
  "receiver_id": "receiver-north",
  "source": "ble",
  "received_at_ms": 1765421001045,
  "seen_by": ["receiver-north", "receiver-south"]
}
```

### Shortened-Key JSON Example (Device Tracking — Compact)

```json
{
  "tp": "track_point",
  "ev": "evt-race-2026",
  "d": "DCA6321F4E9B",
  "t": 1765421001000,
  "la": 37.774939,
  "lo": -122.419428,
  "al": 12.4,
  "ac": 1.8,
  "fq": 1,
  "sa": 9,
  "rs": -61,
  "rx": "receiver-north",
  "sr": "ble",
  "rt": 1765421001045,
  "sb": ["receiver-north", "receiver-south"]
}
```

*(Minified shortened payload is ~230 bytes vs ~360 bytes for full keys — ~36% smaller on the wire.)*

---

## 3. User Tracking Payload (Mobile App → Tracking Broker)

Uses the exact same shared GPS schema, replacing `device_id` (`d`) with **`user_id` (`u`)**:

- **Topic:** `usertracking/<user_id>`
- **QoS:** `0` (live high-frequency stream) or `1`
- **Go `mqtt-router` Routing:**
  1. Verifies `user_id` in MongoDB `users` and resolves `displayName`.
  2. Finds sessions where `user_id` is the creator or a participant (`ownerUserId` / `participantIds`) whose `[start, end]` time range contains `timestamp_ms`.
  3. Stores the GPS fix directly under `userId` in `positions` and updates the user's latest snapshot in `devices` via MongoDB unordered **`BulkWrite`**.

### Full-Key JSON Example (User Tracking)

```json
{
  "type": "track_point",
  "event_id": "675100000000000000000002",
  "user_id": "6b138b542685d68d2917973b",
  "timestamp_ms": 1765421001000,
  "lat": 37.774939,
  "lon": -122.419428,
  "alt_m": 12.4,
  "accuracy_m": 1.8,
  "fix_quality": 1,
  "satellites": 9,
  "speed_mps": 3.6,
  "source": "gps"
}
```

### Shortened-Key JSON Example (User Tracking — Compact, Default on Mobile)

```json
{
  "tp": "track_point",
  "ev": "675100000000000000000002",
  "u": "6b138b542685d68d2917973b",
  "t": 1765421001000,
  "la": 37.774939,
  "lo": -122.419428,
  "al": 12.4,
  "ac": 1.8,
  "fq": 1,
  "sa": 9,
  "sp": 3.6,
  "sr": "gps"
}
```

---

## 4. Complete Field & Shortened Key Reference

The Go `mqtt-router` and TypeScript `@tracking/shared` codecs accept **either** the full key or the shortened key for every field (and even mixed objects):

| Full Key | Short Key | JSON Type | Scope | Description |
| --- | --- | --- | --- | --- |
| `type` | `tp` | `string` | Shared | Always `"track_point"` (optional on ingest; defaults to `"track_point"`). |
| `event_id` | `ev` | `string` | Optional | Upstream event/session identifier (if a valid MongoDB session ID, also used for routing; external event labels like `"evt-race-2026"` are stored as metadata while routing uses timestamp range). |
| `device_id` | `d` | `string` | Device tracking | Tracker hardware ID (e.g. 12-char uppercase hex MAC/system ID `"DCA6321F4E9B"` or tracker ID). Falls back to 3rd topic segment if omitted. |
| `user_id` | `u` | `string` | User tracking | Authenticated user UID (MongoDB ObjectId hex string). Falls back to 2nd topic segment (`usertracking/<user_id>`) if omitted. |
| `timestamp_ms` | `t` | `int64` | Required | Fix timestamp in UTC Unix epoch milliseconds. Deduplication key per session is `(device_id/user_id, timestamp_ms)`. |
| `lat` | `la` | `float64` | Required | WGS-84 latitude in decimal degrees (or UWB relative Y fallback). |
| `lon` | `lo` | `float64` | Required | WGS-84 longitude in decimal degrees (or UWB relative X fallback). |
| `alt_m` | `al` | `float64` | Required (default `0`) | Altitude in meters above sea level (or UWB Z). |
| `accuracy_m` | `ac` | `float64` | Required (default `5`) | Estimated horizontal fix accuracy in meters. |
| `fix_quality` | `fq` | `uint8` | Optional | GNSS fix quality (`0` = no fix, `1` = GPS, `2` = DGPS, `4` = RTK fixed, `5` = RTK float). |
| `satellites` | `sa` | `uint8` | Optional | Number of GNSS satellites used in the fix. |
| `speed_mps` | `sp` | `float64` | Optional | Ground speed in meters/second. |
| `rssi` | `rs` | `int8` | Device optional | Strongest BLE signal strength in dBm after Central's 1 s merge. |
| `receiver_id` | `rx` | `string` | Device optional | Edge receiver ID that observed the strongest `rssi`. |
| `source` | `sr` | `string` | Optional | Origin of the fix: `"ble"`, `"mqtt"`, `"gps"`, `"uwb"`, `"phone"`, `"wear_os"`, `"apple_watch"`. |
| `received_at_ms` | `rt` | `int64` | Device optional | Edge/Central receiver ingest timestamp in UTC epoch milliseconds. |
| `seen_by` | `sb` | `string[]` | Device optional | All receiver IDs that observed `(device_id, timestamp_ms)` within Central's merge window. |

*(Batching: Publishing a JSON array `[ { ... }, { ... } ]` to `devicetracking/<device_profile_id>` or `usertracking/<user_id>` is also supported.)*

---

## 5. Device Configuration Push Messages (Backend → Registered Device)

The Node backend connects to `mosquitto:1883` as an MQTT client and pushes device configuration updates (QoS `1`, retained by default) to the registered device's config topic:

- **Topic:** `deviceconfig/<device_profile_id>`
- **Trigger API:** `POST /api/v1/device-profiles/:profileId/config` (also emitted automatically on profile creation, update, session attach, token regenerate, and token revoke).

```json
{
  "deviceId": "6b1b759bb397894d6fce3f76",
  "topic": "deviceconfig/6b1b759bb397894d6fce3f76",
  "pushedAt": "2026-12-11T04:02:58.000Z",
  "event": "device_config",
  "userId": "6b1b759bb397894d6fce3f75",
  "name": "Nate Field Multitracker Gateway",
  "active": true,
  "trackingTopic": "devicetracking/6b1b759bb397894d6fce3f76",
  "config": {
    "sampleRateHz": 1,
    "compactKeys": true,
    "activeTrackers": ["DCA6321F4E01", "DCA6321F4E02", "DCA6321F4E03"]
  }
}
```
