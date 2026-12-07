import test from 'node:test';
import assert from 'node:assert/strict';
import { open, run, one } from '../src/db.js';

process.env.SITE_URL = 'https://sv.test/';
process.env.SIGNUPS_PER_IP_PER_DAY = '1000';
process.env.FREE_GENERATIONS = '2';
open(':memory:');

const { app } = await import('../src/app.js');
const A = await import('../src/accounts.js');
const S = await import('../src/svg.js');
const { setAi } = await import('../src/ai.js');
const { setHostingFetch } = await import('../src/hosting.js');
const { sanitizeSvg, extractReply, cleanCss } = await import('../src/sanitize.js');
const { PRESET_NAMES, presetCss } = await import('../src/motion.js');
const { EXAMPLES } = await import('../src/examples.js');

const GOOD = `TITLE: Bouncing ball
\`\`\`svg
<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg">
<rect width="640" height="400" fill="#102"/>
<g transform="translate(320 200)"><g class="m-bob" style="--d:1.2s;--amp:60"><circle r="30" fill="#f60"/></g></g>
<g transform="translate(320 300)"><ellipse class="m-pulse" style="--d:1.2s" rx="40" ry="8" fill="#000" opacity=".4"/></g>
<g transform="translate(100 80)"><circle class="m-twinkle" r="3" fill="#fff"/></g>
</svg>
\`\`\``;
const STILL = `TITLE: Still life
\`\`\`svg
<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="#eee"/><g><circle cx="30" cy="50" r="10"/></g><g><rect x="60" y="40" width="20" height="20"/></g></svg>
\`\`\``;

let replies = [];
let calls = [];
setAi(async (req) => {
  calls.push(req);
  const text = replies.length > 1 ? replies.shift() : replies[0];
  if (text instanceof Error) throw text;
  return { text, provider: 'stub', model: 'stub-1' };
});
const reset = (...r) => {
  replies = r;
  calls = [];
};

