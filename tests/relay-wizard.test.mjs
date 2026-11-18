import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {relayWizard} from '../.pi/lib/relay-wizard.ts';

/** Scripted UI: selects pick by index (or label), inputs/confirm come from queues. */
function fakeUi({selects = [], inputs = [], confirms = []}) {
  const calls = [];
  return {
    calls,
    async select(title, options) {
      const want = selects.shift();
      calls.push(['select', title, options]);
      if (want === undefined) return undefined;
      if (typeof want === 'number') return options[want];
      return options.find((o) => o.includes(want));
    },
    async input(title, placeholder) {
      const v = inputs.shift();
      calls.push(['input', title, v]);
      return v;
    },
    async confirm(title, text) {
      const v = confirms.shift() ?? true;
      calls.push(['confirm', title, v]);
      return v;
    },
  };
}

/** exec that records calls and answers by [cmd, first-arg] match. */
function fakeExec(routes) {
  const calls = [];
  const fn = async (cmd, args = []) => {
    calls.push([cmd, ...args]);
    for (const [match, result] of routes) {
      if (match.every((m, i) => (i === 0 ? cmd === m : args[i - 1] === m))) {
        return typeof result === 'function' ? result(args) : result;
      }
    }
    return {code: 0, stdout: '', stderr: ''};
  };
  return {calls, fn};
}

const ok = (stdout = '') => ({code: 0, stdout, stderr: ''});

/** fetch mock: versions endpoint 200; register does one 401 UIAA round then 200. */
function fakeFetch(registered = {}) {
  const calls = [];
  let sessions = 0;
  const fn = async (url, opts = {}) => {
    calls.push([opts.method ?? 'GET', url]);
    if (url.endsWith('/_matrix/client/v3/account/whoami')) return Response.json({user_id: '@dave-bot:dave.test'});
    if (url.endsWith('/.well-known/matrix/client')) return Response.json({'m.homeserver': {base_url: new URL(url).origin}});
    if (url.endsWith('/_matrix/client/versions')) return new Response('{"versions":["v1.1"]}', {status: 200});
    if (url.endsWith('/_matrix/client/v3/register')) {
      const body = JSON.parse(opts.body);
      if (!body.auth) {
        sessions += 1;
        return new Response(JSON.stringify({session: `s${sessions}`, flows: [{stages: ['m.login.registration_token']}]}), {status: 401});
      }
      registered[body.username] = body;
      return new Response(JSON.stringify({access_token: `tok_${body.username}`, user_id: `@${body.username}:dave.test`, device_id: body.device_id ?? 'DEV'}), {status: 200});
    }
    return new Response('{}', {status: 404});
  };
  return {calls, registered, fn};
}

const tmpEnv = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'relay-wizard-'));
  return {root, env: {DAVE_RELAY_DIR: path.join(root, 'relay'), XDG_CONFIG_HOME: path.join(root, 'xdg')}};
};

