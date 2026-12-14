#!/usr/bin/env bash
set -euo pipefail

ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$ANDROID_HOME/platform-tools/adb"

PHONE_SERIAL="${1:-}"
WATCH_SERIAL="${2:-}"

if [[ -z "$PHONE_SERIAL" || -z "$WATCH_SERIAL" ]]; then
  echo "Detecting connected phone and Wear OS emulators..."
  while read -r serial state; do
    [[ "$state" == "device" ]] || continue
    chars="$("$ADB" -s "$serial" shell getprop ro.build.characteristics 2>/dev/null || true)"
    if [[ "$chars" == *"watch"* ]]; then
      WATCH_SERIAL="${WATCH_SERIAL:-$serial}"
    else
      PHONE_SERIAL="${PHONE_SERIAL:-$serial}"
    fi
  done < <("$ADB" devices | tail -n +2)
fi

if [[ -z "$PHONE_SERIAL" || -z "$WATCH_SERIAL" ]]; then
  echo "Error: Both a phone emulator and a Wear OS watch emulator must be running."
  "$ADB" devices
  exit 1
fi

echo "Linking Phone ($PHONE_SERIAL) <-> Pixel Watch 5 ($WATCH_SERIAL)..."
# Standard Wear OS Companion port
"$ADB" -s "$PHONE_SERIAL" forward tcp:5601 tcp:5601 || true
"$ADB" -s "$WATCH_SERIAL" reverse tcp:5601 tcp:5601 || true
# Tracking Wear OS Bluetooth-Bridge socket (phone listens on 5609, watch connects to 127.0.0.1:5609)
"$ADB" -s "$PHONE_SERIAL" forward tcp:5609 tcp:5609
"$ADB" -s "$WATCH_SERIAL" reverse tcp:5609 tcp:5609
# Expose standard HTTP/HTTPS/WS/MQTT ports (80, 443, 8080, 8081, 1883, 8883) to both devices
for port in 80 443 8080 8081 1883 8883; do
  "$ADB" -s "$PHONE_SERIAL" reverse "tcp:$port" "tcp:$port" || true
  "$ADB" -s "$WATCH_SERIAL" reverse "tcp:$port" "tcp:$port" || true
done

echo "Paired successfully!"
echo "  Phone ($PHONE_SERIAL) :5609 -> host :5609 -> Watch ($WATCH_SERIAL) :5609"
echo "  Host ports 80, 443, 8080, 8081, 1883, 8883 reversed to both phone and watch."
