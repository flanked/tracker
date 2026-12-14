const fs = require('fs');
const path = require('path');
const baseConfig = require('./app.json');

function parseRootEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  const values = {};
  if (!fs.existsSync(envPath)) return values;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

module.exports = () => {
  const env = { ...parseRootEnv(), ...process.env };
  const isDev = (env.NODE_ENV || 'development').toLowerCase() === 'development';
  const autoLogin = isDev && String(env.login || '').toLowerCase() === 'true';

  return {
    ...baseConfig,
    expo: {
      ...baseConfig.expo,
      extra: {
        ...(baseConfig.expo.extra || {}),
        apiBaseUrl: env.EXPO_PUBLIC_API_URL || 'http://localhost',
        wsUrl: env.EXPO_PUBLIC_WS_URL || 'ws://localhost/ws',
        mqttWsUrl: env.EXPO_PUBLIC_MQTT_WS_URL || 'ws://localhost/mqtt',
        apiKey: env.EXPO_PUBLIC_API_KEY || '',
        devAutoLogin: autoLogin,
        testUserEmail: autoLogin ? env.TEST_USER_EMAIL || 'test@test.internal' : '',
        testUserPassword: autoLogin ? env.TEST_USER_PASSWORD || 'test@123' : '',
      },
    },
  };
};
