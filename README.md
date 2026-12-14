# Tracking — Cross-Platform Realtime GPS, Watch & Team Event Platform

A monorepo for realtime location tracking of people and team sports using **Wear OS watches (Android)**, **Apple Watch (iOS)**, **Bluetooth GNSS (NMEA-0183)** receivers, and phone GPS — backed by **React Native (Android & iOS)** mobile apps, a **React + Leaflet web portal**, and a **containerized Fastify + WebSockets + MongoDB GIS** backend.

## Workspace Layout

| Directory | Purpose |
| --- | --- |
| [`shared/`](./shared) | Shared TypeScript contracts (Auth, Profiles, Social/Follows, Scheduled Sessions, Live Positions prioritization, GeoJSON GIS, NMEA/device metadata, WebSocket events) |
| [`backend/`](./backend) | Containerized Fastify REST + WebSocket server backed by MongoDB GIS (`2dsphere` indexes, `$geoNear`, `$geoWithin`, `$geoIntersects`) |
| [`web/`](./web) | Containerized React + Leaflet web portal with reactive side-by-side map & participant/stats layout |
| [`mobile/`](./mobile) | React Native (Expo Custom Dev Client) Android & iOS app with offline local `AsyncStorage` recording/sync, 1–10 Hz tracking, OpenStreetMap rendering, Upcoming Events tab, BLE GNSS NMEA, Wear OS & Apple Watch bridges |
| [`wearos/`](./wearos) | Kotlin Wear OS companion app (up to 10 Hz, Wearable Data Layer + direct backend sync) |
| [`watchos/`](./watchos) | SwiftUI + `WatchConnectivity` + `CoreLocation` Apple Watch companion app |
| [`scripts/`](./scripts) | Utility scripts: dev test-user/sample seeder (`seed-test-user.mjs`) and Android APK builder (`build-android-apk.mjs`) |
| [`infra/`](./infra) | MongoDB initialization scripts (`mongo-init.js`) and deployment notes |

---

## 1. Prerequisites & Environment Setup

1. Install **Node.js 20+** and **Docker Desktop**.
2. Create your local `.env` from the example template:
   ```bash
   cp .env.example .env
   ```
3. Install monorepo dependencies:
   ```bash
   npm install
   ```

Key `.env` options for local development:
- `NODE_ENV=development`: enables automatic dev test-user seeding (`test@test.internal` / `test@123`) on backend startup.
- `SEED_SAMPLE_SESSIONS=true`: seeds idempotent sample sessions (5K Toronto Waterfront Run, 1-hour 3-player BMO Field Soccer Match, and 2 upcoming scheduled events) using known MongoDB primary keys.
- `login=true`: auto-logs the mobile dev build in as the test user (without **Remember me** persisted).

---

## 2. Running the Docker Containers

The Docker Compose stack runs three containers:
- **`tracking-mongo`** — MongoDB 8.0 GIS database on port `27017`
- **`tracking-backend`** — Fastify REST & WebSocket server on port `8080`
- **`tracking-web`** — Nginx-hosted React + Leaflet portal on port `3000` (proxies `/api` and `/ws` to `backend`)

### Start (or Rebuild After Code Changes)
```bash
# Build and start all services in the background
docker compose up -d --build

# Rebuild only backend and web (keeping MongoDB running)
docker compose up -d --build backend web
```

### Verify Services & View Logs
```bash
# Check container health/status
docker compose ps

# Check backend health endpoint
curl http://localhost:8080/health

# Follow backend logs (shows WebSocket connections, auto-stops, and mocked invite emails)
docker logs -f tracking-backend
```

- **Web Portal**: `http://localhost:3000` (or `http://<YOUR-LAN-IP>:3000` from other devices on your Wi-Fi)
- **Backend API**: `http://localhost:8080`
- **Dev Test User**: `test@test.internal` / `test@123` (you can also manually re-verify/re-seed at any time with `npm run seed:test-user`)

### Stop or Reset Containers
```bash
# Stop containers (preserves MongoDB data volume)
docker compose down

# Stop and wipe MongoDB data volume for a completely clean database
docker compose down -v
```

---

## 3. Android Emulator — Execution & Updating

