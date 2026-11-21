import {randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer, type Server} from 'node:http';
import {BlockList} from 'node:net';
import {networkInterfaces} from 'node:os';
import path from 'node:path';
import type {Workshop} from './world-workshop.ts';

export type WorldMode = 'local' | 'lan';
export type WorldLinks = {localUrl: string; lanUrls: string[]};
type Network = {address: string; cidr: string};
type RequestScope = {port: number; networks: readonly Network[]};

const LOOPBACK = '127.0.0.1';
const privateIPv4 = new BlockList();
for (const [address, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]] as const) {
  privateIPv4.addSubnet(address, prefix);
}

function lanNetworks(): Network[] {
  return Object.values(networkInterfaces()).flatMap(entries => entries ?? []).flatMap(entry =>
    entry.family === 'IPv4' && !entry.internal && entry.cidr && privateIPv4.check(entry.address)
      ? [{address: entry.address, cidr: entry.cidr}]
      : []);
}

/** Limit HTTP to loopback and directly reachable private IPv4 networks, with a literal host header. */
export function allowWorldRequest({port, networks}: RequestScope, host: string | undefined, peer: string | undefined): boolean {
  if (peer === LOOPBACK && (host === `${LOOPBACK}:${port}` || host === `localhost:${port}`)) return true;
  if (!peer || !privateIPv4.check(peer)) return false;
  const network = networks.find(entry => host === `${entry.address}:${port}`);
  if (!network) return false;
  const subnet = new BlockList();
  const [address, prefix] = network.cidr.split('/');
  subnet.addSubnet(address, Number(prefix));
  return subnet.check(peer);
}

const ASSETS = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/workshop.js', 'workshop.js', 'text/javascript; charset=utf-8'],
  ['/workshop-art.js', 'workshop-art.js', 'text/javascript; charset=utf-8'],
  ['/story.js', 'story.js', 'text/javascript; charset=utf-8'],
  ['/atlas.js', 'atlas.js', 'text/javascript; charset=utf-8'],
  ['/assets/sprites.png', 'assets/sprites.png', 'image/png'],
  ['/assets/fonts/PressStart2P-Regular.ttf', 'assets/fonts/PressStart2P-Regular.ttf', 'font/ttf'],
] as const;

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function hasKey(header: string | undefined, key: Buffer): boolean {
  if (header?.length !== key.length) return false;
  const value = Buffer.from(header);
  return value.length === key.length && timingSafeEqual(value, key);
}

type Running = {server: Server; mode: WorldMode; links: WorldLinks};

/** One listener per Pi runtime. Serialize starts and stops so mode changes revoke the old key. */
export class WorldServer {
  private readonly assetsDir: string;
  private running?: Running;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(assetsDir: string) { this.assetsDir = assetsDir; }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.then(action);
    this.pending = next.catch(() => undefined);
    return next;
  }

  start(mode: WorldMode, snapshot: () => Promise<Workshop>): Promise<WorldLinks> {
    return this.enqueue(async () => {
      if (this.running?.mode === mode) return this.running.links;
      const networks = mode === 'lan' ? lanNetworks() : [];
      if (mode === 'lan' && !networks.length) throw new Error('No private IPv4 LAN address found. Use /dave-world soft-open for this machine.');
      await this.stop();
      const assets = new Map<string, {body: Buffer; type: string}>(await Promise.all(ASSETS.map(async ([url, file, type]) =>
        [url, {body: await readFile(path.join(this.assetsDir, file)), type}] as const)));
      const token = randomBytes(24).toString('base64url');
      const key = Buffer.from(`Bearer ${token}`);
      const scope: RequestScope = {port: 0, networks};
      let cached: {until: number; data: Promise<string>} | undefined;

      const server = createServer({requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192}, async (req, res) => {
        const send = (code: number, body: string | Buffer, type = 'text/plain; charset=utf-8') => {
          if (res.destroyed) return;
          res.writeHead(code, {...HEADERS, 'Content-Type': type});
          res.end(body);
        };
        if (!allowWorldRequest(scope, req.headers.host, req.socket.remoteAddress)) return send(403, 'Workshop is unavailable from this address.');
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return send(405, 'Only GET is supported.');
        }
        if (req.url === '/api/workshop') {
          if (!hasKey(req.headers.authorization, key)) return send(401, 'Open the private link shown in Pi.');
          try {
            if (!cached || Date.now() >= cached.until) {
              const entry = {until: Infinity, data: Promise.resolve().then(snapshot).then(data => JSON.stringify(data))};
              cached = entry;
              entry.data.then(() => { entry.until = Date.now() + 1000; }, () => { cached = undefined; });
            }
            return send(200, await cached.data, 'application/json; charset=utf-8');
          } catch { return send(500, 'The workbench snapshot could not be read.'); }
        }
        const asset = assets.get(req.url ?? '');
        if (!asset) return send(404, 'Page not found.');
        return send(200, asset.body, asset.type);
      });
      server.maxConnections = 16;
      server.on('error', () => { if (this.running?.server === server) void this.close(); });
      scope.port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen({host: mode === 'local' ? LOOPBACK : '0.0.0.0', port: 0}, () => {
          server.removeListener('error', reject);
          const address = server.address();
          if (address && typeof address !== 'string') resolve(address.port);
          else reject(new Error('Workshop listener has no port.'));
        });
      });
      const url = (host: string) => `http://${host}:${scope.port}/#${token}`;
      const links = {localUrl: url(LOOPBACK), lanUrls: [...new Set(networks.map(network => url(network.address)))]};
      this.running = {server, mode, links};
      server.unref();
      return links;
    });
  }

  close(): Promise<boolean> {
    return this.enqueue(() => this.stop());
  }

  private async stop(): Promise<boolean> {
    if (!this.running) return false;
    const {server} = this.running;
    this.running = undefined;
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return true;
  }
}
