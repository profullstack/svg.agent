/**
 * The terminal client against a tiny stand-in for the API: only the routes
 * these tests hit. The CLI runs as a child process with its own HOME and its
 * own config directory, so nothing here touches the network or ~/.config.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'cli/bin/svg-agent.js');
const TMP = join(ROOT, `.tmp-cli-test-${process.pid}`);
const KEY = 'sv_test_key_that_must_never_be_printed';
const DEVICE_KEY = 'sv_key_from_the_device_login_1234';
const C0K = 'c0k_test_c0mpute_key_abcdefgh';
const BROKE_MESSAGE = 'your balance is $0.00 and the free generations are used up. A generation costs $0.10: top up with crypto at https://svg.agent.pit.world/app';
const NO_C0MPUTE_KEY = 'publishing needs your c0mpute API key (c0k_...): send it as c0mpute_key. The animation is already hosted at its svg_url.';
const NOT_SIGNED_IN = 'sign in with CoinPay before you top up, so the balance belongs to an account you can get back';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">\n  <style>@keyframes hop{50%{transform:translateY(-80px)}}circle{animation:hop 1.2s infinite}</style>\n  <circle cx="320" cy="300" r="40" fill="#e33"/>\n</svg>';

const summary = (over = {}) => ({
  id: 'anim1', title: 'Bouncing Ball!', prompt: 'a red ball bouncing', style: 'flat', width: 640, height: 400, version: 1, public: true,
  url: 'https://svg.agent.pit.world/s/anim1', svg_url: 'https://svg.agent.pit.world/a/anim1.svg',
  hosted_state: 'none', hosted_url: null, bytes: SVG.length, views: 3, created_at: 1796600000000, updated_at: 1796600000000, ...over,
});
const full = (over = {}) => ({ ...summary(over), svg: SVG, notes: ['one circle, one keyframe'], provider: 'c0mpute', model: 'stand-in' });

const ME = {
  account: { id: 'acct1', name: 'Painter', coinpay: false, created_at: 1796500000000 },
  balance: { cents: 150, usd: '1.50', free_left: 2 },
  prices: { generate_cents: 10, refine_cents: 5, free_generations: 3 },
  topups: [{ cents: 500, label: '$5' }, { cents: 2000, label: '$20' }],
  keys: [{ id: 'k1', label: 'cli', created_at: 1796500000000, last_used: null }],
  checkout: true, coinpay_signin: true,
};

const seen = {};
let server;
let url;
let home;
let work;

function reset() {
  Object.assign(seen, { signups: 0, signupBody: null, generates: [], jobPolls: 0, devicePolls: 0, deviceBody: null, publishes: [], publishPolls: 0, publishing: false, deleted: [], topups: [], patches: [] });
}

before(async () => {
  reset();
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const route = `${req.method} ${req.url.split('?')[0]}`;
      if (route === 'POST /api/v1/signup') {
        seen.signups++;
        seen.signupBody = body;
        return send(201, { account: ME.account, balance: { cents: 0, usd: '0.00', free_left: 3 }, key: KEY, note: 'keep this key: it is your account' });
      }
      if (route === 'GET /api/v1/prices') return send(200, { ...ME.prices, topups: ME.topups, checkout: true, styles: ['flat', 'line'] });
      if (route === 'POST /api/v1/auth/device') {
        seen.deviceBody = body;
        seen.devicePolls = 0;
        return send(200, { device_code: 'dev_secret_code', user_code: 'BCDF-2345', verification_uri: `${url}/device`, verification_uri_complete: `${url}/device?code=BCDF-2345`, expires_in: 600, interval: 3 });
      }
      if (route === 'POST /api/v1/auth/device/token') {
        if (body.device_code !== 'dev_secret_code') return send(400, { error: 'expired_token' });
        seen.devicePolls++;
        if (seen.devicePolls < 3) return send(400, { error: 'authorization_pending' });
        return send(200, { key: DEVICE_KEY });
      }
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${KEY}` && auth !== `Bearer ${DEVICE_KEY}`) return send(401, { error: 'no account key' });
      if (route === 'GET /api/v1/me') return send(200, ME);
      if (route === 'POST /api/v1/topup') {
        seen.topups.push(body);
        if (body.cents === 2000) return send(403, { error: NOT_SIGNED_IN });
        return send(200, { url: 'https://coinpay.example/checkout/cs_1', checkout_session_id: 'cs_1', cents: body.cents });
      }
      if (route === 'POST /api/v1/animations') {
        seen.generates.push(body);
        if (/broke/.test(body.prompt)) return send(402, { error: BROKE_MESSAGE });
        seen.jobPolls = 0;
        return send(202, { job_id: 'job1', state: 'running', kind: 'generate', poll: '/api/v1/jobs/job1', charged: 'one free generation' });
      }
      if (route === 'GET /api/v1/jobs/job1') {
        seen.jobPolls++;
        const base = { id: 'job1', kind: 'generate', created_at: 1796600000000, updated_at: 1796600000000 };
        if (seen.jobPolls < 3) return send(200, { ...base, state: 'running', step: seen.jobPolls === 1 ? 'Sketching the scene' : 'Writing the keyframes' });
        return send(200, { ...base, state: 'done', step: 'Done', animation: full() });
      }
      if (route === 'GET /api/v1/animations') return send(200, { animations: [summary(), summary({ id: 'anim2', title: 'Spinner', version: 4, hosted_state: 'live', hosted_url: 'https://gateway.c0mpute.com/s/site9/' })] });
      if (route === 'GET /api/v1/animations/anim1') {
        if (!seen.publishing) return send(200, full());
        seen.publishPolls++;
        if (seen.publishPolls < 3) return send(200, full({ hosted_state: 'publishing' }));
        return send(200, full({ hosted_state: 'live', hosted_url: 'https://gateway.c0mpute.com/s/site1/' }));
      }
      if (route === 'GET /api/v1/animations/anim2') return send(200, full({ id: 'anim2', title: 'Spinner', hosted_state: 'live', hosted_url: 'https://gateway.c0mpute.com/s/site9/' }));
      if (route === 'POST /api/v1/animations/anim1/publish') {
        seen.publishes.push(body);
        if (!body.c0mpute_key) return send(400, { error: NO_C0MPUTE_KEY });
        seen.publishing = true;
        seen.publishPolls = 0;
        return send(202, { hosted_state: 'publishing', hosted_url: null });
      }
      if (route === 'PATCH /api/v1/animations/anim1') {
        seen.patches.push(body);
        return send(200, full({ ...('title' in body ? { title: body.title } : {}), ...('public' in body ? { public: body.public } : {}), version: body.svg ? 2 : 1 }));
      }
      if (route === 'DELETE /api/v1/animations/anim1') {
        seen.deleted.push('anim1');
        return send(200, { deleted: 'anim1' });
      }
      return send(404, { error: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
  mkdirSync(TMP, { recursive: true });
  home = mkdtempSync(join(TMP, 'home-'));
  work = mkdtempSync(join(TMP, 'work-'));
});

after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(TMP, { recursive: true, force: true });
});

/** A config directory of its own; with `key`, one that is already signed in. */
function configDir(saved) {
  const dir = mkdtempSync(join(TMP, 'xdg-'));
  if (saved) {
    mkdirSync(join(dir, 'svg-agent'), { recursive: true });
    writeFileSync(join(dir, 'svg-agent', 'config.json'), JSON.stringify({ url, key: KEY, ...saved }), { mode: 0o600 });
  }
  return dir;
}
const savedIn = (dir) => JSON.parse(readFileSync(join(dir, 'svg-agent', 'config.json'), 'utf8'));

