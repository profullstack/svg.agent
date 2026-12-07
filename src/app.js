import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { descriptor } from '@profullstack/footer';
import { throttle } from '@profullstack/throttle/hono';
import { clientIp, keyFrom, mountAuth, need, oauthReady, rememberKey, who } from './auth.js';
import * as A from './accounts.js';
import * as S from './svg.js';
import { publish } from './hosting.js';
import { presetList } from './motion.js';
import { handleMcp, TOOL_NAMES } from './mcp.js';
import { appPage, docsPage, galleryPage, homePage, llmsTxt, pricingPage, sharePage } from './pages.js';
import { EXAMPLES } from './examples.js';
import { one } from './db.js';
import { AppError } from './util.js';
import { NAME, SITE, VERSION } from './version.js';

export const app = new Hono();

app.use('*', throttle({
  limit: Number(process.env.RATE_LIMIT_PER_MIN || 300),
  headroom: 1,
  identify: (request) => clientIp(request),
  rules: [{ path: '/health', open: true }, { path: '/static/', open: true }, { path: '/a/', open: true }, { path: '/examples/', open: true }],
}));

app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  const p = c.req.path;
  const api = p.startsWith('/api/') || p === '/mcp';
  const file = p.startsWith('/a/') || p.startsWith('/examples/');
  if (!api && !file) c.header('x-frame-options', 'SAMEORIGIN');
  if (api) {
    // Keys travel in the Authorization header (never a cookie) from CLIs and agents, so any origin may call.
    c.header('access-control-allow-origin', '*');
    c.header('access-control-allow-headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version');
    c.header('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    c.header('access-control-expose-headers', 'mcp-session-id');
  }
});
app.options('/api/*', (c) => c.body(null, 204));
app.options('/mcp', (c) => c.body(null, 204));

app.onError((e, c) => {
  if (e instanceof AppError) return c.json({ error: e.message }, e.status);
  console.error('unhandled', c.req.method, c.req.path, e);
  return c.json({ error: 'something went wrong on our side' }, 500);
});

/* ---------------------------------------------------------- static -- */
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', webmanifest: 'application/manifest+json', json: 'application/json' };
const read = (rel) => readFileSync(new URL(rel, import.meta.url));
const STATIC = Object.fromEntries(['app.js', 'site.css', 'icon.svg', 'manifest.webmanifest'].map((f) => [f, read(`../public/${f}`)]));
const typeOf = (f) => TYPES[f.split('.').pop()] || 'application/octet-stream';

app.get('/static/:file', (c) => {
  const f = c.req.param('file');
  if (!STATIC[f]) return c.text('not found', 404);
  return c.body(STATIC[f], 200, { 'content-type': typeOf(f), 'cache-control': 'public, max-age=3600' });
});
app.get('/favicon.ico', (c) => c.redirect('/static/icon.svg', 301));
app.get('/manifest.webmanifest', (c) => c.body(STATIC['manifest.webmanifest'], 200, { 'content-type': TYPES.webmanifest }));

/**
 * An animation as a file. It is an image: any page may embed it, and the policy
 * lets it do nothing but draw and animate itself (the sanitiser already removed
 * everything else; this is the second lock).
 */
const SVG_HEADERS = {
  'content-type': 'image/svg+xml; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin',
};
app.get('/a/:file{[a-z0-9]+\\.svg}', (c) => {
  const id = c.req.param('file').slice(0, -4);
  const a = S.publicById(id, { count: c.req.query('dl') === undefined && c.req.query('t') === undefined });
  if (!a) return c.text('not found', 404);
  const h = { ...SVG_HEADERS, 'cache-control': 'public, max-age=60', etag: `"${a.id}-${a.version}"` };
  if (c.req.query('dl') !== undefined) h['content-disposition'] = `attachment; filename="${(a.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || a.id)}.svg"`;
  return c.body(a.svg, 200, h);
});
app.get('/examples/:file{[a-z0-9-]+\\.svg}', (c) => {
  const ex = EXAMPLES.find((e) => `${e.id}.svg` === c.req.param('file'));
  if (!ex) return c.text('not found', 404);
  return c.body(ex.svg, 200, { ...SVG_HEADERS, 'cache-control': 'public, max-age=3600' });
});