### Prerequisites (macOS)
Ensure **OpenJDK 17** and the **Android SDK** are installed and on your `PATH`:
```bash
export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
```

### Starting the Emulator & Running the App

**Quick Start (Pixel Phone + Wear OS Watch paired automatically):**
```bash
# Creates (if missing) and boots Pixel_11_Pro + Pixel_Watch_5, reverses ports 80/443/1883/8883/8080/8081,
# installs/launches the Tracking apps, and links Phone <-> Watch over Bluetooth-bridge ports 5601 & 5609
npm run android:emulator

# Start/create Pixel phone only (pairs automatically if watch is already running)
npm run android:emulator:phone

# Force rebuild & reinstall debug APKs on both emulators
npm run android:emulator -- --build
```

**Manual Steps:**
1. **Boot the Android AVD** (`Pixel_11_Pro` on Android 15 / API 35):
   ```bash
   emulator -avd Pixel_11_Pro -no-snapshot-load -gpu auto
   ```
   *(List available AVDs with `emulator -list-avds`.)*
2. **Forward Metro (`8081`) and Backend (`8080`) ports** to the emulator so `localhost` inside Android reaches your host machine:
   ```bash
   adb devices
   adb reverse tcp:8081 tcp:8081
   adb reverse tcp:8080 tcp:8080
   ```
3. **Start the Metro bundler** (also syncs root `.env` into `mobile/src/config/devEnv.generated.json`):
   ```bash
   cd mobile
   npx expo start --port 8081 --localhost --clear
   ```
4. **Launch the app** on the emulator:
   ```bash
   adb shell am start -n com.tracking.mobile/.MainActivity
   ```

### Updating the Emulator App After Code Changes
- **JavaScript / TypeScript / UI edits (`mobile/src/**`, `mobile/App.tsx`, `shared/src/**`)**:
  1. If you edited `shared/`, rebuild it first:
     ```bash
     npm run build:shared
     ```
  2. With Metro running on port `8081`, press **`r`** in the Metro terminal or force-restart the app on the emulator to pull the fresh JS bundle:
     ```bash
     adb shell am force-stop com.tracking.mobile
     adb shell am start -n com.tracking.mobile/.MainActivity
     ```
- **`.env` configuration changes** (e.g., `login=true/false`, API URL):
  Restart Metro with `--clear` (`npx expo start --port 8081 --localhost --clear`) so `mobile/metro.config.js` regenerates `mobile/src/config/devEnv.generated.json`, then reload the app.
- **Native Android changes** (`AndroidManifest.xml`, Gradle files, or newly added native Expo/React Native packages):
  Rebuild and reinstall the debug APK onto the emulator:
  ```bash
  node scripts/build-android-apk.mjs --debug --install
  ```
  Then re-run `adb reverse tcp:8081 tcp:8081 && adb reverse tcp:8080 tcp:8080` and launch the app.

---

## 4. Sideloading the Android App onto a Physical Phone

Use the included APK builder script ([`scripts/build-android-apk.mjs`](./scripts/build-android-apk.mjs)) to produce a **standalone release APK** with the JavaScript bundle and Hermes bytecode embedded directly inside the APK (no Metro bundler required on the phone).

### Step 1: Build the Standalone APK
```bash
# Recommended for local Wi-Fi testing — auto-detects your computer's LAN IP on port 8080:
npm run build:android:apk:lan

# Or point at a custom/public backend URL:
node scripts/build-android-apk.mjs --api-url https://your-server.example.com

# Optional flags:
#   --autologin   Enable dev test-user auto-login inside the release APK (off by default)
#   --clean       Run Gradle clean before building
#   --install     Automatically install via ADB if a phone is connected over USB
#   --out <path>  Write the APK to a custom path
```

The signed standalone APK is written to:
```text
dist/tracking-android-release.apk
```

### Step 2: Install on Your Android Phone

#### Option A — Wireless / Direct File Copy (No USB Required)
1. Transfer `dist/tracking-android-release.apk` to your Android phone (Google Drive, email, AirDrop/LocalSend, or USB file transfer).
2. Open the **Files** app on your phone and tap `tracking-android-release.apk`.
3. If prompted, enable **Allow from this source** (*Install unknown apps*) for your browser/file manager, then tap **Install**.

