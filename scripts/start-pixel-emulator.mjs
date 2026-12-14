#!/usr/bin/env node
/**
 * Creates (if not existing) and starts an emulated Google Pixel phone
 * (`Pixel_11_Pro` by default), forwards standard backend/WebSocket/MQTT ports
 * (80, 443, 8080, 8081, 1883, 8883), installs & launches the Tracking mobile app,
 * and pairs it with the emulated Wear OS watch (`Pixel_Watch_5`, starting or
 * creating the watch emulator too unless `--phone-only` is passed).
 *
 * Usage:
 *   npm run android:emulator                  # Boot/create Pixel phone + Wear OS watch & pair
 *   npm run android:emulator -- --phone-only  # Boot/create Pixel phone only (pairs if watch is running)
 *   npm run android:emulator -- --build       # Force rebuild & reinstall mobile debug APK
 *   npm run android:emulator -- --release     # Build/install standalone release APK (no Metro needed)
 *   npm run android:emulator -- --cold-boot   # Boot AVDs with -no-snapshot-load
 *   npm run android:emulator -- --avd <name>  # Custom phone AVD name
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MOBILE_DIR = path.join(ROOT, 'mobile');
const ANDROID_HOME =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  path.join(os.homedir(), 'Library', 'Android', 'sdk');
const ADB = path.join(ANDROID_HOME, 'platform-tools', 'adb');
const EMULATOR = path.join(ANDROID_HOME, 'emulator', 'emulator');
const AVDMANAGER = path.join(ANDROID_HOME, 'cmdline-tools', 'latest', 'bin', 'avdmanager');
const SDKMANAGER = path.join(ANDROID_HOME, 'cmdline-tools', 'latest', 'bin', 'sdkmanager');

const DEFAULT_ABI = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
const DEFAULT_PHONE_IMAGE =
  process.env.PIXEL_SYSTEM_IMAGE || `system-images;android-35;google_apis;${DEFAULT_ABI}`;

function parseArgs(argv) {
  const opts = {
    avdName: process.env.PIXEL_PHONE_AVD || 'Pixel_11_Pro',
    systemImage: DEFAULT_PHONE_IMAGE,
    phoneOnly: false,
    build: false,
    release: false,
    coldBoot: false,
    noLaunch: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--avd' && argv[i + 1]) {
      opts.avdName = argv[++i];
    } else if (arg === '--image' && argv[i + 1]) {
      opts.systemImage = argv[++i];
    } else if (arg === '--phone-only' || arg === '--no-watch') {
      opts.phoneOnly = true;
    } else if (arg === '--build') {
      opts.build = true;
    } else if (arg === '--release') {
      opts.release = true;
    } else if (arg === '--cold-boot') {
      opts.coldBoot = true;
    } else if (arg === '--no-launch') {
      opts.noLaunch = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    }
  }
  return opts;
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    ...opts,
  }).trim();
}

function runIgnoreError(cmd, args) {
  try {
    return run(cmd, args);
  } catch {
    return '';
  }
}

function listConnectedDevices() {
  const out = runIgnoreError(ADB, ['devices']);
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.endsWith('\tdevice'))
    .map((l) => l.split('\t')[0]);
}

function getAvdName(serial) {
  const out = runIgnoreError(ADB, ['-s', serial, 'emu', 'avd', 'name']);
  return out.split('\n')[0]?.trim() || '';
}

function isWatchDevice(serial) {
  const chars = runIgnoreError(ADB, ['-s', serial, 'shell', 'getprop', 'ro.build.characteristics']);
  return chars.includes('watch');
}

function pickPixelDeviceProfile() {
  const raw = runIgnoreError(AVDMANAGER, ['list', 'device', '-c']);
  const available = new Set(raw.split('\n').map((l) => l.trim()).filter(Boolean));
  const preferred = [
    'pixel_9_pro',
    'pixel_9',
    'pixel_8_pro',
    'pixel_8',
    'pixel_7_pro',
    'pixel_7',
    'pixel_6_pro',
    'pixel_6',
    'pixel',
  ];
  for (const id of preferred) {
    if (available.has(id)) return id;
  }
  return 'pixel';
}

function ensurePhoneAvdExists(avdName, systemImage) {
  const avds = runIgnoreError(EMULATOR, ['-list-avds'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  if (avds.includes(avdName)) {
    console.log(`[pixel-emu] Found existing AVD: ${avdName}`);
    return;
  }

  console.log(`[pixel-emu] AVD "${avdName}" not found — ensuring system image ${systemImage}...`);
  execFileSync(SDKMANAGER, [systemImage], {
    stdio: 'inherit',
    env: { ...process.env, ANDROID_HOME },
  });

  const deviceProfile = pickPixelDeviceProfile();
  console.log(`[pixel-emu] Creating Pixel phone AVD "${avdName}" (profile: ${deviceProfile})...`);
  execFileSync(
    AVDMANAGER,
    [
      'create',
      'avd',
      '-n',
      avdName,
      '-k',
      systemImage,
      '-d',
      deviceProfile,
      '--force',
    ],
    {
      input: 'no\n',
      stdio: ['pipe', 'inherit', 'inherit'],
      env: { ...process.env, ANDROID_HOME },
    },
  );
}

async function ensurePhoneBooted(avdName, coldBoot) {
  const findRunningPhone = () => {
    const devices = listConnectedDevices();
    return (
      devices.find((d) => getAvdName(d) === avdName) ||
      devices.find((d) => d.startsWith('emulator-') && !isWatchDevice(d))
    );
  };

  let phoneSerial = findRunningPhone();
  if (phoneSerial) {
    console.log(`[pixel-emu] Phone emulator already running: ${phoneSerial} (${getAvdName(phoneSerial) || avdName})`);
    return phoneSerial;
  }

  console.log(`[pixel-emu] Launching ${avdName} emulator...`);
  const emuArgs = ['-avd', avdName, '-gpu', 'auto'];
  if (coldBoot) emuArgs.push('-no-snapshot-load');

  const child = spawn(EMULATOR, emuArgs, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ANDROID_HOME },
  });
  child.unref();

  for (let i = 0; i < 120; i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    phoneSerial = findRunningPhone();
    if (phoneSerial) {
      const booted = runIgnoreError(ADB, ['-s', phoneSerial, 'shell', 'getprop', 'sys.boot_completed']);
      if (booted === '1') {
        // Give PackageManager a brief moment to settle after boot_completed
        await new Promise((r) => setTimeout(r, 2000));
        console.log(`[pixel-emu] Phone emulator booted: ${phoneSerial}`);
        return phoneSerial;
      }
    }
  }

  throw new Error(`Timed out waiting for phone emulator "${avdName}" to finish booting.`);
}

function forwardStandardPorts(serial) {
  const ports = [80, 443, 8080, 8081, 1883, 8883];
  for (const port of ports) {
    runIgnoreError(ADB, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]);
  }
  console.log(`[pixel-emu] Reversed host ports ${ports.join(', ')} -> ${serial}`);
}

function resolveMobileApk(preferRelease) {
  const candidates = preferRelease
    ? [
        path.join(ROOT, 'dist', 'tracking-android-release.apk'),
        path.join(MOBILE_DIR, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
      ]
    : [
        path.join(MOBILE_DIR, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
        path.join(ROOT, 'dist', 'tracking-android-debug.apk'),
        path.join(ROOT, 'dist', 'tracking-android-release.apk'),
      ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function ensureMobileAppInstalledAndLaunched(phoneSerial, opts) {
  const installedPkgs = runIgnoreError(ADB, ['-s', phoneSerial, 'shell', 'pm', 'list', 'packages', 'com.tracking.mobile']);
  const isInstalled = installedPkgs.includes('package:com.tracking.mobile');

  let apkPath = resolveMobileApk(opts.release);
  if (opts.build || (!isInstalled && !apkPath)) {
    const buildArgs = [
      path.join(ROOT, 'scripts', 'build-android-apk.mjs'),
      opts.release ? '--release' : '--debug',
      '--api-url',
      'http://localhost',
    ];
    console.log(`[pixel-emu] Building mobile Android APK (${opts.release ? 'release' : 'debug'})...`);
    execFileSync(process.execPath, buildArgs, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ANDROID_HOME },
    });
    apkPath = resolveMobileApk(opts.release);
  }

  if (apkPath && (opts.build || !isInstalled)) {
    console.log(`[pixel-emu] Installing ${path.basename(apkPath)} on ${phoneSerial}...`);
    execFileSync(ADB, ['-s', phoneSerial, 'install', '-r', apkPath], { stdio: 'inherit' });
  }

  const perms = [
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.BLUETOOTH_SCAN',
    'android.permission.BLUETOOTH_CONNECT',
    'android.permission.POST_NOTIFICATIONS',
  ];
  for (const perm of perms) {
    runIgnoreError(ADB, ['-s', phoneSerial, 'shell', 'pm', 'grant', 'com.tracking.mobile', perm]);
  }

  if (!opts.noLaunch) {
    console.log(`[pixel-emu] Launching Tracking mobile app on ${phoneSerial}...`);
    runIgnoreError(ADB, ['-s', phoneSerial, 'shell', 'am', 'start', '-n', 'com.tracking.mobile/.MainActivity']);
  }
}

function pairPhoneAndWatch(phoneSerial, watchSerial) {
  console.log(`[pixel-emu] Pairing Phone (${phoneSerial}) <-> Wear OS Watch (${watchSerial})...`);
  // Standard Wear OS Companion port (5601) + Tracking Bluetooth-Bridge port (5609)
  runIgnoreError(ADB, ['-s', phoneSerial, 'forward', 'tcp:5601', 'tcp:5601']);
  runIgnoreError(ADB, ['-s', watchSerial, 'reverse', 'tcp:5601', 'tcp:5601']);
  runIgnoreError(ADB, ['-s', phoneSerial, 'forward', 'tcp:5609', 'tcp:5609']);
  runIgnoreError(ADB, ['-s', watchSerial, 'reverse', 'tcp:5609', 'tcp:5609']);
  forwardStandardPorts(phoneSerial);
  forwardStandardPorts(watchSerial);
  console.log(`[pixel-emu] Paired successfully!`);
  console.log(`  Phone (${phoneSerial}) :5609 <-> Watch (${watchSerial}) :5609 (Tracking BT bridge)`);
  console.log(`  Phone (${phoneSerial}) :5601 <-> Watch (${watchSerial}) :5601 (Wearable Data Layer)`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`
Start (or create if missing) an emulated Google Pixel phone and pair it with Wear OS.

Usage:
  node scripts/start-pixel-emulator.mjs [options]

Options:
  --avd <name>     Phone AVD name (default: Pixel_11_Pro, or $PIXEL_PHONE_AVD)
  --image <pkg>    Android system image if creating AVD (default: ${DEFAULT_PHONE_IMAGE})
  --phone-only     Start/create Pixel phone only (still pairs if watch is already running)
  --build          Force rebuild and reinstall the mobile APK
  --release        Use/build standalone release APK (no Metro bundler needed)
  --cold-boot      Boot emulator with -no-snapshot-load
  --no-launch      Do not auto-launch the app after booting/pairing
  -h, --help       Show this help
`);
    return;
  }

  if (!fs.existsSync(ADB) || !fs.existsSync(EMULATOR)) {
    throw new Error(
      `Android SDK tools not found under ANDROID_HOME=${ANDROID_HOME}. Set ANDROID_HOME first.`,
    );
  }

  console.log(`[pixel-emu] Using ANDROID_HOME=${ANDROID_HOME}`);

  // 1. Ensure Pixel phone AVD exists and boot it
  ensurePhoneAvdExists(opts.avdName, opts.systemImage);
  const phoneSerial = await ensurePhoneBooted(opts.avdName, opts.coldBoot);

  // 2. Forward standard ports & ensure mobile app is installed/launched
  forwardStandardPorts(phoneSerial);
  ensureMobileAppInstalledAndLaunched(phoneSerial, opts);

  // 3. Pair with Wear OS emulator (starting/creating Pixel_Watch_5 unless --phone-only)
  let watchSerial = listConnectedDevices().find((d) => d !== phoneSerial && isWatchDevice(d));
  if (!watchSerial && !opts.phoneOnly) {
    console.log('[pixel-emu] Starting / creating Wear OS emulator (Pixel_Watch_5) to pair...');
    const wearArgs = [path.join(ROOT, 'scripts', 'start-wearos-emulator.mjs')];
    if (opts.build) wearArgs.push('--build');
    execFileSync(process.execPath, wearArgs, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ANDROID_HOME },
    });
    watchSerial = listConnectedDevices().find((d) => d !== phoneSerial && isWatchDevice(d));
  }

  if (watchSerial) {
    pairPhoneAndWatch(phoneSerial, watchSerial);
  } else {
    console.log('[pixel-emu] No Wear OS emulator running (--phone-only). Run `npm run wearos:emulator` anytime to pair.');
  }

  console.log('\n[pixel-emu] Ready! Emulator(s) running and connected to localhost ports 80/443/1883/8883.');
}

main().catch((err) => {
  console.error(`[pixel-emu] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
