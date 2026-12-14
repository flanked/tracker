import Constants from 'expo-constants';
import devEnv from './devEnv.generated.json';

export interface EndpointConfig {
  apiBaseUrl: string;
  wsUrl: string;
  mqttWsUrl?: string;
  apiKey: string;
}

export interface DevAutoLoginConfig {
  enabled: boolean;
  email: string;
  password: string;
}

interface ExtraConfig {
  apiBaseUrl?: string;
  wsUrl?: string;
  mqttWsUrl?: string;
  apiKey?: string;
  devAutoLogin?: boolean;
  testUserEmail?: string;
  testUserPassword?: string;
  productionMode?: boolean;
}

const extra = (Constants.expoConfig?.extra ?? {}) as ExtraConfig;

/**
 * True only when the APK/bundle was explicitly built with `--production` / `PRODUCTION_MODE=true`.
 * Outside of production, the app allows configuring and persisting a custom local backend IP/host.
 */
export const IS_PRODUCTION_BUILD: boolean = Boolean(
  (devEnv as { productionMode?: boolean }).productionMode ?? extra.productionMode,
);

export const DEFAULT_ENDPOINT_CONFIG: EndpointConfig = {
  apiBaseUrl: devEnv.apiBaseUrl || extra.apiBaseUrl || 'http://localhost',
  wsUrl: devEnv.wsUrl || extra.wsUrl || 'ws://localhost/ws',
  mqttWsUrl:
    (devEnv as { mqttWsUrl?: string }).mqttWsUrl ||
    extra.mqttWsUrl ||
    'ws://localhost/mqtt',
  apiKey: devEnv.apiKey || extra.apiKey || '',
};

export const DEV_AUTO_LOGIN_CONFIG: DevAutoLoginConfig = {
  enabled: Boolean(devEnv.devAutoLogin ?? extra.devAutoLogin),
  email: devEnv.testUserEmail || extra.testUserEmail || '',
  password: devEnv.testUserPassword || extra.testUserPassword || '',
};

/**
 * Builds a complete EndpointConfig (REST API, WebSocket, and MQTT-over-WS URLs)
 * from a bare IP address (e.g. `192.168.1.50`), `host:port`, or full HTTP/HTTPS URL.
 * Uses port 80 (`http`/`ws`) and port 443 (`https`/`wss`) through Nginx by default.
 */
export function buildEndpointConfigFromHost(
  rawInput: string,
  defaultPort = '80',
  existingApiKey = '',
): EndpointConfig {
  const trimmed = rawInput.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ...DEFAULT_ENDPOINT_CONFIG, apiKey: existingApiKey };
  }

  let apiBaseUrl: string;
  if (/^https?:\/\//i.test(trimmed)) {
    apiBaseUrl = trimmed;
  } else if (trimmed.includes(':')) {
    apiBaseUrl = `http://${trimmed}`;
  } else if (defaultPort === '80' || !defaultPort) {
    apiBaseUrl = `http://${trimmed}`;
  } else if (defaultPort === '443') {
    apiBaseUrl = `https://${trimmed}`;
  } else {
    apiBaseUrl = `http://${trimmed}:${defaultPort}`;
  }

  const isHttps = apiBaseUrl.toLowerCase().startsWith('https://');
  const wsUrl = isHttps
    ? `${apiBaseUrl.replace(/^https:\/\//i, 'wss://')}/ws`
    : `${apiBaseUrl.replace(/^http:\/\//i, 'ws://')}/ws`;

  const hostMatch = /^https?:\/\/([^/:]+)/i.exec(apiBaseUrl);
  const hostname = hostMatch?.[1] || 'localhost';
  const mqttWsUrl = isHttps
    ? `${apiBaseUrl.replace(/^https:\/\//i, 'wss://')}/mqtt`
    : `ws://${hostname}/mqtt`;

  return {
    apiBaseUrl,
    wsUrl,
    mqttWsUrl,
    apiKey: existingApiKey,
  };
}

/**
 * Extracts a friendly IP / host[:port] value from a stored `apiBaseUrl`
 * so the Backend IP input stays concise and easy to edit.
 */
export function extractBackendHostDisplay(apiBaseUrl: string): string {
  const trimmed = apiBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith('https://')) {
    return trimmed;
  }
  const match = /^http:\/\/([^/]+)$/i.exec(trimmed);
  if (!match) return trimmed;
  const hostPort = match[1];
  if (hostPort.endsWith(':80')) return hostPort.slice(0, -3);
  if (hostPort.endsWith(':8080')) return hostPort.slice(0, -5);
  return hostPort;
}
