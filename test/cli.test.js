/**
 * The terminal client against a tiny stand-in for the API: only the routes
 * these tests hit. The CLI runs as a child process with its own HOME.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'cli/bin/feature-agent.js');
const TMP = join(ROOT, '.tmp-cli-test');
const KEY = 'fa_test_key_that_must_never_be_printed';
const QUOTA_MESSAGE = "you have used today's 3 features on the free plan. It resets at midnight UTC. Pro gives 100 a day from $9, paid with crypto, no card: https://feature.agent.pit.world/pricing";

const FEATURE = {
  id: 'feat12345678', root_id: 'feat12345678', name: 'Orders CSV export', summary: 'Adds an Export CSV button above the orders table.',
  origin: 'https://shop.example', matches: ['https://shop.example/orders/*'], hosts: [], notes: ['reads the orders table on the page'],
  state: 'draft', version: 1, prompt: 'add a CSV export button', share_url: null, installs: 0,
};
const ME = {
  account: { id: 'acct1', name: 'Builder', plan: 'trial', trial_days_left: 30, pro_days_left: 0 },
  quota: { plan: 'trial', limits: { builds: 25, ai: 200 }, used: { builds: 1, ai: 0 }, left: { builds: 24, ai: 200 } },
};

const seen = { signups: 0, signupBody: null, builds: [], jobPolls: 0 };
let server;
let url;
let home;

before(async () => {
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
        return send(201, { account: ME.account, key: KEY, quota: ME.quota });
      }
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'no account key' });
      if (route === 'GET /api/v1/me') return send(200, ME);
      if (route === 'POST /api/v1/features/build') {
        seen.builds.push(body);
        if (/quota/.test(body.prompt)) return send(402, { error: QUOTA_MESSAGE });
        seen.jobPolls = 0;
        return send(202, { job: 'job1', state: 'running' });
      }
      if (route === 'GET /api/v1/jobs/job1') {
        seen.jobPolls++;
        if (seen.jobPolls < 3) return send(200, { id: 'job1', kind: 'build', state: 'running', step: seen.jobPolls === 1 ? 'Reading the page' : 'Writing the feature', result: null, error: null });
        return send(200, { id: 'job1', kind: 'build', state: 'done', step: 'Done', result: { feature: FEATURE, attempts: 1 }, error: null });
      }
      if (route === 'GET /api/v1/features') return send(200, { features: [FEATURE] });
      return send(404, { error: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
  mkdirSync(TMP, { recursive: true });
  home = mkdtempSync(join(TMP, 'home-'));
});

after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(TMP, { recursive: true, force: true });
});

/** Run the CLI; resolves with its exit code and what it printed. */
function cli(args, env = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { PATH: process.env.PATH, HOME: home, FEATURE_AGENT_URL: url, FEATURE_AGENT_POLL_MS: '15', NO_COLOR: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

const key = (name, char) => ({ type: 'key', name, key: name, char, ctrl: false, alt: false, shift: false, raw: char || '' });

test('first use makes a free account and saves the key with mode 0600', async () => {
  const r = await cli(['whoami']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen.signups, 1);
  assert.deepEqual(seen.signupBody, { label: 'cli' });
  const file = join(home, '.feature-agent.json');
  assert.ok(existsSync(file), 'the key file exists');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.key, KEY);
  assert.equal(saved.url, url);
  assert.match(r.stderr, /free/i);
  assert.match(r.stderr, /no card/i);
  assert.match(r.stdout, /Plan:\s+trial \(30 days left\)/);
  assert.match(r.stdout, /24 left of 25/);
  assert.ok(!(r.stdout + r.stderr).includes(KEY), 'the key is never printed');

  const again = await cli(['usage']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(seen.signups, 1, 'the saved key is reused');
  assert.equal(again.stderr, '', 'the welcome is said once');
});

test('build polls the job until it is done and prints the feature', async () => {
  const r = await cli(['build', 'https://shop.example/orders', 'add', 'a', 'CSV', 'export', 'button']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.builds.at(-1), { prompt: 'add a CSV export button', url: 'https://shop.example/orders' });
  assert.equal(seen.jobPolls, 3);
  assert.match(r.stdout, /Orders CSV export/);
  assert.match(r.stdout, /Adds an Export CSV button/);
  assert.match(r.stdout, /https:\/\/shop\.example\/orders\/\*/);
  assert.match(r.stdout, /reads the orders table/);
  assert.match(r.stdout, /feat12345678/);
  assert.match(r.stderr, /Writing the feature/);
});

test('ls --json prints JSON that parses', async () => {
  const r = await cli(['ls', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).features[0].id, FEATURE.id);

  const plain = await cli(['ls']);
  assert.match(plain.stdout, /^https:\/\/shop\.example$/m);
  assert.match(plain.stdout, /draft\s+v1\s+Orders CSV export/);
});

test('a 402 prints the message from the server and exits 1', async () => {
  const r = await cli(['build', 'https://shop.example/orders', 'over', 'quota']);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.toLowerCase().includes(QUOTA_MESSAGE.toLowerCase()), r.stderr);
  assert.equal(r.stdout, '');
});

test('a rejected key is explained without printing it', async () => {
  const r = await cli(['whoami'], { FEATURE_AGENT_KEY: 'fa_wrong_key_value' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /FEATURE_AGENT_KEY was not accepted/);
  assert.ok(!r.stderr.includes('fa_wrong_key_value'));
});

test('two first calls at once (the dashboard loading) still make one account', async () => {
  const { createClient } = await import('../cli/lib/api.js');
  const saved = { HOME: process.env.HOME, FEATURE_AGENT_URL: process.env.FEATURE_AGENT_URL, FEATURE_AGENT_KEY: process.env.FEATURE_AGENT_KEY };
  process.env.HOME = mkdtempSync(join(TMP, 'home-'));
  process.env.FEATURE_AGENT_URL = url;
  delete process.env.FEATURE_AGENT_KEY;
  try {
    const before = seen.signups;
    const said = [];
    const api = createClient({ say: (line) => said.push(line) });
    const [me, list] = await Promise.all([api.me(), api.list()]);
    assert.equal(me.account.plan, 'trial');
    assert.equal(list.features.length, 1);
    assert.equal(seen.signups, before + 1);
    assert.equal(said.length, 1);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('no arguments outside a terminal prints help', async () => {
  const r = await cli([]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Usage: feature-agent/);
  const typo = await cli(['biuld']);
  assert.equal(typo.code, 1);
  assert.match(typo.stderr, /no "biuld" command/);
  for (const name of ['build', 'ls', 'show', 'rollback', 'export', 'upgrade', 'login', 'logout', 'mcp', 'tui']) assert.match(r.stdout, new RegExp(`\\n  ${name}\\b`));
});

test('the dashboard draws features by site, shows the selected one, and takes keys and clicks', async () => {
  const { createDashboard } = await import('../cli/lib/tui.js');
  const { renderToScreen } = await import('../cli/node_modules/@profullstack/hqtui/dist/index.js');
  const calls = [];
  const second = { ...FEATURE, id: 'feat2', name: 'Dark mode toggle', state: 'on', version: 3, origin: 'https://news.example', matches: ['https://news.example/*'], share_url: 'https://feature.agent.pit.world/f/abc' };
  const api = {
    me: async () => ME,
    list: async () => ({ features: [FEATURE, second] }),
    setState: async (id, state) => {
      calls.push(['setState', id, state]);
      return { ...second, state };
    },
  };
  const dash = createDashboard(api);
  await dash.refresh();
  const draw = () => renderToScreen(dash.view, { width: 110, height: 28 });

  let screen = draw();
  assert.ok(screen.contains('trial, 30 days left'), screen.text());
  assert.ok(screen.contains('24 of 25 builds'));
  assert.ok(screen.contains('shop.example'));
  assert.ok(screen.contains('news.example'));
  assert.ok(screen.contains('Adds an Export CSV button'), 'the first feature is selected and shown');

  dash.onKey(key('down'));
  screen = draw();
  assert.equal(dash.selected().id, 'feat2');
  assert.ok(screen.contains('https://feature.agent.pit.world/f/abc'), 'the share link of the selected feature');

  const at = screen.find('draft v1');
  assert.ok(at && screen.click(at.x, at.y), 'a click lands on the list');
  assert.equal(dash.selected().id, FEATURE.id);

  dash.onKey(key('down'));
  await dash.onKey(key('enter'));
  assert.deepEqual(calls, [['setState', 'feat2', 'off']]);
  assert.ok(draw().contains('Dark mode toggle is off.'));

  dash.onKey(key('b', 'b'));
  assert.ok(draw().contains('Build a feature'));
  dash.onKey(key('q', 'q'));
  assert.equal(dash.state.dialog.fields[0].value, 'https://news.example/q', 'q types into a prompt instead of quitting');
});
