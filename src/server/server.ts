import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { App } from './app.ts';
import type { Config } from './config.ts';

export interface RunningServer {
  port: number;
  /** Stops accepting connections and closes idle ones; resolves when the server has closed. */
  close(): Promise<void>;
}

/**
 * Starts the HTTP(S) listener for `app`. With `config.tls` the app serves HTTPS itself (TLS 1.2+):
 * in production the gateway proxies to it over HTTPS on the home LAN, so plaintext never crosses
 * that hop. Without TLS (development only; `loadConfig` forbids it in production) it serves HTTP.
 */
export function startServer(app: App, config: Config): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    const options = config.tls
      ? {
          createServer: createHttpsServer,
          serverOptions: {
            cert: readFileSync(config.tls.certFile),
            key: readFileSync(config.tls.keyFile),
            minVersion: 'TLSv1.2' as const,
          },
        }
      : { createServer: createHttpServer };

    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host, ...options } as Parameters<typeof serve>[0], (info) => {
      resolve({
        port: (info as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            // Don't wait on keep-alive connections that have nothing in flight.
            (server as { closeIdleConnections?: () => void }).closeIdleConnections?.();
          }),
      });
    });
    // Slow-client limits: without them a client that connects and never reads ties up memory and a file handle for as long as it likes.
    // The numbers are generous for a household app (a 14 MB model on a bad mobile link still finishes well within them).
    const limited = server as import('node:http').Server;
    limited.maxConnections = 256;
    limited.requestTimeout = 60_000;
    limited.headersTimeout = 30_000;
    limited.setTimeout(120_000); // a socket with no traffic in either direction for 2 minutes is closed
    server.once('error', reject);
  });
}
