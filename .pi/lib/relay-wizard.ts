/**
 * `/dave relay wizard`: writes the pi-courier config from inside DAVE and deploys the
 * bridge either as a local `systemd --user` service against an existing homeserver
 * (matrix.org or a URL you enter) or as the self-hosted Docker stack in
 * ~/.pi/agent/relay — Conduit + pi-courier containers (+ optional Cloudflare
 * tunnel) rendered by relay-docker.ts. Mirrors what `pi-courier setup` asks —
 * same file, same field names, same defaults — through selects and inputs so it
 * works in the TUI and over the bridge. Secrets never echo back; files land 0600.
 */
import { isIPv4 } from "node:net";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import path from "node:path";
import type { Exec } from "./relay-command.ts";
import {
  CONDUIT_INTERNAL_URL,
  composeArgs,
  composeFile,
  dockerConfigFile,
  envFile,
  matrixRegister,
  newPassword,
  newRegistrationToken,
  parseEnvFile,
  relayDir,
  stackExists,
  waitForHomeserver,
  writeRelayStack,
  type Exposure,
  type StackOptions,
} from "./relay-docker.ts";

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
function writeConfig(target: string, config: CourierConfig): string {
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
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

  if (deps.overBridge) {
    const ok = await ui.confirm(
      "Run the setup wizard through the bridge?",
      "It works — the questions arrive as chat messages — but the bot's password or token you type becomes a chat message too. On the server terminal nothing you type leaves the box. Continue here anyway?",
    );
    if (!ok) return CANCELLED;
  }

  // ---- 0. deployment target --------------------------------------------------
  const deployOptions = [
    "Existing homeserver — matrix.org or a URL you enter; the bridge runs as a systemd service on this machine",
    `Self-hosted Docker stack — Conduit homeserver + bridge containers in ${relayDir(env)}${stackExists(env) ? " (exists — reconfigures it)" : ""}, optional Cloudflare tunnel`,
  ];
  const deployPick = await ui.select("How should the relay run?", deployOptions);
  if (deployPick === undefined) return CANCELLED;
  if (deployPick === deployOptions[1]) return dockerFlow(deps);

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
    ...(lanProxy ? [`LAN proxy     ${lanProxy.address}:443 (Traefik obtains and renews a certificate using Cloudflare DNS)`] : []),
    ...(clientUrl ? [`Account provider  ${clientUrl}`] : []),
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
  writeConfig(target, merged);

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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tailOf = (s: string, lines = 6): string => s.split("\n").slice(-lines).join("\n");

/**
 * The self-hosted path: renders the compose stack (Conduit + pi-courier +
 * optional cloudflared) into ~/.pi/agent/relay, brings Conduit up, registers
 * the bot — and optionally the user's account — through the token-gated client
 * API, writes the bridge config, then starts the full stack. Host-side Matrix
 * API calls go to the published port (127.0.0.1:6167); the config the container
 * reads points at the internal service name (http://conduit:6167).
 */
async function dockerFlow(deps: WizardDeps): Promise<{ text: string; warning?: boolean }> {
  const { ui, exec } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;
  const dir = relayDir(env);
  const compose = composeFile(env);
  const cfgPath = dockerConfigFile(env);
  const localHs = "http://127.0.0.1:6167"; // Conduit's published port

  // ---- prerequisites ---------------------------------------------------------
  if (!(await probe(exec, "docker", ["--version"]))) {
    return { text: "Docker isn't installed on this machine. Install it (docs.docker.com/engine/install), make sure your user is in the docker group, then re-run /dave relay wizard.", warning: true };
  }
  if (!(await probe(exec, "docker", ["compose", "version"]))) {
    return { text: "Docker is installed but the compose plugin isn't — install docker-compose-plugin, then re-run.", warning: true };
  }

  if ((await exec("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: TIMEOUT })).code !== 0) {
    return { text: "Cannot reach the Docker daemon. Run docker info in this terminal and check the active context and Docker socket permissions.", warning: true };
  }

  // Existing stack config: reuse as defaults; refuse an unparseable one.
  const existing: CourierConfig = {};
  if (existsSync(cfgPath)) {
    try {
      Object.assign(existing, JSON.parse(readFileSync(cfgPath, "utf8")) as CourierConfig);
    } catch {
      return { text: `${cfgPath} exists but isn't valid JSON — the wizard won't overwrite it. Fix or remove it, then re-run.`, warning: true };
    }
  }
  const envVals = parseEnvFile(envFile(env)); // keeps generated secrets stable across re-runs

  // ---- exposure ---------------------------------------------------------------
  const expOptions = [
    "LAN only — devices on your network reach http://<this-box>:6167",
    "LAN + Cloudflare quick tunnel — no account needed; a random trycloudflare.com URL that changes on every restart",
    "LAN + Cloudflare named tunnel — the stack runs cloudflared; a stable https:// hostname via your tunnel token",
    "LAN + your existing Cloudflare tunnel — cloudflared already runs on this network; no new container, just the hostname",
    "Managed LAN HTTPS — router DNS + local proxy, optionally add your existing tunnel later",
  ];
  const expPick = await ui.select("Who should reach the homeserver? (LAN is always on — this adds WAN access)", expOptions);
  if (expPick === undefined) return CANCELLED;
  const managedHttps = expPick === expOptions[4];
  const exposure: Exposure =
    expPick === expOptions[1] ? "quick" : expPick === expOptions[2] ? "named" : (managedHttps || expPick === expOptions[3]) ? "existing" : "lan";

  let tunnelToken: string | undefined;
  let publicHostname = "";
  const hostnameHint = envVals.CONDUIT_WELL_KNOWN_CLIENT?.match(/^https:\/\/([a-z0-9.-]+)$/i)?.[1] ?? "matrix.example.com";
  if (exposure === "named") {
    tunnelToken = ((await ui.input("Tunnel token — Cloudflare Zero Trust → Networks → Tunnels → yours → token:", envVals.TUNNEL_TOKEN ?? "")) ?? "").trim();
    if (!tunnelToken) return CANCELLED;
    if (!tunnelToken.startsWith("eyJ")) return { text: `That doesn't look like a Cloudflare tunnel token (they're JWTs, starting with eyJ…). Check Zero Trust → Networks → Tunnels → your tunnel → token.`, warning: true };
    publicHostname = ((await ui.input("Public hostname routed to the tunnel (point it at http://conduit:6167 in the dashboard):", hostnameHint)) ?? "").trim();
    if (!publicHostname) return CANCELLED;
  } else if (exposure === "existing") {
    publicHostname = ((await ui.input(managedHttps ? "HTTPS hostname for Element X on Wi-Fi and through your future tunnel (e.g. matrix.example.com):" : "Public hostname on your tunnel — add an ingress rule for it → http://<this-box>:6167 (or http://localhost:6167 if cloudflared runs here):", hostnameHint)) ?? "").trim();
    if (!publicHostname) return CANCELLED;
  }

  if (publicHostname && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$/i.test(publicHostname)) {
    return { text: "Enter a hostname such as matrix.example.com, without a scheme, port or path.", warning: true };
  }
  const lanIp = (await probe(exec, "hostname", ["-I"]))?.split(/\s+/)[0];
  let lanProxy: StackOptions["lanProxy"];
  if (managedHttps) {
    const address = (await ui.input("Relay host LAN IPv4 for HTTPS (e.g. 192.168.1.10). Point the router DNS record here:", envVals.LAN_PROXY_IP ?? lanIp))?.trim();
    if (!address) return CANCELLED;
    if (!isIPv4(address) || address.startsWith("127.") || address === "0.0.0.0") return { text: "Enter the relay host’s LAN IPv4 address.", warning: true };
    const tokenFile = (await ui.input("Absolute path to a private Cloudflare DNS API token file (Zone DNS Edit and Zone Read on this zone only). Enter the path, never the token:", envVals.LAN_PROXY_TOKEN_FILE ?? path.join(homedir(), ".config", "dave", "cloudflare-dns-token")))?.trim();
    if (!tokenFile) return CANCELLED;
    const info = /^\/[a-zA-Z0-9_./-]+$/.test(tokenFile) ? statSync(tokenFile, { throwIfNoEntry: false }) : undefined;
    if (!info?.isFile() || !info.size || (info.mode & 0o077) !== 0) {
      return { text: "Use an existing nonempty private token file (chmod 600) with an absolute path containing letters, digits, dots, slashes, underscores or dashes.", warning: true };
    }
    lanProxy = { address, tokenFile };
  }
  let clientUrl = publicHostname ? `https://${publicHostname}` : undefined;
  if (exposure === "lan") {
    const suggested = envVals.CONDUIT_WELL_KNOWN_CLIENT || (lanIp ? `http://${lanIp}:6167` : "");
    const input = (await ui.input("Account provider URL your phone can reach, e.g. http://192.168.1.10:6167 or https://matrix.example.com", suggested))?.trim();
    if (!input) return CANCELLED;
    try {
      const url = new URL(input);
      if (!/^https?:$/.test(url.protocol) || ![url.origin, url.origin + "/"].includes(input)) throw new Error();
      clientUrl = url.origin;
    } catch {
      return { text: "Enter a full HTTP or HTTPS origin, including the published port for direct LAN access (e.g. http://192.168.1.10:6167).", warning: true };
    }
  }

  // ---- server name (baked into MXIDs and the Conduit db) ------------------------
  const serverDefault = envVals.CONDUIT_SERVER_NAME || publicHostname || `${hostname().split(".")[0] || "dave"}.local`;
  const serverName = envVals.CONDUIT_SERVER_NAME || ((await ui.input("Matrix server name (e.g. dave.local, without scheme or port) — the domain in user IDs (@you:NAME), permanent once the database initializes:", serverDefault)) ?? "").trim();
  if (!serverName) return CANCELLED;
  if (!/^[a-z0-9][a-z0-9.\-]*$/i.test(serverName)) return { text: `"${serverName}" isn't a valid server name (letters, digits, dots, dashes).`, warning: true };


  // ---- bot account ----------------------------------------------------------------
  const deviceId = existing.deviceId ?? newDeviceId();
  const canKeep = Boolean(existing.matrix?.accessToken) && existing.matrix?.homeserverUrl === CONDUIT_INTERNAL_URL;
  const tokenOptions = [...(canKeep ? ["Keep the saved bot token"] : []), "Register a fresh bot account on the homeserver"];
  const tokenPick = await ui.select("The bot needs its own account on the new homeserver:", tokenOptions);
  if (tokenPick === undefined) return CANCELLED;
  const registerBot = tokenPick === tokenOptions[tokenOptions.length - 1];
  let botUsername = "dave-bot";
  if (registerBot) {
    botUsername = ((await ui.input("Bot username:", "dave-bot")) ?? "").trim();
    if (!botUsername) return CANCELLED;
  }

  // ---- your account ------------------------------------------------------------------
  const savedAdmin = existing.auth?.adminUserId ? nativeMxid(existing.auth.adminUserId) : "";
  const adminOptions = [
    "Create my Matrix account now — I'll log into my client with it",
    "I'll register myself later — just mark my ID as trusted",
    ...(savedAdmin ? [`Keep existing account ${savedAdmin}`] : []),
  ];
  const adminPick = await ui.select("Your account — the only one the bot obeys:", adminOptions);
  if (adminPick === undefined) return CANCELLED;
  let adminMxid = "";
  let adminUser = "";
  let adminPassword = "";
  if (adminPick === adminOptions[0]) {
    adminUser = ((await ui.input("Your username:", "sawyer")) ?? "").trim();
    if (!adminUser) return CANCELLED;
    adminPassword = (await ui.input(
      `Your password${deps.overBridge ? " — WARNING: this becomes a chat message" : " (it shows on screen; shield it)"}:`,
      "",
    )) ?? "";
    if (!adminPassword) return CANCELLED;
    adminMxid = `@${adminUser}:${serverName}`;
  } else if (savedAdmin && adminPick === adminOptions[2]) {
    adminMxid = savedAdmin;
  } else {
    const existingAdmin = existing.auth?.trustedUsers?.[0] ? nativeMxid(existing.auth.trustedUsers[0]) : "";
    adminMxid = ((await ui.input("Your Matrix ID:", existingAdmin || `@you:${serverName}`)) ?? "").trim();
    if (!adminMxid) return CANCELLED;
    if (!adminMxid.startsWith("@")) return { text: `"${adminMxid}" isn't a Matrix ID (it starts with @) — nothing written.`, warning: true };
  }

  // ---- E2EE / workdir / mode -------------------------------------------------------------
  const encPick = await ui.select(
    "End-to-end encrypt the rooms? On your own server this guards against a later-compromised box reading history.",
    [`On${existing.matrix?.encryption === false ? "" : " (recommended)"}`, "Off"],
  );
  if (encPick === undefined) return CANCELLED;
  const encryption = encPick.startsWith("On");

  const workdir = (
    (await ui.input("Project folder the remote session works in (mounted into the container at the same path):", existing.workdir ?? path.join(homedir(), "Projects"))) ??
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

  // ---- confirm + deploy ---------------------------------------------------------------------
  const summary = [
    `Stack        ${dir} (docker-compose.yml + Dockerfile + .env@0600)`,
    `Server name  ${serverName}`,
    `Exposure     ${exposure === "lan" ? "LAN only" : exposure === "quick" ? "LAN + quick tunnel (URL changes on restart)" : exposure === "named" ? `LAN + named tunnel (https://${publicHostname})` : `LAN + existing tunnel (https://${publicHostname})`}`,
    ...(lanProxy ? [`LAN proxy     ${lanProxy.address}:443 (Traefik obtains and renews a certificate using Cloudflare DNS)`] : []),
    ...(clientUrl ? [`Account provider  ${clientUrl}`] : []),
    `Bot account  ${registerBot ? `@${botUsername}:${serverName} (registered fresh)` : "saved token kept"}`,
    `Trusted user ${adminMxid}${adminUser ? " (account will be created)" : ""}`,
    `E2EE         ${encryption ? "on" : "off"}`,
    `Workdir      ${workdir}`,
    `Mode         ${multiProject ? "multi-project + space" : "single project"}`,
  ].join("\n");
  if (!(await ui.confirm("Write the stack and deploy it?", `${summary}\n\nThe first docker build takes a few minutes.`))) return CANCELLED;

  const registrationToken = envVals.CONDUIT_REGISTRATION_TOKEN || newRegistrationToken();
  const piProbe = await probe(exec, "pi", ["--version"]);
  const piVersion = piProbe && /^\d+\.\d+\.\d+/.test(piProbe.replace(/^v/, "")) ? piProbe.replace(/^v/, "") : "latest";
  if (envVals.LAN_PROXY_IP && !lanProxy) {
    const stop = await exec("docker", composeArgs(compose, "stop", "lan-proxy"), { timeout: TIMEOUT });
    if (stop.code !== 0) return { text: "Could not stop the previous LAN proxy. Check docker compose ps before changing exposure.", warning: true };
  }
  const written = writeRelayStack(env, {
    serverName,
    clientUrl,
    lanProxy,
    exposure,
    tunnelToken,
    uid: process.getuid?.() ?? 1000,
    gid: process.getgid?.() ?? 1000,
    piAgentHome: path.join(homedir(), ".pi"),
    workdir,
    piVersion,
    registrationToken,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  const lines = [`Stack written to ${written.dir} — docker-compose.yml, Dockerfile, .env (0600).`];
  const fail = (step: string, r: { code: number; stdout: string; stderr: string }) =>
    ({ text: `${lines.join("\n")}\n${step} failed (exit ${r.code}):\n${tailOf(`${r.stdout}\n${r.stderr}`.trim(), 8)}\nFix and retry with: docker compose -f ${compose} up -d`, warning: true });

  // Conduit first — the bot/admin accounts register against it before the bridge starts.
  const upConduit = await exec("docker", composeArgs(compose, "up", "-d", "conduit"), { timeout: 180_000 });
  if (upConduit.code !== 0) return fail("docker compose up conduit", upConduit);
  if (!(await waitForHomeserver(fetchImpl, localHs, 45))) {
    const logs = await exec("docker", composeArgs(compose, "logs", "--tail", "15", "conduit"), { timeout: TIMEOUT });
    return {
      text: `${lines.join("\n")}\nConduit didn't answer on ${localHs} within 45s. Recent logs:\n${tailOf(`${logs.stdout}\n${logs.stderr}`.trim(), 12)}`,
      warning: true,
    };
  }

  // Register the bot (its password is generated, used once, never stored — the config
  // keeps the access token the registration returns).
  let accessToken = existing.matrix?.accessToken;
  let botUserId = "";
  if (registerBot) {
    try {
      const reg = await matrixRegister(fetchImpl, localHs, botUsername, newPassword(), registrationToken, deviceId);
      accessToken = reg.accessToken;
      botUserId = reg.userId;
    } catch (error) {
      return { text: `${lines.join("\n")}\nBot registration failed: ${error instanceof Error ? error.message : String(error)}\n(If it says the user exists, re-run and keep the saved token, or register via your client.)`, warning: true };
    }
  } else {
    try {
      botUserId = await matrixWhoami(fetchImpl, localHs, accessToken!);
    } catch {
      return { text: "Conduit is running, but the saved bot token failed verification. Check the bot account before reconfiguring pi-courier.", warning: true };
    }
  }

  // And your account, if you asked for one.
  if (adminUser) {
    try {
      await matrixRegister(fetchImpl, localHs, adminUser, adminPassword, registrationToken);
      lines.push(`Account ${adminMxid} created — log into your client with the password you just set.`);
    } catch (error) {
      lines.push(`Couldn't create ${adminMxid}: ${error instanceof Error ? error.message : String(error)} — register it in your client (the registration token is in ${written.env}).`);
    }
  }

  // Bridge config → the volume the container reads. Homeserver URL is the internal
  // compose DNS name; your client uses the LAN/tunnel URL instead.
  const merged: CourierConfig = {
    ...existing,
    language: "en",
    matrix: { homeserverUrl: CONDUIT_INTERNAL_URL, accessToken, encryption },
    auth: { ...existing.auth, trustedUsers: [`matrix:${adminMxid}`], adminUserId: `matrix:${adminMxid}` },
    workdir,
    instanceName: existing.instanceName ?? hostname(),
    multiProject,
    ...(multiProject ? { space: { ...existing.space, enabled: true } } : {}),
    deviceId,
    autoConnect: existing.autoConnect ?? true,
    debug: existing.debug ?? true,
  };
  writeConfig(cfgPath, merged);

  const startedAt = new Date().toISOString();
  const up = await exec("docker", composeArgs(compose, "up", "-d", "--force-recreate", "--no-deps", COURIER), { timeout: 600_000 });
  if (up.code !== 0) return fail("docker compose up", up);
  if (lanProxy) {
    const proxy = await exec("docker", composeArgs(compose, "up", "-d", "--force-recreate", "--no-deps", "lan-proxy"), { timeout: 180_000 });
    if (proxy.code !== 0) return fail("Start LAN HTTPS proxy", proxy);
    lines.push(`On your router, add a local DNS A record: ${publicHostname} → ${lanProxy.address}. Check certificate issuance with docker compose -f ${compose} logs lan-proxy.`);
  }
  if (exposure === "quick" || exposure === "named") {
    const tunnel = await exec("docker", composeArgs(compose, "up", "-d", "cloudflared"), { timeout: 180_000 });
    if (tunnel.code !== 0) return fail("Start cloudflared", tunnel);
  }
  lines.push(`Containers up (config ${cfgPath}, 0600).`);

  // Watch the bridge log until it reports a Matrix connection.
  let ready = false;
  let logTail = "";
  for (let i = 0; i < 12 && !ready; i++) {
    const lg = await exec("docker", composeArgs(compose, "logs", "--tail", "40", "--since", startedAt, COURIER), { timeout: TIMEOUT });
    logTail = `${lg.stdout}\n${lg.stderr}`;
    if (/matrix connected|transports connected|ready\.\s*waiting|waiting for messages/i.test(logTail)) ready = true;
    else await sleep(4_000);
  }
  lines.push(
    ready
      ? `Bridge connected as ${botUserId || "the bot"}.`
      : `Bridge didn't report a Matrix connection yet — check: docker compose -f ${compose} logs -f ${COURIER}\n${tailOf(logTail.trim(), 6)}`,
  );

  // Where your client points.
  const clientUrls = [`LAN: http://${lanIp ?? "<this-box>"}:6167`];
  if (exposure === "named") clientUrls.push(`WAN: https://${publicHostname}`);
  if (exposure === "existing") {
    clientUrls.push(`WAN: https://${publicHostname} — set the existing tunnel ingress rule to HTTP on the relay host, e.g. http://${lanIp ?? "<relay-LAN-IP>"}:6167`);
    lines.push(`For offline Wi-Fi access, configure LAN DNS to resolve ${publicHostname} to your LAN HTTPS proxy. The proxy must present a phone-trusted certificate for that name and forward to Conduit on port 6167.`);
  }
  if (exposure === "quick") {
    let quickUrl = "";
    for (let i = 0; i < 5 && !quickUrl; i++) {
      const ql = await exec("docker", composeArgs(compose, "logs", "cloudflared"), { timeout: TIMEOUT });
      quickUrl = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(`${ql.stdout}\n${ql.stderr}`)?.[0] ?? "";
      if (!quickUrl) await sleep(3_000);
    }
    clientUrls.push(quickUrl ? `WAN: ${quickUrl} (changes on restart)` : "WAN: quick tunnel starting — the URL is in `docker compose -f <file> logs cloudflared`");
  }
  let localTlsReady = true;
  if (lanProxy) {
    const local = await exec("curl", ["--noproxy", "*", "--silent", "--fail", "--max-time", "5",
      "--resolve", `${publicHostname}:443:${lanProxy.address}`, `${clientUrl}/_matrix/client/versions`], { timeout: TIMEOUT });
    try {
      const versions: unknown = JSON.parse(local.stdout)?.versions;
      localTlsReady = local.code === 0 && Array.isArray(versions) && versions.length > 0;
    } catch {
      localTlsReady = false;
    }
    lines.push(localTlsReady ? "Trusted HTTPS verified directly against the LAN proxy."
      : "LAN HTTPS verification pending. Allow time for certificate issuance, then check the proxy logs and retry from Wi-Fi.");
  }
  let providerReady = false;
  if (clientUrl) {
    try {
      const readJson = async (path: string): Promise<unknown> => {
        const response = await fetchImpl(clientUrl + path, { signal: AbortSignal.timeout(5000), redirect: "error" });
        if (!response.ok) throw new Error();
        return response.json();
      };
      const discovery = await readJson("/.well-known/matrix/client") as { "m.homeserver"?: { base_url?: string } };
      const api = await readJson("/_matrix/client/versions") as { versions?: string[] };
      providerReady = discovery?.["m.homeserver"]?.base_url?.replace(/\/$/, "") === clientUrl && Array.isArray(api?.versions) && api.versions.length > 0;
    } catch {
      // A tunnel can be configured after deployment or inaccessible from the host.
    }
    lines.push(providerReady ? "Provider discovery and Matrix API verified from this host."
      : "Provider check failed from this host. Check DNS, tunnel ingress, and whether the provider serves Matrix JSON at /.well-known/matrix/client and /_matrix/client/versions.");
  }
  lines.push(
    ...(clientUrl ? [`Element X account provider: ${clientUrl}`, `On your phone, open ${clientUrl}/_matrix/client/versions and check for a JSON versions list.`] : []),
    `Matrix endpoints: ${clientUrls.join("  ·  ")}`,
    `Sign in as ${adminMxid} and DM the bot (${botUserId || `@${botUsername}:${serverName}`}).`,
    `Manage it from here with /dave relay status|logs|restart, or on the host: docker compose -f ${compose} ps|logs|down`,
  );
  return { text: lines.join("\n"), ...(ready && localTlsReady && (!clientUrl || providerReady) ? {} : { warning: true }) };
}
