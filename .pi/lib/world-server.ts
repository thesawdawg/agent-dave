import {randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import path from 'node:path';

export type WorldLinks = {localUrl: string};
/** The JSON pages the key gives access to, by address. */
export type WorldData = Record<`/api/${string}`, () => Promise<unknown>>;

/** Carries out what somebody clicked. The request is untrusted JSON. */
export type WorldAct = (request: unknown) => Promise<{ok: boolean; message: string}>;

const LOOPBACK = '127.0.0.1';
const BODY_LIMIT = 16 * 1024;
const CACHE_MS = 2000;

/** Only this machine, and only under its literal address, so another site's name cannot be pointed here. */
export function allowWorldRequest(port: number, host: string | undefined, peer: string | undefined): boolean {
  return peer === LOOPBACK && (host === `${LOOPBACK}:${port}` || host === `localhost:${port}`);
}

const ASSETS = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/room.css', 'room.css', 'text/css; charset=utf-8'],
  ['/room.js', 'room.js', 'text/javascript; charset=utf-8'],
  ['/room-art.js', 'room-art.js', 'text/javascript; charset=utf-8'],
  ['/key.js', 'key.js', 'text/javascript; charset=utf-8'],
  ['/journal', 'journal.html', 'text/html; charset=utf-8'],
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

/** Only World's own page may act: a browser names the page a request came from, and other sites cannot fake it. */
export function allowWorldAction(port: number, headers: IncomingMessage['headers']): boolean {
  return (headers.origin === `http://${LOOPBACK}:${port}` || headers.origin === `http://localhost:${port}`)
    && headers.origin === `http://${headers.host}`
    && (headers['sec-fetch-site'] ?? 'same-origin') === 'same-origin'
    && headers['content-type'] === 'application/json';
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > BODY_LIMIT) throw new Error('Too long.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

type Running = {server: Server; links: WorldLinks};

/** One listener per Pi session. Starts and stops run one at a time, and each start makes a new key unless it carries on at an earlier address. */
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

  start(data: WorldData, at?: {port: number; key: string}, act?: WorldAct): Promise<WorldLinks> {
    return this.enqueue(async () => {
      if (this.running) return this.running.links;
      const assets = new Map<string, {body: Buffer; type: string}>(await Promise.all(ASSETS.map(async ([url, file, type]) =>
        [url, {body: await readFile(path.join(this.assetsDir, file)), type}] as const)));
      const token = at?.key ?? randomBytes(24).toString('base64url');
      const key = Buffer.from(`Bearer ${token}`);
      const readers = new Map(Object.entries(data));
      const cache = new Map<string, {until: number; body: Promise<string>}>();
      let port = 0;

      const server = createServer({requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192}, async (req, res) => {
        const send = (code: number, body: string | Buffer, type = 'text/plain; charset=utf-8') => {
          if (res.destroyed) return;
          res.writeHead(code, {...HEADERS, 'Content-Type': type});
          res.end(body);
        };
        if (!allowWorldRequest(port, req.headers.host, req.socket.remoteAddress)) return send(403, 'DAVE World is unavailable from this address.');
        if (act && req.method === 'POST' && req.url === '/api/act') {
          if (!hasKey(req.headers.authorization, key)) return send(401, 'Open the private link shown in Pi.');
          if (!allowWorldAction(port, req.headers)) return send(403, "Only World's own page can do that.");
          let request: unknown;
          try { request = await readBody(req); } catch { return send(400, 'World did not understand that.'); }
          const result = await act(request).catch(() => ({ok: false, message: 'World could not do that.'}));
          cache.clear();
          return send(200, JSON.stringify(result), 'application/json; charset=utf-8');
        }
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return send(405, 'Only GET is supported.');
        }
        const reader = readers.get(req.url ?? '');
        if (reader) {
          if (!hasKey(req.headers.authorization, key)) return send(401, 'Open the private link shown in Pi.');
          try {
            // Several tabs share one read. A slow read is shared too, until it finishes.
            let entry = cache.get(req.url!);
            if (!entry || Date.now() >= entry.until) {
              const fresh = {until: Infinity, body: Promise.resolve().then(reader).then(value => JSON.stringify(value))};
              cache.set(req.url!, fresh);
              fresh.body.then(() => { fresh.until = Date.now() + CACHE_MS; }, () => { cache.delete(req.url!); });
              entry = fresh;
            }
            return send(200, await entry.body, 'application/json; charset=utf-8');
          } catch { return send(500, 'DAVE World could not read this data.'); }
        }
        const asset = assets.get(req.url ?? '');
        if (!asset) return send(404, 'Page not found.');
        return send(200, asset.body, asset.type);
      });
      server.maxConnections = 16;
      server.on('error', () => { if (this.running?.server === server) void this.close(); });
      port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen({host: LOOPBACK, port: at?.port ?? 0}, () => {
          server.removeListener('error', reject);
          const address = server.address();
          if (address && typeof address !== 'string') resolve(address.port);
          else reject(new Error('DAVE World has no port.'));
        });
      });
      const links = {localUrl: `http://${LOOPBACK}:${port}/#${token}`};
      this.running = {server, links};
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
