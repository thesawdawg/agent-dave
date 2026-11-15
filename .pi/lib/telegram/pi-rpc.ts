import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/** One JSON record from pi's stdout: an event, a command response, or an extension-UI request. */
export type RpcRecord = Record<string, unknown> & { type: string };

export interface RpcResponse { type: "response"; id?: string; command: string; success: boolean; error?: string; data?: Record<string, unknown> }

/**
 * Splits a byte stream into records on LF only. Pi's docs forbid Node's readline here: it also splits on
 * U+2028 and U+2029, which are legal inside JSON strings.
 */
export function createRecordSplitter(onLine: (line: string) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  return (chunk) => {
    buffer += decoder.write(chunk);
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).replace(/\r$/, "");
      buffer = buffer.slice(at + 1);
      if (line) onLine(line);
    }
  };
}

export interface PiRpcOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onRecord: (record: RpcRecord) => void;
  onExit: (code: number | null) => void;
  onLog: (line: string) => void;
}

/** A running `pi --mode rpc` child: send commands, correlate their responses, receive everything else. */
export class PiRpc {
  private child: ChildProcessWithoutNullStreams;
  private waiting = new Map<string, (response: RpcResponse) => void>();
  private counter = 0;
  private dead = false;

  private readonly opts: PiRpcOptions;

  constructor(opts: PiRpcOptions) {
    this.opts = opts;
    this.child = spawn(opts.command, ["--mode", "rpc", ...opts.args], { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", createRecordSplitter((line) => this.onLine(line)));
    this.child.stderr.on("data", createRecordSplitter((line) => opts.onLog(`pi: ${line}`)));
    this.child.stdin.on("error", () => { /* the exit handler reports it */ });
    this.child.on("error", (error) => { opts.onLog(`pi failed to start: ${error.message}`); this.finish(null); });
    this.child.on("exit", (code) => this.finish(code));
  }

  private onLine(line: string): void {
    let record: RpcRecord;
    try { record = JSON.parse(line) as RpcRecord; } catch { this.opts.onLog(`pi sent a line that is not JSON: ${line.slice(0, 80)}`); return; }
    if (record.type === "response" && typeof record.id === "string" && this.waiting.has(record.id)) {
      const done = this.waiting.get(record.id)!;
      this.waiting.delete(record.id);
      done(record as unknown as RpcResponse);
      return;
    }
    this.opts.onRecord(record);
  }

  private finish(code: number | null): void {
    if (this.dead) return;
    this.dead = true;
    for (const done of this.waiting.values()) done({ type: "response", command: "exit", success: false, error: "pi exited" });
    this.waiting.clear();
    this.opts.onExit(code);
  }

  get alive(): boolean { return !this.dead; }

  /** Sends a record with no reply expected (extension-UI responses). */
  send(record: Record<string, unknown>): void {
    if (!this.dead) this.child.stdin.write(JSON.stringify(record) + "\n");
  }

  /** Sends a command and resolves with its response; rejects when pi exits or does not answer in time (timeoutMs 0 waits as long as pi does). */
  request(command: Record<string, unknown>, timeoutMs = 30_000): Promise<RpcResponse> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error("pi is not running"));
      const id = `b${++this.counter}`;
      const timer = timeoutMs > 0
        ? setTimeout(() => { this.waiting.delete(id); reject(new Error(`pi did not answer ${String(command.type)} in time`)); }, timeoutMs)
        : undefined;
      this.waiting.set(id, (response) => {
        clearTimeout(timer);
        if (response.success) resolve(response); else reject(new Error(response.error ?? `${String(command.type)} failed`));
      });
      this.send({ ...command, id });
    });
  }

  stop(): void {
    if (this.dead) return;
    this.child.kill("SIGTERM");
    setTimeout(() => { if (!this.dead) this.child.kill("SIGKILL"); }, 5000).unref();
  }
}
