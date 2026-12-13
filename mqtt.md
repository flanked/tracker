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

### Shortened-Key JSON Example (User Tracking — Compact, Kalman-Filtered Default on Mobile)

When a mobile device (or watch) uses its 10 Hz Kalman filter / IMU fusion to derive or interpolate a location, it tags the packet with **`"source": "kf"`** (shortened **`"sr": "kf"`**):

```json
{
  "tp": "track_point",
  "ev": "675100000000000000000002",
  "u": "6b138b542685d68d2917973b",
  "t": 1765421001100,
  "la": 37.774942,
  "lo": -122.419425,
  "al": 12.4,
  "ac": 1.6,
  "sp": 3.7,
  "sr": "kf"
}
```

### Partial / Minimal Payloads (GNSS or Local 3D `x / y / z`)

The JSON payload does **not** need to be complete to be accepted, stored, and displayed. Every field except the required location metrics and identity is optional:

- **Required metrics:**
  1. **Identity:** `user_id` (`u`) for user tracking **or** `device_id` (`d`) for device tracking (falls back to topic segment when present).
  2. **Timestamp:** `timestamp_ms` (`t`).
  3. **Coordinates (either Geographic OR Local 3D):**
     - **Geographic (GNSS):** `lat` (`la`), `lon` (`lo`), **and** `alt_m` (`al`), **OR**
     - **Local 3D (UWB / Indoor):** `x`, `y`, **and** `z` (in meters).
- **All other fields** (`type`/`tp`, `event_id`/`ev`, `accuracy_m`/`ac`, `fix_quality`/`fq`, `satellites`/`sa`, `speed_mps`/`sp`, `rssi`/`rs`, `receiver_id`/`rx`, `source`/`sr`, `received_at_ms`/`rt`, `seen_by`/`sb`) are **optional**.

**Minimal partial GNSS payload (Kalman-filtered):**
```json
{
  "u": "6b138b542685d68d2917973b",
  "t": 1765421001200,
  "la": 37.774945,
  "lo": -122.419421,
  "al": 12.4,
  "sr": "kf"
}
```

**Minimal partial UWB / Local 3D (`x, y, z`) payload:**
```json
{
  "d": "UWB-TAG-01",
  "t": 1765421001300,
  "x": 14.25,
  "y": 8.60,
  "z": 1.35,
  "sr": "uwb"
}
```

---

## 4. Complete Field & Shortened Key Reference

The Go `mqtt-router` and TypeScript `@tracking/shared` codecs accept **either** the full key or the shortened key for every field (and even mixed objects):

| Full Key | Short Key | JSON Type | Requirement | Description |
| --- | --- | --- | --- | --- |
| `type` | `tp` | `string` | Optional | `"track_point"` (defaults to `"track_point"` when omitted). |
| `event_id` | `ev` | `string` | Optional | Upstream event/session identifier (stored as metadata; routing uses timestamp range). |
| `device_id` | `d` | `string` | Required (device) | Tracker hardware ID (e.g. `"DCA6321F4E9B"` or `"UWB-TAG-01"`). Falls back to 3rd topic segment if omitted. |
| `user_id` | `u` | `string` | Required (user) | Authenticated user UID (MongoDB ObjectId hex string). Falls back to 2nd topic segment (`usertracking/<user_id>`) if omitted. |
| `timestamp_ms` | `t` | `int64` | **Required** | Fix timestamp in UTC Unix epoch milliseconds. Deduplication key per session is `(device_id/user_id, timestamp_ms)`. |
| `lat` | `la` | `float64` | **Required (GNSS)** | WGS-84 latitude in decimal degrees (`[-90, 90]`). Required with `lon` + `alt_m` unless `x, y, z` are provided. |
| `lon` | `lo` | `float64` | **Required (GNSS)** | WGS-84 longitude in decimal degrees (`[-180, 180]`). Required with `lat` + `alt_m` unless `x, y, z` are provided. |
| `alt_m` | `al` | `float64` | **Required (GNSS)** | Altitude in meters above sea level. Required with `lat` + `lon` unless `x, y, z` are provided (`0` is valid). |
| `x` | `x` | `float64` | **Required (Local 3D)** | Local/UWB X coordinate in meters (alias `x_m`). Required with `y` + `z` unless `lat, lon, alt_m` are provided. |
| `y` | `y` | `float64` | **Required (Local 3D)** | Local/UWB Y coordinate in meters (alias `y_m`). Required with `x` + `z` unless `lat, lon, alt_m` are provided. |
| `z` | `z` | `float64` | **Required (Local 3D)** | Local/UWB Z coordinate in meters (alias `z_m`). Required with `x` + `y` unless `lat, lon, alt_m` are provided. |
| `accuracy_m` | `ac` | `float64` | Optional | Estimated horizontal fix accuracy in meters. |
| `fix_quality` | `fq` | `uint8` | Optional | GNSS fix quality (`0` = no fix, `1` = GPS, `2` = DGPS, `4` = RTK fixed, `5` = RTK float). |
| `satellites` | `sa` | `uint8` | Optional | Number of GNSS satellites used in the fix. |
| `speed_mps` | `sp` | `float64` | Optional | Ground speed in meters/second. |
| `rssi` | `rs` | `int8` | Optional (device) | Strongest BLE signal strength in dBm after Central's 1 s merge. |
| `receiver_id` | `rx` | `string` | Optional (device) | Edge receiver ID that observed the strongest `rssi`. |
| `source` | `sr` | `string` | Optional | Fix origin displayed in the frontend UI: `"gps"`, `"uwb"`, **`"kf"`** (Kalman-filtered / IMU-interpolated), `"ble"`, `"mqtt"`, `"phone"`, `"wear_os"`, `"apple_watch"`, or custom sensor label. |
| `received_at_ms` | `rt` | `int64` | Optional (device) | Edge/Central receiver ingest timestamp in UTC epoch milliseconds. |
| `seen_by` | `sb` | `string[]` | Optional (device) | All receiver IDs that observed `(device_id, timestamp_ms)` within Central's merge window. |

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

---

## 6. Session Lifecycle State Broadcasts (Backend → Mobile Clients, QoS 0)

To broadcast event start and completion notifications efficiently to many mobile clients, the backend publishes JSON state messages with **QoS 0** (`retain: false`) to:

- **Topic:** `session/<sessionId>/state`
- **Subscribers:** Mobile clients connect over WebSocket (`/mqtt`) and subscribe to `session/<sessionId>/state` for all sessions scheduled or active for the **current day**.

### Event Started (`status: "active"`)

Published when a user starts an event (`startedBy` = user ID, `startedByName` = user display name) or when a scheduled event auto-starts (`startedBy: "auto"`):

```json
{
  "sessionId": "675100000000000000000002",
  "status": "active",
  "timestamp": "2026-12-13T17:00:00.000Z",
  "timestamp_ms": 1797181200000,
  "startedBy": "auto",
  "startedByName": "auto"
}
```

### Event Completed (`status: "complete"`)

Published when the creator clicks **End Event** or when a scheduled event reaches its end time (`endedBy: "auto"`):

```json
{
  "sessionId": "675100000000000000000002",
  "status": "complete",
  "timestamp": "2026-12-13T18:00:00.000Z",
  "timestamp_ms": 1797184800000,
  "endedBy": "auto",
  "endedByName": "auto"
}
```