#### Option B — USB Debugging via ADB
1. On your Android phone, enable **Developer options** (*Settings → About phone → tap Build number 7 times*), then enable **USB debugging** under *Settings → System → Developer options*.
2. Connect your phone via USB and accept the **Allow USB debugging** prompt on the phone.
3. Verify the device is recognized and install:
   ```bash
   adb devices
   adb install -r dist/tracking-android-release.apk
   ```
   *(Or build and install in one command: `node scripts/build-android-apk.mjs --lan --install`.)*

### Step 3: Connecting the Phone to Your Local Backend
- Ensure your phone and your computer running Docker are on the **same Wi-Fi network**.
- Ensure your computer's firewall allows incoming connections on TCP port **`8080`** (backend) and optionally **`3000`** (web portal).
- If your computer's LAN IP changes later, you do not need to rebuild the APK — open **Server Setup** on the login screen (or the **Settings** tab once logged in) to update the API and WebSocket URLs directly in the app.

---

## 5. Running & Sideloading on iOS *(Not Yet Tested on Physical iOS Hardware)*

> **Status:** The React Native app (`mobile/`) and Apple Watch companion (`watchos/`) are configured for iOS (including CoreLocation background modes, Bluetooth GNSS permissions, and `NSAllowsLocalNetworking`), but have **not yet been compiled or tested on a physical iOS device**. Follow the steps below on macOS to build and test on an iOS Simulator or iPhone.

### Prerequisites (macOS)
1. Install **Xcode** from the Mac App Store and accept the license:
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   sudo xcodebuild -license accept
   ```
2. Install **CocoaPods**:
   ```bash
   brew install cocoapods
   ```
3. Ensure an **Apple ID** is signed into **Xcode → Settings → Accounts** (a free Personal Team supports local USB testing for 7 days; a paid Apple Developer account supports Ad Hoc / TestFlight distribution).

### Step 1: Generate the Native iOS Project & Install Pods
```bash
# Build shared workspace types first
npm run build:shared

# Generate the native mobile/ios Xcode workspace from mobile/app.json
cd mobile
npx expo prebuild --platform ios

