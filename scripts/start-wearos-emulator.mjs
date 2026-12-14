#!/usr/bin/env node
/**
 * Builds the Wear OS Kotlin app, creates (if needed) and launches the emulated
 * Google Pixel Watch 5 (Wear OS 5 ARM64), installs the watch APK, and links the
 * emulated watch to the running emulated phone over ADB Bluetooth-bridge ports
 * (5609 for companion schedule/telemetry bridge + 5601 for Wearable Data Layer).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WEAR_DIR = path.join(ROOT, 'wearos');
const ANDROID_HOME =
  process.env.ANDROID_HOME ||
  path.join(os.homedir(), 'Library', 'Android', 'sdk');
const ADB = path.join(ANDROID_HOME, 'platform-tools', 'adb');
const EMULATOR = path.join(ANDROID_HOME, 'emulator', 'emulator');
const AVDMANAGER = path.join(ANDROID_HOME, 'cmdline-tools', 'latest', 'bin', 'avdmanager');
const SDKMANAGER = path.join(ANDROID_HOME, 'cmdline-tools', 'latest', 'bin', 'sdkmanager');

const WATCH_AVD = process.env.WEAROS_AVD || 'Pixel_Watch_5';
const WEAR_IMAGE =
  process.env.WEAROS_SYSTEM_IMAGE || 'system-images;android-34;android-wear;arm64-v8a';

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    ...opts,
  }).trim();
}

function listDevices() {
  const out = run(ADB, ['devices']);
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.endsWith('\tdevice'))
    .map((l) => l.split('\t')[0]);
}

function getAvdName(serial) {
  try {
    return run(ADB, ['-s', serial, 'emu', 'avd', 'name']).split('\n')[0].trim();
  } catch {
    return '';
  }
}

async function main() {
  console.log(`Using ANDROID_HOME=${ANDROID_HOME}`);

  // 1. Ensure Wear OS AVD exists
  const avds = run(EMULATOR, ['-list-avds']).split('\n').map((s) => s.trim()).filter(Boolean);
  if (!avds.includes(WATCH_AVD)) {
    console.log(`Installing Wear OS system image ${WEAR_IMAGE} (if not already installed)...`);
    execFileSync(SDKMANAGER, [WEAR_IMAGE], { stdio: 'inherit' });
    console.log(`Creating AVD ${WATCH_AVD} (wearos_large_round)...`);
    execFileSync(
      AVDMANAGER,
      ['create', 'avd', '-n', WATCH_AVD, '-k', WEAR_IMAGE, '-d', 'wearos_large_round', '--force'],
      { input: 'no\n', stdio: ['pipe', 'inherit', 'inherit'] },
    );
  }

  // 2. Build Wear OS APK if missing or --build passed
  const apkPath = path.join(WEAR_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  if (!fs.existsSync(apkPath) || process.argv.includes('--build')) {
    console.log('Building Wear OS debug APK...');
    execFileSync(path.join(WEAR_DIR, 'gradlew'), ['assembleDebug', '--no-daemon'], {
      cwd: WEAR_DIR,
      stdio: 'inherit',
      env: { ...process.env, ANDROID_HOME },
    });
  }

  // 3. Find or launch Pixel_Watch_5 emulator
  let devices = listDevices();
  let watchSerial = devices.find((d) => getAvdName(d) === WATCH_AVD);
  if (!watchSerial) {
    console.log(`Starting ${WATCH_AVD} emulator...`);
    const child = spawn(EMULATOR, ['-avd', WATCH_AVD, '-gpu', 'auto'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    for (let i = 0; i < 90; i += 1) {
      await new Promise((r) => setTimeout(r, 2000));
      devices = listDevices();
      watchSerial = devices.find((d) => getAvdName(d) === WATCH_AVD);
      if (watchSerial) {
        try {
          const booted = run(ADB, ['-s', watchSerial, 'shell', 'getprop', 'sys.boot_completed']);
          if (booted === '1') break;
        } catch {
          // Still booting
        }
      }
    }
  }

  if (!watchSerial) {
    throw new Error(`Timed out waiting for ${WATCH_AVD} to boot.`);
  }
  console.log(`Watch emulator ready: ${watchSerial}`);

  // 4. Pair with running phone emulator over ADB BT-bridge ports (5609 + 5601)
  const phoneSerial = listDevices().find((d) => d !== watchSerial);
  const stdPorts = [80, 443, 8080, 1883, 8883];
  if (phoneSerial) {
    console.log(`Linking phone (${phoneSerial}) <-> watch (${watchSerial})...`);
    run(ADB, ['-s', phoneSerial, 'forward', 'tcp:5609', 'tcp:5609']);
    run(ADB, ['-s', watchSerial, 'reverse', 'tcp:5609', 'tcp:5609']);
    run(ADB, ['-s', phoneSerial, 'forward', 'tcp:5601', 'tcp:5601']);
    run(ADB, ['-s', watchSerial, 'reverse', 'tcp:5601', 'tcp:5601']);
    for (const p of stdPorts) {
      try { run(ADB, ['-s', phoneSerial, 'reverse', `tcp:${p}`, `tcp:${p}`]); } catch {}
      try { run(ADB, ['-s', watchSerial, 'reverse', `tcp:${p}`, `tcp:${p}`]); } catch {}
    }
  } else {
    console.log('No phone emulator detected; exposing standard host ports (80, 443, 8080, 1883, 8883) directly to watch.');
    for (const p of stdPorts) {
      try { run(ADB, ['-s', watchSerial, 'reverse', `tcp:${p}`, `tcp:${p}`]); } catch {}
    }
  }

  // 5. Install and launch Wear OS app
  console.log(`Installing ${apkPath} on ${watchSerial}...`);
  execFileSync(ADB, ['-s', watchSerial, 'install', '-r', apkPath], { stdio: 'inherit' });
  run(ADB, ['-s', watchSerial, 'shell', 'pm', 'grant', 'com.tracking.mobile', 'android.permission.ACCESS_FINE_LOCATION']);
  run(ADB, ['-s', watchSerial, 'shell', 'pm', 'grant', 'com.tracking.mobile', 'android.permission.ACCESS_COARSE_LOCATION']);
  run(ADB, ['-s', watchSerial, 'shell', 'am', 'start', '-n', 'com.tracking.mobile/com.tracking.wearos.MainActivity']);
  console.log('Wear OS Tracking Watch app launched!');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
