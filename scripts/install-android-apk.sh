#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Tracking — Install or Update Android APK on a USB-Connected Phone via ADB
# ==============================================================================
#
# Examples:
#   ./scripts/install-android-apk.sh                     # Install/update dist/tracking-android-release.apk
#   ./scripts/install-android-apk.sh --build             # Rebuild LAN APK first, then install/update
#   ./scripts/install-android-apk.sh --apk path/to.apk   # Install a specific APK file
#   ./scripts/install-android-apk.sh --serial c90a6bed   # Target a specific device serial
#   ./scripts/install-android-apk.sh --usb-reverse       # Also forward ports 8080 & 9003 over USB
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

APK_PATH="${PROJECT_ROOT}/dist/tracking-android-release.apk"
PACKAGE_NAME="com.tracking.mobile"
MAIN_ACTIVITY="com.tracking.mobile/.MainActivity"
SERIAL=""
BUILD_FIRST=false
BUILD_EXTRA_ARGS=(--lan)
ALLOW_DOWNGRADE=false
LAUNCH_APP=true
USB_REVERSE=false
USE_STREAMING=false

usage() {
  cat <<'EOF'
Usage: ./scripts/install-android-apk.sh [options]

Options:
  --apk <path>           Path to APK file (default: dist/tracking-android-release.apk)
  --serial <id>          Target a specific ADB device serial (auto-selects USB phone by default)
  --build                Rebuild standalone LAN APK before installing
  --api-url <url>        With --build, bake a specific backend API URL into the APK
  --allow-downgrade      Pass -d to adb install (allow installing an older versionCode)
  --streaming            Use streamed ADB install (default uses --no-streaming for OnePlus/OxygenOS compatibility)
  --usb-reverse          Run `adb reverse` for ports 8080 (API/WS) and 9003 (MQTT WS)
  --no-launch            Do not automatically launch the app after installing
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apk) APK_PATH="$2"; shift 2 ;;
    --serial) SERIAL="$2"; shift 2 ;;
    --build) BUILD_FIRST=true; shift ;;
    --api-url) BUILD_FIRST=true; BUILD_EXTRA_ARGS=(--api-url "$2"); shift 2 ;;
    --allow-downgrade) ALLOW_DOWNGRADE=true; shift ;;
    --streaming) USE_STREAMING=true; shift ;;
    --usb-reverse) USB_REVERSE=true; shift ;;
    --no-launch) LAUNCH_APP=false; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

# Locate adb binary
ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="${ANDROID_HOME}/platform-tools:/opt/homebrew/bin:/usr/local/bin:${PATH}"

if ! command -v adb >/dev/null 2>&1; then
  echo "Error: 'adb' not found. Install Android platform-tools or set ANDROID_HOME." >&2
  exit 1
fi

# Optional fresh APK build
if [[ "$BUILD_FIRST" == "true" ]]; then
  echo "[install-apk] Building standalone APK (${BUILD_EXTRA_ARGS[*]})..."
  node "${SCRIPT_DIR}/build-android-apk.mjs" "${BUILD_EXTRA_ARGS[@]}" --out "$APK_PATH"
fi

if [[ ! -f "$APK_PATH" ]]; then
  echo "Error: APK not found at: $APK_PATH" >&2
  echo "Build one first with: npm run build:android:apk:lan (or pass --build)" >&2
  exit 1
fi

# Check attached devices
DEVICES_RAW="$(adb devices -l | tail -n +2 | grep -v '^[[:space:]]*$' || true)"
if [[ -z "$DEVICES_RAW" ]]; then
  echo "Error: No Android devices detected over ADB." >&2
  echo "  1. Connect your phone via USB (switch USB mode to File Transfer / Android Auto)." >&2
  echo "  2. Enable Developer options -> USB debugging." >&2
  echo "  3. Unlock your phone and tap 'Allow' on the USB debugging prompt." >&2
  exit 1
fi

if echo "$DEVICES_RAW" | grep -q '[[:space:]]unauthorized'; then
  echo "Error: Connected phone is 'unauthorized'." >&2
  echo "Unlock your phone screen and tap 'Allow' on the 'Allow USB debugging?' prompt, then re-run." >&2
  exit 1
fi