# Install native CocoaPods dependencies
cd ios
pod install
```

### Step 2: Run on the iOS Simulator (Quick Local Check)
```bash
# From mobile/
EXPO_PUBLIC_API_URL=http://localhost:8080 \
EXPO_PUBLIC_WS_URL=ws://localhost:8080/ws \
npx expo run:ios
```

### Step 3: Sideload onto a Physical iPhone via Xcode
1. Find your Mac's LAN IP address (e.g., `ipconfig getifaddr en0`) and update `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_WS_URL` in `.env` (or pass them when starting Metro / building):
   ```bash
   EXPO_PUBLIC_API_URL=http://<YOUR-MAC-LAN-IP>:8080
   EXPO_PUBLIC_WS_URL=ws://<YOUR-MAC-LAN-IP>:8080/ws
   ```
   *(Local HTTP/WS networking is already permitted via `NSAllowsLocalNetworking: true` in [`mobile/app.json`](./mobile/app.json).)*
2. Open the generated Xcode workspace (**use `.xcworkspace`, not `.xcodeproj`**):
   ```bash
   open mobile/ios/Tracking.xcworkspace
   ```
3. In Xcode:
   - Select the **Tracking** target → **Signing & Capabilities**.
   - Check **Automatically manage signing** and pick your **Team**.
   - Verify the **Bundle Identifier** (`com.tracking.mobile` — if Xcode reports it is already registered to another Apple Developer team, change it to a unique reverse-DNS identifier such as `com.<yourname>.tracking.mobile`).
   - Confirm **Background Modes** includes **Location updates** and **Uses Bluetooth LE accessories**.
4. Prepare your iPhone:
   - Connect the iPhone to your Mac via USB and tap **Trust This Computer**.
   - Enable **Developer Mode** on the iPhone (*Settings → Privacy & Security → Developer Mode*, then reboot if prompted).
5. Build & install:
   - Select your connected iPhone in Xcode's device dropdown at the top bar.
   - For standalone testing without Metro, switch the Scheme Build Configuration to **Release** (*Product → Scheme → Edit Scheme → Run → Build Configuration → Release*), or keep **Debug** with Metro running (`npx expo start --lan`).
   - Click **Run (⌘R)**.
6. Trust the app & grant permissions on your iPhone:
   - Go to **Settings → General → VPN & Device Management**, select your developer certificate, and tap **Trust**.
   - Launch **Tracking** and allow **Location** (*Always* / *While Using*) and **Bluetooth** permissions.
   - *(Optional Apple Watch)* To test [`watchos/`](./watchos), add a watchOS App target in Xcode linked to the companion app, copy the SwiftUI sources from `watchos/`, and enable the `WatchConnectivity` & `CoreLocation` capabilities.

---

## 6. Useful Monorepo Commands

```bash
npm run build:shared           # Compile shared TypeScript contracts
npm run typecheck              # Typecheck shared, backend, mobile, and web
npm run build:backend          # Compile backend TypeScript
npm run build:web              # Production Vite build for web portal
npm run seed:test-user         # Ensure dev test user & sample sessions exist
npm run build:android:apk      # Build standalone Android release APK (.env URLs)
npm run build:android:apk:lan  # Build standalone Android release APK (auto LAN IP)
npm run wearos:emulator        # Launch & pair Pixel_Watch_5 Wear OS emulator with phone emulator
```

---

## 7. Wear OS Kotlin App & Pixel Watch 5 Emulator Pairing

The dedicated Wear OS Kotlin app lives in [`wearos/`](./wearos) and uses the same `applicationId` (`com.tracking.mobile`) and debug signing keystore as the Android phone app so Bluetooth **Wearable Data Layer** sync works seamlessly on physical watches, alongside an automatic ADB Bluetooth-bridge link (`tcp:5609`) for local dual-emulator testing.

### Launch & Pair Emulated Phone (`Pixel_11_Pro`) ↔ Emulated Watch (`Pixel_Watch_5`)

1. Start the backend + phone emulator (`Pixel_11_Pro`) and launch the mobile app.
2. Run the automated Wear OS launcher & pairing script:
   ```bash
   npm run wearos:emulator -- --build
   ```
   This installs the `Pixel_Watch_5` Wear OS 5 ARM64 AVD (if missing), builds `wearos/app/build/outputs/apk/debug/app-debug.apk`, pairs the watch emulator to the running phone emulator (`adb forward`/`reverse` on `5609`, `5601`, and `8080`), grants location permissions, and launches **Tracking Watch**.
3. **Testing Physical Watch Button & GPS Movement on Emulator**:
   - Swipe up/down on the full-watchface pager to move between past and upcoming events (opens automatically on the next upcoming event).
   - Tap an event → tap **Start** to record (`1 Hz` GPS + `10 Hz` IMU-fused Kalman filter saved to local SQLite `wear_tracking.db`).
   - Inject simulated movement on the watch emulator:
     ```bash
     adb -s <WATCH_SERIAL> emu geo fix -79.41860 43.63320 85
     adb -s <WATCH_SERIAL> emu geo fix -79.41855 43.63320 85
     ```
   - Press the physical Wear OS side button (`KEYCODE_STEM_1` / `265`) to **Pause** and press it again to **Resume**:
     ```bash
     adb -s <WATCH_SERIAL> shell input keyevent 265
     ```
   - While paused, tap **Stop** to mark the event `finished`, run the SHA-256 dataset checksum comparison against MongoDB (automatically reconciling from SQLite on mismatch), and transition the event to `completed`.

---

## 8. Nginx TLS Reverse Proxy, Docker Private Network, & Native MQTT (Ports 443 & 8883)

### Nginx TLS Configuration & Trusted Internal Network
- Containers communicate over plain HTTP/TCP inside the trusted private `tracking_net` bridge network (`172.28.0.0/16`: `mongo` `172.28.0.10`, `backend` `172.28.0.20`, `web`/Nginx `172.28.0.30`) — internal processes do **not** require mutual TLS or a shared local CA.
- External TLS is terminated at the **Nginx** container (`web`) on ports `443` and `8883`:
  - **Default (local dev):** Automatically generates a self-signed x509 certificate on startup (`CN=${TLS_COMMON_NAME:-localhost}`).
  - **Custom private certificate via env:** Provide your own certificate and key via `TLS_CERT_PEM` + `TLS_KEY_PEM`, `TLS_CERT_B64` + `TLS_KEY_B64`, or `TLS_CERT_PATH` + `TLS_KEY_PATH`.

### Mosquitto Broker, Go Session Router, & Nginx Reverse Proxy Ports
- **Mosquitto (`tracking-mosquitto`, `172.28.0.40`)**:
  - TCP port **`1883`**: native MQTT broker (proxied externally by Nginx port `8883` TLS stream, and connected to by the Node backend for device config pushes on `deviceconfig/<deviceId>` and by the Go session tracking router).
  - WebSocket port **`9003`**: MQTT-over-WebSocket listener (proxied externally by Nginx port `443` at `/mqtt`).
- **Go Session Tracking Router (`tracking-mqtt-router`, `172.28.0.25`)**:
  - Subscribes to `devicetracking/+`, `devicetracking/+/+`, and `usertracking/+` on Mosquitto.
  - Queries MongoDB for device ownership/session attachments and user session participation, routes points whose timestamp falls within a session's time range, and writes/deduplicates into MongoDB using unordered **`BulkWrite`**.
  - Decodes UTF-8 JSON `track_point` payloads matching [`mqtt.md`](./mqtt.md) and `multitracking/mqtt.md` — supporting both **full keys** (`device_id`/`user_id`, `timestamp_ms`, `lat`, `lon`, `alt_m`, `accuracy_m`, `fix_quality`, `satellites`, `rssi`, `receiver_id`, `source`, `received_at_ms`, `seen_by`) and **shortened compact keys** (`d`/`u`, `t`, `la`, `lo`, `al`, `ac`, `fq`, `sa`, `rs`, `rx`, `sr`, `rt`, `sb`).
- **Nginx (`tracking-web`, `172.28.0.30`)**:
  - **Port `80`**: HTTP → `301` redirect to `https://<host>` (port `443`).
  - **Port `443`**: HTTPS web portal, `/api/`, `/ws`, and **`/mqtt`** → `mosquitto:9003`.
  - **Port `8883`**: Nginx `stream` TLS termination → `mosquitto:1883`.
