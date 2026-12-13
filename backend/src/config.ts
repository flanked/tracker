import { normalizeGender, type UserGender } from '@tracking/shared';

export interface DevTestUserConfig {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  gender: UserGender;
  dateOfBirth: string;
}

export interface AppConfig {
  nodeEnv: string;
  productionMode: boolean;
  port: number;
  mqttBrokerHost: string;
  mqttBrokerPort: number;
  host: string;
  corsOrigin: string;
  logLevel: string;
  mongodbUri: string;
  mongodbDb: string;
  positionTtlSeconds: number;
  telemetryBatchFlushMs: number;
  telemetryBatchMaxSize: number;
  routingCacheTtlMs: number;
  apiKey: string;
  authSecret: string;
  publicWebUrl: string;
  superuserEmails: string[];
  defaultSuperuserUser: DevTestUserConfig | null;
  devTestUser: DevTestUserConfig | null;
  seedSampleSessions: boolean;
  sampleRunSessionId: string;
  sampleSoccerSessionId: string;
}

export function loadConfig(): AppConfig {
  const port = Number.parseInt(process.env.PORT ?? '8080', 10);
  const mqttBrokerPort = Number.parseInt(
    process.env.MQTT_BROKER_PORT ?? process.env.MQTT_PORT ?? '1883',
    10,
  );
  const positionTtlSeconds = Number.parseInt(
    process.env.POSITION_TTL_SECONDS ?? '2592000',
    10,
  );
  const telemetryBatchFlushMs = Number.parseInt(
    process.env.TELEMETRY_BATCH_FLUSH_MS ?? '150',
    10,
  );
  const telemetryBatchMaxSize = Number.parseInt(
    process.env.TELEMETRY_BATCH_MAX_SIZE ?? '500',
    10,
  );
  const routingCacheTtlMs = Number.parseInt(
    process.env.ROUTING_CACHE_TTL_MS ?? '5000',
    10,
  );
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const rawProdFlag = process.env.PRODUCTION_MODE ?? process.env.TRACKING_PRODUCTION;
  const productionMode =
    rawProdFlag !== undefined
      ? rawProdFlag.toLowerCase() === 'true' || rawProdFlag === '1'
      : nodeEnv === 'production';

  const rawSuperuserEmails =
    process.env.SUPERUSER_EMAILS ??
    process.env.DEFAULT_SUPERUSER_EMAIL ??
    'nate@test.internal';
  const superuserEmails = Array.from(
    new Set(
      rawSuperuserEmails
        .split(/[,\s]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@')),
    ),
  );

  const defaultSuEmail =
    process.env.DEFAULT_SUPERUSER_EMAIL?.trim() || 'nate@test.internal';
  const defaultSuPassword =
    process.env.DEFAULT_SUPERUSER_PASSWORD ?? 'nate@123';
  const defaultSuperuserUser: DevTestUserConfig | null =
    defaultSuEmail && defaultSuPassword
      ? {
          email: defaultSuEmail,
          password: defaultSuPassword,
          firstName: process.env.DEFAULT_SUPERUSER_FIRST_NAME?.trim() || 'Nate',
          lastName: process.env.DEFAULT_SUPERUSER_LAST_NAME?.trim() || 'Cumpson',
          gender: normalizeGender(process.env.DEFAULT_SUPERUSER_GENDER ?? 'male'),
          dateOfBirth: process.env.DEFAULT_SUPERUSER_DOB?.trim() || '1988-05-12',
        }
      : null;

  const testEmail = process.env.TEST_USER_EMAIL?.trim();
  const testPassword = process.env.TEST_USER_PASSWORD;
  const devTestUser: DevTestUserConfig | null =
    testEmail && testPassword
      ? {
          email: testEmail,
          password: testPassword,
          firstName: process.env.TEST_USER_FIRST_NAME?.trim() || 'Test',
          lastName: process.env.TEST_USER_LAST_NAME?.trim() || 'User',
          gender: normalizeGender(process.env.TEST_USER_GENDER ?? 'not_specified'),
          dateOfBirth: process.env.TEST_USER_DOB?.trim() || '1985-06-06',
        }
      : null;

  return {
    nodeEnv,
    productionMode,
    port: Number.isFinite(port) ? port : 8080,
    mqttBrokerHost: process.env.MQTT_BROKER_HOST ?? 'mosquitto',
    mqttBrokerPort: Number.isFinite(mqttBrokerPort) ? mqttBrokerPort : 1883,
    host: process.env.HOST ?? '0.0.0.0',
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    mongodbUri: process.env.MONGODB_URI ?? 'mongodb://localhost:27017/tracking',
    mongodbDb: process.env.MONGODB_DB ?? 'tracking',
    positionTtlSeconds: Number.isFinite(positionTtlSeconds) ? positionTtlSeconds : 2592000,
    telemetryBatchFlushMs: Number.isFinite(telemetryBatchFlushMs)
      ? telemetryBatchFlushMs
      : 150,
    telemetryBatchMaxSize: Number.isFinite(telemetryBatchMaxSize)
      ? telemetryBatchMaxSize
      : 500,
    routingCacheTtlMs: Number.isFinite(routingCacheTtlMs) ? routingCacheTtlMs : 5000,
    apiKey: process.env.API_KEY ?? '',
    authSecret: process.env.AUTH_SECRET ?? 'dev-tracking-secret-change-me',
    publicWebUrl: (process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
    superuserEmails,
    defaultSuperuserUser,
    devTestUser,
    seedSampleSessions:
      String(process.env.SEED_SAMPLE_SESSIONS ?? '').toLowerCase() === 'true',
    sampleRunSessionId:
      process.env.SAMPLE_RUN_SESSION_ID?.trim() || '675100000000000000000001',
    sampleSoccerSessionId:
      process.env.SAMPLE_SOCCER_SESSION_ID?.trim() || '675100000000000000000002',
  };
}
