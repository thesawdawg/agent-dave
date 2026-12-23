/**
 * One DAVE World for all Pi sessions of this account.
 *
 * One session hosts it and a small private file says where it is. When that session ends, another open session takes
 * over the same address and key, so the page carries on. World closes after an hour without any work.
 */
import {readFile, rm, stat, utimes, writeFile} from 'node:fs/promises';
import {parseLine} from './world-data.ts';
import type {WorldAct, WorldData, WorldLinks, WorldServer} from './world-server.ts';

type Place = {pid: number; port: number; key: string; lastWork: number};

export const TICK_MS = 5000;
export const IDLE_MS = 60 * 60_000;
const WORK_CHECK_MS = 60_000;
/** A World whose host has been gone for longer than this is over, so a Pi opened later does not bring it back. */
const HANDOVER_MS = 4 * TICK_MS;

export type WorldHostOptions = {
  file: string;
  server: WorldServer;
  data: () => WorldData;
  act?: WorldAct;
  /** When an agent last did something. */
  workedAt: () => Promise<number>;
  /** Called after World has closed because nobody worked. */
  onIdle: () => void;
};

function isRunning(pid: number): boolean {
  if (pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

const linkOf = ({port, key}: Place): string => `http://127.0.0.1:${port}/#${key}`;

export class WorldHost {
  private readonly options: WorldHostOptions;
  private hosting?: Place;
  private checked = 0;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(options: WorldHostOptions) { this.options = options; }

  /** Opening, closing and the regular check run one at a time. */
  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.then(action);
    this.pending = next.catch(() => undefined);
    return next;
  }

  /** The World that is running, wherever it is hosted, or a new one here. */
  open(): Promise<WorldLinks> {
    return this.enqueue(async () => {
      const place = await this.read();
      if (place && await this.answers(place)) return {localUrl: linkOf(place)};
      return this.host(place && this.canTakeOver(place, Date.now()) ? place : undefined);
    });
  }

  /** Close World for every session. A host in another session notices at its next check. */
  close(): Promise<boolean> {
    return this.enqueue(async () => {
      const place = await this.read();
      const open = this.hosting !== undefined || (place !== undefined && await this.answers(place));
      await rm(this.options.file, {force: true});
      await this.stop();
      return open;
    });
  }

  /** This session is ending. Leave the address behind so another open session can carry on. */
  leave(): Promise<void> {
    return this.enqueue(async () => {
      const {hosting} = this;
      await this.stop();
      if (hosting && (await this.read())?.key === hosting.key) await this.write({...hosting, pid: 0});
    });
  }

  tick(now = Date.now()): Promise<void> {
    return this.enqueue(async () => {
      const place = await this.read();
      const {hosting} = this;
      if (!hosting) {
        // Several sessions may try. Only one can have the port, and the others stay as they are.
        if (place && this.canTakeOver(place, now)) await this.host(place).catch(() => undefined);
        return;
      }
      if (place?.key !== hosting.key) { await this.stop(); return; }
      const time = new Date(now);
      await utimes(this.options.file, time, time).catch(() => undefined);
      if (now - this.checked < WORK_CHECK_MS) return;
      this.checked = now;
      // If the agents cannot be read, assume nothing and try again in a minute.
      hosting.lastWork = Math.max(hosting.lastWork, await this.options.workedAt().catch(() => now));
      if (now - hosting.lastWork < IDLE_MS) return;
      await rm(this.options.file, {force: true});
      await this.stop();
      this.options.onIdle();
    });
  }

  private canTakeOver(place: Place & {seen?: number}, now: number): boolean {
    return !isRunning(place.pid) && now - (place.seen ?? 0) < HANDOVER_MS;
  }

  private async host(previous?: Place): Promise<WorldLinks> {
    const links = await this.options.server.start({
      ...this.options.data(),
      // Another session asks this before it opens the same World, which counts as somebody being there.
      '/api/alive': async () => {
        if (this.hosting) this.hosting.lastWork = Date.now();
        return 'DAVE World';
      },
    }, previous, this.options.act);
    const url = new URL(links.localUrl);
    this.hosting = {pid: process.pid, port: Number(url.port), key: url.hash.slice(1), lastWork: previous?.lastWork ?? Date.now()};
    this.checked = Date.now();
    await this.write(this.hosting);
    return links;
  }

  private async stop(): Promise<void> {
    this.hosting = undefined;
    await this.options.server.close();
  }

  private async answers(place: Place): Promise<boolean> {
    try {
      const response = await fetch(`http://127.0.0.1:${place.port}/api/alive`, {
        headers: {Authorization: `Bearer ${place.key}`}, signal: AbortSignal.timeout(1500),
      });
      return response.ok && await response.json() === 'DAVE World';
    } catch { return false; }
  }

  private async read(): Promise<(Place & {seen: number}) | undefined> {
    try {
      const value = parseLine(await readFile(this.options.file, 'utf8'));
      const {pid, port, key, lastWork} = value ?? {};
      if (typeof pid !== 'number' || typeof port !== 'number' || typeof key !== 'string' || typeof lastWork !== 'number') return undefined;
      return {pid, port, key, lastWork, seen: (await stat(this.options.file)).mtimeMs};
    } catch { return undefined; }
  }

  /** The key opens World, so only this account may read the file. */
  private async write({pid, port, key, lastWork}: Place): Promise<void> {
    await rm(this.options.file, {force: true});
    await writeFile(this.options.file, JSON.stringify({pid, port, key, lastWork}), {mode: 0o600, flag: 'wx'});
  }
}