/** Run the CLI; resolves with its exit code and what it printed. */
function cli(args, { xdg, env = {}, cwd = work, input } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: xdg ?? configDir({}), SVG_AGENT_URL: url, SVG_AGENT_POLL_MS: '15', SVG_AGENT_NO_BROWSER: '1', NO_COLOR: '1', ...env },
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
  });
}

const key = (name, char) => ({ type: 'key', name, key: name, char, ctrl: false, alt: false, shift: false, raw: char || '' });

test('generate with no key makes an account, waits for the job and writes the file', async () => {
  reset();
  const xdg = mkdtempSync(join(TMP, 'xdg-'));
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const r = await cli(['generate', 'a', 'red', 'ball', 'bouncing', '--style', 'flat', '--width', '320', '--seconds', '2'], { xdg, cwd });
  assert.equal(r.code, 0, r.stderr);

  assert.equal(seen.signups, 1, 'an anonymous account was made');
  assert.deepEqual(seen.signupBody, { label: 'cli' });
  assert.match(r.stderr, /Made you an svg\.agent account with 3 free generations/);
  const file = join(xdg, 'svg-agent', 'config.json');
  assert.ok(existsSync(file), 'the key file is under XDG_CONFIG_HOME');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(savedIn(xdg), { url, key: KEY });
  assert.ok(!existsSync(join(home, '.config')), 'nothing was written under HOME');
  assert.ok(!(r.stdout + r.stderr).includes(KEY), 'the key is never printed');

  assert.deepEqual(seen.generates, [{ prompt: 'a red ball bouncing', style: 'flat', width: 320, seconds: 2 }]);
  assert.equal(seen.jobPolls, 3);
  assert.match(r.stderr, /Sketching the scene/);
  assert.match(r.stderr, /Writing the keyframes/);
  const out = join(cwd, 'bouncing-ball.svg');
  assert.equal(readFileSync(out, 'utf8'), `${SVG}\n`);
  assert.match(r.stdout, /Made: Bouncing Ball!/);
  assert.ok(r.stdout.includes(out));
  assert.match(r.stdout, /one free generation/);
  assert.match(r.stdout, /https:\/\/svg\.agent\.pit\.world\/a\/anim1\.svg/);

  const again = await cli(['new', 'a red ball bouncing', '-o', 'mine.svg'], { xdg, cwd });
  assert.equal(again.code, 0, again.stderr);
  assert.equal(seen.signups, 1, 'the saved key is reused');
  assert.ok(!/Made you/.test(again.stderr), 'the welcome is said once');
  assert.equal(readFileSync(join(cwd, 'mine.svg'), 'utf8'), `${SVG}\n`);
});

