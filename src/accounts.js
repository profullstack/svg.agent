/**
 * Accounts, keys and money.
 *
 * Pay as you go. An account has a balance in US cents. A few generations are
 * free to start; after that each generation or AI edit takes its price from the
 * balance, and only when it worked (the price is held when the job starts and
 * given back if the job fails). Editing by hand, hosting and downloads are free.
 * The balance is topped up with crypto through a CoinPay checkout: no card, no
 * subscription, nothing renews.
 *
 * Keys (sv_...) are stored hashed. Sign in with CoinPay (OAuth 2.1) binds an
 * account to a CoinPay `sub`, never the email, which CoinPay does not verify.
 * Topping up needs a signed-in account, so money is never tied to a key alone.
 */
import { randomBytes } from 'node:crypto';
import { CoinPay, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard';
import { all, one, run, tx } from './db.js';
import { AppError, DAY, newId, now, sha, str, usd } from './util.js';
import { SITE } from './version.js';

const num = (name, d) => Number(process.env[name] || d);
export const SIGNUPS_PER_IP_PER_DAY = () => num('SIGNUPS_PER_IP_PER_DAY', 5);

/** Cents. `generate` is a new animation from a description, `refine` a change to one by description. */
export const PRICES = () => ({
  generate_cents: num('PRICE_GENERATE_CENTS', 10),
  refine_cents: num('PRICE_REFINE_CENTS', 5),
  free_generations: num('FREE_GENERATIONS', 5),
});

export const TOPUPS = [
  { cents: 500, label: '$5' },
  { cents: 1000, label: '$10' },
  { cents: 2500, label: '$25' },
  { cents: 5000, label: '$50' },
];
const MIN_TOPUP = 300;
const MAX_TOPUP = 50_000;

const newKey = () => `sv_${randomBytes(24).toString('base64url')}`;

export function mintKey(accountId, label) {
  const key = newKey();
  run('INSERT INTO account_keys (key_hash, account_id, label, created_at) VALUES (?,?,?,?)', sha(key), accountId, str(label, 80), now());
  return key;
}

/** What a caller may know about an account. */
export const view = (a) => ({ id: a.id, name: a.name, coinpay: !!a.coinpay_sub, created_at: a.created_at });
export const balance = (a) => ({ cents: a.balance_cents, usd: (a.balance_cents / 100).toFixed(2), free_left: a.free_left });

export function accountForKey(key) {
  if (!key || !String(key).startsWith('sv_')) return null;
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
  run('INSERT INTO accounts (id, name, coinpay_sub, signup_ip, created_at, seen_at, free_left) VALUES (?,?,?,?,?,?,?)',
    id, name, sub, ip, t, t, PRICES().free_generations);
  return id;
}

/** An anonymous account with the free generations: no email, no card. A few per address per day. */
export function signup({ ip, name, label }) {
  const n = one('SELECT count(*) AS n FROM accounts WHERE signup_ip=? AND created_at > ?', ip, now() - DAY).n;
  if (n >= SIGNUPS_PER_IP_PER_DAY()) throw new AppError('too many new accounts from this address today; sign in with CoinPay instead', 429);
  const id = createAccount({ name: str(name, 60) || 'Animator', ip });
  const a = getAccount(id);
  return { account: view(a), balance: balance(a), key: mintKey(id, str(label, 80) || 'first key') };
}

/** Find or create the account for a CoinPay subject; link an existing anonymous account when asked. */
export function accountForSub(sub, name, linkAccountId, ip = '') {
  return tx(() => {
    let a = one('SELECT id FROM accounts WHERE coinpay_sub=?', sub);
    if (a && linkAccountId && linkAccountId !== a.id) foldInto(linkAccountId, a.id);
    if (!a && linkAccountId) {
      const r = run('UPDATE accounts SET coinpay_sub=?, name=? WHERE id=? AND coinpay_sub IS NULL', sub, name, linkAccountId);
      if (r.changes) a = { id: linkAccountId };
    }
    if (!a) a = { id: createAccount({ name, sub, ip }) };
    return a;
  });
}

/** Inside a transaction: move an anonymous account's work into another account. Its free generations are not added. */
function foldInto(fromId, toId) {
  const from = getAccount(fromId);
  if (!from || from.coinpay_sub || !getAccount(toId)) return false;
  run('UPDATE animations SET account_id=? WHERE account_id=?', toId, fromId);
  run('UPDATE jobs SET account_id=? WHERE account_id=?', toId, fromId);
  run('UPDATE ledger SET account_id=? WHERE account_id=?', toId, fromId);
  run('UPDATE payments SET account_id=? WHERE account_id=?', toId, fromId);
  run('UPDATE accounts SET balance_cents=balance_cents+? WHERE id=?', from.balance_cents, toId);
  run('DELETE FROM account_keys WHERE account_id=?', fromId);
  run('DELETE FROM accounts WHERE id=?', fromId);
  return true;
}

/**
 * Fold an anonymous account into another one (a device that made things before
 * its owner signed in). Only anonymous accounts fold: a signed-in one is never emptied.
 */
export function mergeInto(fromId, toId) {
  if (!fromId || fromId === toId) return false;
  return tx(() => foldInto(fromId, toId));
}

export const listKeys = (accountId) => all('SELECT substr(key_hash, 1, 10) AS id, label, created_at, last_used FROM account_keys WHERE account_id=? ORDER BY created_at DESC', accountId);
export function revokeKey(accountId, id) {
  const r = run('DELETE FROM account_keys WHERE account_id=? AND substr(key_hash, 1, 10)=?', accountId, str(id, 20));
  if (!r.changes) throw new AppError('no such key', 404);
  return { revoked: id };
}

/* ------------------------------------------------------------ charging -- */

const NOUN = { generate: 'a new animation', refine: 'an AI edit' };

/**
 * Hold the price of one generation or AI edit. A free generation is used first
 * (for either kind). Returns the hold, to give back with refund() if the job fails.
 */
export function charge(accountId, kind, ref = '') {
  const P = PRICES();
  const cents = kind === 'refine' ? P.refine_cents : P.generate_cents;
  return tx(() => {
    const a = getAccount(accountId);
    if (!a) throw new AppError('no such account', 401);
    if (a.free_left > 0) {
      run('UPDATE accounts SET free_left=free_left-1 WHERE id=?', accountId);
      run('INSERT INTO ledger (account_id, kind, cents, ref, at) VALUES (?,?,?,?,?)', accountId, 'free', 0, `${kind} ${ref}`.trim(), now());
      return { free: 1, cents: 0, kind };
    }
    if (a.balance_cents < cents) {
      const how = a.coinpay_sub
        ? `Top up at ${SITE}app#topup (crypto through CoinPay, from ${TOPUPS[0].label}, no card), or run: svg-agent topup`
        : `Sign in with CoinPay at ${SITE}signin (CLI: svg-agent login), then top up from ${TOPUPS[0].label}. No card.`;
      throw new AppError(`${NOUN[kind]} costs ${usd(cents)} and your balance is ${usd(a.balance_cents)}. ${how}`, 402);
    }
    run('UPDATE accounts SET balance_cents=balance_cents-? WHERE id=?', cents, accountId);
    run('INSERT INTO ledger (account_id, kind, cents, ref, at) VALUES (?,?,?,?,?)', accountId, kind, -cents, ref, now());
    return { free: 0, cents, kind };
  });
}

/** Give a hold back (the job failed, so nothing is owed). */
export function refund(accountId, hold, ref = '') {
  if (!hold) return;
  tx(() => {
    if (hold.free) run('UPDATE accounts SET free_left=free_left+1 WHERE id=?', accountId);
    else run('UPDATE accounts SET balance_cents=balance_cents+? WHERE id=?', hold.cents, accountId);
    run('INSERT INTO ledger (account_id, kind, cents, ref, at) VALUES (?,?,?,?,?)', accountId, 'refund', hold.free ? 0 : hold.cents, ref, now());
  });
}

export const ledger = (accountId, limit = 100) => all('SELECT kind, cents, ref, at FROM ledger WHERE account_id=? ORDER BY id DESC LIMIT ?', accountId, Math.min(500, Math.max(1, Number(limit) || 100)));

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

export async function startTopup(account, cents) {
  if (!account.coinpay_sub) throw new AppError(`sign in with CoinPay before topping up, so the balance belongs to you and not to one key: ${SITE}signin (CLI: svg-agent login)`, 403);
  if (!cpStub && !coinpayReady()) throw new AppError('top-ups are not switched on yet; the free generations keep working', 503);
  const amount = Math.round(Number(cents));
  if (!Number.isFinite(amount) || amount < MIN_TOPUP || amount > MAX_TOPUP) throw new AppError(`pick an amount between ${usd(MIN_TOPUP)} and ${usd(MAX_TOPUP)} (in cents), for example ${TOPUPS.map((t) => t.cents).join(', ')}`);
  const session = await coinpay().createCheckoutSession({
    amount: amount / 100,
    description: `svg.agent balance: ${usd(amount)}`,
    customerEmail: `account-${account.id.slice(0, 8)}@users.${new URL(SITE).host}`,
    accountId: account.id,
    property: new URL(SITE).host,
    metadata: { account_id: account.id, kind: 'topup', cents: amount },
    successUrl: `${SITE}pay/return?session={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${SITE}app#topup`,
  });
  run('INSERT INTO payments (session_id, account_id, cents, created_at) VALUES (?,?,?,?)', session.id, account.id, amount, now());
  return { url: session.url, checkout_session_id: session.id, cents: amount };
}

export const paymentBySession = (id) => one('SELECT * FROM payments WHERE session_id=?', id);

/** Add a paid top-up to the balance once (webhook, return page and manual checks all land here). */
export function creditPayment(sessionId) {
  return tx(() => {
    const p = paymentBySession(sessionId);
    if (!p || p.status === 'paid') return false;
    const t = now();
    run('UPDATE accounts SET balance_cents=balance_cents+? WHERE id=?', p.cents, p.account_id);
    run('INSERT INTO ledger (account_id, kind, cents, ref, at) VALUES (?,?,?,?,?)', p.account_id, 'topup', p.cents, sessionId, t);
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
  if (!secret || !verifyWebhook(raw, signature, secret)) throw new AppError('bad signature', 401);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new AppError('bad json');
  }
  const ev = readWebhook(payload);
  if (ev.paid && ev.checkoutSessionId && paymentBySession(ev.checkoutSessionId)) {
    const credited = creditPayment(ev.checkoutSessionId);
    console.log('coinpay webhook', ev.type, ev.checkoutSessionId, credited ? 'credited' : 'already credited');
  }
  return { ok: true };
}
