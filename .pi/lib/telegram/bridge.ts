import { isAllowed } from "./access.ts";
import type { TelegramApi } from "./api.ts";
import type { AgentLink } from "./session.ts";
import { splitText } from "./text.ts";
import type { TgCallbackQuery, TgMessage, TgUpdate } from "./types.ts";
import { UiBridge } from "./ui-bridge.ts";

export interface BridgeDeps {
  api: TelegramApi;
  link: AgentLink;
  allowedUserIds: readonly number[];
  log: (line: string) => void;
}

const HELP = [
  "DAVE over Telegram. Send text and DAVE answers; approvals arrive as buttons.",
  "",
  "/stop    stop what DAVE is doing and close open questions",
  "/new     start a fresh session",
  "/status  model, folder and whether DAVE is running",
  "/project  list folders, or /project <name> to switch",
  "/dave ...  and /guard ...  work as in the terminal",
].join("\n");

/**
 * Connects Telegram to one DAVE link: allowed messages become prompts, DAVE's output and questions
 * become messages, and button taps become answers. A question that cannot be shown is answered "cancel",
 * which the guard treats as a block, so nothing runs unseen.
 */
export class Bridge {
  private readonly ui = new UiBridge();
  private chatId?: number;
  private typing?: ReturnType<typeof setInterval>;
  private tasks = new Set<Promise<unknown>>();

  private readonly deps: BridgeDeps;

  constructor(deps: BridgeDeps) {
    this.deps = deps;
    deps.link.setHandlers({
      onUiRequest: (request) => this.track(this.showRequest(request)),
      onAssistantText: (text) => this.track(this.say(text)),
      onBusy: (busy) => this.setTyping(busy),
      onNotice: (text) => this.track(this.say(text)),
      onExit: () => this.ui.clear(),
    });
  }

  /** Runs a background task, logging a failure instead of letting it escape. */
  private track(task: Promise<unknown>): void {
    const done = task.catch((error: unknown) => this.deps.log(`error: ${error instanceof Error ? error.message : String(error)}`)).finally(() => this.tasks.delete(done));
    this.tasks.add(done);
  }

  /** Resolves when every background task started so far has finished (used by tests and shutdown). */
  async idle(): Promise<void> { while (this.tasks.size) await Promise.all([...this.tasks]); }

  private async say(text: string, keyboard?: Parameters<TelegramApi["sendMessage"]>[2]): Promise<void> {
    if (this.chatId === undefined) return;
    const chunks = splitText(text);
    for (const [i, chunk] of chunks.entries()) await this.deps.api.sendMessage(this.chatId, chunk, i === chunks.length - 1 ? keyboard : undefined);
  }

  private async showRequest(request: Parameters<UiBridge["present"]>[0]): Promise<void> {
    const out = this.ui.present(request);
    if (!out) return;
    if (this.chatId === undefined) { this.cancel(out.seq); return; }
    try { await this.say(out.text, out.keyboard); } catch (error) {
      this.cancel(out.seq);
      throw error;
    }
  }

  /** Answers an unshowable question with "cancel". */
  private cancel(seq: number | undefined): void {
    if (seq === undefined) return;
    const tapped = this.ui.tap(`u${seq}:x`);
    if (tapped) this.deps.link.respond(tapped.response);
  }

  private setTyping(busy: boolean): void {
    if (this.typing) { clearInterval(this.typing); this.typing = undefined; }
    if (!busy) return;
    const ping = (): void => { if (this.chatId !== undefined) this.deps.api.sendTyping(this.chatId).catch(() => {}); };
    ping();
    this.typing = setInterval(ping, 4000);
    this.typing.unref();
  }

