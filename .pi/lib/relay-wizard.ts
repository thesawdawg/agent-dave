/**
 * `/dave relay wizard`: writes the pi-courier config from inside DAVE and deploys the
 * bridge as a local `systemd --user` service. Mirrors what `pi-courier setup` asks
 * (homeserver, bot token, trusted user, E2EE, workdir, multi-project) — same file,
 * same field names, same defaults — but through selects and inputs so it works in
 * the TUI and over the bridge. Secrets never echo back; the config lands 0600.
 */
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import path from "node:path";
import type { Exec } from "./relay-command.ts";

/** The slice of ctx.ui the wizard needs — injected so the flow is testable. */
export interface WizardUi {
  select(title: string, options: string[]): Promise<string | undefined>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  confirm(title: string, text: string): Promise<boolean>;
}

export interface WizardDeps {
  ui: WizardUi;
  exec: Exec;
  /** Talking through the bridge right now — typed secrets would be chat messages. */
  overBridge?: boolean;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

const COURIER = "pi-courier";
const PINNED = "pi-courier@1.8.2";
const TIMEOUT = 15_000;

const MATRIX_ORG = "https://matrix.org";
const CANCELLED = { text: "Wizard cancelled — nothing was written." };

interface CourierConfig {
  language?: string;
  matrix?: { homeserverUrl?: string; accessToken?: string; encryption?: boolean };
  auth?: {
    trustedUsers?: string[];
    adminUserId?: string;
    channels?: Record<string, { enabled: boolean; mode: string }>;
  };
  workdir?: string;
  instanceName?: string;
  multiProject?: boolean;
  space?: { enabled?: boolean };
  deviceId?: string;
  autoConnect?: boolean;
  debug?: boolean;
  [key: string]: unknown; // preserve untouched keys (proxy, cliPath, logLevel, …)
}

const configDir = (env: NodeJS.ProcessEnv): string =>
  path.join(env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), COURIER);
const configPath = (env: NodeJS.ProcessEnv): string => path.join(configDir(env), "pi-courier.json");

/** Same device-id scheme upstream setup uses: stable across re-runs, per-install. */
const newDeviceId = (): string => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  return `PICOURIER${Array.from({ length: 8 }, () => chars[randomInt(chars.length)]).join("")}`;
};

const nativeMxid = (namespaced: string): string =>
  namespaced.startsWith("matrix:") ? namespaced.slice("matrix:".length) : namespaced;

