# DAVE over a self-hosted relay (Matrix)

Talk to DAVE from your phone through a Matrix homeserver you control. A small service,
[pi-courier](https://github.com/Hi-Barry/pi-courier), runs `pi --mode rpc` on the server and
relays text both ways. Guard approvals arrive as chat questions you answer with a reply or a
reaction tap. The terminal does not need to stay open.

This replaces the Telegram bridge (removed; see [relay-review](relay-review/spec.md) for why).
Any Matrix client works — Element X, Element Web, FluffyChat — there is no custom app to install.

v1 is **text only, Linux server only (Ubuntu 24.04+)**, same as the bridge it replaces.

## Set up (once, on the server)

1. Install DAVE and pi the usual way (`setup.sh`) and connect a model provider. pi-courier needs
   Node ≥ 22.19 and pi ≥ 0.83 installed globally — check `pi --version`.
2. Pick a homeserver (the relay layer):
   - **matrix.org + E2EE** — no server to run. Create a second account for the bot, enable
     encryption in `pi-courier setup`, and matrix.org cannot read room content.
   - **Self-hosted Conduit** — single Rust binary, small footprint, full control.
   - **Self-hosted Synapse** — the standard; heavier but best documented. If you run Synapse,
     raise the bot's rate limit or its live "working" card will lag behind (`rc_message`, or a
     per-user `override_ratelimit`; pi-courier's README has the recipe).
3. Install the bridge, pinned to a reviewed version:

   ```bash
   npm install -g pi-courier@1.8.2
   ```

   On npm ≥ 11 with the install-scripts gate, install once with
   `--allow-scripts=pi-courier,@matrix-org/matrix-sdk-crypto-nodejs` — the gate silently skips the
   postinstall that fetches the (sha256-verified) E2EE native library. Do **not** use
   `pi install npm:pi-courier`: that only adds a usage-hint command inside pi, not the service.
4. Run `pi-courier setup`. It asks for the homeserver URL, the bot's credentials, whether to
   enable E2EE (say yes), and multi-project mode. You become a trusted user; anyone else gets a
   challenge-code pairing flow or no reply.
5. `pi-courier enable` installs a `systemd --user` service; run
   `sudo loginctl enable-linger $USER` so it survives logout and reboots. An optional watchdog
   (`deploy/watchdog/`) restarts a dead bridge and can alert a Matrix room.
6. Open the bot's DM in your Matrix client and send a message.

Config lives at `~/.config/pi-courier/pi-courier.json`. `pi-courier logs`, `restart`, `status`
and `update` manage the service — or from inside DAVE: `/dave relay status`, `/dave relay logs`,
`/dave relay doctor` (checks node, pi, pi-courier, config and the service) and
`/dave relay restart` (confirms first: restarting ends the channel you're talking on for a few
seconds).

**`/dave relay wizard` does the whole setup in place**, and its first question is how the
relay runs:

- **Existing homeserver** — matrix.org or a URL you enter; the bridge runs as a
  `systemd --user` service. It installs the pinned pi-courier if missing (with the npm ≥ 11
  allow-scripts flag so E2EE's native library lands), asks the same questions `pi-courier
  setup` does — bot login or pasted token, your trusted Matrix ID, E2EE, workdir, single- vs
  multi-project — then writes the config atomically at 0600 and offers to `enable` (or
  `restart`, if already running) the service. Existing configs are merged: rerunning pre-fills
  everything and offers to keep the saved token when the homeserver is unchanged. It refuses
  to overwrite a config it can't parse.
- **Self-hosted Docker stack** — renders `docker-compose.yml`, a pinned `Dockerfile`
  (pi + pi-courier@1.8.2, with the allow-scripts flag upstream's image misses on npm ≥ 11)
  and a 0600 `.env` into `~/.pi/agent/relay/`, then `docker compose up -d`. The stack is a
  **Conduit** homeserver (env-only config, federation off, token-gated registration) plus the
  bridge container — which runs as *your* uid with `~/.pi/agent` mounted in (your pi install
  and bin shims are shadowed out), so remote sessions share the same model auth, sessions
  and settings as the terminal. The wizard
  registers the bot account itself through the token-gated client API (and can create your
  account too), writes the bridge config into the stack's `data/config/` volume, and waits
  for the bridge to report a Matrix connection. WAN access is optional: a Cloudflare
  *quick tunnel* (no account, random `trycloudflare.com` URL that changes on restart), a
  *named tunnel* run by the stack (paste the tunnel token; stable hostname, Cloudflare
  provides the SSL), or **your existing tunnel** — if cloudflared already runs on your
  network with a domain, no new container is added; just enter the hostname and route it
  to `http://<this-box>:6167` in your tunnel's ingress rules. Re-running the wizard
  reconfigures in place — generated secrets in `.env` are preserved.

Run it on the server terminal if you can — it works over the bridge too, but warns first
that a password or token you type becomes a chat message. `/dave relay setup` still lists
the manual steps.

### What the wizard asks

Every prompt in order, what it expects, and where the answer lands. Empty input or Esc
cancels with nothing written; nothing is written until the final summary confirm.

**Shared (both paths)**

| Prompt | Expected input | Notes |
|---|---|---|
| Run through the bridge? | y/n | Only when invoked over Matrix — warns that typed secrets become chat messages |
| How should the relay run? | pick one | systemd + existing homeserver, or the self-hosted Docker stack |

**systemd + existing homeserver path**

| Prompt | Expected input | Lands in |
|---|---|---|
| Install pi-courier? | y/n | Shown only if missing; runs `npm install -g pi-courier@1.8.2` |
| Homeserver | pick `matrix.org`, or enter a URL | `matrix.homeserverUrl` |
| Homeserver URL | `https://…` — must start `http://` or `https://` | same |
| Bot credentials | pick: keep saved token (re-runs, same server) · username + password · paste token | `matrix.accessToken` |
| ↳ username / password | `dave-bot` default; password is sent to `/login` once — never stored | exchanged for the token |
| ↳ access token | `syt_…` — verified via `/whoami` before it's kept | same |
| Your Matrix ID | `@you:domain` — must start with `@` | `auth.trustedUsers` + `auth.adminUserId` |
| E2EE | On (recommended) / Off | `matrix.encryption` |
| Workdir | absolute path, default `~/Projects` | `workdir` |
| Mode | single project / multi-project + space | `multiProject`, `space.enabled` |
| Write config? / Start service? | y/n | the only writes happen here |

**Self-hosted Docker stack path**

| Prompt | Expected input | Lands in |
|---|---|---|
| Exposure | pick: LAN · +quick tunnel · +named tunnel · +existing tunnel | compose services |
| ↳ named: tunnel token | the `eyJ…` token from Zero Trust → Networks → Tunnels | `.env` `TUNNEL_TOKEN` (0600) |
| ↳ named/existing: hostname | `matrix.example.com` — your domain; existing tunnels also need an ingress rule → `http://<box>:6167` | default server name |
| ↳ LAN: account provider URL | Full address reachable from your phone, e.g. `http://192.168.1.10:6167` or your HTTPS proxy origin | `CONDUIT_WELL_KNOWN_CLIENT`, the base URL returned by Matrix discovery |
| Matrix server name | `name.tld` — letters, digits, dots, dashes. **Permanent** — it's the MXID domain and baked into Conduit's db | `.env` `CONDUIT_SERVER_NAME` |
| Bot account | pick: keep saved token (re-runs) · register fresh | `matrix.accessToken` |
| ↳ bot username | `dave-bot` default; the password is generated internally, used once, never stored or shown | token straight from `/register` |
| Your account | pick: create it now / register later yourself | — |
| ↳ username + password | you set both; the password lives only in Conduit | a login for your client |
| ↳ or your Matrix ID | `@you:servername` | `auth.trustedUsers` |
| E2EE / workdir / mode | same as above; workdir is bind-mounted at the *same* path in the container | config + compose volume |
| Write the stack and deploy? | y/n | files + `docker compose up -d` |

Secrets you type are never echoed into the result; everything sensitive lands at `0600`
(`.env`, `pi-courier.json`). Re-running the wizard pre-fills from the existing files and
offers to keep saved tokens rather than rotating them.

With the Docker stack deployed, `/dave relay status|logs|restart|doctor` automatically talk
to `docker compose` instead of a systemd unit; `doctor` checks docker, the compose plugin,
container states, the config, and whether Conduit answers on :6167. Manual control:
`docker compose -f ~/.pi/agent/relay/docker-compose.yml ps|logs|down`. The whole stack —
config, database, crypto store — lives in `~/.pi/agent/relay/` and comes down with
`docker compose down`.

### Use a Cloudflare tunnel already running on the LAN

Choose **LAN + your existing Cloudflare tunnel**. In the tunnel’s published
application routes, set the public hostname (for example, `matrix.example.com`)
and an HTTP service URL such as `http://192.168.1.10:6167`. Use the relay host’s
LAN address when the connector runs on another machine. Enter only the public
hostname in the wizard. Element X uses the full HTTPS URL. The courier container
continues to reach Conduit over Docker networking.

For an existing deployment, keep the saved bot token and existing user account.
The wizard retains the original Matrix server name, checks the saved bot token,
recreates the courier container to load its configuration, and tests discovery
and the client API at the provider URL. Test from the phone too. A browser login
page in place of Matrix JSON prevents native client discovery. The tunnel provides
HTTPS on the public route; direct HTTP on the LAN still depends on LAN access controls.

#### Keep the same Element X account online during a WAN outage

Choose **Managed LAN HTTPS** in the Docker wizard to run Traefik alongside
Conduit. Reserve the relay host's LAN IPv4 on the router and make TCP 443
available on that IP. Supply the hostname, LAN IPv4 and an absolute path to
a mode-0600 file containing a Cloudflare API token scoped to the hostname’s
zone with Zone Read and DNS Edit. Store the file outside the relay build
directory and shared project folders. The wizard mounts it as a Compose
secret in the proxy. DNS-01 issuance requires internet during setup and renewal.
The issued certificate and account key persist in the Compose `lan-acme` volume.

Add a local DNS A record on the router pointing the hostname to the relay IP.
If the router cannot serve local records, configure a LAN DNS resolver for
Wi-Fi clients. The wizard checks trusted HTTPS directly on the LAN IP and then
checks discovery through ordinary DNS. Allow time for first issuance. To
connect an existing tunnel later, route the same hostname to the relay host’s
HTTP port 6167. The managed proxy operates independently of the tunnel.

Use one HTTPS account-provider hostname for both routes. Configure your local
DNS resolver to answer for that hostname with the LAN address of an HTTPS
reverse proxy. The phone must use that resolver on Wi-Fi. The proxy needs a
phone-trusted certificate for the hostname and must forward both
`/.well-known/matrix/client` and `/_matrix/` to the existing HTTP origin.
A DNS-01 certificate can be issued and renewed while the internet is available.
Keep the original Matrix server name and advertise the HTTPS provider in discovery.

On cellular, the public hostname should go through Cloudflare Tunnel. Apply any
country allowlist or blocklist as a Cloudflare WAF Block rule scoped to the relay
hostname. Matrix handles login on both routes. Keep the origin port private to the
LAN. A LAN DNS override deliberately routes home traffic outside the edge WAF.

Verify the two paths independently. On cellular, check provider discovery and
`/_matrix/client/versions`. Then test on Wi-Fi with cellular disabled during a
WAN outage. Sign in and exchange a Matrix message. A reply generated by pi during
that outage also requires a model provider reachable on the LAN.

### Element X cannot reach the account provider

On the phone, connect to the relay’s Wi-Fi and open the provider URL with
`/_matrix/client/versions` appended. A JSON versions list confirms the phone
can reach the Matrix API. If it times out, check the LAN address, guest Wi-Fi
isolation, and the Docker host firewall.

Then open `/.well-known/matrix/client` at the same origin. Take the exact
`m.homeserver.base_url` it returns and repeat the versions check there. Older
wizard stacks can publish HTTP on port 6167 while advertising HTTPS on port 443.
To repair one, set `CONDUIT_WELL_KNOWN_CLIENT` under the Conduit service’s
Compose environment to the full reachable provider URL. Apply with
`docker compose -f ~/.pi/agent/relay/docker-compose.yml up -d conduit`.
Keep the existing Matrix server name and account data. Verify discovery again
and enter the base URL in Element X. For encrypted transport use a phone-trusted
HTTPS endpoint that forwards requests to Conduit.

## Using it

Plain text goes to DAVE. Every slash command works because the bridge drives pi over RPC —
`/new`, `/compact`, `/model`, `/guard …`, `/dave …`, `/skill:name` all behave as in the terminal.

When the guard asks a question (confirm/select/input/editor over RPC), the bot posts it as a
chat message:

| Question | Answer |
|---|---|
| confirm | reply `y` / `n`, or tap ✅ / ❌ |
| select | reply the number, or tap the digit reaction (≤ 10 options) |
| input / editor | reply with the text |

A question nobody answers stays open and the call does not run — same semantics as the terminal.
`/stop` mirrors Esc: it clears the queue, aborts the run, and tells you what was dropped.
`/recap` posts a handoff card before `/new`.

With **multi-project mode** on, the bot keeps a management room plus one isolated room per
project (`/pmctl` administers them). Only trusted users can create or enter project rooms —
treat that as today's "listed folders" rule: your work folders join only when you make a room
for them.

## What it can reach (least access by default)

A trusted user is an admin of everything the bot touches — the allowlist is the boundary, same
as the Telegram bridge's user-id check was. Keep `auth.trustedUsers` to exactly you; use
`auth.guestUsers` (middle tier, no admin power) if you ever share the bot.

Keep work projects (`sawyerb-ksu`) off the project list unless you accept that the conversation
passes through the homeserver — your own if self-hosted, matrix.org's otherwise (E2EE limits
that to metadata).

The guard is unchanged: the server's `guard.jsonc` and dial apply, and the person-only floor
(env secrets, opaque commands, sends carrying local input) still requires you, typed. `RUN`
answers arrive as ordinary input questions — you type it in chat.

## How it works

`pi-courier run` drives `pi --mode rpc`, the same protocol the removed Telegram bridge used —
under RPC `ctx.mode = "rpc"` and `ctx.hasUI = true`, so the guard and DAVE cards already take
their `ctx.ui.select` fallback (`.pi/lib/question-card.ts`) and no DAVE extension changed.
Sessions persist to `~/.pi/agent/sessions` and resume across restarts.

## Limits and risks

- **A stolen Matrix account is a stolen DAVE.** The allowlist checks the sender's MXID. Turn on
  your homeserver's two-factor / secure-backup protection, and prefer E2EE rooms.
- **The homeserver is the trust boundary.** Self-hosted: only you. matrix.org: content is safe
  with E2EE on; metadata (who talks, when) is not.
- **Small screen, easy mistakes.** A digit reaction sits one tap from the wrong option — read
  the card before tapping. Persistent saves are protected: over RPC, "don't ask again" (project
  or everywhere) requires typing `SAVE`, the same deliberate-word gate as `RUN`; a mis-tap or a
  wrong word just returns you to the card. Session-only approvals stay one tap.
- **pi-courier is third-party code with a fast release cadence.** Pin the version, review before
  updating, and skip its self-update.
- **The service runs with your account's permissions.** For stronger isolation run it (and pi)
  in a container or VM — same advice pi itself gives.
- Replies arrive per finished turn, not word by word. Tool-loop progress edits a single "working"
  card in place where the client supports edits.
