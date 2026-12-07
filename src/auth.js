/**
 * Who is calling, and how they sign in.
 *
 * A caller is an account key (fa_...) as `Authorization: Bearer`, or the same
 * key in the `fa` cookie (the dashboard). Keys are per device, stored hashed.
 *
 * Sign in with CoinPay (OAuth 2.1: code + PKCE S256 + state) binds the account
 * to the CoinPay `sub`, never the email. A browser or extension that already has
 * an anonymous account links it on first sign-in, so nothing built is lost.
 *
 * Extension / CLI: device login. POST /api/v1/auth/device -> user code + link;
 * the person approves in a browser; the device polls /api/v1/auth/device/token.
 */
import { randomBytes } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  exchangeCoinPayCode, fetchCoinPayUserinfo, generateCoinPayPkcePair, generateCoinPayState, getCoinPayAuthorizeUrl, validateCoinPayState,
} from '@profullstack/stack/coinpay';
import { one, run } from './db.js';
import { accountForKey, accountForSub, mergeInto, mintKey } from './accounts.js';
import { FaError, esc, newId, now, parse, sha } from './util.js';
import { SITE } from './version.js';

export const KEY_COOKIE = 'fa';
const STATE_COOKIE = 'fa_oauth';
const secure = () => SITE.startsWith('https:');

export const clientIp = (req) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'local';

export function keyFrom(c) {
  const m = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') || '');
  return m ? m[1] : getCookie(c, KEY_COOKIE) || '';
}

/** The account behind a request, or null. */
export const who = (c) => accountForKey(keyFrom(c));

/** The account behind a request, or a 401 with a way in. */
export function need(c) {
  const a = who(c);
  if (!a) throw new FaError(`no account key: POST ${SITE}api/v1/signup makes a free one (30-day trial, no card), then send Authorization: Bearer fa_...`, 401);
  return a;
}

export function rememberKey(c, key) {
  setCookie(c, KEY_COOKIE, key, { path: '/', httpOnly: true, secure: secure(), sameSite: 'Lax', maxAge: 400 * 86400 });
}
export const forgetKey = (c) => deleteCookie(c, KEY_COOKIE, { path: '/' });

export const oauthReady = () => !!(process.env.COINPAY_OAUTH_CLIENT_ID && process.env.COINPAY_OAUTH_CLIENT_SECRET);
const issuer = () => (process.env.COINPAY_OAUTH_ISSUER || 'https://coinpayportal.com').replace(/\/$/, '');
const redirectUri = () => `${SITE}auth/coinpay/callback`;
const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/app');
const withParam = (path, k, v) => `${path}${path.includes('?') ? '&' : '?'}${k}=${encodeURIComponent(v)}`;

