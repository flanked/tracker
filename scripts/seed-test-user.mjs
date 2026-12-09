#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function parseEnvFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) return result;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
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

function normalizeGender(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'male' || v === 'female' || v === 'other') return v;
  return 'not_specified';
}

async function waitForHealth(baseUrl, retries = 15, delayMs = 1000) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`Backend at ${baseUrl} did not become healthy in time.`);
}

async function main() {
  const force = process.argv.includes('--force');
  const fileEnv = parseEnvFile(path.join(projectRoot, '.env'));
  const env = { ...fileEnv, ...process.env };

  const nodeEnv = (env.NODE_ENV || 'development').toLowerCase();
  if (nodeEnv !== 'development' && !force) {
    console.log(
      `[seed-test-user] Skipping because NODE_ENV=${nodeEnv} (pass --force to override).`,
    );
    return;
  }

  const baseUrl = (
    env.BACKEND_URL ||
    env.EXPO_PUBLIC_API_URL ||
    `http://localhost:${env.PORT || 8080}`
  ).replace(/\/+$/, '');

  const payload = {
    email: (env.TEST_USER_EMAIL || 'test@test.internal').trim(),
    password: env.TEST_USER_PASSWORD || 'test@123',
    firstName: (env.TEST_USER_FIRST_NAME || 'Test').trim(),
    lastName: (env.TEST_USER_LAST_NAME || 'User').trim(),
    gender: normalizeGender(env.TEST_USER_GENDER || 'not_specified'),
    dateOfBirth: (env.TEST_USER_DOB || '1985-06-06').trim(),
  };

  await waitForHealth(baseUrl);

  let authToken = null;
  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: payload.email, password: payload.password }),
  });

  if (loginRes.ok) {
    const body = await loginRes.json();
    authToken = body.token;
    const u = body.user;
    if (
      u.firstName !== payload.firstName ||
      u.lastName !== payload.lastName ||
      u.gender !== payload.gender ||
      u.dateOfBirth !== payload.dateOfBirth
    ) {
      const patchRes = await fetch(`${baseUrl}/api/v1/auth/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${body.token}`,
        },
        body: JSON.stringify({
          firstName: payload.firstName,
          lastName: payload.lastName,
          gender: payload.gender,
          dateOfBirth: payload.dateOfBirth,
        }),
      });
      if (!patchRes.ok) {
        throw new Error(`Failed updating test user profile: ${await patchRes.text()}`);
      }
      const patched = await patchRes.json();
      authToken = patched.token;
      console.log(`[seed-test-user] Updated existing test user profile: ${payload.email}`);
    } else {
      console.log(`[seed-test-user] Test user already exists and matches .env: ${payload.email}`);
    }
  } else {
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!regRes.ok) {
      const body = await regRes.text();
      throw new Error(`Failed to register test user (${regRes.status}): ${body}`);
    }

    const created = await regRes.json();
    authToken = created.token;
    console.log(
      `[seed-test-user] Created test user: ${created.user.displayName} <${created.user.email}> (gender=${created.user.gender}, dob=${created.user.dateOfBirth})`,
    );
  }

  const seedSamples =
    String(env.SEED_SAMPLE_SESSIONS || '').toLowerCase() === 'true';
  if (seedSamples && authToken) {
    const sampleRes = await fetch(`${baseUrl}/api/v1/dev/seed-samples`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: '{}',
    });
    if (!sampleRes.ok) {
      throw new Error(
        `Failed seeding sample sessions (${sampleRes.status}): ${await sampleRes.text()}`,
      );
    }
    const seeded = await sampleRes.json();
    console.log(
      `[seed-test-user] Sample sessions ensured: 5K Waterfront Run (${seeded.runSessionId}, ${seeded.runPoints} pts, ${seeded.runMeters}m) & BMO Field Soccer (${seeded.soccerSessionId}, ${seeded.soccerPoints} pts)`,
    );
  }
}

main().catch((err) => {
  console.error('[seed-test-user] Error:', err.message);
  process.exit(1);
});
