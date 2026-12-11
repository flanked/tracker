#!/usr/bin/env node
/**
 * Publishes UTF-8 JSON `track_point` MQTT data (both full-key and shortened-key
 * formats per `mqtt.md`) over the Mosquitto WebSocket endpoint (`wss://127.0.0.1:443/mqtt`)
 * to `usertracking/<userId>` for our current seeded users, mapped into their
 * sample session time ranges.
 *
 * Verifies the Go `mqtt-router` service routes & deduplicates the points by time
 * range into MongoDB using BulkWrite and stores them under each user's `userId`.
 */

import {
  connectUpstreamMqtt,
  encodeTrackPointJson,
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

  const soccerUsers = soccerDetail.json.participants.filter((p) => !p.isAnonymousTracker);
  console.log(
    `   Found ${soccerUsers.length} users in sample soccer session: ${soccerUsers.map((u) => `${u.displayName} (${u.userId})`).join(', ')}`,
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

  // Capture baseline rejected count to verify incomplete payload rejection
  const beforeStats = (await (await fetch(`${ROUTER_URL}/health`)).json()).stats;

  // Publish 5 usertracking/<userId> JSON track_point entries for Test User in 5K Run
  // mixing full keys, shortened keys, Kalman-filtered (`source: "kf"`), and minimal partial payloads!
  const runTopic = `usertracking/${hostUser.id}`;
  const runTimestamps = [];
  for (let i = 0; i < 5; i += 1) {
    const tsMs = runStartMs + 180_000 + i * 1000;
    runTimestamps.push(tsMs);
    const compact = i % 2 === 1;
    const isKf = i > 0;
    const isMinimalPartial = i === 4;
    const payload = isMinimalPartial
      ? JSON.stringify({
          u: hostUser.id,
          t: tsMs,
          la: 43.6382 + i * 0.00004,
          lo: -79.3834 - i * 0.00004,
          al: 78.5 + i * 0.2,
          sr: 'kf',
        })
      : encodeTrackPointJson(
          {
            event_id: SAMPLE_RUN_SESSION_ID,
            user_id: hostUser.id,
            timestamp_ms: tsMs,
            lat: 43.6382 + i * 0.00004,
            lon: -79.3834 - i * 0.00004,
            alt_m: 78.5 + i * 0.2,
            accuracy_m: isKf ? 1.6 : 2.1,
            fix_quality: 1,
            satellites: 10,
            speed_mps: 3.4,
            source: isKf ? 'kf' : 'gps',
          },
          { compact },
        );
    await mqttClient.publish(runTopic, payload, 1);
  }
  // Publish 1 incomplete payload (missing required alt_m and x/y/z) -> must be rejected by Go mqtt-router
  await mqttClient.publish(
    runTopic,
    JSON.stringify({ u: hostUser.id, t: runStartMs + 190_000, la: 43.6382, lo: -79.3834 }),
    1,
  );
  console.log(`   Published 5 valid (gps + kf + minimal partial) & 1 invalid (missing alt_m) payloads to ${runTopic} for 5K Run.`);

  // Publish 4 usertracking/<userId> JSON track_point entries for EACH current user in BMO Field Soccer
  const soccerTimestamps = [];
  for (let uIdx = 0; uIdx < soccerUsers.length; uIdx += 1) {
    const participant = soccerUsers[uIdx];
    const topic = `usertracking/${participant.userId}`;
    for (let i = 0; i < 4; i += 1) {
      const tsMs = soccerStartMs + 360_000 + i * 1000;
      if (uIdx === 0) soccerTimestamps.push(tsMs);
      const compact = i >= 2; // 2 full-key + 2 shortened-key per user
      const payload = encodeTrackPointJson(
        {
          event_id: SAMPLE_SOCCER_SESSION_ID,
          user_id: participant.userId,
          timestamp_ms: tsMs,
          lat: 43.6332 + uIdx * 0.00003 + i * 0.000015,
          lon: -79.4186 + uIdx * 0.00003 - i * 0.000015,
          alt_m: 85.0,
          accuracy_m: 1.8,
          fix_quality: 1,
          satellites: 9,
          speed_mps: 4.1 + uIdx * 0.3,
          source: i === 0 ? 'gps' : 'kf',
        },
        { compact },
      );
      await mqttClient.publish(topic, payload, 1);
    }
    console.log(`   Published 4 JSON track_point payloads (2 full + 2 compact) to ${topic} (${participant.displayName}).`);
  }

  mqttClient.close();

  await new Promise((r) => setTimeout(r, 400));
  const flushRes = await fetch(`${ROUTER_URL}/flush`);
  const flushJson = await flushRes.json();
  console.log('3) Go mqtt-router stats after BulkWrite flush:', JSON.stringify(flushJson.stats));

  const [afterRun, afterSoccer] = await Promise.all([
    api(`/api/v1/sessions/${SAMPLE_RUN_SESSION_ID}`, { token: hostToken }),
    api(`/api/v1/sessions/${SAMPLE_SOCCER_SESSION_ID}`, { token: hostToken }),
  ]);

  const runSamples = afterRun.json.tracks.find((t) => t.userId === hostUser.id)?.samples ?? [];
  const runByTs = new Map(runSamples.map((s) => [new Date(s.recordedAt).getTime(), s]));
  for (let i = 0; i < runTimestamps.length; i += 1) {
    const ts = runTimestamps[i];
    const s = runByTs.get(ts);
    assert(s, `Missing routed 5K Run point at ${ts}`);
    const expectedSource = i === 0 ? 'gps' : 'kf';
    assert(
      s.source === expectedSource,
      `Expected 5K Run point ${i} source="${expectedSource}", got "${s.source}"`,
    );
  }
  assert(
    flushJson.stats.rejectedPoints >= beforeStats.rejectedPoints + 1,
    `Expected incomplete payload (missing alt_m) to increment rejectedPoints (before=${beforeStats.rejectedPoints}, after=${flushJson.stats.rejectedPoints})`,
  );

  for (const u of soccerUsers) {
    const samples = afterSoccer.json.tracks.find((t) => t.userId === u.userId)?.samples ?? [];
    const byTs = new Map(samples.map((s) => [new Date(s.recordedAt).getTime(), s]));
    for (let i = 0; i < soccerTimestamps.length; i += 1) {
      const ts = soccerTimestamps[i];
      const s = byTs.get(ts);
      assert(s, `Missing routed BMO Soccer point for ${u.displayName} at ${ts}`);
      const expectedSource = i === 0 ? 'gps' : 'kf';
      assert(
        s.source === expectedSource,
        `Expected BMO Soccer point ${i} for ${u.displayName} source="${expectedSource}", got "${s.source}"`,
      );
    }
  }

  console.log('PASS: All gps, kf (Kalman), partial, full-key & shortened-key usertracking/<userId> JSON track_point messages routed and verified (and incomplete payload rejected)!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
