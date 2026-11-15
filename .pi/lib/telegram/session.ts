import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PiRpc, type RpcRecord } from "./pi-rpc.ts";
import { STATE_DIR, type BridgeConfig } from "./config.ts";
import type { UiRequest, UiResponse } from "./types.ts";

/** What the link reports upward. Everything arrives on the bridge's side; nothing here talks to Telegram. */
export interface LinkHandlers {
  onUiRequest(request: UiRequest): void;
  /** One finished assistant message, as plain text. */
  onAssistantText(text: string): void;
  onBusy(busy: boolean): void;
  /** Something the user should know that is not model output (an error, pi stopping). */
  onNotice(text: string): void;
  /** pi is gone, so every question it asked is void. */
  onExit(): void;
}

/** The bridge's view of DAVE. A real one runs `pi --mode rpc`; tests use a fake. */
export interface AgentLink {
  setHandlers(handlers: LinkHandlers): void;
  prompt(text: string): Promise<void>;
  respond(response: UiResponse): void;
  abort(): Promise<void>;
  newSession(): Promise<void>;
  switchProject(name: string): Promise<void>;
  projects(): { names: string[]; current: string };
  status(): Promise<string>;
  shutdown(): void;
}

const noHandlers: LinkHandlers = { onUiRequest() {}, onAssistantText() {}, onBusy() {}, onNotice() {}, onExit() {} };

/** The text blocks of an assistant message, joined; thinking and tool calls are left out. */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.filter((b): b is { type: "text"; text: string } => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
}

/** Runs pi in RPC mode inside the chosen project folder and keeps one process per project, started on demand. */
export class PiSession implements AgentLink {
  private handlers: LinkHandlers = noHandlers;
  private rpc?: PiRpc;
  private busy = false;
  private current: string;
  /** Processes the bridge stopped on purpose; their exit is not reported as a crash. */
  private stoppedOnPurpose = new WeakSet<PiRpc>();

  private readonly cfg: BridgeConfig;
  private readonly log: (line: string) => void;

  constructor(cfg: BridgeConfig, log: (line: string) => void) {
    this.cfg = cfg;
    this.log = log;
    this.current = Object.keys(cfg.projects)[0]!;
  }

  setHandlers(handlers: LinkHandlers): void { this.handlers = handlers; }

  projects(): { names: string[]; current: string } { return { names: Object.keys(this.cfg.projects), current: this.current }; }

  private start(): PiRpc {
    if (this.rpc?.alive) return this.rpc;
    const folder = this.cfg.projects[this.current]!;
    mkdirSync(folder, { recursive: true });
    const sessions = join(STATE_DIR, "sessions", this.current);
    mkdirSync(sessions, { recursive: true });
    // The managed pi lives in ~/.pi/agent/bin; a service starts with a bare PATH, so put it first.
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    const env = { ...process.env, PATH: `${join(agentDir, "bin")}:${process.env.PATH ?? ""}` };
    const rpc = new PiRpc({
      command: this.cfg.piCommand, args: ["--session-dir", sessions, "--continue"], cwd: folder, env,
      onRecord: (record) => this.onRecord(record), onLog: this.log,
      onExit: (code) => {
        if (this.stoppedOnPurpose.has(rpc)) return;
        if (this.rpc === rpc) this.rpc = undefined;
        this.setBusy(false);
        this.handlers.onExit();
        this.handlers.onNotice(`pi stopped (exit ${code ?? "none"}). Your next message starts it again.`);
      },
    });
    this.rpc = rpc;
    return rpc;
  }

  private setBusy(busy: boolean): void {
    if (this.busy === busy) return;
    this.busy = busy;
    this.handlers.onBusy(busy);
  }

  private onRecord(record: RpcRecord): void {
    switch (record.type) {
      case "extension_ui_request": this.handlers.onUiRequest(record as unknown as UiRequest); break;
      case "agent_start": this.setBusy(true); break;
      case "agent_settled": this.setBusy(false); break;
      case "message_end": {
        const message = record.message as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } | undefined;
        if (message?.role !== "assistant") break;
        const text = textOf(message.content);
        if (text) this.handlers.onAssistantText(text);
        if (message.stopReason === "error") this.handlers.onNotice(`The model reported an error: ${message.errorMessage ?? "no details"}`);
        break;
      }
      default: break;
    }
  }

  async prompt(text: string): Promise<void> {
    // No timeout: a command that asks you something is "handled" only after you answer.
    await this.start().request({ type: "prompt", message: text, ...(this.busy ? { streamingBehavior: "steer" } : {}) }, 0);
  }

  respond(response: UiResponse): void { this.rpc?.send({ ...response }); }

  async abort(): Promise<void> { if (this.rpc?.alive) await this.rpc.request({ type: "abort" }, 60_000); }

  async newSession(): Promise<void> { await this.start().request({ type: "new_session" }); }

  async switchProject(name: string): Promise<void> {
    if (!(name in this.cfg.projects)) throw new Error(`no project called "${name}"`);
    if (name === this.current) return;
    this.stopCurrent();
    this.current = name;
    this.setBusy(false);
    this.handlers.onExit();
  }

  async status(): Promise<string> {
    const state = (await this.start().request({ type: "get_state" })).data ?? {};
    const model = state.model as { provider?: string; id?: string } | undefined;
    return [
      `project: ${this.current} (${this.cfg.projects[this.current]})`,
      `model: ${model ? `${model.provider}/${model.id}` : "none selected; connect a provider on the server"}`,
      `running: ${state.isStreaming ? "yes" : "no"}`,
      `messages in this session: ${String(state.messageCount ?? 0)}`,
    ].join("\n");
  }

  private stopCurrent(): void {
    if (this.rpc) this.stoppedOnPurpose.add(this.rpc);
    this.rpc?.stop();
    this.rpc = undefined;
  }

  shutdown(): void { this.stopCurrent(); }
}