- **Node Backend (`tracking-backend`, `172.28.0.20`)**:
  - Connects to `mosquitto:1883` as an MQTT client to push device configuration updates to `deviceconfig/<deviceProfileId>` (`POST /api/v1/device-profiles/:profileId/config`); no longer routes MQTT tracking telemetry directly.
- **Test Scripts**:
  - `npm run test:mqtt:users` — publishes binary `usertracking/<userId>` MQTT data for current sample users over `wss://127.0.0.1:443/mqtt`.
  - `npm run test:mqtt:nate-device` — attaches a Device Profile for user **Nate** (`nate@test.internal`) to the sample sessions, verifies `deviceconfig/<deviceId>` push delivery, and streams 3 unique trackers (`TRK-NATE-01..03`) within 10 m of each other over `mqtts://127.0.0.1:8883`.

### Production Mode (Systemd Service Files)
Systemd unit templates are provided in [`deploy/systemd/`](./deploy/systemd):
- [`tracking-central-receiver.service`](./deploy/systemd/tracking-central-receiver.service) — runs [`scripts/central-receiver-bridge.mjs`](./scripts/central-receiver-bridge.mjs) with `Environment="PRODUCTION_MODE=true"`:
  - **`PRODUCTION_MODE=true`**: Requires `wss://` or `mqtts://` and strict valid TLS certificate verification (`rejectUnauthorized: true`).
  - **`PRODUCTION_MODE=false`** (development/non-production): Allows untrusted/self-signed Nginx TLS certificates (`rejectUnauthorized: false`) while still supporting CA-verified certificates via `TRACKING_CA_CERT`.
- [`tracking-backend.service`](./deploy/systemd/tracking-backend.service) — runs the Tracker backend service with `PRODUCTION_MODE=true`.