test('relay wizard docker path: writes the stack, registers accounts, deploys', async () => {
  const {root, env} = tmpEnv();
  try {
    const ui = fakeUi({
      selects: [1, 'LAN only', 'Register a fresh bot', 'Create my Matrix account', 'On', 'Single project'],
      inputs: ['http://192.168.1.10:6167', 'dave.test', 'dave-bot', 'sawyer', 'pw', '/tmp/workdir'],
      confirms: [true],
    });
    const exec = fakeExec([
      [['docker', '--version'], ok('Docker version 29.10.0')],
      [['docker', 'compose', 'version'], ok('Docker Compose version v5.8.0')],
      [['pi', '--version'], ok('1.5.2')],
      [['docker', 'compose', '-f', path.join(env.DAVE_RELAY_DIR, 'docker-compose.yml'), 'logs', '--tail', '40', '--since'], ok('✅ Matrix connected as @dave-bot:dave.test')],
      [['hostname', '-I'], ok('192.168.1.10 10.0.0.2')],
      [['curl', '--noproxy'], ok(JSON.stringify({versions: ['v1.12']}))],
    ]);
    const fetch = fakeFetch();
    const result = await relayWizard({ui, exec: exec.fn, fetchImpl: fetch.fn, env});
    assert.equal(result.warning, undefined, result.text);

    // Files: compose + Dockerfile + .env + bridge config, all under the relay dir.
    const dir = env.DAVE_RELAY_DIR;
    const compose = readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
    assert.match(compose, /matrixconduit\/matrix-conduit:v0\.10\.17/);
    assert.match(compose, /pi-courier/);
    assert.doesNotMatch(compose, /cloudflared/, 'LAN mode should not include the tunnel');
    assert.ok(existsSync(path.join(dir, 'Dockerfile')));
    const dotenv = readFileSync(path.join(dir, '.env'), 'utf8');
    assert.ok(dotenv.includes('CONDUIT_WELL_KNOWN_CLIENT=http://192.168.1.10:6167'));
    assert.ok(compose.includes('CONDUIT_WELL_KNOWN_CLIENT: ${CONDUIT_WELL_KNOWN_CLIENT}'));
    assert.match(dotenv, /CONDUIT_SERVER_NAME=dave\.test/);
    assert.match(dotenv, /RELAY_WORKDIR=\/tmp\/workdir/);
    assert.match(dotenv, /CONDUIT_REGISTRATION_TOKEN=\S+/);
    assert.doesNotMatch(dotenv, /TUNNEL_TOKEN/);
    assert.equal(statSync(path.join(dir, '.env')).mode & 0o777, 0o600, '.env must be 0600');

    // Bridge config: internal URL, registered token, trusted admin, 0600.
    const cfgPath = path.join(dir, 'data', 'config', 'pi-courier.json');
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    assert.equal(cfg.matrix.homeserverUrl, 'http://conduit:6167');
    assert.equal(cfg.matrix.accessToken, 'tok_dave-bot');
    assert.equal(cfg.matrix.encryption, true);
    assert.deepEqual(cfg.auth.trustedUsers, ['matrix:@sawyer:dave.test']);
    assert.equal(cfg.workdir, '/tmp/workdir');

    // Both accounts registered through the token-gated API.
    assert.deepEqual(Object.keys(fetch.registered).sort(), ['dave-bot', 'sawyer']);

    // Command order: conduit up → (register) → full stack up.
    const ups = exec.calls.map((c) => c.join(' ')).filter((c) => c.includes('up -d'));
    assert.deepEqual(ups, [
      `docker compose -f ${path.join(dir, 'docker-compose.yml')} up -d conduit`,
      `docker compose -f ${path.join(dir, 'docker-compose.yml')} up -d --force-recreate --no-deps pi-courier`,
    ]);
    assert.match(result.text, /Bridge connected/);
    assert.match(result.text, /192\.168\.1\.10:6167/);

    // Add local TLS before the public tunnel route exists.
    const tokenFile = path.join(root, 'dns-token');
    writeFileSync(tokenFile, 'fixture-only', {mode: 0o600});
    const rerun = fakeUi({
      selects: [1, 'Managed LAN HTTPS', 'Keep the saved bot', 'Keep existing account', 'On', 'Single project'],
      inputs: ['matrix.example.com', '192.168.1.10', tokenFile, '/tmp/workdir'],
      confirms: [true],
    });
    const before = fetch.calls.length;
    const migrated = await relayWizard({ui: rerun, exec: exec.fn, fetchImpl: fetch.fn, env});
    assert.equal(migrated.warning, undefined, migrated.text);
    assert.match(migrated.text, /Provider discovery and Matrix API verified/);
    assert.equal(fetch.calls.slice(before).some(([, url]) => url.endsWith('/register')), false);
    const proxyCompose = readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
    assert.match(proxyCompose, /lan-proxy:/);
    assert.match(proxyCompose, /192.168.1.10:443:8443/);
    assert.doesNotMatch(proxyCompose, /cloudflared|fixture-only|docker.sock/);
    assert.ok(exec.calls.some(c => c.slice(-5).join(' ') === 'up -d --force-recreate --no-deps lan-proxy'));
    assert.match(readFileSync(path.join(dir, 'lan-route.yml'), 'utf8'), /Host\(`matrix\.example\.com`\)/);
    const migratedEnv = readFileSync(path.join(dir, '.env'), 'utf8');
    assert.ok(migratedEnv.includes('CONDUIT_WELL_KNOWN_CLIENT=https://matrix.example.com'));
    assert.ok(migratedEnv.includes('CONDUIT_SERVER_NAME=dave.test'));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('relay wizard docker path: existing tunnel adds no cloudflared container', async () => {
  const {root, env} = tmpEnv();
  try {
    const ui = fakeUi({
      selects: [1, 'existing Cloudflare tunnel', 'Register a fresh bot', "I'll register myself", 'Off', 'Single project'],
      inputs: ['matrix.example.com', 'dave.test', 'dave-bot', '@sawyer:dave.test', '/tmp/workdir'],
      confirms: [true],
    });
    const exec = fakeExec([
      [['docker', '--version'], ok('Docker version 29.10.0')],
      [['docker', 'compose', 'version'], ok('Docker Compose version v5.8.0')],
      [['pi', '--version'], ok('1.5.2')],
      [['docker', 'compose', '-f', path.join(env.DAVE_RELAY_DIR, 'docker-compose.yml'), 'logs', '--tail', '40', '--since'], ok('✅ Matrix connected as @dave-bot:dave.test')],
      [['hostname', '-I'], ok('192.168.1.10')],
    ]);
    const result = await relayWizard({ui, exec: exec.fn, fetchImpl: fakeFetch().fn, env});
    assert.equal(result.warning, undefined, result.text);
    const dir = env.DAVE_RELAY_DIR;
    const compose = readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
    assert.doesNotMatch(compose, /cloudflared/, 'existing tunnel = no container');
    const dotenv = readFileSync(path.join(dir, '.env'), 'utf8');
    assert.doesNotMatch(dotenv, /TUNNEL_TOKEN/, 'no token asked or stored');
    assert.match(result.text, /https:\/\/matrix\.example\.com/);
    assert.match(result.text, /ingress rule/);
    assert.match(result.text, /LAN DNS.*matrix\.example\.com/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('relay wizard docker path: refuses an unparseable existing config', async () => {
  const {root, env} = tmpEnv();
  try {
    const cfg = path.join(env.DAVE_RELAY_DIR, 'data', 'config');
    mkdirSync(cfg, {recursive: true});
    writeFileSync(path.join(cfg, 'pi-courier.json'), '{oops');
    const ui = fakeUi({selects: [1]}); // picks the docker option, then stops
    const exec = fakeExec([
      [['docker', '--version'], ok('Docker version 29.10.0')],
      [['docker', 'compose', 'version'], ok('Docker Compose version v5.8.0')],
    ]);
    const result = await relayWizard({ui, exec: exec.fn, fetchImpl: fakeFetch().fn, env});
    assert.equal(result.warning, true);
    assert.match(result.text, /isn't valid JSON/);
    assert.equal(exec.calls.filter((c) => c.includes('up')).length, 0, 'nothing was deployed');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('Docker daemon access is checked before the wizard writes a stack', async () => {
  const {root, env} = tmpEnv();
  try {
    const exec = fakeExec([
      [['docker', '--version'], ok('Docker')],
      [['docker', 'compose', 'version'], ok('Compose')],
      [['docker', 'info'], {code: 1, stdout: '', stderr: 'permission denied'}],
    ]);
    const result = await relayWizard({ui: fakeUi({selects: [1]}), exec: exec.fn, env});
    assert.equal(result.warning, true);
    assert.match(result.text, /Docker daemon/);
    assert.equal(existsSync(env.DAVE_RELAY_DIR), false);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
