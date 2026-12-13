import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import type { UserProfile } from '@tracking/shared';
import { loadConfig, type DevTestUserConfig } from './config.js';
import { AuthService } from './auth/authService.js';
import { MongoTrackingDatabase } from './db/mongo.js';
import { TrackingService } from './services/trackingService.js';
import { DeviceProfileService } from './services/deviceProfileService.js';
import { ShareLinkService } from './services/shareLinkService.js';
import { MockEmailInviteService } from './services/emailInviteService.js';
import { SocialService } from './services/socialService.js';
import { seedSampleSessionsForUser } from './services/sampleSessions.js';
import { RealtimeHub } from './ws/realtimeHub.js';
import { MqttConfigPublisher } from './services/mqttConfigPublisher.js';
import { registerApiRoutes } from './routes/api.js';

async function ensureDevTestUser(
  baseUrl: string,
  user: DevTestUserConfig,
  log: { info: (msg: string) => void; warn: (msg: string) => void },
): Promise<UserProfile | null> {
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });

    if (loginRes.ok) {
      const data = (await loginRes.json()) as {
        token: string;
        user: UserProfile;
      };
      if (
        data.user.firstName !== user.firstName ||
        data.user.lastName !== user.lastName ||
        data.user.gender !== user.gender ||
        data.user.dateOfBirth !== user.dateOfBirth
      ) {
        const patchRes = await fetch(`${baseUrl}/api/v1/auth/profile`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${data.token}`,
          },
          body: JSON.stringify({
            firstName: user.firstName,
            lastName: user.lastName,
            gender: user.gender,
            dateOfBirth: user.dateOfBirth,
          }),
        });
        if (patchRes.ok) {
          const updated = (await patchRes.json()) as { user: UserProfile };
          log.info(`Dev test user verified via backend API: ${user.email}`);
          return updated.user;
        }
      }
      log.info(`Dev test user verified via backend API: ${user.email}`);
      return data.user;
    }

    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user),
    });

    if (regRes.ok) {
      const created = (await regRes.json()) as { user: UserProfile };
      log.info(`Dev test user seeded via backend API: ${user.email}`);
      return created.user;
    } else {
      const errBody = await regRes.text();
      log.warn(`Unable to seed dev test user (${regRes.status}): ${errBody}`);
      return null;
    }
  } catch (err) {
    log.warn(
      `Dev test user check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const app = Fastify({
    logger: {
      level: config.logLevel,
    },
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
  });
  await app.register(websocket, {
    options: {
      handleProtocols(protocols: Set<string>) {
        if (protocols.has('mqtt')) return 'mqtt';
        if (protocols.has('mqttv3.1')) return 'mqttv3.1';
        for (const proto of protocols) {
          if (proto.startsWith('dat_')) return proto;
        }
        return protocols.values().next().value ?? false;
      },
    },
  });

  const mongo = new MongoTrackingDatabase(
    config.mongodbUri,
    config.mongodbDb,
    config.positionTtlSeconds,
  );
  await mongo.connect();
  app.log.info('Connected to MongoDB and verified 2dsphere GIS + session indexes');

  const auth = new AuthService(mongo, config.authSecret, config.superuserEmails);
  const tracking = new TrackingService(mongo, config.publicWebUrl, {
    flushIntervalMs: config.telemetryBatchFlushMs,
    maxBatchSize: config.telemetryBatchMaxSize,
    cacheTtlMs: config.routingCacheTtlMs,
  });
  const deviceProfiles = new DeviceProfileService(mongo);
  const shareLinks = new ShareLinkService(mongo, config.publicWebUrl);
  const emailInvites = new MockEmailInviteService(app.log);
  const social = new SocialService(mongo, emailInvites, config.publicWebUrl);
  const hub = new RealtimeHub();
  const mqttConfigPublisher = new MqttConfigPublisher({
    host: config.mqttBrokerHost,
    port: config.mqttBrokerPort,
    log: app.log,
  });

  registerApiRoutes(app, {
    config,
    auth,
    mongo,
    tracking,
    deviceProfiles,
    shareLinks,
    social,
    hub,
    mqttConfigPublisher,
  });

  // Periodically auto-start due scheduled sessions and auto-complete expired sessions,
  // broadcasting QoS 0 MQTT notifications on `session/<sessionId>/state`
  const scheduleTimer = setInterval(() => {
    void tracking
      .startDueScheduledSessions()
      .then((startedList) => {
        for (const started of startedList) {
          hub.notifySessionStarted(started, 'auto', 'auto');
          mqttConfigPublisher.publishSessionState(started.id, {
            status: 'active',
            timestamp: started.startedAt,
            startedBy: 'auto',
            startedByName: 'auto',
          });
          app.log.info(
            { sessionId: started.id, locationName: started.locationName },
            'Auto-started session at scheduled start time',
          );
        }
      })
      .catch((err) => {
        app.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Scheduled session start-time check failed',
        );
      });

    void tracking
      .stopExpiredScheduledSessions()
      .then((stoppedList) => {
        for (const stopped of stoppedList) {
          hub.notifySessionStopped(stopped, 'scheduled_end');
          mqttConfigPublisher.publishSessionState(stopped.id, {
            status: 'complete',
            timestamp: stopped.endedAt ?? new Date().toISOString(),
            endedBy: 'auto',
            endedByName: 'auto',
          });
          app.log.info(
            { sessionId: stopped.id, locationName: stopped.locationName },
            'Auto-completed session at scheduled end time',
          );
        }
      })
      .catch((err) => {
        app.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Scheduled session end-time check failed',
        );
      });
  }, 5_000);

  const shutdown = async (signal: string) => {
    clearInterval(scheduleTimer);
    app.log.info({ signal }, 'Shutting down tracking backend');
    await mqttConfigPublisher.close();
    await app.close();
    await tracking.shutdownBatcher();
    await mongo.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    port: config.port,
    host: config.host,
  });
  mqttConfigPublisher.start();

  if (config.nodeEnv === 'development' && config.devTestUser) {
    const seededUser = await ensureDevTestUser(
      `http://127.0.0.1:${config.port}`,
      config.devTestUser,
      app.log,
    );
    if (seededUser && config.seedSampleSessions) {
      const summary = await seedSampleSessionsForUser(mongo, seededUser, {
        runSessionId: config.sampleRunSessionId,
        soccerSessionId: config.sampleSoccerSessionId,
      });
      app.log.info(
        `Sample Toronto sessions ready: 5K Run (${summary.runSessionId}, ${summary.runPoints} pts, ${summary.runMeters}m) & BMO Field Soccer (${summary.soccerSessionId}, ${summary.soccerPoints} pts)`,
      );
    }
  }

  // Ensure default superuser (Nate by default via env) exists & superuser group is synced
  if (config.nodeEnv === 'development' && config.defaultSuperuserUser) {
    await ensureDevTestUser(
      `http://127.0.0.1:${config.port}`,
      config.defaultSuperuserUser,
      app.log,
    );
  }
  const suGroup = await auth.ensureSuperuserGroup();
  app.log.info(
    `Superuser group "${suGroup.name}" synced (${suGroup.memberUserIds.length} member(s), env defaults: ${config.superuserEmails.join(', ')})`,
  );
}

main().catch((error) => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
