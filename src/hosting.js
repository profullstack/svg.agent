/**
 * Where an animation lives.
 *
 * Every animation is already on c0mpute: this app runs on c0mpute Apps, its
 * state (/data) is snapshotted to standby holders, and each file is served at a
 * stable address, <site>/a/<id>.svg, that works in an <img> anywhere.
 *
 * "Publish" makes a second, standalone copy: its own c0mpute hosting site
 * (content-addressed, three self-healing copies, served by every gateway) under
 * the person's OWN c0mpute account. c0mpute's push API replaces a whole site on
 * each push and holds 1 MiB, so one site per animation it is. Their c0mpute key
 * is used for that one push and its status checks, held in memory only, and
 * never written down.
 */
import { one, run } from './db.js';
import { AppError, esc, now, str } from './util.js';
import { SITE } from './version.js';

const BASE = () => (process.env.C0MPUTE_WEB_URL || 'https://c0mpute.com').replace(/\/$/, '');
let fetchImpl = (...a) => fetch(...a);
let pollMs = 5000;
/** Tests swap the network and the pace. */
export const setHostingFetch = (fn, ms = 5) => {
  fetchImpl = fn;
  pollMs = ms;
};

const page = (a) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(a.title)}</title>
<meta property="og:title" content="${esc(a.title)}"><meta property="og:image" content="animation.svg">
<style>html,body{height:100%;margin:0;background:#0b0f14;color:#c9d4e0;font:14px system-ui,sans-serif}main{min-height:100%;display:grid;place-items:center;padding:24px;box-sizing:border-box}img{max-width:min(100%,${Math.round(a.width * 2)}px);max-height:86vh;width:100%;height:auto}p{text-align:center;opacity:.7}a{color:inherit}</style></head>
<body><main><div><img src="animation.svg" alt="${esc(a.title)}"><p>${esc(a.title)} · made with <a href="${SITE}">svg.agent</a></p></div></main></body></html>`;

const errText = async (r) => {
  const j = await r.json().catch(() => null);
  return str(j?.error?.message || j?.error || `c0mpute answered ${r.status}`, 300);
};

/** Start publishing. Returns at once; the animation's hosted_state goes publishing -> live | failed. */
export async function publish(account, id, c0mputeKey) {
  const a = one('SELECT * FROM animations WHERE id=? AND account_id=?', str(id, 40), account.id);
  if (!a) throw new AppError('no such animation', 404);
  const key = str(c0mputeKey, 200);
  if (!/^c0k_[\w-]{10,}$/.test(key)) {
    throw new AppError(`this animation is already hosted on c0mpute at ${SITE}a/${a.id}.svg. To also publish it as its own c0mpute hosting site (three self-healing copies under your account), send your c0mpute API key as c0mpute_key: make one at https://c0mpute.com/account under "CLI / API / MCP keys". It is used for this one push and not stored.`);
  }
  if (a.hosted_state === 'publishing') throw new AppError('this animation is being published already', 409);
  const H = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  let r;
  try {
    r = await fetchImpl(`${BASE()}/api/v1/hosting/pushes`, {
      method: 'POST', headers: H, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        name: `svg-${a.id}`,
        files: [
          { path: 'index.html', type: 'text/html', text: page(a) },
          { path: 'animation.svg', type: 'image/svg+xml', text: a.svg },
        ],
      }),
    });
  } catch {
    throw new AppError('c0mpute did not answer; try again in a minute', 502);
  }
  if (!r.ok) {
    const why = await errText(r);
    throw new AppError(r.status === 401 || r.status === 403 ? `c0mpute did not accept that key: ${why}` : `c0mpute would not publish it: ${why}`, r.status === 402 ? 402 : 400);
  }
  const j = await r.json().catch(() => ({}));
  const pushId = j?.push?.id;
  if (!pushId) throw new AppError('c0mpute did not start the push; try again', 502);
  run("UPDATE animations SET hosted_state='publishing', hosted_error=NULL, updated_at=? WHERE id=?", now(), a.id);
  watch(a.id, pushId, H).catch((e) => console.error('publish watch', a.id, String(e?.message || e).slice(0, 200)));
  return { hosted_state: 'publishing', hosted_url: null };
}

async function watch(animationId, pushId, H) {
  const until = Date.now() + 15 * 60_000;
  const finish = (state, url, error) => run('UPDATE animations SET hosted_state=?, hosted_url=coalesce(?, hosted_url), hosted_error=?, updated_at=? WHERE id=?', state, url, error, now(), animationId);
  while (Date.now() < until) {
    await new Promise((res) => setTimeout(res, pollMs));
    let p = null;
    try {
      const r = await fetchImpl(`${BASE()}/api/v1/hosting/pushes/${encodeURIComponent(pushId)}`, { headers: H, signal: AbortSignal.timeout(20_000) });
      if (r.status === 401 || r.status === 403 || r.status === 404) return finish('failed', null, await errText(r));
      p = (await r.json().catch(() => null))?.push;
    } catch { /* a slow answer is not a failure: ask again */ }
    if (p?.status === 'live' && p.url) return finish('live', `${String(p.url).replace(/\/?$/, '/')}animation.svg`, null);
    if (p?.status === 'failed') return finish('failed', null, str(p.error || 'c0mpute could not publish it', 300));
  }
  return finish('failed', null, 'c0mpute had not finished after 15 minutes; check c0mpute.com/account, or publish again');
}