test('generate --no-wait prints the job and exits without polling', async () => {
  reset();
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const r = await cli(['generate', 'a red ball bouncing', '--no-wait'], { xdg: configDir({}), cwd });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Started job job1 \(one free generation\)/);
  assert.match(r.stdout, /svg-agent job job1 --wait/);
  assert.equal(seen.jobPolls, 0);
  assert.ok(!existsSync(join(cwd, 'bouncing-ball.svg')));

  const asJson = await cli(['generate', 'a red ball bouncing', '--no-wait', '--json'], { xdg: configDir({}), cwd });
  assert.equal(JSON.parse(asJson.stdout).job_id, 'job1');

  const later = await cli(['job', 'job1', '--wait', '-o', 'later.svg'], { xdg: configDir({}), cwd });
  assert.equal(later.code, 0, later.stderr);
  assert.equal(readFileSync(join(cwd, 'later.svg'), 'utf8'), `${SVG}\n`);
});

test('generate -o - prints exactly the SVG on stdout and everything else on stderr', async () => {
  reset();
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const r = await cli(['generate', 'a red ball bouncing', '-o', '-'], { xdg: mkdtempSync(join(TMP, 'xdg-')), cwd });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, SVG);
  assert.match(r.stderr, /Made you an svg\.agent account/);
  assert.match(r.stderr, /Made: Bouncing Ball!/);
  assert.ok(!existsSync(join(cwd, 'bouncing-ball.svg')), 'no file is written');
});

test('login shows the code and link, waits while pending, then saves the key', async () => {
  reset();
  const xdg = configDir({ c0mpute_key: C0K });
  const r = await cli(['login'], { xdg });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.deviceBody, { label: 'cli' });
  assert.match(r.stdout, /BCDF-2345/);
  assert.ok(r.stdout.includes(`${url}/device?code=BCDF-2345`));
  assert.equal(seen.devicePolls, 3, 'two pending answers, then the key');
  assert.match(r.stdout, /Signed in/);
  const saved = savedIn(xdg);
  assert.equal(saved.key, DEVICE_KEY);
  assert.equal(saved.url, url);
  assert.deepEqual(saved.previous, { url, key: KEY }, 'the older key is kept beside it');
  assert.equal(saved.c0mpute_key, C0K, 'other settings survive a login');
  assert.equal(statSync(join(xdg, 'svg-agent', 'config.json')).mode & 0o777, 0o600);
  assert.ok(!(r.stdout + r.stderr).includes(DEVICE_KEY), 'the key is never printed');

  const who = await cli(['whoami'], { xdg });
  assert.equal(who.code, 0, who.stderr);
  assert.match(who.stdout, /Account:\s+Painter/);
  assert.match(who.stdout, /Balance:\s+\$1\.50/);
  assert.match(who.stdout, /Free left:\s+2 generations/);
  assert.match(who.stdout, /\$0\.10 a generation, \$0\.05 a refinement/);

  const bye = await cli(['logout'], { xdg });
  assert.equal(bye.code, 0, bye.stderr);
  assert.deepEqual(savedIn(xdg), { c0mpute_key: C0K }, 'logout forgets the account key only');
});