/* ----------------------------------------------------------- pages -- */
app.get('/', async (c) => c.html(await homePage({ recent: S.gallery(6) })));
app.get('/pricing', async (c) => c.html(await pricingPage({ checkout: A.coinpayReady() })));
app.get('/docs', async (c) => c.html(await docsPage()));
app.get('/gallery', async (c) => c.html(await galleryPage(S.gallery(60))));
app.get('/app', async (c) => c.html(await appPage({ oauth: oauthReady(), checkout: A.coinpayReady() })));
app.get('/s/:id', async (c) => {
  const a = S.publicById(c.req.param('id'));
  return c.html(await sharePage(a ? S.publicView(a) : null), a ? 200 : 404);
});
app.get('/llms.txt', (c) => c.text(llmsTxt()));
app.get('/robots.txt', (c) => c.text(`User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\nSitemap: ${SITE}sitemap.xml\n`));
app.get('/sitemap.xml', (c) => c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['', 'pricing', 'docs', 'gallery', 'llms.txt', ...S.gallery(120).map((a) => `s/${a.id}`)].map((p) => `<url><loc>${SITE}${p}</loc></url>`).join('')}</urlset>`, 200, { 'content-type': 'application/xml' }));
app.get('/health', (c) => {
  try {
    one('SELECT 1 AS x');
    return c.json({ ok: true, name: NAME, version: VERSION });
  } catch {
    return c.json({ ok: false }, 503);
  }
});
app.get('/.well-known/openwebring.json', (c) => c.json(descriptor({ site: SITE, name: NAME, madeBy: 'both' })));
app.get('/.well-known/mcp.json', (c) => c.json({ name: NAME, url: `${SITE}mcp`, transport: 'streamable-http', auth: 'Bearer sv_... account key' }));
app.get('/install.sh', (c) => c.body(
  `#!/bin/sh\n# svg.agent CLI + TUI: ${SITE}docs#cli\nset -e\nnpm install -g ${SITE}svg-agent-cli.tgz\necho "installed: run svg-agent generate \\"a rocket lifting off\\" (it makes a free account on first use)"\n`,
  200, { 'content-type': 'text/x-shellscript; charset=utf-8' },
));
let cliTgz = null;
app.get('/svg-agent-cli.tgz', async (c) => {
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
const prices = () => ({ ...A.PRICES(), topups: A.TOPUPS, checkout: A.coinpayReady(), styles: Object.keys(S.STYLES) });

app.get('/api/v1', (c) => c.json({ name: NAME, version: VERSION, docs: `${SITE}docs`, mcp: `${SITE}mcp`, auth: 'Authorization: Bearer sv_...', signup: `POST ${SITE}api/v1/signup` }));
app.get('/api/v1/prices', (c) => c.json(prices()));
app.get('/api/v1/motion', (c) => c.json({ presets: presetList(), knobs: { '--d': 'loop length, e.g. 2.4s', '--delay': 'start offset; negative starts mid-loop', '--amp': 'how far (px, degrees or percent, per preset)' } }));

app.post('/api/v1/signup', async (c) => {
  const b = await body(c);
  const out = A.signup({ ip: clientIp(c.req.raw), name: b.name, label: b.label });
  if (b.cookie === true) rememberKey(c, out.key);
  return c.json({ ...out, note: 'Keep this key: it is your account. Sign in with CoinPay to top up and to use it on other devices.' }, 201);
});

app.get('/api/v1/me', (c) => {
  const a = need(c);
  return c.json({ account: A.view(a), balance: A.balance(a), prices: A.PRICES(), topups: A.TOPUPS, keys: A.listKeys(a.id), checkout: A.coinpayReady(), coinpay_signin: oauthReady() });
});
app.post('/api/v1/keys', async (c) => {
  const a = need(c);
  return c.json({ key: A.mintKey(a.id, (await body(c)).label || 'api key') }, 201);
});
app.delete('/api/v1/keys/:id', (c) => c.json(A.revokeKey(need(c).id, c.req.param('id'))));
app.get('/api/v1/ledger', (c) => c.json({ ledger: A.ledger(need(c).id, c.req.query('limit')) }));

app.post('/api/v1/topup', async (c) => {
  const a = need(c);
  return c.json(await A.startTopup(a, (await body(c)).cents));
});
app.get('/pay/return', async (c) => {
  const id = c.req.query('session') || '';
  const p = id ? A.paymentBySession(id) : null;
  if (p && p.status !== 'paid') await A.settleIfPaid(id);
  const paid = p && A.paymentBySession(id)?.status === 'paid';
  const msg = paid ? 'Thank you: your balance is topped up.' : 'Thank you. Your balance goes up as soon as the payment confirms, usually within a few minutes.';
  return c.redirect(`/app?notice=${encodeURIComponent(msg)}`, 302);
});
app.post('/hooks/coinpay', async (c) => c.json(A.handleWebhook(await c.req.text(), c.req.header('x-coinpay-signature'))));

// Animations
app.post('/api/v1/animations', async (c) => c.json(S.startGenerate(need(c), await body(c)), 202));
app.get('/api/v1/animations', (c) => c.json({ animations: S.listAnimations(need(c), { limit: c.req.query('limit') }) }));
app.get('/api/v1/jobs/:id', (c) => c.json(S.getJob(need(c), c.req.param('id'))));
app.get('/api/v1/animations/:id', (c) => c.json(S.getAnimation(need(c), c.req.param('id'))));
app.patch('/api/v1/animations/:id', async (c) => c.json(S.patchAnimation(need(c), c.req.param('id'), await body(c))));
app.delete('/api/v1/animations/:id', (c) => c.json(S.deleteAnimation(need(c), c.req.param('id'))));
app.post('/api/v1/animations/:id/refine', async (c) => c.json(S.startRefine(need(c), c.req.param('id'), await body(c)), 202));
app.get('/api/v1/animations/:id/versions', (c) => c.json({ versions: S.versions(need(c), c.req.param('id')) }));
app.post('/api/v1/animations/:id/rollback', async (c) => c.json(S.rollback(need(c), c.req.param('id'), (await body(c)).version)));
app.post('/api/v1/animations/:id/publish', async (c) => c.json(await publish(need(c), c.req.param('id'), (await body(c)).c0mpute_key), 202));
app.get('/api/v1/gallery', (c) => c.json({ animations: S.gallery(60) }));

/* ------------------------------------------------------------- MCP -- */
app.all('/mcp', (c) => handleMcp(c.req.raw, who(c)));

app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'not found' }, 404) : c.text('not found', 404)));

export { TOOL_NAMES, keyFrom };
