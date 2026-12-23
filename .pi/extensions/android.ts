// DAVE on Android: native file tools, a local LFM2.5 model, and one rule for where files may be reached.
// Does nothing unless pi runs in Termux on Android, so this repo behaves the same on a desktop.
//
// In pi:  /dave android setup [flags]         choose the model and install what DAVE needs (asks in the terminal)
//         /dave android                       status (the first time: the permissions list too)
//         /dave android permissions           what Android, Termux and DAVE need, with live checks
//         /dave android mount <folder>        opens one shared-storage folder (asks you first)
//         /dave android unmount               closes it again
//         /dave android delete on|off         lets delete_path run, or stops it
//         /dave android model start|stop|status   the local model server
// Outside pi: scripts/dave-android.sh start|stop|status|logs. Details: docs/android.md.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { registerDaveCommandGroup } from "../lib/dave-command-groups.ts";
import { yieldToLoadedCopy } from "../lib/single-copy.ts";
import {
  addReachNote,
  blockedShellRef,
  DEFAULT_CONFIG,
  defaultPlaces,
  guard,
  loadConfig,
  reachNote,
  saveConfig,
  validateMount,
  type Access,
  type Config,
} from "../lib/android-guard.ts";
import { permissionsReport } from "../lib/android-permissions.ts";
import { blockedCards } from "../lib/blocked-card.ts";
import { registerAndroidTools } from "../lib/android-tools.ts";
import { notifyReadable } from "../lib/terminal-text.ts";

/** Pi's built-in tools that take a `path` (optional for ls, grep and find, which then use the working folder). */
const PATH_TOOLS: Record<string, Access> = { read: "read", ls: "read", grep: "read", find: "read", write: "write", edit: "write" };
const USAGE = "usage: /dave android [setup | status | permissions | mount <folder> | unmount | delete on|off | model start|stop|status]";
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
const SCRIPT = path.join(SCRIPTS, "dave-android.sh");
const WIDGET = "dave-android-permissions";

const isAndroid = (): boolean => process.platform === "android" || (process.env.PREFIX ?? "").includes("com.termux");

const positive = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** The model server's address from hardware.json (`port`, default 8080). */
function modelUrl(file: string): string {
  try {
    const { port } = JSON.parse(readFileSync(file, "utf8")) as { port?: unknown };
    return `http://127.0.0.1:${positive(port) ? port : 8080}`;
  } catch {
    return "http://127.0.0.1:8080";
  }
}

/** DAVE's model as setup chose it: a provider (`dave-local`, or an endpoint saved in pi's models.json) and a model. */
type Choice = { provider: string; modelId: string; ctx: number; endpoint: string | null };

/** The model setup chose, or null when hardware.json is missing or malformed. */
function readChoice(file: string): Choice | null {
  try {
    const hw = JSON.parse(readFileSync(file, "utf8")) as { provider?: unknown; modelId?: unknown; ctx?: unknown; endpoint?: unknown };
    if (typeof hw.modelId !== "string" || !hw.modelId || !positive(hw.ctx)) return null;
    const provider = typeof hw.provider === "string" && hw.provider ? hw.provider : "dave-local";
    const endpoint = typeof hw.endpoint === "string" && hw.endpoint ? hw.endpoint : null;
    return { provider, modelId: hw.modelId, ctx: hw.ctx, endpoint };
  } catch {
    return null;
  }
}