test('ls, get and rm', async () => {
  reset();
  const xdg = configDir({});
  const ls = await cli(['ls'], { xdg });
  assert.equal(ls.code, 0, ls.stderr);
  const lines = ls.stdout.trimEnd().split('\n');
  assert.match(lines[0], /^ID\s+TITLE\s+SIZE\s+VER\s+BYTES\s+HOSTED\s+UPDATED$/);
  assert.match(lines[1], /^anim1\s+Bouncing Ball!\s+640x400\s+v1\s+\d+ B\s+none\s+2026-/);
  assert.match(lines[2], /^anim2\s+Spinner\s+640x400\s+v4\s+\d+ B\s+live\s+2026-/);
  assert.equal(JSON.parse((await cli(['ls', '--json'], { xdg })).stdout).animations.length, 2);

  const get = await cli(['get', 'anim1'], { xdg });
  assert.equal(get.code, 0, get.stderr);
  assert.match(get.stdout, /Bouncing Ball!/);
  assert.match(get.stdout, /https:\/\/svg\.agent\.pit\.world\/s\/anim1/);
  assert.match(get.stdout, /one circle, one keyframe/);
  assert.match(get.stdout, /a red ball bouncing/);
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const saved = await cli(['get', 'anim1', '-o', 'ball.svg'], { xdg, cwd });
  assert.equal(saved.code, 0, saved.stderr);
  assert.equal(readFileSync(join(cwd, 'ball.svg'), 'utf8'), `${SVG}\n`);
  assert.equal((await cli(['get', 'anim1', '-o', '-'], { xdg })).stdout, SVG);
  assert.equal(JSON.parse((await cli(['get', 'anim1', '--json'], { xdg })).stdout).svg, SVG);

  const unsure = await cli(['rm', 'anim1'], { xdg });
  assert.equal(unsure.code, 1, 'no terminal to ask on, so it refuses');
  assert.match(unsure.stderr, /--yes/);
  assert.deepEqual(seen.deleted, []);
  const rm = await cli(['rm', 'anim1', '--yes'], { xdg });
  assert.equal(rm.code, 0, rm.stderr);
  assert.match(rm.stdout, /Deleted anim1/);
  assert.deepEqual(seen.deleted, ['anim1']);
});

test('push, rename and public change an animation with PATCH', async () => {
  reset();
  const xdg = configDir({});
  const cwd = mkdtempSync(join(TMP, 'work-'));
  writeFileSync(join(cwd, 'edited.svg'), SVG);
  const push = await cli(['push', 'anim1', 'edited.svg'], { xdg, cwd });
  assert.equal(push.code, 0, push.stderr);
  assert.match(push.stdout, /now version 2/);
  assert.equal((await cli(['rename', 'anim1', 'Red', 'ball'], { xdg })).code, 0);
  assert.equal((await cli(['public', 'anim1', 'off'], { xdg })).code, 0);
  assert.deepEqual(seen.patches, [{ svg: SVG }, { title: 'Red ball' }, { public: false }]);
});