const call = async (path, { method = 'GET', key, body, headers = {} } = {}) => {
  const r = await app.request(path, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
};
const signup = async () => (await call('/api/v1/signup', { method: 'POST', body: { label: 'test' } })).json;
const waitJob = async (key, id) => {
  for (let i = 0; i < 400; i++) {
    const j = (await call(`/api/v1/jobs/${id}`, { key })).json;
    if (j.state !== 'running') return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not finish');
};
const make = async (key, body = {}) => {
  const r = await call('/api/v1/animations', { method: 'POST', key, body: { prompt: 'a bouncing ball', ...body } });
  assert.equal(r.status, 202, r.text);
  return waitJob(key, r.json.job_id);
};
const me = async (key) => (await call('/api/v1/me', { key })).json;

/* ------------------------------------------------------------ sanitiser -- */

test('sanitiser removes everything that is not a drawing', () => {
  const r = sanitizeSvg(`<?xml version="1.0"?><svg width="200" height="100" onload="alert(1)">
<script>if (a<b) alert("</g>")</script><style>@import url(http://x/a.css); .bg{fill:url(http://evil/x.png)} .ok{fill:url( "#g" )}</style>
<foreignObject><div onclick="x()">hi</div></foreignObject>
<a href="javascript:alert(1)"><rect width="20" height="20" onclick="x" style="background:url(http://e)"/></a>
<use href="http://evil/x.svg#a"/><use xlink:href="#ok"/><image href="x.png"/>
<animate attributeName="href" values="javascript:alert(1)"/><set attributeName="onclick" to="x"/>
<circle r="5" fill="j&#x61;vascript:1" stroke="&#106;avascript:2"/><iframe src="//e"></iframe></svg>`);
  for (const bad of ['onload', 'onclick', 'script', 'foreignObject', 'javascript', 'evil', '@import', '<a ', '<image', 'alert', 'iframe', 'attributeName="href"']) {
    assert.ok(!r.svg.includes(bad), `leaked ${bad}: ${r.svg}`);
  }
  assert.match(r.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 200 100"/);
  assert.match(r.svg, /<use href="#ok"\/>/);
  assert.match(r.svg, /fill:url\(#g\)/);
  assert.ok(!/ width="200"/.test(r.svg.slice(0, 120)), 'root has no fixed size');
});

test('sanitiser output is well formed even when the input was cut off, and is stable', () => {
  const r = sanitizeSvg('<svg viewBox="0 0 10 10"><g><g class="m-spin" transform="rotate(3)"><rect width="2" height="2"/><path d="M0 0');
  assert.match(r.svg, /<\/g><\/g><\/g><\/svg>$/);
  assert.ok(r.notes.some((n) => /ended early/.test(n)));
  assert.equal(sanitizeSvg(r.svg).svg, r.svg);
  assert.throws(() => sanitizeSvg('no svg here'), /no <svg>/);
});

test('sanitiser repairs the mistakes models make', () => {
  const r = sanitizeSvg(`<svg viewBox="0 0 100 100"><style>.spin{animation:turn 2s linear infinite}@keyframes turn{to{transform:rotate(360deg)}}</style>
<rect class="spin" transform="translate(40 40)" width="20" height="20"/><circle class="m-bob" transform="translate(5 5)" r="3"/><path class="m-draw" d="M0 0L9 9" stroke="#000"/></svg>`);
  assert.match(r.svg, /<g transform="translate\(40 40\)"><rect class="spin" width="20" height="20"\/><\/g>/);
  assert.match(r.svg, /<g transform="translate\(5 5\)"><circle class="m-bob" r="3"\/><\/g>/);
  assert.match(r.svg, /pathLength="1"/);
  assert.match(r.svg, /\.spin\{transform-box:fill-box;transform-origin:center\}/);
  assert.match(r.svg, /prefers-reduced-motion/);
  assert.match(r.svg, /@keyframes m-bob/);
  assert.match(r.svg, /@keyframes m-draw/);
  assert.ok(!/@keyframes m-spin/.test(r.svg), 'only the presets in use are written in');
  assert.equal(r.stats.animated, true);
  assert.deepEqual(r.stats.presets, ['m-bob', 'm-draw']);
});

test('css cleaner cannot be talked out of the style element', () => {
  assert.equal(cleanCss('a{b:c}} x{y:z'), 'a{b:c} x{y:z}');
  const c = cleanCss('</style><script>x</script> a{background:u\\72l(http://e/x);b:expression(alert(1))} @font-face{font-family:x;src:url(http://e/f.woff)} /* x */ b{fill:url("#ok")}');
  for (const bad of ['<', 'http', 'expression', '@font-face', '\\']) assert.ok(!c.includes(bad), `${bad} in ${c}`);
  assert.match(c, /fill:url\(#ok\)/);
});

test('every preset is valid and the examples are clean, animated files', () => {
  const css = presetCss(PRESET_NAMES.map((n) => `m-${n}`));
  for (const n of PRESET_NAMES) assert.ok(css.includes(`@keyframes m-${n}{`), n);
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  assert.ok(EXAMPLES.length >= 3);
  for (const e of EXAMPLES) {
    const r = sanitizeSvg(e.svg);
    assert.equal(r.svg, e.svg, `${e.id} is stable`);
    assert.ok(r.stats.animated && r.stats.shapes >= 3, e.id);
  }
});

test('reply parsing', () => {
  assert.deepEqual(extractReply('TITLE: **Cat**\n```svg\n<svg viewBox="0 0 1 1"><rect/></svg>\n```\nbye'), { title: 'Cat', svg: '<svg viewBox="0 0 1 1"><rect/></svg>' });
  assert.equal(extractReply('<svg viewBox="0 0 1 1"><g><rect/><path d="M0').svg, '<svg viewBox="0 0 1 1"><g><rect/>');
  assert.equal(extractReply('sorry').svg, '');
});

/* ----------------------------------------------------------- accounts -- */

test('signup, me, keys', async () => {
  const s = await signup();
  assert.match(s.key, /^sv_/);
  assert.equal(s.balance.free_left, 2);
  const m = await me(s.key);
  assert.equal(m.account.coinpay, false);
  assert.equal(m.prices.generate_cents, 10);
  assert.equal((await call('/api/v1/me')).status, 401);
  const k = (await call('/api/v1/keys', { method: 'POST', key: s.key, body: { label: 'ci' } })).json.key;
  assert.equal((await me(k)).account.id, m.account.id);
  const id = (await me(s.key)).keys.find((x) => x.label === 'ci').id;
  assert.equal((await call(`/api/v1/keys/${id}`, { method: 'DELETE', key: s.key })).status, 200);
  assert.equal((await call('/api/v1/me', { key: k })).status, 401);
});

/* --------------------------------------------------------- generation -- */

test('a generation makes a clean animated file, uses a free one, and is public by address', async () => {
  const s = await signup();
  reset(GOOD);
  const j = await make(s.key, { style: 'flat', width: 640, height: 400 });
  assert.equal(j.state, 'done', j.error);
  const a = j.animation;
  assert.equal(a.title, 'Bouncing ball');
  assert.equal(a.version, 1);
  assert.match(a.svg, /@keyframes m-bob/);
  assert.equal(a.svg_url, `https://sv.test/a/${a.id}.svg`);
  assert.match(calls[0].user, /Style: flat vector/);
  assert.match(calls[0].system, /m-bob/);
  assert.equal((await me(s.key)).balance.free_left, 1);

  const file = await call(`/a/${a.id}.svg`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(file.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(file.headers.get('access-control-allow-origin'), '*');
  assert.equal(file.text, a.svg);
  assert.match((await call(`/a/${a.id}.svg?dl`)).headers.get('content-disposition'), /bouncing-ball\.svg/);
  assert.equal((await call(`/s/${a.id}`)).status, 200);
  assert.equal((await call('/a/nope.svg')).status, 404);

  // someone else cannot read it through the API, or change it
  const other = await signup();
  assert.equal((await call(`/api/v1/animations/${a.id}`, { key: other.key })).status, 404);
  assert.equal((await call(`/api/v1/animations/${a.id}`, { method: 'DELETE', key: other.key })).status, 404);
});

test('a bad first draft gets one repair pass with the reason', async () => {
  const s = await signup();
  reset('I cannot draw.', GOOD);
  const j = await make(s.key);
  assert.equal(j.state, 'done', j.error);
  assert.equal(calls.length, 2);
  assert.match(calls[1].user, /previous answer was rejected: no <svg> element found/);
});

test('a still picture is rescued with gentle motion rather than charged for nothing', async () => {
  const s = await signup();
  reset(STILL);
  const j = await make(s.key);
  assert.equal(j.state, 'done', j.error);
  assert.match(j.animation.svg, /class="m-bob"/);
  assert.ok(j.animation.notes.some((n) => /still picture/.test(n)));
});

test('a failed generation is not charged', async () => {
  const s = await signup();
  reset('nope', 'still nope');
  const j = await make(s.key);
  assert.equal(j.state, 'failed');
  assert.match(j.error, /nothing was charged/);
  assert.equal((await me(s.key)).balance.free_left, 2);
  reset(new Error('boom'));
  const j2 = await make(s.key);
  assert.equal(j2.state, 'failed');
  assert.equal((await me(s.key)).balance.free_left, 2);
  const kinds = (await call('/api/v1/ledger', { key: s.key })).json.ledger.map((l) => l.kind);
  assert.deepEqual(kinds, ['refund', 'free', 'refund', 'free']);
});

test('input is checked before anything is charged', async () => {
  const s = await signup();
  assert.equal((await call('/api/v1/animations', { method: 'POST', key: s.key, body: { prompt: 'x' } })).status, 400);
  assert.equal((await call('/api/v1/animations', { method: 'POST', key: s.key, body: { prompt: 'a cat', style: 'cubist' } })).status, 400);
  assert.equal((await call('/api/v1/animations', { method: 'POST', body: { prompt: 'a cat' } })).status, 401);
  assert.equal((await me(s.key)).balance.free_left, 2);
});

/* -------------------------------------------------------------- money -- */

test('pay as you go: free first, then the balance, then a 402 that says how to top up', async () => {
  const s = await signup();
  reset(GOOD);
  await make(s.key);
  await make(s.key);
  const r = await call('/api/v1/animations', { method: 'POST', key: s.key, body: { prompt: 'a bouncing ball' } });
  assert.equal(r.status, 402);
  assert.match(r.json.error, /costs \$0\.10 and your balance is \$0\.00/);
  assert.match(r.json.error, /Sign in with CoinPay/);

  // topping up needs a CoinPay sign-in
  assert.equal((await call('/api/v1/topup', { method: 'POST', key: s.key, body: { cents: 500 } })).status, 403);
  const id = (await me(s.key)).account.id;
  run('UPDATE accounts SET coinpay_sub=? WHERE id=?', `sub-${id}`, id);

  const sessions = new Map();
  A.setCoinPay({
    createCheckoutSession: async (o) => {
      const sid = `cs_${sessions.size + 1}`;
      sessions.set(sid, { ...o, status: 'open' });
      return { id: sid, url: `https://pay.test/${sid}` };
    },
    checkoutSession: async (sid) => sessions.get(sid),
  });
  assert.equal((await call('/api/v1/topup', { method: 'POST', key: s.key, body: { cents: 50 } })).status, 400);
  const t = (await call('/api/v1/topup', { method: 'POST', key: s.key, body: { cents: 500 } })).json;
  assert.equal(t.url, 'https://pay.test/cs_1');
  assert.equal(sessions.get('cs_1').amount, 5);

  // unpaid return changes nothing; paid return credits once
  await call(`/pay/return?session=${t.checkout_session_id}`);
  assert.equal((await me(s.key)).balance.cents, 0);
  sessions.get('cs_1').status = 'paid';
  await call(`/pay/return?session=${t.checkout_session_id}`);
  await call(`/pay/return?session=${t.checkout_session_id}`);
  assert.equal((await me(s.key)).balance.cents, 500);

  const j = await make(s.key);
  assert.equal(j.state, 'done');
  assert.equal((await me(s.key)).balance.cents, 490);
  const rf = await call(`/api/v1/animations/${j.animation.id}/refine`, { method: 'POST', key: s.key, body: { prompt: 'make it blue' } });
  assert.equal(rf.status, 202);
  const j2 = await waitJob(s.key, rf.json.job_id);
  assert.equal(j2.state, 'done', j2.error);
  assert.equal(j2.animation.version, 2);
  assert.equal((await me(s.key)).balance.cents, 485);
  assert.match(calls.at(-1).user, /Change it like this: make it blue/);
  assert.ok(!calls.at(-1).user.includes('data-motion'), 'the model is not shown the stylesheet we write');
  A.setCoinPay(null);
});

test('the webhook needs a valid signature', async () => {
  process.env.COINPAY_WEBHOOK_SECRET = 'whsec_test';
  const r = await call('/hooks/coinpay', { method: 'POST', body: { type: 'payment.confirmed' }, headers: { 'x-coinpay-signature': 't=1,v1=bad' } });
  assert.equal(r.status, 401);
  delete process.env.COINPAY_WEBHOOK_SECRET;
});

test('signing in folds an anonymous account into the signed-in one', async () => {
  const anon = await signup();
  reset(GOOD);
  const j = await make(anon.key);
  const anonId = (await me(anon.key)).account.id;
  const first = A.accountForSub('cp-sub-1', 'Ada', null, '1.1.1.1');
  const again = A.accountForSub('cp-sub-1', 'Ada', anonId, '1.1.1.1');
  assert.equal(again.id, first.id);
  assert.equal(one('SELECT account_id FROM animations WHERE id=?', j.animation.id).account_id, first.id);
  assert.equal((await call('/api/v1/me', { key: anon.key })).status, 401);
  // a fresh anonymous account becomes the signed-in account itself
  const anon2 = await signup();
  const id2 = (await me(anon2.key)).account.id;
  assert.equal(A.accountForSub('cp-sub-2', 'Bo', id2).id, id2);
  assert.equal((await me(anon2.key)).account.coinpay, true);
});

/* ------------------------------------------------------------ editing -- */

test('edit by hand, versions, rollback, gallery, delete', async () => {
  const s = await signup();
  reset(GOOD);
  const a = (await make(s.key)).animation;
  const edited = a.svg.replace('fill="#f60"', 'fill="#0af" onclick="x()"').replace('class="m-bob"', 'class="m-spin"');
  const p = await call(`/api/v1/animations/${a.id}`, { method: 'PATCH', key: s.key, body: { svg: edited, title: 'Blue spinner' } });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.version, 2);
  assert.equal(p.json.title, 'Blue spinner');
  assert.match(p.json.svg, /@keyframes m-spin/);
  assert.match(p.json.svg, /<title>Blue spinner<\/title>/);
  assert.ok(!p.json.svg.includes('onclick'));
  assert.equal((await me(s.key)).balance.free_left, 1, 'editing by hand is free');
  assert.equal((await call(`/api/v1/animations/${a.id}`, { method: 'PATCH', key: s.key, body: { svg: 'not an svg' } })).status, 400);

  const v = (await call(`/api/v1/animations/${a.id}/versions`, { key: s.key })).json.versions;
  assert.deepEqual(v.map((x) => [x.version, x.kind]), [[2, 'edit'], [1, 'generate']]);
  const rb = (await call(`/api/v1/animations/${a.id}/rollback`, { method: 'POST', key: s.key, body: { version: 1 } })).json;
  assert.equal(rb.version, 3);
  assert.match(rb.svg, /m-bob/);

  assert.equal((await call('/api/v1/gallery')).json.animations.length, 0);
  await call(`/api/v1/animations/${a.id}`, { method: 'PATCH', key: s.key, body: { public: true } });
  assert.equal((await call('/api/v1/gallery')).json.animations[0].id, a.id);
  assert.match((await call('/gallery')).text, new RegExp(`/a/${a.id}\\.svg`));

  assert.equal((await call(`/api/v1/animations/${a.id}`, { method: 'DELETE', key: s.key })).json.deleted, a.id);
  assert.equal((await call(`/a/${a.id}.svg`)).status, 404);
});

/* ------------------------------------------------------------ hosting -- */

test('publish pushes a standalone site with the person\'s own c0mpute key and never stores it', async () => {
  const s = await signup();
  reset(GOOD);
  const a = (await make(s.key)).animation;
  const no = await call(`/api/v1/animations/${a.id}/publish`, { method: 'POST', key: s.key, body: {} });
  assert.equal(no.status, 400);
  assert.match(no.json.error, /already hosted on c0mpute at https:\/\/sv\.test\/a\//);

  const seen = [];
  let polls = 0;
  setHostingFetch(async (url, init = {}) => {
    seen.push({ url, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'POST') return new Response(JSON.stringify({ push: { id: 'p_1', status: 'queued' }, poll: '/api/v1/hosting/pushes/p_1' }), { status: 202 });
    polls++;
    return new Response(JSON.stringify({ push: polls < 2 ? { status: 'publishing' } : { status: 'live', url: 'https://gateway.c0mpute.com/s/abc123/' } }));
  }, 2);
  const KEY = 'c0k_test_key_1234567890';
  const ok = await call(`/api/v1/animations/${a.id}/publish`, { method: 'POST', key: s.key, body: { c0mpute_key: KEY } });
  assert.equal(ok.status, 202, ok.text);
  assert.equal(ok.json.hosted_state, 'publishing');
  let got;
  for (let i = 0; i < 200; i++) {
    got = (await call(`/api/v1/animations/${a.id}`, { key: s.key })).json;
    if (got.hosted_state !== 'publishing') break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(got.hosted_state, 'live');
  assert.equal(got.hosted_url, 'https://gateway.c0mpute.com/s/abc123/animation.svg');
  assert.equal(seen[0].url, 'https://c0mpute.com/api/v1/hosting/pushes');
  assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.equal(seen[0].body.name, `svg-${a.id}`);
  assert.deepEqual(seen[0].body.files.map((f) => f.path), ['index.html', 'animation.svg']);
  assert.equal(seen[0].body.files[1].text, a.svg);
  assert.ok(!JSON.stringify(one('SELECT * FROM animations WHERE id=?', a.id)).includes(KEY));

  // c0mpute's own refusal is passed on
  setHostingFetch(async () => new Response(JSON.stringify({ error: { message: 'Sign in at https://c0mpute.com/signin' } }), { status: 401 }), 2);
  const bad = await call(`/api/v1/animations/${a.id}/publish`, { method: 'POST', key: s.key, body: { c0mpute_key: KEY } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /did not accept that key/);
});

/* ---------------------------------------------------------- recovery -- */

test('a restart gives held prices back', async () => {
  const s = await signup();
  const id = (await me(s.key)).account.id;
  const hold = A.charge(id, 'generate');
  run('INSERT INTO jobs (id, account_id, kind, charge, created_at, updated_at) VALUES (?,?,?,?,?,?)', 'stuck1', id, 'generate', JSON.stringify(hold), Date.now(), Date.now());
  assert.equal((await me(s.key)).balance.free_left, 1);
  S.recoverJobs();
  assert.equal((await me(s.key)).balance.free_left, 2);
  assert.equal((await call('/api/v1/jobs/stuck1', { key: s.key })).json.state, 'failed');
});

/* -------------------------------------------------------- pages + mcp -- */

test('pages, discovery files and the CLI package', async () => {
  for (const p of ['/', '/pricing', '/docs', '/gallery', '/app', '/llms.txt', '/robots.txt', '/sitemap.xml', '/health', '/install.sh', '/api/v1', '/api/v1/prices', '/api/v1/motion', '/.well-known/mcp.json', '/static/app.js', '/static/site.css', '/examples/sailboat.svg']) {
    const r = await call(p);
    assert.equal(r.status, 200, p);
    assert.ok(!/feature\.agent|feature-agent|fa_\.\.\./.test(r.text), `${p} still mentions the template`);
    assert.ok(!r.text.includes('—'), `${p} has an em dash`);
  }
  assert.equal((await call('/s/nope')).status, 404);
  assert.equal((await call('/api/v1/nope')).status, 404);
  assert.match((await call('/')).text, /\$0\.10/);
  const tgz = await app.request('/svg-agent-cli.tgz');
  assert.equal(tgz.status, 200);
  assert.ok((await tgz.arrayBuffer()).byteLength > 2000);
});

test('mcp lists the tools and runs one', async () => {
  const s = await signup();
  const rpc = (method, params, id = 1) => call('/mcp', { method: 'POST', key: s.key, body: { jsonrpc: '2.0', id, method, params }, headers: { accept: 'application/json, text/event-stream' } });
  const list = await rpc('tools/list', {});
  assert.equal(list.status, 200, list.text);
  const names = list.json.result.tools.map((t) => t.name);
  for (const n of ['generate_animation', 'refine_animation', 'job_status', 'edit_animation', 'publish_animation', 'top_up', 'motion_presets']) assert.ok(names.includes(n), n);
  const acct = await rpc('tools/call', { name: 'account', arguments: {} }, 2);
  assert.equal(JSON.parse(acct.json.result.content[0].text).balance.free_left, 2);
  reset(GOOD);
  const gen = await rpc('tools/call', { name: 'generate_animation', arguments: { prompt: 'a bouncing ball' } }, 3);
  const job = JSON.parse(gen.json.result.content[0].text);
  assert.equal((await waitJob(s.key, job.job_id)).state, 'done');
});
