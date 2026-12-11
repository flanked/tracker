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
}

const extra = (Constants.expoConfig?.extra ?? {}) as ExtraConfig;

export const DEFAULT_ENDPOINT_CONFIG: EndpointConfig = {
  apiBaseUrl: devEnv.apiBaseUrl || extra.apiBaseUrl || 'http://localhost:8080',
  wsUrl: devEnv.wsUrl || extra.wsUrl || 'ws://localhost:8080/ws',
  mqttWsUrl: (devEnv as { mqttWsUrl?: string }).mqttWsUrl || extra.mqttWsUrl || '',
  apiKey: devEnv.apiKey || extra.apiKey || '',
};

export const DEV_AUTO_LOGIN_CONFIG: DevAutoLoginConfig = {
  enabled: Boolean(devEnv.devAutoLogin ?? extra.devAutoLogin),
  email: devEnv.testUserEmail || extra.testUserEmail || '',
  password: devEnv.testUserPassword || extra.testUserPassword || '',
};
