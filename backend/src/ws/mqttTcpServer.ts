import net from 'node:net';
import type { DeviceMqttBridge } from './deviceMqttBridge.js';

/**
 * Dedicated TCP MQTT listener on port 1883.
 *
 * Nginx terminates TLS on port 8883 (`stream` module) and proxies the decrypted
 * TCP MQTT stream directly to this server on port 1883, where MQTT 3.1.1 / 5.0
 * packets (including CONNECT username=userId and password=DAT) are parsed and
 * routed to attached user sessions.
 */
export class MqttTcpServer {
  private server: net.Server | null = null;

  constructor(
    private readonly listenHost: string,
    private readonly listenPort: number,
    private readonly bridge: DeviceMqttBridge,
    private readonly log: {
      info: (obj: unknown, msg?: string) => void;
      warn: (obj: unknown, msg?: string) => void;
    },
  ) {}

  async start(): Promise<void> {
    if (this.server) return;
    const server = net.createServer((socket) => {
      this.bridge.handleRawMqttSocket(socket);
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.listenPort, this.listenHost, () => {
        server.off('error', reject);
        this.log.info(
          { host: this.listenHost, port: this.listenPort },
          'MQTT TCP server listening on port 1883 for TLS-proxied Nginx 8883 traffic',
        );
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
    });
  }
}
