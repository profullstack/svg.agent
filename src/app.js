import { Hono } from 'hono';
import { existsSync, readFileSync } from 'node:fs';
import { descriptor } from '@profullstack/footer';
import { throttle } from '@profullstack/throttle/hono';
import { clientIp, keyFrom, mountAuth, need, oauthReady, rememberKey, who } from './auth.js';
import * as A from './accounts.js';
import * as F from './features.js';
import { rt } from './rt.js';
import { handleMcp, TOOL_NAMES } from './mcp.js';
import { appPage, docsPage, homePage, securityPage, llmsTxt, pricingPage, sharedPage } from './pages.js';
import { one } from './db.js';
import { FaError } from './util.js';
import { NAME, SITE, VERSION } from './version.js';

export const app = new Hono();

app.use('*', throttle({
  limit: Number(process.env.RATE_LIMIT_PER_MIN || 300),
  headroom: 1,
  identify: (request) => clientIp(request),
  rules: [{ path: '/health', open: true }, { path: '/static/', open: true }],
}));

app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  const api = c.req.path.startsWith('/api/') || c.req.path === '/mcp';
  if (!api) c.header('x-frame-options', 'SAMEORIGIN');
  if (api) {
    // Keys travel in the Authorization header (never a cookie) from extensions and CLIs, so any origin may call.
    c.header('access-control-allow-origin', '*');
    c.header('access-control-allow-headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version');
    c.header('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    c.header('access-control-expose-headers', 'mcp-session-id');
  }
});
app.options('/api/*', (c) => c.body(null, 204));
app.options('/mcp', (c) => c.body(null, 204));

app.onError((e, c) => {
  if (e instanceof FaError) return c.json({ error: e.message }, e.status);
  console.error('unhandled', c.req.method, c.req.path, e);
  return c.json({ error: 'something went wrong on our side' }, 500);
});

/* ---------------------------------------------------------- static -- */
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', webmanifest: 'application/manifest+json', json: 'application/json' };
const read = (rel) => readFileSync(new URL(rel, import.meta.url));
const STATIC = Object.fromEntries(['app.js', 'site.css', 'icon.svg', 'manifest.webmanifest'].map((f) => [f, read(`../public/${f}`)]));
/** The widget's own files, so an extension author can copy them (or fetch a pinned copy in their build). */
const WIDGET = Object.fromEntries(['content.js', 'background.js', 'runtime.js'].map((f) => [f, read(`../packages/widget/src/${f}`)]));
const typeOf = (f) => TYPES[f.split('.').pop()] || 'application/octet-stream';

app.get('/static/:file', (c) => {
  const f = c.req.param('file');
  if (!STATIC[f]) return c.text('not found', 404);
  return c.body(STATIC[f], 200, { 'content-type': typeOf(f), 'cache-control': 'public, max-age=3600' });
});
app.get('/widget/:file', (c) => {
  const f = c.req.param('file');
  if (!WIDGET[f]) return c.text('not found', 404);
  return c.body(WIDGET[f], 200, { 'content-type': typeOf(f), 'cache-control': 'public, max-age=600', 'access-control-allow-origin': '*' });
});
app.get('/favicon.ico', (c) => c.redirect('/static/icon.svg', 301));
app.get('/manifest.webmanifest', (c) => c.body(STATIC['manifest.webmanifest'], 200, { 'content-type': TYPES.webmanifest }));

/** The packaged extension (built into dist/ by scripts/build-extension.mjs at image build). */
app.get('/:zip{feature-agent-(?:extension|firefox)\\.zip}', (c) => {
  const name = c.req.param('zip');
  const file = new URL(`../dist/${name}`, import.meta.url);
  if (!existsSync(file)) return c.text('the extension package is not built on this server', 404);
  return c.body(readFileSync(file), 200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'public, max-age=600' });
});

/* ----------------------------------------------------------- pages -- */
app.get('/', async (c) => c.html(await homePage()));
app.get('/pricing', async (c) => c.html(await pricingPage({ checkout: A.coinpayReady() })));
app.get('/docs', async (c) => c.html(await docsPage()));
app.get('/security', async (c) => c.html(await securityPage()));
app.get('/app', async (c) => c.html(await appPage({ oauth: oauthReady(), checkout: A.coinpayReady() })));
app.get('/f/:slug', async (c) => {
  let f = null;
  try {
    f = F.sharedBySlug(c.req.param('slug'));
  } catch { /* shown as not found */ }
  return c.html(await sharedPage(f), f ? 200 : 404);
});
app.get('/llms.txt', (c) => c.text(llmsTxt()));
app.get('/robots.txt', (c) => c.text(`User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\nSitemap: ${SITE}sitemap.xml\n`));
app.get('/sitemap.xml', (c) => c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['', 'pricing', 'docs', 'security', 'llms.txt'].map((p) => `<url><loc>${SITE}${p}</loc></url>`).join('')}</urlset>`, 200, { 'content-type': 'application/xml' }));
app.get('/bot', (c) => c.text('feature.agent reads one public page when a customer asks for a feature for it from the API or CLI (structure only: tags, ids, classes, short labels). Up to 1.5 MB, one request, no crawling. Contact: hello@profullstack.com\n'));
app.get('/health', (c) => {
  try {
    one('SELECT 1 AS x');
    return c.json({ ok: true, name: NAME, version: VERSION });
  } catch {
    return c.json({ ok: false }, 503);
  }
});
app.get('/.well-known/openwebring.json', (c) => c.json(descriptor({ site: SITE, name: NAME, madeBy: 'both' })));
app.get('/.well-known/mcp.json', (c) => c.json({ name: NAME, url: `${SITE}mcp`, transport: 'streamable-http', auth: 'Bearer fa_... account key' }));
app.get('/install.sh', (c) => c.body(
  `#!/bin/sh\n# feature.agent CLI + TUI: ${SITE}docs#cli\nset -e\nnpm install -g ${SITE}feature-agent-cli.tgz\necho "installed: run feature-agent (it makes a free account on first use)"\n`,
  200, { 'content-type': 'text/x-shellscript; charset=utf-8' },
));
let cliTgz = null;
app.get('/feature-agent-cli.tgz', async (c) => {
  if (!cliTgz) cliTgz = await (await import('./cli-pack.js')).packCli();
  return c.body(cliTgz, 200, { 'content-type': 'application/gzip', 'cache-control': 'public, max-age=600' });
});