test('topup prints the checkout link; with no amount it lists the options', async () => {
  reset();
  const xdg = configDir({});
  const r = await cli(['topup', '5'], { xdg });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.topups, [{ cents: 500 }]);
  assert.match(r.stdout, /https:\/\/coinpay\.example\/checkout\/cs_1/);
  assert.match(r.stdout, /\$5\.00/);

  const options = await cli(['topup'], { xdg });
  assert.equal(options.code, 0, options.stderr);
  assert.match(options.stdout, /\$5\s+svg-agent topup 5\n/);
  assert.match(options.stdout, /\$20\s+svg-agent topup 20\n/);

  const refused = await cli(['topup', '20'], { xdg });
  assert.equal(refused.code, 1);
  assert.ok(refused.stderr.includes(NOT_SIGNED_IN), refused.stderr);
  assert.match(refused.stderr, /svg-agent login/);
});

test('publish with a key polls until the copy is live and prints its address', async () => {
  reset();
  const r = await cli(['publish', 'anim1', '--c0mpute-key', C0K], { xdg: configDir({}) });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.publishes, [{ c0mpute_key: C0K }]);
  assert.equal(seen.publishPolls, 3, 'publishing twice, then live');
  assert.equal(r.stdout, 'https://gateway.c0mpute.com/s/site1/\n');
  assert.ok(!(r.stdout + r.stderr).includes(C0K), 'the c0mpute key is never printed');

  reset();
  const fromEnv = await cli(['publish', 'anim1'], { xdg: configDir({ c0mpute_key: 'c0k_from_the_config_file_1' }), env: { C0MPUTE_API_KEY: 'c0k_from_the_environment_1' } });
  assert.equal(fromEnv.code, 0, fromEnv.stderr);
  assert.deepEqual(seen.publishes, [{ c0mpute_key: 'c0k_from_the_environment_1' }], 'the environment wins over the file');

  reset();
  const xdg = configDir({});
  const set = await cli(['config', 'set', 'c0mpute-key', C0K], { xdg });
  assert.equal(set.code, 0, set.stderr);
  assert.ok(!set.stdout.includes(C0K), 'config set masks the key');
  assert.equal(savedIn(xdg).c0mpute_key, C0K);
  assert.equal(savedIn(xdg).key, KEY, 'the account key is still there');
  const shown = await cli(['config', 'get'], { xdg });
  assert.match(shown.stdout, /c0mpute-key\s+c0k_te\.\.\.efgh/);
  assert.ok(!shown.stdout.includes(C0K) && !shown.stdout.includes(KEY), 'config get masks secrets');
  const fromFile = await cli(['publish', 'anim1'], { xdg });
  assert.equal(fromFile.code, 0, fromFile.stderr);
  assert.deepEqual(seen.publishes, [{ c0mpute_key: C0K }]);
  assert.equal((await cli(['config', 'unset', 'c0mpute-key'], { xdg })).code, 0);
  assert.deepEqual(savedIn(xdg), { url, key: KEY });
});

test('publish without a key explains where to get one and exits non-zero', async () => {
  reset();
  const r = await cli(['publish', 'anim1'], { xdg: configDir({}) });
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /https:\/\/c0mpute\.com\/account/);
  assert.match(r.stderr, /CLI \/ API \/ MCP keys/);
  assert.match(r.stderr, /already served at https:\/\/svg\.agent\.pit\.world\/a\/anim1\.svg/);
  assert.match(r.stderr, /C0MPUTE_API_KEY/);
  assert.match(r.stderr, /config set c0mpute-key/);
  assert.deepEqual(seen.publishes, [], 'the server is not asked to publish');
});

test('embed prints snippets for the file, and for the standalone copy once published', async () => {
  reset();
  const xdg = configDir({});
  const r = await cli(['embed', 'anim1'], { xdg });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('<img src="https://svg.agent.pit.world/a/anim1.svg" alt="Bouncing Ball!" width="640" height="400">'), r.stdout);
  assert.ok(r.stdout.includes('![Bouncing Ball!](https://svg.agent.pit.world/a/anim1.svg)'));
  assert.ok(r.stdout.includes('background: url("https://svg.agent.pit.world/a/anim1.svg") center / contain no-repeat;'));
  assert.ok(!r.stdout.includes('gateway.c0mpute.com'));

  const published = await cli(['embed', 'anim2'], { xdg });
  assert.equal(published.code, 0, published.stderr);
  assert.ok(published.stdout.includes('<img src="https://svg.agent.pit.world/a/anim1.svg"'));
  assert.ok(published.stdout.includes('<img src="https://gateway.c0mpute.com/s/site9/" alt="Spinner" width="640" height="400">'), published.stdout);
  assert.ok(published.stdout.includes('![Spinner](https://gateway.c0mpute.com/s/site9/)'));
  assert.ok(published.stdout.includes('background: url("https://gateway.c0mpute.com/s/site9/") center / contain no-repeat;'));
});