# Resolve target serial (prefer physical USB phone over emulators when --serial is omitted)
if [[ -z "$SERIAL" ]]; then
  PHYSICAL_SERIALS=()
  ALL_ONLINE_SERIALS=()
  while IFS= read -r line; do
    dev_id="$(echo "$line" | awk '{print $1}')"
    dev_state="$(echo "$line" | awk '{print $2}')"
    [[ "$dev_state" != "device" ]] && continue
    ALL_ONLINE_SERIALS+=("$dev_id")
    if [[ "$dev_id" != emulator-* ]]; then
      PHYSICAL_SERIALS+=("$dev_id")
    fi
  done <<< "$DEVICES_RAW"

  if [[ "${#PHYSICAL_SERIALS[@]}" -eq 1 ]]; then
    SERIAL="${PHYSICAL_SERIALS[0]}"
  elif [[ "${#PHYSICAL_SERIALS[@]}" -gt 1 ]]; then
    echo "Error: Multiple physical Android phones connected. Pass --serial <id>:" >&2
    echo "$DEVICES_RAW" >&2
    exit 1
  elif [[ "${#ALL_ONLINE_SERIALS[@]}" -eq 1 ]]; then
    SERIAL="${ALL_ONLINE_SERIALS[0]}"
  else
    echo "Error: No authorized online Android device found:" >&2
    echo "$DEVICES_RAW" >&2
    exit 1
  fi
fi

DEVICE_MODEL="$(adb -s "$SERIAL" shell getprop ro.product.model 2>/dev/null | tr -d '\r\n' || echo "Android Device")"
ALREADY_INSTALLED=false
if adb -s "$SERIAL" shell pm list packages "$PACKAGE_NAME" 2>/dev/null | grep -q "package:${PACKAGE_NAME}"; then
  ALREADY_INSTALLED=true
fi

ACTION_LABEL="Installing"
if [[ "$ALREADY_INSTALLED" == "true" ]]; then
  ACTION_LABEL="Updating"
fi

APK_SIZE_MB="$(awk "BEGIN {printf \"%.2f\", $(wc -c < "$APK_PATH") / 1048576}")"

echo "============================================================"
echo " Tracking Android USB Installer"
echo "============================================================"
echo " Device   : ${DEVICE_MODEL} (${SERIAL})"
echo " Action   : ${ACTION_LABEL} ${PACKAGE_NAME}"
echo " APK File : ${APK_PATH} (${APK_SIZE_MB} MB)"
echo "============================================================"

INSTALL_FLAGS=(-r)
if [[ "$ALLOW_DOWNGRADE" == "true" ]]; then
  INSTALL_FLAGS+=(-d)
fi
if [[ "$USE_STREAMING" != "true" ]]; then
  INSTALL_FLAGS+=(--no-streaming)
fi

echo "[install-apk] Running: adb -s ${SERIAL} install ${INSTALL_FLAGS[*]} ${APK_PATH}"
if ! adb -s "$SERIAL" install "${INSTALL_FLAGS[@]}" "$APK_PATH"; then
  if [[ "$USE_STREAMING" != "true" ]]; then
    echo "[install-apk] --no-streaming install failed; retrying standard adb install..."
    RETRY_FLAGS=(-r)
    if [[ "$ALLOW_DOWNGRADE" == "true" ]]; then
      RETRY_FLAGS+=(-d)
    fi
    adb -s "$SERIAL" install "${RETRY_FLAGS[@]}" "$APK_PATH"
  else
    exit 1
  fi
fi

if [[ "$USB_REVERSE" == "true" ]]; then
  echo "[install-apk] Forwarding backend (8080) and MQTT WS (9003) over USB..."
  adb -s "$SERIAL" reverse tcp:8080 tcp:8080
  adb -s "$SERIAL" reverse tcp:9003 tcp:9003
fi

if [[ "$LAUNCH_APP" == "true" ]]; then
  echo "[install-apk] Launching ${MAIN_ACTIVITY}..."
  adb -s "$SERIAL" shell am start -n "$MAIN_ACTIVITY" >/dev/null
fi

echo "[install-apk] Done! ${PACKAGE_NAME} is ready on ${DEVICE_MODEL} (${SERIAL})."