/** Matrix password login → access token (the same call `pi-courier setup` makes). */
async function matrixLogin(
  fetchImpl: typeof fetch,
  homeserver: string,
  username: string,
  password: string,
  deviceId: string,
): Promise<{ accessToken: string; botUserId: string }> {
  const res = await fetchImpl(`${homeserver.replace(/\/$/, "")}/_matrix/client/v3/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "m.login.password",
      identifier: { type: "m.id.user", user: username },
      password,
      device_id: deviceId,
    }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new Error(`login failed (HTTP ${res.status})${body ? `: ${body}` : ""}`);
  }
  const data = (await res.json()) as { access_token?: string; user_id?: string };
  if (!data.access_token) throw new Error("the homeserver answered but sent no access token");
  return { accessToken: data.access_token, botUserId: data.user_id ?? "" };
}

/** Verify a pasted token belongs to a real account; returns its MXID. */
async function matrixWhoami(fetchImpl: typeof fetch, homeserver: string, accessToken: string): Promise<string> {
  const res = await fetchImpl(`${homeserver.replace(/\/$/, "")}/_matrix/client/v3/account/whoami`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`token check failed (HTTP ${res.status})`);
  const data = (await res.json()) as { user_id?: string };
  return data.user_id ?? "unknown";
}

/** Write config atomically (temp + rename), 0700 dir / 0600 file — matches upstream. */
function writeConfig(env: NodeJS.ProcessEnv, config: CourierConfig): string {
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = configPath(env);
  const temp = `${target}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(temp, target);
  return target;
}

const probe = async (exec: Exec, cmd: string, args: string[]): Promise<string | undefined> => {
  try {
    const r = await exec(cmd, args, { timeout: TIMEOUT });
    return r.code === 0 ? r.stdout.trim() : undefined;
  } catch {
    return undefined;
  }
};

export async function relayWizard(deps: WizardDeps): Promise<{ text: string; warning?: boolean }> {
  const { ui, exec } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;

  // Refuse to trample a config we can't read — better to stop than to write over it.
  const existing: CourierConfig = {};
  const target = configPath(env);
  if (existsSync(target)) {
    try {
      Object.assign(existing, JSON.parse(readFileSync(target, "utf8")) as CourierConfig);
    } catch {
      return {
        text: `${target} exists but isn't valid JSON — the wizard won't overwrite it. Fix or remove it, then re-run.`,
        warning: true,
      };
    }
  }

  if (deps.overBridge) {
    const ok = await ui.confirm(
      "Run the setup wizard through the bridge?",
      "It works — the questions arrive as chat messages — but the bot's password or token you type becomes a chat message too. On the server terminal nothing you type leaves the box. Continue here anyway?",
    );
    if (!ok) return CANCELLED;
  }

  // ---- 1. pi-courier installed? -------------------------------------------
  let version = await probe(exec, COURIER, ["--version"]);
  if (!version) {
    const install = await ui.confirm(
      "pi-courier isn't installed",
      `Install it now? npm install -g ${PINNED} (the reviewed, pinned version — docs/relay.md explains the pin).`,
    );
    if (!install) return { text: `Install pi-courier first (npm install -g ${PINNED}), then re-run /dave relay wizard.`, warning: true };
    const npmV = await probe(exec, "npm", ["--version"]);
    const args = ["install", "-g", PINNED];
    // npm ≥ 11's install-scripts gate silently skips the postinstall that fetches
    // the E2EE native library — allow it for just these two packages.
    if (npmV && Number(npmV.split(".")[0]) >= 11) {
      args.push("--allow-scripts=pi-courier,@matrix-org/matrix-sdk-crypto-nodejs");
    }
    const r = await exec("npm", args, { timeout: 120_000 });
    version = await probe(exec, COURIER, ["--version"]);
    if (r.code !== 0 || !version) {
      return { text: `npm install failed:\n${(r.stdout + r.stderr).trim().split("\n").slice(-8).join("\n")}`, warning: true };
    }
  }

  // ---- 2. homeserver --------------------------------------------------------
  const hsExisting = existing.matrix?.homeserverUrl;
  const hsOptions = [
    `matrix.org${hsExisting === MATRIX_ORG ? " (current)" : ""}`,
    `self-hosted — enter its URL${hsExisting && hsExisting !== MATRIX_ORG ? ` (current: ${hsExisting})` : ""}`,
  ];
  const hsPick = await ui.select(
    "Which homeserver relays the messages? matrix.org needs no server of your own; self-hosted (Conduit/Synapse) keeps even the metadata yours.",
    hsOptions,
  );
  if (hsPick === undefined) return CANCELLED;
  let homeserver = MATRIX_ORG;
  if (hsPick === hsOptions[1]) {
    const raw = ((await ui.input("Homeserver URL:", hsExisting ?? "https://matrix.example.com")) ?? "").trim();
    if (!raw) return CANCELLED;
    if (!/^https?:\/\/.+/.test(raw)) return { text: `"${raw}" isn't an http(s) URL — nothing written.`, warning: true };
    homeserver = raw.replace(/\/$/, "");
  }

  // ---- 3. bot access token ----------------------------------------------------
  const hsChanged = Boolean(hsExisting) && homeserver !== hsExisting;
  const deviceId = existing.deviceId ?? newDeviceId();
  let accessToken: string | undefined;
  let botUserId = "";

  const tokenOptions = [
    ...(existing.matrix?.accessToken && !hsChanged ? ["Keep the saved token"] : []),
    "Log the bot in with username + password",
    "Paste an access token",
  ];
  const tokenPick = await ui.select(
    "The bot needs its own Matrix account — create one on your homeserver first, then:",
    tokenOptions,
  );
  if (tokenPick === undefined) return CANCELLED;

  if (tokenPick === "Keep the saved token") {
    accessToken = existing.matrix?.accessToken;
    botUserId = await matrixWhoami(fetchImpl, homeserver, accessToken!).catch(() => "unknown (saved token didn't verify)");
  } else if (tokenPick === tokenOptions[tokenOptions.length - 1]) {
    accessToken = ((await ui.input("Access token:", "syt_…")) ?? "").trim();
    if (!accessToken) return CANCELLED;
    try {
      botUserId = await matrixWhoami(fetchImpl, homeserver, accessToken);
    } catch (error) {
      return { text: `That token didn't verify: ${error instanceof Error ? error.message : String(error)}`, warning: true };
    }
  } else {
    const username = ((await ui.input("Bot username on the homeserver:", "dave-bot")) ?? "").trim();
    if (!username) return CANCELLED;
    const password = ((await ui.input(
      `Bot password${deps.overBridge ? " — WARNING: this becomes a chat message" : " (it shows on screen; shield it)"}:`,
      "",
    )) ?? "").trim();
    if (!password) return CANCELLED;
    try {
      ({ accessToken, botUserId } = await matrixLogin(fetchImpl, homeserver, username, password, deviceId));
    } catch (error) {
      return { text: `Login failed: ${error instanceof Error ? error.message : String(error)}`, warning: true };
    }
  }

  // ---- 4. trusted admin -------------------------------------------------------
  const adminDefault = existing.auth?.trustedUsers?.[0]
    ? nativeMxid(existing.auth.trustedUsers[0])
    : botUserId.startsWith("@")
      ? botUserId
      : "";
  const adminRaw = (
    (await ui.input(
      "Your Matrix ID — the only account the bot obeys (everyone else gets a pairing challenge or silence):",
      adminDefault || "@you:matrix.org",
    )) ?? ""
  ).trim();
  if (!adminRaw) return CANCELLED;
  if (!adminRaw.startsWith("@")) return { text: `"${adminRaw}" isn't a Matrix ID (it starts with @) — nothing written.`, warning: true };

  // ---- 5. E2EE ---------------------------------------------------------------
  const encPick = await ui.select(
    "End-to-end encrypt the rooms? On matrix.org this is the difference between the server seeing messages and seeing only metadata.",
    [`On${existing.matrix?.encryption === false ? "" : " (recommended)"}`, "Off"],
  );
  if (encPick === undefined) return CANCELLED;
  const encryption = encPick.startsWith("On");

  // ---- 6. workdir + multi-project ----------------------------------------------
  const workdir = (
    (await ui.input("Folder the remote session starts in:", existing.workdir ?? path.join(homedir(), "Projects"))) ??
    ""
  ).trim();
  if (!workdir) return CANCELLED;

  const mpPick = await ui.select(
    "One room that talks to one project, or a management room plus an isolated room per project?",
    [
      `Single project${existing.multiProject === true ? "" : " (recommended)"}`,
      "Multi-project — a room per project, grouped in a Matrix space",
    ],
  );
  if (mpPick === undefined) return CANCELLED;
  const multiProject = mpPick.startsWith("Multi-project");

  // ---- 7. confirm + write -------------------------------------------------------
  const summary = [
    `Homeserver   ${homeserver}`,
    `Bot account  ${botUserId || "(token accepted — whoami pending)"}`,
    `Trusted user ${adminRaw} (only this account can drive DAVE)`,
    `E2EE         ${encryption ? "on" : "off"}`,
    `Workdir      ${workdir}`,
    `Mode         ${multiProject ? "multi-project + space" : "single project"}`,
    `Config       ${target}`,
  ].join("\n");
  if (!(await ui.confirm("Write this config?", summary))) return CANCELLED;

  const merged: CourierConfig = {
    ...existing,
    language: "en",
    matrix: { homeserverUrl: homeserver, accessToken, encryption },
    auth: { ...existing.auth, trustedUsers: [`matrix:${adminRaw}`], adminUserId: `matrix:${adminRaw}` },
    workdir,
    instanceName: existing.instanceName ?? hostname(),
    multiProject,
    ...(multiProject ? { space: { ...existing.space, enabled: true } } : {}),
    deviceId,
    autoConnect: existing.autoConnect ?? true,
    debug: existing.debug ?? true,
  };
  writeConfig(env, merged);

  // ---- 8. deploy -------------------------------------------------------------
  const wasActive = (await probe(exec, "systemctl", ["--user", "is-active", COURIER])) === "active";
  const deploy = await ui.confirm(
    "Config written. Start the bridge now?",
    wasActive
      ? "The service is already running — restart it to pick up the new config (a few seconds of silence if you're on it)."
      : `Installs a systemd --user service and starts it (pi-courier enable = systemctl --user enable --now).`,
  );
  const lines = [`Config written to ${target} (0600).`];
  if (deploy) {
    if (wasActive) {
      const r = await exec(COURIER, ["restart"], { timeout: 30_000 });
      lines.push(r.code === 0 ? "Service restarted — back in a few seconds." : `Restart exited ${r.code}: ${r.stderr.trim() || r.stdout.trim()}`);
    } else {
      const r = await exec(COURIER, ["enable"], { timeout: 30_000 });
      lines.push(
        r.code === 0
          ? "Service enabled and started."
          : `pi-courier enable exited ${r.code}: ${(r.stderr || r.stdout).trim().split("\n").slice(-3).join("\n")} — start it by hand in a terminal.`,
      );
    }
    lines.push("Check /dave relay status, then open the bot's DM in your Matrix client and say hi.");
  } else {
    lines.push("Start it later with pi-courier enable (or /dave relay restart once it's running).");
  }
  lines.push(
    "To survive logout and reboots: sudo loginctl enable-linger $USER",
    `Bridge version: ${version}`,
  );
  return { text: lines.join("\n") };
}