test('a 402 prints the message from the server as it is and exits non-zero', async () => {
  reset();
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const r = await cli(['generate', 'broke', 'again'], { xdg: configDir({}), cwd });
  assert.equal(r.code, 1);
  assert.equal(r.stderr, `${BROKE_MESSAGE}\n`);
  assert.equal(r.stdout, '');
});

test('a rejected key is explained without printing it', async () => {
  const r = await cli(['whoami'], { env: { SVG_AGENT_KEY: 'sv_wrong_key_value' } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no account key/);
  assert.match(r.stderr, /SVG_AGENT_KEY was not accepted/);
  assert.ok(!r.stderr.includes('sv_wrong_key_value'));
});

test('a key saved for one server is never sent to another', async () => {
  reset();
  const xdg = configDir({ url: 'https://elsewhere.example' });
  const r = await cli(['whoami'], { xdg });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /belongs to https:\/\/elsewhere\.example/);
  assert.equal(seen.signups, 0);
});

test('two first calls at once (the dashboard loading) still make one account', async () => {
  reset();
  const { createClient } = await import('../cli/lib/api.js');
  const names = ['HOME', 'XDG_CONFIG_HOME', 'SVG_AGENT_URL', 'SVG_AGENT_KEY'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(TMP, 'xdg-'));
  process.env.SVG_AGENT_URL = url;
  delete process.env.SVG_AGENT_KEY;
  try {
    const said = [];
    const api = createClient({ say: (line) => said.push(line) });
    const [me, list] = await Promise.all([api.me(), api.list()]);
    assert.equal(me.account.name, 'Painter');
    assert.equal(list.animations.length, 2);
    assert.equal(seen.signups, 1);
    assert.equal(said.length, 1);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('no arguments outside a terminal prints help; --help lists every command', async () => {
  const r = await cli([]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Usage: svg-agent/);
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  const names = ['login', 'logout', 'signup', 'whoami', 'balance', 'prices', 'generate', 'refine', 'job', 'ls', 'get', 'open', 'rm', 'versions', 'rollback',
    'push', 'rename', 'public', 'publish', 'embed', 'config', 'topup', 'ledger', 'keys', 'mcp', 'tui'];
  for (const name of names) assert.match(help.stdout, new RegExp(`\\n  ${name}\\b`), name);
  assert.match(help.stdout, /generate\|new/);
  const typo = await cli(['genrate']);
  assert.equal(typo.code, 1);
  assert.match(typo.stderr, /no "genrate" command/);
  assert.equal((await cli(['tui'])).code, 1, 'the dashboard refuses to start without a terminal');
});

test('the stdio MCP bridge lists exactly the 11 tools and calls the API', async () => {
  reset();
  const child = spawn(process.execPath, [BIN, 'mcp'], {
    cwd: work,
    env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: configDir({}), SVG_AGENT_URL: url, SVG_AGENT_NO_BROWSER: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise((r) => child.on('close', r));
  const waiting = new Map();
  let buffer = '';
  child.stdout.on('data', (c) => {
    buffer += c;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      const msg = JSON.parse(line); // anything on stdout that is not the protocol fails here
      waiting.get(msg.id)?.(msg);
    }
  });
  let nextId = 1;
  const call = (method, params) => new Promise((done, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => fail(new Error(`no answer to ${method}`)), 10_000);
    waiting.set(id, (msg) => {
      clearTimeout(timer);
      done(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  try {
    const hello = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(hello.result.serverInfo.name, 'svg-agent');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const { result } = await call('tools/list', {});
    assert.deepEqual(result.tools.map((t) => t.name).sort(), [
      'account', 'delete_animation', 'edit_animation', 'generate_animation', 'get_animation', 'job_status',
      'list_animations', 'prices', 'publish_animation', 'refine_animation', 'top_up',
    ]);
    for (const t of result.tools) assert.equal(t.inputSchema.type, 'object', t.name);
    const publish = result.tools.find((t) => t.name === 'publish_animation');
    assert.deepEqual(Object.keys(publish.inputSchema.properties).sort(), ['c0mpute_key', 'id']);
    assert.deepEqual(publish.inputSchema.required, ['id']);

    const started = await call('tools/call', { name: 'generate_animation', arguments: { prompt: 'a red ball bouncing', style: 'neon' } });
    assert.equal(JSON.parse(started.result.content[0].text).job_id, 'job1');
    assert.deepEqual(seen.generates, [{ prompt: 'a red ball bouncing', style: 'neon' }]);

    const noKey = await call('tools/call', { name: 'publish_animation', arguments: { id: 'anim1' } });
    assert.equal(noKey.result.isError, true);
    assert.equal(noKey.result.content[0].text, NO_C0MPUTE_KEY, 'the explanation from the server is passed through');

    const withKey = await call('tools/call', { name: 'publish_animation', arguments: { id: 'anim1', c0mpute_key: C0K } });
    assert.equal(JSON.parse(withKey.result.content[0].text).hosted_state, 'publishing');
    assert.deepEqual(seen.publishes, [{}, { c0mpute_key: C0K }]);

    const bad = await call('tools/call', { name: 'top_up', arguments: { cents: 'five' } });
    assert.equal(bad.result.isError, true);
  } finally {
    child.stdin.end();
    await closed;
  }
});

test('the dashboard draws the account, the list, the selected animation and a job, and takes keys and the mouse', async () => {
  const { createDashboard } = await import('../cli/lib/tui.js');
  const { renderToScreen } = await import('../cli/node_modules/@profullstack/hqtui/dist/index.js');
  const calls = [];
  const opened = [];
  let c0k = '';
  let list = [summary({ updated_at: Date.now() - 5 * 60_000 }), summary({ id: 'anim2', title: 'Spinner', version: 4, hosted_state: 'live', hosted_url: 'https://gateway.c0mpute.com/s/site9/', updated_at: Date.now() - 3 * 3600_000 })];
  let finishJob;
  const api = {
    me: async () => ME,
    list: async () => ({ animations: list }),
    get: async (id) => full(list.find((a) => a.id === id)),
    generate: async (body) => {
      calls.push(['generate', body]);
      return { job_id: 'job1', state: 'running', kind: 'generate', charged: '$0.10' };
    },
    waitForJob: (id, { onStep }) => {
      onStep('Writing the keyframes');
      return new Promise((done) => { finishJob = () => done({ id, state: 'done', animation: full({ id: 'anim3', title: 'Paper plane' }) }); });
    },
    publishAndWait: async (id, opts) => {
      calls.push(['publish', id, opts.c0mputeKey]);
      return full({ hosted_state: 'live', hosted_url: 'https://gateway.c0mpute.com/s/site1/' });
    },
    topup: async (cents) => {
      calls.push(['topup', cents]);
      return { url: 'https://coinpay.example/checkout/cs_1', checkout_session_id: 'cs_1', cents };
    },
    remove: async (id) => {
      calls.push(['remove', id]);
      list = list.filter((a) => a.id !== id);
      return { deleted: id };
    },
  };
  const cwd = mkdtempSync(join(TMP, 'work-'));
  const dash = createDashboard(api, { cwd: () => cwd, open: (u) => (opened.push(u), true), c0mputeKey: () => c0k });
  await dash.refresh();
  const draw = () => renderToScreen(dash.view, { width: 132, height: 36 });
  const settle = () => new Promise((r) => setTimeout(r, 20));

  let screen = draw();
  assert.ok(screen.contains('Painter'), screen.text());
  assert.ok(screen.contains('$1.50'));
  assert.ok(screen.contains('2 generations'));
  assert.ok(screen.contains('$0.10 a generation'));
  assert.ok(screen.contains('640x400'));
  assert.ok(screen.contains('5m ago'));
  assert.ok(screen.contains('3h ago'));
  assert.ok(screen.contains('a red ball bouncing'), 'the first animation is selected and its request shown');
  assert.ok(screen.contains('one circle, one keyframe'), 'its notes');
  assert.ok(screen.contains('https://svg.agent.pit.world/a/anim1.svg'), 'its links');
  assert.ok(screen.contains('<svg xmlns='), 'the first lines of its code');
  assert.ok(screen.contains('Nothing is running'));

  // The mouse: hover highlights a row, a click selects it, a click on the selected row unfolds the code.
  const row = screen.find('Spinner');
  assert.ok(row && screen.hover(row.x, row.y), 'the list hears the pointer');
  assert.equal(dash.state.hover, 1);
  dash.onMouse({ type: 'mouse', action: 'move', button: 'none', x: 0, y: 0, scroll: 0 });
  assert.equal(dash.state.hover, -1, 'the highlight goes when the pointer leaves the list');
  assert.ok(screen.click(row.x, row.y), 'a click lands on the list');
  assert.equal(dash.selected().id, 'anim2');
  await settle();
  screen = draw();
  assert.ok(screen.contains('https://gateway.c0mpute.com/s/site9/'), 'the standalone copy of the selected animation');
  assert.equal(dash.state.unfolded, false);
  screen.click(row.x, row.y);
  assert.equal(dash.state.unfolded, true);
  dash.onKey(key('up'));
  assert.equal(dash.selected().id, 'anim1');

  // o opens the share page, s saves the file here.
  dash.onKey(key('o', 'o'));
  assert.deepEqual(opened, ['https://svg.agent.pit.world/s/anim1']);
  await dash.onKey(key('s', 's'));
  assert.equal(readFileSync(join(cwd, 'bouncing-ball.svg'), 'utf8'), `${SVG}\n`);

  // p with no c0mpute key explains; with one it publishes.
  dash.onKey(key('p', 'p'));
  screen = draw();
  assert.ok(screen.contains('https://c0mpute.com/account'), screen.text());
  assert.ok(screen.contains('CLI / API / MCP keys'));
  assert.deepEqual(calls, []);
  dash.onKey(key('escape'));
  c0k = C0K;
  await dash.onKey(key('p', 'p'));
  assert.deepEqual(calls.pop(), ['publish', 'anim1', C0K]);
  assert.ok(draw().contains('https://gateway.c0mpute.com/s/site1/'));

  // n asks for a description; q types into it instead of quitting; the job area follows the job.
  dash.onKey(key('n', 'n'));
  assert.ok(draw().contains('New animation'));
  for (const ch of 'a quiet plane') dash.onKey(key(ch === ' ' ? 'space' : ch, ch));
  assert.equal(dash.state.dialog.fields[0].value, 'a quiet plane', 'q types into a prompt');
  dash.onKey(key('enter'));
  dash.onKey(key('enter'));
  await settle();
  assert.deepEqual(calls.pop(), ['generate', { prompt: 'a quiet plane' }]);
  screen = draw();
  assert.ok(screen.contains('Making: Writing the keyframes...'), screen.text());
  list = [summary({ id: 'anim3', title: 'Paper plane', updated_at: Date.now() }), ...list];
  finishJob();
  await settle();
  screen = draw();
  assert.ok(screen.contains('Made: Paper plane ($0.10)'), screen.text());
  assert.equal(dash.selected().id, 'anim3');

  // t lists the amounts and opens the checkout.
  dash.onKey(key('t', 't'));
  screen = draw();
  assert.ok(screen.contains('$5') && screen.contains('$20'), screen.text());
  dash.onKey(key('down'));
  await dash.onKey(key('enter'));
  assert.deepEqual(calls.pop(), ['topup', 2000]);
  assert.equal(opened.at(-1), 'https://coinpay.example/checkout/cs_1');
  assert.ok(draw().contains('https://coinpay.example/checkout/cs_1'));
  dash.onKey(key('enter'));

  // ? shows the keys; d asks first.
  dash.onKey(key('?', '?'));
  assert.ok(draw().contains('top up your balance'));
  dash.onKey(key('escape'));
  dash.onKey(key('d', 'd'));
  assert.ok(draw().contains('Delete this animation?'));
  dash.onKey(key('n', 'n'));
  assert.deepEqual(calls, []);
  dash.onKey(key('d', 'd'));
  await dash.state.dialog.yes();
  assert.deepEqual(calls.pop(), ['remove', 'anim3']);
  assert.ok(draw().contains('Deleted Paper plane.'));
});