export function mountAuth(app, { fetchImpl } = {}) {
  app.get('/signin', (c) => c.redirect(`/auth/coinpay?next=${encodeURIComponent(safeNext(c.req.query('next')))}`, 302));
  app.get('/signout', (c) => {
    forgetKey(c);
    return c.redirect('/', 302);
  });

  app.get('/auth/coinpay', (c) => {
    const next = safeNext(c.req.query('next'));
    if (!oauthReady()) return c.redirect(withParam(next, 'signin_error', 'Sign-in with CoinPay is not set up yet. Your account key keeps working.'), 302);
    const state = generateCoinPayState();
    const { codeVerifier, codeChallenge } = generateCoinPayPkcePair();
    const device = /^[A-Z0-9-]{4,16}$/.test(c.req.query('device') || '') ? c.req.query('device') : null;
    // An anonymous account in this browser is linked on first sign-in (a one-time intent, never the key itself).
    let link = null;
    const current = who(c);
    if (current && !current.coinpay_sub) {
      link = newId(16);
      run('INSERT INTO link_intents (id, account_id, expires_at) VALUES (?,?,?)', link, current.id, now() + 600_000);
    }
    setCookie(c, STATE_COOKIE, Buffer.from(JSON.stringify({ state, codeVerifier, next, link, device })).toString('base64url'), {
      path: '/auth/coinpay', httpOnly: true, secure: secure(), sameSite: 'Lax', maxAge: 600,
    });
    c.header('cache-control', 'no-store');
    return c.redirect(getCoinPayAuthorizeUrl({
      clientId: process.env.COINPAY_OAUTH_CLIENT_ID, redirectUri: redirectUri(), state, codeChallenge, issuer: issuer(), scopes: ['openid', 'profile'],
    }), 302);
  });

  app.get('/auth/coinpay/callback', async (c) => {
    const saved = parse(Buffer.from(getCookie(c, STATE_COOKIE) || '', 'base64url').toString(), {}) || {};
    deleteCookie(c, STATE_COOKIE, { path: '/auth/coinpay' });
    c.header('cache-control', 'no-store');
    const next = safeNext(saved.next);
    const fail = (msg) => c.redirect(withParam(next, 'signin_error', msg), 302);
    if (!oauthReady()) return fail('Sign-in with CoinPay is not set up yet.');
    if (c.req.query('error')) return fail('CoinPay sign-in was cancelled.');
    const code = c.req.query('code');
    if (!code || !validateCoinPayState(c.req.query('state'), saved.state)) return fail('That sign-in link expired. Please try again.');
    let claims;
    try {
      const tokens = await exchangeCoinPayCode({
        code, redirectUri: redirectUri(), clientId: process.env.COINPAY_OAUTH_CLIENT_ID, clientSecret: process.env.COINPAY_OAUTH_CLIENT_SECRET,
        codeVerifier: saved.codeVerifier, issuer: issuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      claims = await fetchCoinPayUserinfo({ accessToken: tokens.access_token, issuer: issuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    } catch (e) {
      console.error('coinpay sign-in failed', String(e?.message || e).slice(0, 200));
      return fail('CoinPay sign-in did not finish. Please try again.');
    }
    const sub = String(claims?.sub || '');
    if (!sub) return fail('CoinPay did not say who you are. Please try again.');
    const name = String(claims.name || claims.preferred_username || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Builder';
    let linkAcct = null;
    if (saved.link) {
      const intent = one('SELECT account_id FROM link_intents WHERE id=? AND expires_at > ?', saved.link, now());
      run('DELETE FROM link_intents WHERE id=?', saved.link);
      linkAcct = intent?.account_id || null;
    }
    const acct = accountForSub(sub, name, linkAcct, clientIp(c.req.raw));
    if (saved.device) return c.html(devicePage(approveDevice(saved.device, acct.id) ? 'done' : 'expired'));
    rememberKey(c, mintKey(acct.id, `web sign-in ${new Date().toISOString().slice(0, 10)}`));
    return c.redirect(next, 302);
  });

  /* ---- device login (extension, CLI) ---- */
  app.post('/api/v1/auth/device', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const device = `fd_${randomBytes(24).toString('base64url')}`;
    const alphabet = 'BCDFGHJKLMNPQRSTVWXZ23456789';
    const pick = () => Array.from(randomBytes(4), (b) => alphabet[b % alphabet.length]).join('');
    const userCode = `${pick()}-${pick()}`;
    run('DELETE FROM device_logins WHERE expires_at < ?', now());
    // A device that already built things anonymously says so with its key: on approval its features move to the signed-in account.
    const anon = who(c);
    run('INSERT INTO device_logins (device_hash, user_code, label, link_account, expires_at) VALUES (?,?,?,?,?)',
      sha(device), userCode, String(body.label || 'device').slice(0, 60), anon && !anon.coinpay_sub ? anon.id : null, now() + 600_000);
    return c.json({
      device_code: device, user_code: userCode,
      verification_uri: `${SITE}device`, verification_uri_complete: `${SITE}device?code=${userCode}`,
      expires_in: 600, interval: 3,
    });
  });

  app.post('/api/v1/auth/device/token', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const row = one('SELECT * FROM device_logins WHERE device_hash=?', sha(String(body.device_code || '')));
    if (!row || row.expires_at < now()) return c.json({ error: 'expired_token' }, 400);
    if (row.last_poll && now() - row.last_poll < 2000) return c.json({ error: 'slow_down' }, 400);
    run('UPDATE device_logins SET last_poll=? WHERE device_hash=?', now(), row.device_hash);
    if (!row.key_plain) return c.json({ error: 'authorization_pending' }, 400);
    run('DELETE FROM device_logins WHERE device_hash=?', row.device_hash); // deliver once
    return c.json({ key: row.key_plain, token_type: 'account_key' });
  });

  app.get('/device', (c) => c.html(devicePage('ask', c.req.query('code') || '')));
  app.post('/api/v1/auth/device/approve', async (c) => {
    const a = who(c);
    if (!a) return c.json({ error: 'sign in first' }, 401);
    const body = await c.req.json().catch(() => ({}));
    return approveDevice(String(body.user_code || '').toUpperCase().trim(), a.id) ? c.json({ ok: true }) : c.json({ error: 'that code expired or was already used' }, 400);
  });

  /* ---- extension -> website, signed in (a one-time link; the key never enters a URL) ---- */
  app.post('/api/v1/auth/web-link', async (c) => {
    const a = need(c);
    const body = await c.req.json().catch(() => ({}));
    const id = newId(28);
    run('DELETE FROM link_intents WHERE expires_at < ?', now());
    run('INSERT INTO link_intents (id, account_id, expires_at) VALUES (?,?,?)', `w_${id}`, a.id, now() + 120_000);
    return c.json({ url: `${SITE}auth/link/${id}?next=${encodeURIComponent(safeNext(body.next))}`, expires_in: 120 });
  });
  app.get('/auth/link/:id', (c) => {
    const id = `w_${c.req.param('id')}`;
    const row = one('SELECT account_id FROM link_intents WHERE id=? AND expires_at > ?', id, now());
    run('DELETE FROM link_intents WHERE id=?', id);
    c.header('cache-control', 'no-store');
    if (!row) return c.redirect(withParam('/app', 'signin_error', 'That link expired. Open the dashboard from the extension again.'), 302);
    if (who(c)?.id !== row.account_id) rememberKey(c, mintKey(row.account_id, `web via extension ${new Date().toISOString().slice(0, 10)}`));
    return c.redirect(safeNext(c.req.query('next')), 302);
  });
}

function approveDevice(userCode, accountId) {
  const row = one('SELECT device_hash, label, link_account FROM device_logins WHERE user_code=? AND expires_at > ? AND key_plain IS NULL', userCode, now());
  if (!row) return false;
  run('UPDATE device_logins SET key_plain=?, account_id=? WHERE device_hash=?', mintKey(accountId, row.label || 'device'), accountId, row.device_hash);
  if (row.link_account) mergeInto(row.link_account, accountId);
  return true;
}

function devicePage(state, code = '') {
  const body = state === 'done'
    ? '<h1>Done</h1><p>That device is signed in. You can close this tab.</p>'
    : state === 'expired'
      ? '<h1>That code expired</h1><p>Start the sign-in again from the extension or run <code>feature-agent login</code>.</p>'
      : `<h1>Sign in a device</h1><p>Confirm the code shown in the extension or your terminal:</p>
<form id="f"><input name="code" value="${esc(code)}" placeholder="ABCD-EFGH" required style="font-size:22px;letter-spacing:.1em;text-transform:uppercase;width:12em">
<p><button class="btn primary">Sign in with CoinPay</button> <button class="btn" id="here" type="button">Use the account in this browser</button></p></form>
<p id="msg"></p>
<script>
const f=document.getElementById('f'),msg=document.getElementById('msg');
f.addEventListener('submit',e=>{e.preventDefault();location.href='/auth/coinpay?device='+encodeURIComponent(f.code.value.trim().toUpperCase())+'&next=/device';});
document.getElementById('here').addEventListener('click',async()=>{const r=await fetch('/api/v1/auth/device/approve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({user_code:f.code.value})});
const j=await r.json();msg.textContent=r.ok?'Done. That device is signed in; you can close this tab.':(j.error||'That did not work.');});
</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in a device · feature.agent</title>
<link rel="stylesheet" href="/static/site.css"></head><body><main class="narrow">${body}</main></body></html>`;
}
