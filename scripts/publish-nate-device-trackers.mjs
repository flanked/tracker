#!/usr/bin/env node
/**
 * Registers/uses the "Nate" user (`nate@test.internal`), attaches a registered
 * Device Profile to our sample sessions (`5K Waterfront Run` & `BMO Field Soccer`),
 * verifies backend -> Mosquitto device config publishing (`deviceconfig/<deviceId>`),
 * and streams 3 unique tracker IDs (`DCA6321F4E01`, `DCA6321F4E02`, `DCA6321F4E03`)
 * simultaneously to `devicetracking/<deviceProfileId>` over `mqtts://127.0.0.1:8883`
 * using the `multitracking/mqtt.md` UTF-8 JSON `track_point` format (both full keys
 * and shortened keys!).
 *
 * All 3 trackers emit timestamps mapped directly into the sample sessions' time
 * ranges with slightly varying GPS locations strictly within 10 meters of each other.
 */

import {
  connectUpstreamMqtt,
  encodeTrackPointJson,
} from './central-receiver-bridge.mjs';

const API_BASE = (process.env.BACKEND_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const ROUTER_URL = (process.env.MQTT_ROUTER_URL || 'http://127.0.0.1:18090').replace(/\/+$/, '');
const MQTTS_URL = process.env.MQTTS_URL || 'mqtts://127.0.0.1:8883';

const SAMPLE_RUN_SESSION_ID =
  process.env.SAMPLE_RUN_SESSION_ID || '675100000000000000000001';
const SAMPLE_SOCCER_SESSION_ID =
  process.env.SAMPLE_SOCCER_SESSION_ID || '675100000000000000000002';

const NATE_EMAIL = process.env.NATE_EMAIL || 'nate@test.internal';
const NATE_PASSWORD = process.env.NATE_PASSWORD || 'nate@123';
const DEVICE_PROFILE_NAME = 'Nate Field Multitracker Gateway';
const TRACKER_IDS = ['DCA6321F4E01', 'DCA6321F4E02', 'DCA6321F4E03'];

// Deterministic meter offsets (East, North) strictly within 10 meters of each other:
//   DCA6321F4E01: (0m, 0m)
//   DCA6321F4E02: (+4.5m E, +2.5m N) -> 5.15m from #1
//   DCA6321F4E03: (-3.0m E, +4.0m N) -> 5.00m from #1, 7.65m from #2 (all pairwise < 10m!)
const TRACKER_OFFSETS_METERS = [
  { eastM: 0.0, northM: 0.0, altDeltaM: 0.0, rssi: -58 },
  { eastM: 4.5, northM: 2.5, altDeltaM: 0.4, rssi: -61 },
  { eastM: -3.0, northM: 4.0, altDeltaM: -0.3, rssi: -64 },
];

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function offsetLatLonMeters(lat, lon, eastMeters, northMeters) {
  const dLat = northMeters / 111_320;
  const dLon = eastMeters / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6_371_000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

async function ensureNateUser() {
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email: NATE_EMAIL, password: NATE_PASSWORD },
  });
  if (login.ok) return login.json;

  const reg = await api('/api/v1/auth/register', {
    method: 'POST',
    body: {
      email: NATE_EMAIL,
      password: NATE_PASSWORD,
      firstName: 'Nate',
      lastName: 'Cumpson',
      gender: 'male',
      dateOfBirth: '1988-05-12',
    },
  });
  assert(reg.ok, `Failed registering Nate user: ${JSON.stringify(reg.json)}`);
  return reg.json;
}

