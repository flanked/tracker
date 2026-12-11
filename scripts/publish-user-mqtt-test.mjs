#!/usr/bin/env node
/**
 * Publishes binary 4-byte-integer multitracker MQTT tracking data over the
 * Mosquitto WebSocket endpoint (`wss://127.0.0.1:443/mqtt`) to `usertracking/<userId>`
 * for our current seeded users, mapped into their sample session time ranges.
 *
 * Verifies the Go `mqtt-router` service routes the points by time range into MongoDB
 * using BulkWrite and that they are visible via the backend REST API.
 */

import {
  connectUpstreamMqtt,
  encodeBinaryTrackingPayload,
} from './central-receiver-bridge.mjs';

const API_BASE = (process.env.BACKEND_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const ROUTER_URL = (process.env.MQTT_ROUTER_URL || 'http://127.0.0.1:18090').replace(/\/+$/, '');
const MQTT_WS_URL = process.env.MQTT_WS_URL || 'wss://127.0.0.1:443/mqtt';

const SAMPLE_RUN_SESSION_ID =
  process.env.SAMPLE_RUN_SESSION_ID || '675100000000000000000001';
const SAMPLE_SOCCER_SESSION_ID =
  process.env.SAMPLE_SOCCER_SESSION_ID || '675100000000000000000002';

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, json: text ? JSON.parse(text) : null };
}

async function main() {
  console.log('1) Logging in as test@test.internal & inspecting sample sessions...');
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: {
      email: process.env.TEST_USER_EMAIL || 'test@test.internal',
      password: process.env.TEST_USER_PASSWORD || 'test@123',
    },
  });
  assert(login.ok, `Host login failed: ${JSON.stringify(login.json)}`);
  const hostToken = login.json.token;
  const hostUser = login.json.user;

  const [runDetail, soccerDetail] = await Promise.all([
    api(`/api/v1/sessions/${SAMPLE_RUN_SESSION_ID}`, { token: hostToken }),
    api(`/api/v1/sessions/${SAMPLE_SOCCER_SESSION_ID}`, { token: hostToken }),
  ]);
  assert(runDetail.ok, `Failed loading sample run session: ${JSON.stringify(runDetail.json)}`);
  assert(soccerDetail.ok, `Failed loading sample soccer session: ${JSON.stringify(soccerDetail.json)}`);

  const runSession = runDetail.json.session;
  const soccerSession = soccerDetail.json.session;
  const runStartMs = new Date(runSession.startedAt).getTime();
  const soccerStartMs = new Date(soccerSession.startedAt).getTime();

  // Current users participating in the BMO Field soccer match (Test User, Maya Chen, Liam Patel)
  const soccerUsers = soccerDetail.json.participants.filter((p) => !p.isAnonymousTracker);
  console.log(
    `   Found ${soccerUsers.length} users in sample soccer session: ${soccerUsers.map((u) => `${u.displayName} (${u.userId})`).join(', ')}`,
  );

  const beforeRunCount =
    runDetail.json.tracks.find((t) => t.userId === hostUser.id)?.samples.length ?? 0;
  const beforeSoccerCounts = new Map(
    soccerUsers.map((u) => [
      u.userId,
      soccerDetail.json.tracks.find((t) => t.userId === u.userId)?.samples.length ?? 0,
    ]),
  );

  console.log(`2) Connecting over MQTT WebSocket (${MQTT_WS_URL}) -> Nginx 443 /mqtt -> Mosquitto 9003...`);
  const mqttClient = await connectUpstreamMqtt({
    url: MQTT_WS_URL,
    username: hostUser.id,
    deviceAccessToken: hostToken,
    protocolVersion: 4,
    productionMode: false,
  });
  assert(mqttClient.connAckOk, `MQTT WS connect failed (code=${mqttClient.connAckCode})`);

  // Publish 5 binary usertracking/<userId> points for Test User in the 5K Waterfront Run time range
  const runTopic = `usertracking/${hostUser.id}`;
  for (let i = 0; i < 5; i += 1) {
    const payload = encodeBinaryTrackingPayload(0x01, {
      id: hostUser.id,
      timestampMs: runStartMs + 120_000 + i * 1000,
      latitude: 43.6382 + i * 0.00004,
      longitude: -79.3834 - i * 0.00004,
      altitudeMeters: 78.5 + i * 0.2,
      accuracyMeters: 3.2,
      speedMetersPerSec: 3.4,
    });
    await mqttClient.publish(runTopic, payload, 1);
  }
  console.log(`   Published 5 binary points to ${runTopic} within 5K Run time range.`);

  // Publish 4 binary usertracking/<userId> points for EACH current user in BMO Field Soccer time range
  for (let uIdx = 0; uIdx < soccerUsers.length; uIdx += 1) {
    const participant = soccerUsers[uIdx];
    const topic = `usertracking/${participant.userId}`;
    for (let i = 0; i < 4; i += 1) {
      const payload = encodeBinaryTrackingPayload(0x01, {
        id: participant.userId,
        timestampMs: soccerStartMs + 300_000 + i * 1000,
        latitude: 43.6332 + uIdx * 0.00003 + i * 0.000015,
        longitude: -79.4186 + uIdx * 0.00003 - i * 0.000015,
        altitudeMeters: 85.0,
        accuracyMeters: 2.8,
        speedMetersPerSec: 4.1 + uIdx * 0.3,
      });
      await mqttClient.publish(topic, payload, 1);
    }
    console.log(`   Published 4 binary points to ${topic} (${participant.displayName}) within BMO Soccer time range.`);
  }

  mqttClient.close();

  // Wait briefly for Mosquitto -> Go router delivery, then trigger deterministic flush
  await new Promise((r) => setTimeout(r, 400));
  const flushRes = await fetch(`${ROUTER_URL}/flush`);
  const flushJson = await flushRes.json();
  console.log('3) Go mqtt-router stats after flush:', JSON.stringify(flushJson.stats));

  const [afterRun, afterSoccer] = await Promise.all([
    api(`/api/v1/sessions/${SAMPLE_RUN_SESSION_ID}`, { token: hostToken }),
    api(`/api/v1/sessions/${SAMPLE_SOCCER_SESSION_ID}`, { token: hostToken }),
  ]);

  const afterRunCount =
    afterRun.json.tracks.find((t) => t.userId === hostUser.id)?.samples.length ?? 0;
  assert(
    afterRunCount >= beforeRunCount + 5,
    `Expected >= ${beforeRunCount + 5} samples for ${hostUser.displayName} in 5K Run, got ${afterRunCount}`,
  );

  for (const u of soccerUsers) {
    const prev = beforeSoccerCounts.get(u.userId) ?? 0;
    const next =
      afterSoccer.json.tracks.find((t) => t.userId === u.userId)?.samples.length ?? 0;
    assert(
      next >= prev + 4,
      `Expected >= ${prev + 4} samples for ${u.displayName} in BMO Soccer, got ${next}`,
    );
  }

  console.log('PASS: All binary usertracking/<userId> MQTT points routed into matching sample sessions!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