  /** Handles one Telegram update. Never throws; slow work (prompts, stops) continues in the background. */
  async handleUpdate(update: TgUpdate): Promise<void> {
    try {
      if (update.message) await this.onMessage(update.message);
      else if (update.callback_query) await this.onTap(update.callback_query);
    } catch (error) {
      this.deps.log(`error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async onTap(query: TgCallbackQuery): Promise<void> {
    if (!isAllowed(this.deps.allowedUserIds, query.from, query.message?.chat)) return;
    const tapped = query.data ? this.ui.tap(query.data) : undefined;
    if (!tapped) { await this.deps.api.answerCallback(query.id, "That question is no longer open."); return; }
    this.deps.link.respond(tapped.response);
    await this.deps.api.answerCallback(query.id, tapped.label);
    if (query.message) await this.deps.api.clearKeyboard(query.message.chat.id, query.message.message_id).catch(() => {});
  }

  private async onMessage(message: TgMessage): Promise<void> {
    if (!isAllowed(this.deps.allowedUserIds, message.from, message.chat)) {
      this.deps.log(`ignored a message from user ${message.from?.id ?? "unknown"} (${message.chat.type} chat)`);
      return;
    }
    this.chatId = message.chat.id;
    const text = message.text?.trim();
    if (!text) { await this.say("Text only for now."); return; }
    const command = /^\/(\w+)(?:@\w+)?(?:\s+(.*))?$/s.exec(text);
    const name = command?.[1]?.toLowerCase();
    switch (name) {
      case "start": case "help": await this.say(HELP); return;
      case "status": this.track(this.deps.link.status().then((s) => this.say(s))); return;
      case "new": this.track(this.deps.link.newSession().then(() => this.say("New session started.")).catch((e: unknown) => this.say(`Could not start a new session: ${String(e)}`))); return;
      case "stop": await this.stop(); return;
      case "project": await this.project(command?.[2]?.trim()); return;
      default: break;
    }
    if (this.ui.awaitingText) {
      const answer = this.ui.answerText(text);
      if (answer) this.deps.link.respond(answer);
      return;
    }
    this.track(this.deps.link.prompt(text).catch((error: unknown) => this.say(`Could not send that to DAVE: ${error instanceof Error ? error.message : String(error)}`)));
  }

  private async stop(): Promise<void> {
    for (const response of this.ui.cancelAll()) this.deps.link.respond(response);
    this.track(this.deps.link.abort().then(() => this.say("Stopped."), (e: unknown) => this.say(`Could not stop: ${String(e)}`)));
  }

  private async project(name: string | undefined): Promise<void> {
    const { names, current } = this.deps.link.projects();
    if (!name) { await this.say(["Projects:", ...names.map((n) => `${n === current ? "▶" : " "} ${n}`), "", "Switch with /project <name>."].join("\n")); return; }
    try {
      await this.deps.link.switchProject(name);
      await this.say(`Switched to ${name}. Its own session continues where it left off.`);
    } catch (error) {
      await this.say(error instanceof Error ? error.message : String(error));
    }
  }

  /** Drops whatever queued up while the bridge was down, so old messages never run as new work. Returns the next offset. */
  private async skipBacklog(): Promise<number> {
    const queued = await this.deps.api.getUpdates(-1, 0);
    const last = queued.at(-1);
    if (last) this.deps.log(`dropped messages that arrived while the bridge was down`);
    return last ? last.update_id + 1 : 0;
  }

  /** Long-polls Telegram until `signal` aborts. Failures back off from 1 s to 30 s. */
  async run(signal: AbortSignal): Promise<void> {
    let offset = await this.skipBacklog();
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        for (const update of await this.deps.api.getUpdates(offset, 30, signal)) {
          offset = update.update_id + 1;
          await this.handleUpdate(update);
        }
        backoff = 1000;
      } catch (error) {
        if (signal.aborted) break;
        this.deps.log(`${error instanceof Error ? error.message : String(error)}; retrying in ${backoff / 1000}s`);
        await new Promise((resolve) => setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  /** Tells each allowed user the bridge is up. Failures are ignored: someone who never messaged the bot can't be messaged. */
  async announce(text: string): Promise<void> {
    for (const id of this.deps.allowedUserIds) await this.deps.api.sendMessage(id, text).catch(() => {});
  }
}