mountAuth(app);

/* ------------------------------------------------------------- API -- */
const body = async (c) => {
  try {
    return (await c.req.json()) || {};
  } catch {
    return {};
  }
};

app.get('/api/v1', (c) => c.json({ name: NAME, version: VERSION, docs: `${SITE}docs`, mcp: `${SITE}mcp`, auth: 'Authorization: Bearer fa_...', signup: `POST ${SITE}api/v1/signup` }));
app.get('/api/v1/plans', (c) => c.json({ trial_days: A.TRIAL_DAYS(), limits: A.LIMITS(), plans: A.PLANS, checkout: A.coinpayReady(), card_required: false }));

app.post('/api/v1/signup', async (c) => {
  const b = await body(c);
  const out = A.signup({ ip: clientIp(c.req.raw), name: b.name, label: b.label });
  if (b.cookie === true) rememberKey(c, out.key);
  return c.json({ ...out, quota: A.quota(A.getAccount(out.account.id)), note: 'Keep this key: it is your account. Sign in with CoinPay later to use it on other devices.' }, 201);
});

app.get('/api/v1/me', (c) => {
  const a = need(c);
  return c.json({ account: A.view(a), quota: A.quota(a), keys: A.listKeys(a.id), plans: A.PLANS, checkout: A.coinpayReady(), coinpay_signin: oauthReady() });
});
app.post('/api/v1/keys', async (c) => {
  const a = need(c);
  return c.json({ key: A.mintKey(a.id, (await body(c)).label || 'api key') }, 201);
});
app.delete('/api/v1/keys/:id', (c) => c.json(A.revokeKey(need(c).id, c.req.param('id'))));

app.post('/api/v1/checkout', async (c) => {
  const a = need(c);
  return c.json(await A.startCheckout(a.id, (await body(c)).plan));
});
app.get('/pay/return', async (c) => {
  const id = c.req.query('session') || '';
  const p = id ? A.paymentBySession(id) : null;
  if (p && p.status !== 'paid') await A.settleIfPaid(id);
  const paid = p && A.paymentBySession(id)?.status === 'paid';
  const msg = paid ? 'Thank you: Pro is on.' : 'Thank you. Pro switches on as soon as the payment confirms, usually within a few minutes.';
  return c.redirect(`/app?notice=${encodeURIComponent(msg)}`, 302);
});
app.post('/hooks/coinpay', async (c) => c.json(A.handleWebhook(await c.req.text(), c.req.header('x-coinpay-signature'))));

// Features
app.post('/api/v1/features/build', async (c) => c.json(F.startBuild(need(c), await body(c)), 202));
app.get('/api/v1/jobs/:id', (c) => c.json(F.getJob(need(c), c.req.param('id'))));
app.get('/api/v1/features', (c) => c.json({
  features: F.listFeatures(need(c), { origin: c.req.query('origin'), state: c.req.query('state'), code: c.req.query('code') === '1' }),
}));
app.get('/api/v1/features/:id', (c) => c.json(F.getFeature(need(c), c.req.param('id'))));
app.patch('/api/v1/features/:id', async (c) => c.json(F.patchFeature(need(c), c.req.param('id'), await body(c))));
app.delete('/api/v1/features/:id', (c) => c.json(F.deleteFeature(need(c), c.req.param('id'))));
app.get('/api/v1/features/:id/versions', (c) => c.json({ versions: F.versions(need(c), c.req.param('id')) }));
app.post('/api/v1/features/:id/rollback', async (c) => c.json(F.rollback(need(c), c.req.param('id'), (await body(c)).version)));
app.post('/api/v1/features/:id/share', async (c) => c.json(F.share(need(c), c.req.param('id'), (await body(c)).on !== false)));
app.get('/api/v1/features/:id/userscript', (c) => {
  const a = need(c);
  const f = F.getFeature(a, c.req.param('id'));
  const name = f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || f.id;
  return c.body(F.exportUserscript(a, f.id), 200, { 'content-type': 'text/javascript; charset=utf-8', 'content-disposition': `attachment; filename="${name}.user.js"` });
});
// Runtime calls from a running feature: fa.store, fa.shared, fa.ai
app.post('/api/v1/features/:id/rt', async (c) => {
  const b = await body(c);
  return c.json(rt(need(c), c.req.param('id'), b.op, b.args || {}));
});

// Shared features
app.get('/api/v1/shared/:slug', (c) => c.json(F.sharedBySlug(c.req.param('slug'))));
app.post('/api/v1/shared/:slug/install', (c) => c.json(F.installShared(need(c), c.req.param('slug')), 201));

/* ------------------------------------------------------------- MCP -- */
app.all('/mcp', (c) => handleMcp(c.req.raw, who(c)));

app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'not found' }, 404) : c.text('not found', 404)));

export { TOOL_NAMES, keyFrom };