async function main() {
  console.log('1) Ensuring Nate user & host test user are authenticated...');
  const nateAuth = await ensureNateUser();
  const nateToken = nateAuth.token;
  const nateUser = nateAuth.user;
  console.log(`   Nate user ready: ${nateUser.displayName} (UID=${nateUser.id}, ${nateUser.email})`);

  const hostLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    body: {
      email: process.env.TEST_USER_EMAIL || 'test@test.internal',
      password: process.env.TEST_USER_PASSWORD || 'test@123',
    },
  });
  assert(hostLogin.ok, 'Host test@test.internal login failed');
  const hostToken = hostLogin.json.token;

  console.log('2) Ensuring Nate has a registered Device Profile with an active DAT...');
  const listRes = await api('/api/v1/device-profiles', { token: nateToken });
  assert(listRes.ok, 'Failed listing Nate device profiles');
  let profile = listRes.json.profiles.find((p) => p.name === DEVICE_PROFILE_NAME);
  let deviceAccessToken = '';
  if (!profile) {
    const created = await api('/api/v1/device-profiles', {
      method: 'POST',
      token: nateToken,
      body: {
        name: DEVICE_PROFILE_NAME,
        description: 'Attached 3-tracker field gateway matching multitracking/mqtt.md',
      },
    });
    assert(created.status === 201, `Create profile failed: ${JSON.stringify(created.json)}`);
    profile = created.json.profile;
    deviceAccessToken = created.json.deviceAccessToken;
  } else {
    const rotated = await api(`/api/v1/device-profiles/${profile.id}/regenerate-token`, {
      method: 'POST',
      token: nateToken,
      body: {},
    });
    assert(rotated.ok, `Regenerate DAT failed: ${JSON.stringify(rotated.json)}`);
    profile = rotated.json.profile;
    deviceAccessToken = rotated.json.deviceAccessToken;
  }
  console.log(
    `   Device Profile ready: id=${profile.id}, publish=${profile.trackingTopic}, config=${profile.configTopic}`,
  );

  console.log('3) Ensuring Nate is invited/joined & device profile is attached to both sample sessions...');
  for (const sessionId of [SAMPLE_RUN_SESSION_ID, SAMPLE_SOCCER_SESSION_ID]) {
    const inv = await api(`/api/v1/sessions/${sessionId}/invite`, {
      method: 'POST',
      token: hostToken,
      body: { emails: [NATE_EMAIL] },
    });
    if (inv.ok && inv.json.session.inviteToken) {
      await api('/api/v1/events/join', {
        method: 'POST',
        token: nateToken,
        body: { inviteToken: inv.json.session.inviteToken },
      });
    } else {
      await api('/api/v1/events/join', {
        method: 'POST',
        token: nateToken,
        body: { sessionId },
      });
    }

    const attach = await api(`/api/v1/sessions/${sessionId}/device-profiles`, {
      method: 'POST',
      token: nateToken,
      body: { deviceProfileId: profile.id },
    });
    assert(
      attach.ok && attach.json.session.deviceProfileIds.includes(profile.id),
      `Failed attaching Nate device to session ${sessionId}: ${JSON.stringify(attach.json)}`,
    );
  }
  console.log('   Attached Nate device profile to 5K Waterfront Run & BMO Field Soccer sessions.');

  console.log(`4) Connecting Nate device over ${MQTTS_URL} (Nginx 8883 TLS -> Mosquitto 1883)...`);
  const mqttClient = await connectUpstreamMqtt({
    url: MQTTS_URL,
    username: nateUser.id,
    deviceAccessToken,
    protocolVersion: 4,
    productionMode: false,
  });
  assert(mqttClient.connAckOk, `MQTTS connect failed (code=${mqttClient.connAckCode})`);

  console.log(`5) Testing backend -> Mosquitto device config push on ${profile.configTopic}...`);
  await mqttClient.subscribe(profile.configTopic, 1);
  const pushRes = await api(`/api/v1/device-profiles/${profile.id}/config`, {
    method: 'POST',
    token: nateToken,
    body: {
      config: {
        sampleRateHz: 1,
        compactKeys: true,
        activeTrackers: TRACKER_IDS,
        mode: 'track_point_json',
      },
      retain: true,
    },
  });
  assert(pushRes.ok && pushRes.json.published, `Device config push failed: ${JSON.stringify(pushRes.json)}`);
  let receivedConfigMsg = null;
  let parsedConfig = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const msg = await mqttClient.nextPublishMessage(5000);
    const parsed = JSON.parse(msg.payload.toString('utf8'));
    if (parsed.event === 'device_config') {
      receivedConfigMsg = msg;
      parsedConfig = parsed;
      break;
    }
  }
  assert(
    receivedConfigMsg &&
      receivedConfigMsg.topic === profile.configTopic &&
      parsedConfig.deviceId === profile.id &&
      parsedConfig.config?.mode === 'track_point_json',
    `Did not receive expected device_config message on ${profile.configTopic}`,
  );
  console.log(`   PASS: Device received config push on ${receivedConfigMsg.topic}`);

  const [runDetail, soccerDetail] = await Promise.all([
    api(`/api/v1/sessions/${SAMPLE_RUN_SESSION_ID}`, { token: hostToken }),
    api(`/api/v1/sessions/${SAMPLE_SOCCER_SESSION_ID}`, { token: hostToken }),
  ]);

  const targets = [
    {
      name: '5K Waterfront Run',
      eventLabel: 'evt-waterfront-5k-2026',
      session: runDetail.json.session,
      waypoints: [
        { lat: 43.6382, lon: -79.3834, alt: 78.0 },
        { lat: 43.6385, lon: -79.3842, alt: 78.4 },
        { lat: 43.6389, lon: -79.3851, alt: 78.9 },
        { lat: 43.6392, lon: -79.3860, alt: 79.1 },
        { lat: 43.6396, lon: -79.3869, alt: 79.5 },
        { lat: 43.6399, lon: -79.3878, alt: 79.8 },
        { lat: 43.6403, lon: -79.3886, alt: 80.1 },
        { lat: 43.6407, lon: -79.3894, alt: 80.3 },
      ],
    },
    {
      name: 'BMO Field Soccer Match',
      eventLabel: 'evt-bmo-soccer-2026',
      session: soccerDetail.json.session,
      waypoints: [
        { lat: 43.63310, lon: -79.41860, alt: 85.0 },
        { lat: 43.63322, lon: -79.41852, alt: 85.1 },
        { lat: 43.63335, lon: -79.41845, alt: 85.0 },
        { lat: 43.63342, lon: -79.41858, alt: 85.2 },
        { lat: 43.63328, lon: -79.41870, alt: 85.1 },
        { lat: 43.63315, lon: -79.41864, alt: 85.0 },
        { lat: 43.63305, lon: -79.41855, alt: 84.9 },
        { lat: 43.63318, lon: -79.41848, alt: 85.0 },
      ],
    },
  ];

  console.log(`6) Publishing 3 unique trackers (${TRACKER_IDS.join(', ')}) simultaneously to ${profile.trackingTopic} (full + shortened JSON keys)...`);
  let totalPublished = 0;

  for (const target of targets) {
    const startMs = new Date(target.session.startedAt).getTime();
    const endMs = target.session.endedAt
      ? new Date(target.session.endedAt).getTime()
      : startMs + 1_800_000;
    const spanMs = Math.max(60_000, endMs - startMs);

    for (let step = 0; step < target.waypoints.length; step += 1) {
      const wp = target.waypoints[step];
      const tsMs = Math.round(startMs + ((step + 1) / (target.waypoints.length + 1)) * spanMs);

      const coordsAtStep = TRACKER_IDS.map((trackerId, idx) => {
        const off = TRACKER_OFFSETS_METERS[idx];
        const jitterE = Math.sin(step * 1.3 + idx * 2.1) * 0.6;
        const jitterN = Math.cos(step * 1.1 + idx * 1.7) * 0.6;
        const pt = offsetLatLonMeters(wp.lat, wp.lon, off.eastM + jitterE, off.northM + jitterN);
        return { trackerId, ...pt, alt: wp.alt + off.altDeltaM, rssi: off.rssi };
      });

      for (let a = 0; a < coordsAtStep.length; a += 1) {
        for (let b = a + 1; b < coordsAtStep.length; b += 1) {
          const dist = haversineMeters(
            coordsAtStep[a].lat,
            coordsAtStep[a].lon,
            coordsAtStep[b].lat,
            coordsAtStep[b].lon,
          );
          assert(dist < 10.0, `Trackers ${a} & ${b} exceeded 10m spacing: ${dist.toFixed(2)}m`);
        }
      }

      // Alternate full-key and shortened-key JSON payloads to exercise both formats
      const compact = step % 2 === 1;
      for (const c of coordsAtStep) {
        const payload = encodeTrackPointJson(
          {
            event_id: target.eventLabel,
            device_id: c.trackerId,
            timestamp_ms: tsMs,
            lat: c.lat,
            lon: c.lon,
            alt_m: c.alt,
            accuracy_m: 1.8,
            fix_quality: 1,
            satellites: 9,
            speed_mps: 3.8,
            rssi: c.rssi,
            receiver_id: 'receiver-north',
            source: 'ble',
            received_at_ms: tsMs + 45,
            seen_by: ['receiver-north', 'receiver-south'],
          },
          { compact },
        );
        await mqttClient.publish(profile.trackingTopic, payload, 1);
        totalPublished += 1;
      }
    }
    console.log(
      `   Published ${target.waypoints.length * TRACKER_IDS.length} JSON track_point entries (3 trackers x ${target.waypoints.length} timestamps, <10m spread) for ${target.name}.`,
    );
  }

  // Also publish 3 minimal partial local 3D (x, y, z) UWB points for UWB-TAG-01 into BMO Field Soccer
  const soccerStartMs = new Date(soccerDetail.json.session.startedAt).getTime();
  const uwbTrackerId = 'UWB-TAG-01';
  for (let i = 0; i < 3; i += 1) {
    const uwbPayload = JSON.stringify({
      d: uwbTrackerId,
      t: soccerStartMs + 240_000 + i * 1000,
      x: 12.5 + i * 2.1,
      y: 8.2 + i * 1.4,
      z: 1.3 + i * 0.05,
      sr: 'uwb',
    });
    await mqttClient.publish(profile.trackingTopic, uwbPayload, 1);
    totalPublished += 1;
  }
  console.log(`   Published 3 minimal local 3D (x, y, z) UWB payloads for ${uwbTrackerId} into BMO Field Soccer Match.`);

  mqttClient.close();

  await new Promise((r) => setTimeout(r, 400));
  const flushRes = await fetch(`${ROUTER_URL}/flush`);
  const flushJson = await flushRes.json();
  console.log('7) Go mqtt-router stats after BulkWrite flush:', JSON.stringify(flushJson.stats));

  for (const target of targets) {
    const after = await api(`/api/v1/sessions/${target.session.id}`, { token: hostToken });
    const foundTrackers = after.json.tracks
      .filter((t) => TRACKER_IDS.includes(t.trackerId))
      .map((t) => `${t.trackerId}(${t.samples.length} pts)`)
      .sort();
    assert(
      foundTrackers.length === TRACKER_IDS.length,
      `Expected all 3 Nate trackers in ${target.name}, found: ${JSON.stringify(foundTrackers)}`,
    );
    console.log(`   PASS [${target.name}]: ${foundTrackers.join(', ')}`);
  }

  const soccerAfter = await api(`/api/v1/sessions/${SAMPLE_SOCCER_SESSION_ID}`, { token: hostToken });
  const uwbTrack = soccerAfter.json.tracks.find((t) => t.trackerId === uwbTrackerId);
  assert(
    uwbTrack && uwbTrack.samples.length >= 3,
    `Expected ${uwbTrackerId} local 3D UWB track with >= 3 samples in BMO Field Soccer`,
  );
  const firstUwb = uwbTrack.samples[0];
  assert(
    firstUwb.source === 'uwb' &&
      typeof firstUwb.x === 'number' &&
      typeof firstUwb.y === 'number' &&
      typeof firstUwb.z === 'number' &&
      !firstUwb.location,
    `Expected UWB sample to store source="uwb" and x/y/z without GeoJSON location: ${JSON.stringify(firstUwb)}`,
  );
  console.log(
    `   PASS [UWB Local 3D]: ${uwbTrackerId}(${uwbTrack.samples.length} pts, source=${firstUwb.source}, x=${firstUwb.x}, y=${firstUwb.y}, z=${firstUwb.z})`,
  );

  console.log(`\nALL CHECKS PASSED! Total ${totalPublished} JSON track_point entries (full, compact, and local 3D UWB x/y/z) routed via Mosquitto + Go mqtt-router into both sample sessions.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
