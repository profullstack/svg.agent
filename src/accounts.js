/**
 * Accounts, keys, plans and the daily allowance.
 *
 * No card, ever: the first build makes an anonymous account whose 30-day trial
 * starts then. After the trial the free plan keeps a small daily allowance and
 * every feature already built keeps running. Pro is bought with crypto through
 * CoinPay for a fixed number of days (no subscription, nothing renews itself).
 *
 * Keys (fa_...) are stored hashed. Sign in with CoinPay binds an account to a
 * CoinPay `sub` (never the email, which CoinPay does not verify).
 */
import { randomBytes } from 'node:crypto';
import { CoinPay, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard';
import { all, one, run, tx } from './db.js';
import { DAY, FaError, newId, now, sha, str, today } from './util.js';
import { SITE } from './version.js';

const num = (name, d) => Number(process.env[name] || d);
export const TRIAL_DAYS = () => num('TRIAL_DAYS', 30);
export const SIGNUPS_PER_IP_PER_DAY = () => num('SIGNUPS_PER_IP_PER_DAY', 5);

/** Per UTC day. `builds` are features built or changed; `ai` are fa.ai() calls made by running features. */
export const LIMITS = () => ({
  trial: { builds: num('TRIAL_BUILDS_PER_DAY', 25), ai: num('TRIAL_AI_PER_DAY', 200) },
  free: { builds: num('FREE_BUILDS_PER_DAY', 3), ai: num('FREE_AI_PER_DAY', 25) },
  pro: { builds: num('PRO_BUILDS_PER_DAY', 100), ai: num('PRO_AI_PER_DAY', 2000) },
});

/** Pro is bought in days. Buying again adds to the end. */
export const PLANS = [
  { id: 'month', label: 'Pro, 30 days', cents: 900, days: 30, blurb: '100 features a day' },
  { id: 'year', label: 'Pro, 365 days', cents: 7900, days: 365, blurb: '100 features a day, about 27% off' },
];

const newKey = () => `fa_${randomBytes(24).toString('base64url')}`;

export function mintKey(accountId, label) {
  const key = newKey();
  run('INSERT INTO account_keys (key_hash, account_id, label, created_at) VALUES (?,?,?,?)', sha(key), accountId, str(label, 80), now());
  return key;
}

export const planOf = (a, t = now()) => (a.pro_until > t ? 'pro' : a.trial_until > t ? 'trial' : 'free');

/** What a caller may know about an account. */
export function view(a) {
  const t = now();
  const plan = planOf(a, t);
  return {
    id: a.id, name: a.name, plan, coinpay: !!a.coinpay_sub, created_at: a.created_at,
    trial_until: a.trial_until, trial_days_left: Math.max(0, Math.ceil((a.trial_until - t) / DAY)),
    pro_until: a.pro_until || null, pro_days_left: Math.max(0, Math.ceil((a.pro_until - t) / DAY)),
  };
}

export function accountForKey(key) {
  if (!key || !String(key).startsWith('fa_')) return null;
  const k = one('SELECT account_id FROM account_keys WHERE key_hash=?', sha(key));
  if (!k) return null;
  const t = now();
  run('UPDATE account_keys SET last_used=? WHERE key_hash=?', t, sha(key));
  run('UPDATE accounts SET seen_at=? WHERE id=?', t, k.account_id);
  return one('SELECT * FROM accounts WHERE id=?', k.account_id);
}

export const getAccount = (id) => one('SELECT * FROM accounts WHERE id=?', id);

function createAccount({ name, sub = null, ip = '' }) {
  const id = newId(12);
  const t = now();
  run('INSERT INTO accounts (id, name, coinpay_sub, signup_ip, created_at, seen_at, trial_until) VALUES (?,?,?,?,?,?,?)',
    id, name, sub, ip, t, t, t + TRIAL_DAYS() * DAY);
  return id;
}

/** An anonymous account with the full trial: no email, no card. A few per address per day. */
export function signup({ ip, name, label }) {
  const n = one('SELECT count(*) AS n FROM accounts WHERE signup_ip=? AND created_at > ?', ip, now() - DAY).n;
  if (n >= SIGNUPS_PER_IP_PER_DAY()) throw new FaError('too many new accounts from this address today; sign in with CoinPay instead', 429);
  const id = createAccount({ name: str(name, 60) || 'Builder', ip });
  return { account: view(getAccount(id)), key: mintKey(id, str(label, 80) || 'first key') };
}

/** Find or create the account for a CoinPay subject; link an existing anonymous account when asked. */
export function accountForSub(sub, name, linkAccountId, ip = '') {
  return tx(() => {
    let a = one('SELECT id FROM accounts WHERE coinpay_sub=?', sub);
    if (!a && linkAccountId) {
      const r = run('UPDATE accounts SET coinpay_sub=?, name=? WHERE id=? AND coinpay_sub IS NULL', sub, name, linkAccountId);
      if (r.changes) a = { id: linkAccountId };
    }
    if (!a) a = { id: createAccount({ name, sub, ip }) };
    return a;
  });
}

/**
 * Fold an anonymous account into another one (a device that built things before
 * its owner signed in). Only anonymous accounts fold: a signed-in one is never emptied.
 */
export function mergeInto(fromId, toId) {
  if (!fromId || fromId === toId) return false;
  const from = getAccount(fromId);
  if (!from || from.coinpay_sub || !getAccount(toId)) return false;
  tx(() => {
    run('UPDATE features SET account_id=? WHERE account_id=?', toId, fromId);
    run("UPDATE OR IGNORE kv SET owner=? WHERE scope='store' AND owner=?", toId, fromId);
    run("DELETE FROM kv WHERE scope='store' AND owner=?", fromId);
    run('UPDATE accounts SET pro_until=max(pro_until, ?) WHERE id=?', from.pro_until, toId);
    run('DELETE FROM account_keys WHERE account_id=?', fromId);
    run('DELETE FROM usage WHERE account_id=?', fromId);
    run('DELETE FROM accounts WHERE id=?', fromId);
  });
  return true;
}

export const listKeys = (accountId) => all('SELECT substr(key_hash, 1, 10) AS id, label, created_at, last_used FROM account_keys WHERE account_id=? ORDER BY created_at DESC', accountId);
export function revokeKey(accountId, id) {
  const r = run('DELETE FROM account_keys WHERE account_id=? AND substr(key_hash, 1, 10)=?', accountId, str(id, 20));
  if (!r.changes) throw new FaError('no such key', 404);
  return { revoked: id };
}

/* -------------------------------------------------------- allowance -- */

export function usedToday(accountId) {
  const rows = all('SELECT kind, n FROM usage WHERE account_id=? AND day=?', accountId, today());
  return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
}

/** Plan, limits and what is left today. */
export function quota(a) {
  const plan = planOf(a);
  const limits = LIMITS()[plan];
  const used = { builds: 0, ai: 0, ...usedToday(a.id) };
  return {
    plan, limits, used,
    left: { builds: Math.max(0, limits.builds - used.builds), ai: Math.max(0, limits.ai - used.ai) },
    resets_at: `${today()}T24:00:00Z`,
  };
}

const WHAT = { builds: 'features', ai: 'AI calls from your features' };

/** Refuse with a clear way forward when today's allowance for `kind` is used up. */
export function check(a, kind) {
  const q = quota(a);
  if (q.left[kind] > 0) return q;
  const more = q.plan === 'pro'
    ? 'It resets at midnight UTC.'
    : `It resets at midnight UTC. Pro gives ${LIMITS().pro[kind]} a day from $${(PLANS[0].cents / 100).toFixed(0)}, paid with crypto, no card: ${SITE}pricing`;
  throw new FaError(`you have used today's ${q.limits[kind]} ${WHAT[kind]} on the ${q.plan} plan. ${more}`, 402);
}

export function count(accountId, kind, n = 1) {
  run('INSERT INTO usage (account_id, day, kind, n) VALUES (?,?,?,?) ON CONFLICT (account_id, day, kind) DO UPDATE SET n = n + excluded.n', accountId, today(), kind, n);
}

/* ------------------------------------------------------------ CoinPay -- */

export const coinpayReady = () => !!(process.env.COINPAY_API_KEY && process.env.COINPAY_WEBHOOK_SECRET);
let cpStub = null;
/** Tests swap the CoinPay client. */
export const setCoinPay = (x) => { cpStub = x; };
const coinpay = () => cpStub || new CoinPay({
  token: process.env.COINPAY_API_KEY,
  base: (process.env.COINPAY_API_URL || 'https://coinpayportal.com').replace(/\/api\/?$/, '').replace(/\/$/, ''),
});
const sessionPaid = (s) => !!s && (!!s.paidAt || /^(paid|complete|completed|succeeded|confirmed)$/i.test(String(s.status || '')));

export async function startCheckout(accountId, planId) {
  if (!cpStub && !coinpayReady()) throw new FaError('buying Pro is not switched on yet; the free plan keeps working', 503);
  const plan = PLANS.find((p) => p.id === planId);
  if (!plan) throw new FaError(`pick a plan: ${PLANS.map((p) => p.id).join(', ')}`);
  const session = await coinpay().createCheckoutSession({
    amount: plan.cents / 100,
    description: `feature.agent: ${plan.label}`,
    customerEmail: `account-${accountId.slice(0, 8)}@users.${new URL(SITE).host}`,
    accountId,
    property: new URL(SITE).host,
    metadata: { account_id: accountId, kind: 'pro', plan: plan.id, days: plan.days },
    successUrl: `${SITE}pay/return?session={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${SITE}pricing`,
  });
  run('INSERT INTO payments (session_id, account_id, plan, cents, days, created_at) VALUES (?,?,?,?,?,?)', session.id, accountId, plan.id, plan.cents, plan.days, now());
  return { url: session.url, checkout_session_id: session.id, plan };
}

export const paymentBySession = (id) => one('SELECT * FROM payments WHERE session_id=?', id);

/** Add the paid days once (webhook, return page and manual checks all land here). */
export function creditPayment(sessionId) {
  return tx(() => {
    const p = paymentBySession(sessionId);
    if (!p || p.status === 'paid') return false;
    const t = now();
    const a = getAccount(p.account_id);
    run('UPDATE accounts SET pro_until=? WHERE id=?', Math.max(t, a?.pro_until || 0) + p.days * DAY, p.account_id);
    run("UPDATE payments SET status='paid', paid_at=? WHERE session_id=?", t, sessionId);
    return true;
  });
}

export async function settleIfPaid(sessionId) {
  try {
    const s = await coinpay().checkoutSession(sessionId);
    if (sessionPaid(s)) return creditPayment(sessionId);
  } catch (e) {
    console.error('checkout session check failed', sessionId, String(e?.message || e).slice(0, 200));
  }
  return false;
}

export function handleWebhook(raw, signature) {
  const secret = process.env.COINPAY_WEBHOOK_SECRET;
  if (!secret || !verifyWebhook(raw, signature, secret)) throw new FaError('bad signature', 401);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new FaError('bad json');
  }
  const ev = readWebhook(payload);
  if (ev.paid && ev.checkoutSessionId && paymentBySession(ev.checkoutSessionId)) {
    const credited = creditPayment(ev.checkoutSessionId);
    console.log('coinpay webhook', ev.type, ev.checkoutSessionId, credited ? 'credited' : 'already credited');
  }
  return { ok: true };
}