export default function android(pi: ExtensionAPI): void {
  if (!isAndroid()) return;
  if (yieldToLoadedCopy(pi, "android", import.meta.url)) return;
  const places = defaultPlaces();
  let config: Config = { ...DEFAULT_CONFIG };
  registerAndroidTools(pi, places, () => config);
  // Every reach block leaves a read-only card in the transcript, so the user sees it too.
  const showBlocked = blockedCards(pi, "android-blocked");
  const BLOCKED = { title: "android · blocked", lead: "DAVE tried to reach outside what it may reach on Android. It was blocked." };

  const hardware = path.join(places.state, "hardware.json");
  const url = modelUrl(hardware);
  const choice = readChoice(hardware);
  // Only the phone's own model is registered here; an endpoint from setup is already in pi's models.json.
  const hw = choice?.provider === "dave-local" ? choice : null;
  if (hw) {
    pi.registerProvider("dave-local", {
      name: "DAVE local (llama.cpp)",
      baseUrl: `${url}/v1`,
      apiKey: "local",
      api: "openai-completions",
      models: [
        {
          type: "chat",
          id: hw.modelId,
          name: hw.modelId,
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: hw.ctx,
          maxTokens: 4096,
          compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
        },
      ],
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    bindCommand();
    const loaded = await loadConfig(places);
    config = loaded.config;
    notifyReadable(ctx, config.mount ? `Android mount: ${config.mount}` : "Android files: Termux home only", "info");
    if (loaded.problem) notifyReadable(ctx, loaded.problem, "warning");
  });

  // Tell the model, on every turn, exactly where its tools reach (the mount can change between turns).
  pi.on("before_agent_start", async (event) => addReachNote(event, reachNote(places, config)));

  // The same rule for pi's built-in tools. Relative paths resolve against pi's working folder, as pi does.
  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as { path?: unknown; command?: unknown };
    const access = PATH_TOOLS[event.toolName];
    if (access) {
      const target = typeof input.path === "string" ? input.path : ".";
      try {
        await guard(places, config, target, ctx.cwd, access);
      } catch (e) {
        const reason = (e as Error).message;
        showBlocked(ctx, { ...BLOCKED, blocks: [{ label: event.toolName, text: target, highlights: [{ start: 0, end: target.length }] }], details: [["told DAVE", reason]] });
        return { block: true, reason };
      }
    }
    if (event.toolName === "bash" && typeof input.command === "string") {
      const ref = await blockedShellRef(places, config, input.command);
      if (ref) {
        const reason = `bash touches ${ref}, outside what DAVE may reach on Android`;
        const at = input.command.indexOf(ref);
        showBlocked(ctx, { ...BLOCKED, blocks: [{ label: "bash", text: input.command, highlights: at < 0 ? [] : [{ start: at, end: at + ref.length }] }], details: [["told DAVE", reason]] });
        return { block: true, reason };
      }
    }
    return undefined;
  });

  /** Shows the permissions list above the editor; any other /dave android command closes it. */
  const showPermissions = async (ctx: ExtensionCommandContext) => {
    ctx.ui.setWidget(WIDGET, await permissionsReport(places, config, url, choice ? `${choice.provider}/${choice.modelId}` : null, choice?.endpoint ?? null));
    try {
      mkdirSync(places.state, { recursive: true });
      writeFileSync(path.join(places.state, "permissions-shown"), new Date().toISOString());
    } catch {
      // Can't remember it was shown; it will show again next time, which is harmless.
    }
  };

  /** Runs scripts/dave-android.sh and reports its last lines. */
  const model = async (sub: string, ctx: ExtensionCommandContext) => {
    const args = sub === "start" ? ["serve", "--no-wait"] : [sub];
    const result = await pi.exec("bash", [SCRIPT, ...args], { cwd: path.dirname(SCRIPT), timeout: 30_000 });
    const out = `${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-4).join("\n");
    notifyReadable(ctx, out || `dave-android.sh ${args.join(" ")} exited ${result.code}`, result.code === 0 ? "info" : "error");
  };

  /** Hands the terminal to scripts/android-setup.sh, which asks its own questions, then reloads so pi sees the chosen model. */
  const setup = async (flags: string[], ctx: ExtensionCommandContext) => {
    const args = [path.join(SCRIPTS, "android-setup.sh"), ...flags];
    if (ctx.mode !== "tui") return notifyReadable(ctx, `Setup asks questions, so run it from pi's terminal, or run: bash ${args.join(" ")}`, "error");
    const code = await ctx.ui.custom<number | null>((tui, _theme, _keys, done) => {
      tui.stop();
      process.stdout.write("\x1b[2J\x1b[H");
      const result = spawnSync("bash", args, { stdio: "inherit" });
      if (result.error) process.stdout.write(`\n${result.error.message}\n`);
      // Pi redraws over the script's output, so wait until it has been read.
      spawnSync("bash", ["-c", 'read -r -p "Press Enter to return to pi. "'], { stdio: "inherit" });
      tui.start();
      tui.requestRender(true);
      done(result.status);
      return { render: () => [], invalidate: () => {} };
    });
    if (code !== 0) return notifyReadable(ctx, "Setup did not finish. Run /dave android setup again; it keeps the answers it saved.", "error");
    // The reload clears the screen, so the script itself says what to do next.
    await ctx.reload();
  };

  const command = {
    description: "Android files: setup | status | permissions | mount <folder> | unmount | delete on|off | model start|stop|status",
    getArgumentCompletions(prefix: string) {
      const options = prefix.startsWith("model ") ? ["model start", "model stop", "model status"]
        : prefix.startsWith("delete ") ? ["delete on", "delete off"]
        : ["setup", "status", "permissions", "mount", "unmount", "delete", "model"];
      return options.filter(option => option.startsWith(prefix)).map(value => ({value, label: value}));
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const line = String(args ?? "").trim();
      const sub = line.split(/\s+/)[0] || "status";
      const rest = line.slice(sub.length).trim(); // kept whole, so folder names with spaces survive
      ctx.ui.setWidget(WIDGET, undefined);
      if (sub === "setup") return setup(rest ? rest.split(/\s+/) : [], ctx);
      if (sub === "permissions" || !existsSync(path.join(places.state, "permissions-shown"))) {
        await showPermissions(ctx);
        if (sub === "permissions") return;
      }
      if (sub === "model") {
        if (!["start", "stop", "status"].includes(rest)) return notifyReadable(ctx, "usage: /dave android model start|stop|status", "error");
        return model(rest, ctx);
      }
      if (sub === "mount") {
        if (!ctx.hasUI) return notifyReadable(ctx, "mount needs you at the screen to confirm", "error");
        const real = await validateMount(places, rest).catch((e: Error) => {
          notifyReadable(ctx, e.message, "error");
          return null;
        });
        if (!real) return;
        const ok = await ctx.ui.confirm("Mount Android folder", `DAVE will be able to read and write ${real}. Replace any previous mount?`);
        if (!ok) return;
        config.mount = real;
      } else if (sub === "unmount") {
        config.mount = null;
      } else if (sub === "delete" && (rest === "on" || rest === "off")) {
        config.allowDelete = rest === "on";
      } else if (sub !== "status") {
        return notifyReadable(ctx, USAGE, "error");
      }
      if (sub !== "status") await saveConfig(places, config);
      notifyReadable(ctx, `mount: ${config.mount ?? "none"} · delete: ${config.allowDelete ? "on" : "off"}`, "info");
    },
  };
  const bindCommand = registerDaveCommandGroup(pi, "android", command, () => {
    pi.registerCommand("dave", {
      description: "DAVE Android files and local model",
      getArgumentCompletions(prefix) {
        if (!prefix.startsWith("android ")) return "android".startsWith(prefix) ? [{value: "android", label: "android"}] : null;
        return command.getArgumentCompletions(prefix.slice("android ".length))
          .map(item => ({...item, value: `android ${item.value}`}));
      },
      async handler(args, ctx) {
        const line = args.trim();
        const [group] = line.split(/\s+/);
        if (!group || group === "android") await command.handler(line.slice(group.length).trimStart(), ctx);
        else notifyReadable(ctx, USAGE, "warning");
      },
    });
  });
}
