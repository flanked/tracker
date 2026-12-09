const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '..');

function syncRootEnvToMobile() {
  const envPath = path.resolve(monorepoRoot, '.env');
  const parsed = {};
  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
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
      parsed[key] = val;
    }
  }

  const merged = { ...parsed, ...process.env };
  const isDev = (merged.NODE_ENV || 'development').toLowerCase() === 'development';
  const autoLogin = isDev && String(merged.login || '').toLowerCase() === 'true';

  const generated = {
    apiBaseUrl: merged.EXPO_PUBLIC_API_URL || 'http://localhost:8080',
    wsUrl: merged.EXPO_PUBLIC_WS_URL || 'ws://localhost:8080/ws',
    apiKey: merged.EXPO_PUBLIC_API_KEY || '',
    devAutoLogin: autoLogin,
    testUserEmail: autoLogin ? merged.TEST_USER_EMAIL || 'test@test.internal' : '',
    testUserPassword: autoLogin ? merged.TEST_USER_PASSWORD || 'test@123' : '',
  };

  const outPath = path.resolve(projectRoot, 'src/config/devEnv.generated.json');
  fs.writeFileSync(outPath, JSON.stringify(generated, null, 2) + '\n', 'utf8');
}

syncRootEnvToMobile();

const config = getDefaultConfig(projectRoot);
config.watchFolders = [monorepoRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];
config.resolver.disableHierarchicalLookup = false;

module.exports = config;
