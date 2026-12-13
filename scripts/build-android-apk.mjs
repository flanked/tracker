#!/usr/bin/env node
/**
 * Builds a standalone installable Android APK for testing on a physical phone.
 *
 * Usage:
 *   npm run build:android:apk                    # Standalone release APK using .env backend URL
 *   npm run build:android:apk:lan                # Standalone release APK pointed at this Mac's LAN IP (:8080)
 *   node scripts/build-android-apk.mjs --api-url http://192.168.1.50:8080
 *   node scripts/build-android-apk.mjs --lan --autologin --install
 *   node scripts/build-android-apk.mjs --debug
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const mobileDir = path.join(projectRoot, 'mobile');
const androidDir = path.join(mobileDir, 'android');

function parseEnvFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) return result;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function detectLanIp() {
  const ifaces = os.networkInterfaces();
  // Prefer Wi-Fi / primary Ethernet interfaces on macOS (en0, en1)
  const preferredOrder = ['en0', 'en1', ...Object.keys(ifaces)];
  const seen = new Set();
  for (const name of preferredOrder) {
    if (seen.has(name)) continue;
    seen.add(name);
    const entries = ifaces[name] || [];
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return entry.address;
      }
    }
  }
  return null;
}

function deriveWsUrl(apiUrl) {
  const trimmed = apiUrl.replace(/\/+$/, '');
  if (trimmed.startsWith('https://')) {
    return `${trimmed.replace(/^https:\/\//, 'wss://')}/ws`;
  }
  if (trimmed.startsWith('http://')) {
    return `${trimmed.replace(/^http:\/\//, 'ws://')}/ws`;
  }
  return `${trimmed}/ws`;
}

function parseArgs(argv) {
  const opts = {
    variant: 'release',
    useLan: false,
    production: false,
    apiUrl: null,
    wsUrl: null,
    autologin: null, // boolean | null (null = false for release, env default for debug)
    install: false,
    outPath: null,
    clean: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--debug') opts.variant = 'debug';
    else if (arg === '--release') opts.variant = 'release';
    else if (arg === '--lan') opts.useLan = true;
    else if (arg === '--production') opts.production = true;
    else if (arg === '--autologin') opts.autologin = true;
    else if (arg === '--no-autologin') opts.autologin = false;
    else if (arg === '--install') opts.install = true;
    else if (arg === '--clean') opts.clean = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--api-url' && argv[i + 1]) opts.apiUrl = argv[++i];
    else if (arg === '--ws-url' && argv[i + 1]) opts.wsUrl = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outPath = argv[++i];
    else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  return opts;
}

function resolveJavaHome(env) {
  if (env.JAVA_HOME && fs.existsSync(env.JAVA_HOME)) return env.JAVA_HOME;
  const candidates = [
    '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
    '/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
    '/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return env.JAVA_HOME || '';
}

function resolveAndroidHome(env) {
  if (env.ANDROID_HOME && fs.existsSync(env.ANDROID_HOME)) return env.ANDROID_HOME;
  if (env.ANDROID_SDK_ROOT && fs.existsSync(env.ANDROID_SDK_ROOT)) {
    return env.ANDROID_SDK_ROOT;
  }
  const macDefault = path.join(os.homedir(), 'Library/Android/sdk');
  if (fs.existsSync(macDefault)) return macDefault;
  const linuxDefault = path.join(os.homedir(), 'Android/Sdk');
  if (fs.existsSync(linuxDefault)) return linuxDefault;
  return '';
}

function runOrFail(cmd, args, options = {}) {
  console.log(`\n[build-android-apk] Running: ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    ...options,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`Command failed with exit code ${res.status}: ${cmd} ${args.join(' ')}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`
Build a standalone installable Android APK for the Tracking mobile app.

Options:
  --release              Build standalone release APK with embedded JS bundle (default)
  --debug                Build debug APK (requires Metro bundler)
  --lan                  Auto-detect this computer's LAN IPv4 address for API/WS URLs
  --production           Lock APK to production backend (hides custom local IP input)
  --api-url <url>        Explicit backend API URL (e.g. http://192.168.1.25:8080)
  --ws-url <url>         Explicit WebSocket URL (auto-derived from --api-url if omitted)
  --autologin            Bake dev test-user auto-login into the APK
  --no-autologin         Disable dev auto-login in the APK (default for --release)
  --clean                Run Gradle clean before assembling APK
  --install              Install the generated APK onto a connected phone via adb
  --out <path>           Custom output APK file path
`);
    return;
  }

  const fileEnv = parseEnvFile(path.join(projectRoot, '.env'));
  const port = fileEnv.PORT || process.env.PORT || '8080';

  let apiBaseUrl = opts.apiUrl || process.env.EXPO_PUBLIC_API_URL || fileEnv.EXPO_PUBLIC_API_URL || `http://localhost:${port}`;
  let wsUrl = opts.wsUrl || process.env.EXPO_PUBLIC_WS_URL || fileEnv.EXPO_PUBLIC_WS_URL || deriveWsUrl(apiBaseUrl);

  if (opts.useLan && !opts.apiUrl) {
    const lanIp = detectLanIp();
    if (!lanIp) {
      throw new Error('Could not detect a non-loopback LAN IPv4 address. Pass --api-url <url> explicitly.');
    }
    apiBaseUrl = `http://${lanIp}:${port}`;
    wsUrl = opts.wsUrl || `ws://${lanIp}:${port}/ws`;
  } else if (opts.apiUrl && !opts.wsUrl) {
    wsUrl = deriveWsUrl(opts.apiUrl);
  }

  const autoLoginEnabled =
    opts.autologin !== null
      ? opts.autologin
      : opts.variant === 'debug'
        ? String(fileEnv.login || '').toLowerCase() === 'true'
        : false;

  const javaHome = resolveJavaHome(process.env);
  const androidHome = resolveAndroidHome(process.env);
  if (!androidHome) {
    throw new Error('Android SDK not found. Set ANDROID_HOME to your Android SDK directory.');
  }

  const pathParts = [
    javaHome ? path.join(javaHome, 'bin') : '',
    path.join(androidHome, 'platform-tools'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    process.env.PATH || '',
  ].filter(Boolean);

  const buildEnv = {
    ...process.env,
    PATH: pathParts.join(path.delimiter),
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
    NODE_ENV: autoLoginEnabled ? 'development' : 'production',
    EXPO_PUBLIC_API_URL: apiBaseUrl,
    EXPO_PUBLIC_WS_URL: wsUrl,
    EXPO_PUBLIC_API_KEY:
      process.env.EXPO_PUBLIC_API_KEY || fileEnv.EXPO_PUBLIC_API_KEY || '',
    login: autoLoginEnabled ? 'true' : 'false',
    TEST_USER_EMAIL: fileEnv.TEST_USER_EMAIL || 'test@test.internal',
    TEST_USER_PASSWORD: fileEnv.TEST_USER_PASSWORD || 'test@123',
  };

  const isProductionBuild =
    opts.production ||
    String(process.env.PRODUCTION_MODE || '').toLowerCase() === 'true';

  const mqttWsPort = fileEnv.MQTT_WS_PORT || process.env.MQTT_WS_PORT || '9003';
  const hostMatch = /^https?:\/\/([^/:]+)/i.exec(apiBaseUrl);
  const derivedMqttWsUrl = apiBaseUrl.startsWith('https://')
    ? `${apiBaseUrl.replace(/^https:\/\//i, 'wss://')}/mqtt`
    : `ws://${hostMatch?.[1] || 'localhost'}:${mqttWsPort}/mqtt`;

  console.log('============================================================');
  console.log(' Tracking Android APK Builder');
  console.log('============================================================');
  console.log(` Variant      : ${opts.variant}`);
  console.log(` Production   : ${isProductionBuild ? 'yes (locked backend)' : 'no (custom backend IP enabled)'}`);
  console.log(` API URL      : ${apiBaseUrl}`);
  console.log(` WS URL       : ${wsUrl}`);
  console.log(` MQTT WS URL  : ${derivedMqttWsUrl}`);
  console.log(` Auto-Login   : ${autoLoginEnabled ? 'enabled' : 'disabled'}`);
  console.log(` JAVA_HOME    : ${javaHome || '(system default)'}`);
  console.log(` ANDROID_HOME : ${androidHome}`);
  console.log('============================================================');

  // 1. Build shared package so latest TypeScript contracts are compiled
  runOrFail('npm', ['--workspace=shared', 'run', 'build'], {
    cwd: projectRoot,
    env: buildEnv,
  });

  // 2. Write mobile/src/config/devEnv.generated.json matching this build's target URLs
  const generatedEnv = {
    apiBaseUrl,
    wsUrl,
    mqttWsUrl: derivedMqttWsUrl,
    apiKey: buildEnv.EXPO_PUBLIC_API_KEY,
    productionMode: isProductionBuild,
    devAutoLogin: autoLoginEnabled,
    testUserEmail: autoLoginEnabled ? buildEnv.TEST_USER_EMAIL : '',
    testUserPassword: autoLoginEnabled ? buildEnv.TEST_USER_PASSWORD : '',
  };
  const devEnvOutPath = path.join(mobileDir, 'src/config/devEnv.generated.json');
  const previousDevEnv = fs.existsSync(devEnvOutPath)
    ? fs.readFileSync(devEnvOutPath, 'utf8')
    : null;
  fs.writeFileSync(devEnvOutPath, JSON.stringify(generatedEnv, null, 2) + '\n', 'utf8');
  console.log(`[build-android-apk] Wrote ${path.relative(projectRoot, devEnvOutPath)}`);

  try {
    // 3. Ensure Gradle project exists (prebuild if android/ was cleaned)
    if (!fs.existsSync(path.join(androidDir, 'gradlew'))) {
      runOrFail('npx', ['expo', 'prebuild', '--platform', 'android'], {
        cwd: mobileDir,
        env: buildEnv,
      });
    }

    // 4. Assemble APK via Gradle
    const gradleTask = opts.variant === 'release' ? 'assembleRelease' : 'assembleDebug';
    const gradleArgs = opts.clean ? ['clean', gradleTask] : [gradleTask];
    runOrFail('./gradlew', gradleArgs, {
      cwd: androidDir,
      env: buildEnv,
    });
  } finally {
    // Restore previous devEnv.generated.json so local emulator/Metro settings stay untouched
    if (previousDevEnv !== null) {
      fs.writeFileSync(devEnvOutPath, previousDevEnv, 'utf8');
    }
  }

  // 5. Copy APK to a convenient dist/ path
  const builtApkPath = path.join(
    androidDir,
    'app/build/outputs/apk',
    opts.variant,
    `app-${opts.variant}.apk`,
  );
  if (!fs.existsSync(builtApkPath)) {
    throw new Error(`Expected APK was not found at ${builtApkPath}`);
  }

  const outApkPath = opts.outPath
    ? path.resolve(projectRoot, opts.outPath)
    : path.join(projectRoot, 'dist', `tracking-android-${opts.variant}.apk`);
  fs.mkdirSync(path.dirname(outApkPath), { recursive: true });
  fs.copyFileSync(builtApkPath, outApkPath);

  const stat = fs.statSync(outApkPath);
  const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(outApkPath))
    .digest('hex');

  console.log('\n============================================================');
  console.log(' Android APK Ready!');
  console.log('============================================================');
  console.log(` File   : ${outApkPath}`);
  console.log(` Size   : ${sizeMb} MB`);
  console.log(` SHA256 : ${sha256}`);
  console.log('');
  console.log(' Install on your Android phone:');
  console.log('   1) Copy the APK file to your phone (USB, AirDrop/Drive, email) and tap it to install');
  console.log(`   2) Or via USB debugging: adb install -r "${outApkPath}"`);
  console.log('   Note: You can also change the backend Server URL anytime inside the app\'s Settings screen.');
  console.log('============================================================');

  if (opts.install) {
    runOrFail('adb', ['install', '-r', outApkPath], {
      cwd: projectRoot,
      env: buildEnv,
    });
    console.log('[build-android-apk] Installed onto connected Android device.');
  }
}

try {
  main();
} catch (err) {
  console.error(`\n[build-android-apk] Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
