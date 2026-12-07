/**
 * One SQLite file in /data (node:sqlite). c0mpute snapshots /data to the standby
 * holders and restores it on failover, so this file is the whole state: accounts,
 * balances and every animation (the SVG text itself, with its versions).
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, coinpay_sub TEXT UNIQUE, signup_ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL,
  balance_cents INTEGER NOT NULL DEFAULT 0, free_left INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS account_keys (
  key_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_used INTEGER);
CREATE INDEX IF NOT EXISTS account_keys_account ON account_keys(account_id);
CREATE TABLE IF NOT EXISTS device_logins (
  device_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', key_plain TEXT, account_id TEXT, link_account TEXT,
  expires_at INTEGER NOT NULL, last_poll INTEGER);
CREATE TABLE IF NOT EXISTS link_intents (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS animations (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '',
  svg TEXT NOT NULL, width REAL NOT NULL, height REAL NOT NULL, bytes INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  public INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0,
  hosted_state TEXT NOT NULL DEFAULT 'none', hosted_url TEXT, hosted_error TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS animations_account ON animations(account_id, updated_at);
CREATE INDEX IF NOT EXISTS animations_public ON animations(public, updated_at);
CREATE TABLE IF NOT EXISTS animation_versions (
  animation_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '',
  svg TEXT NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (animation_id, version));
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'running', step TEXT NOT NULL DEFAULT '',
  animation_id TEXT, charge TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_account ON jobs(account_id, state);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, kind TEXT NOT NULL, cents INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_account ON ledger(account_id, id);
CREATE TABLE IF NOT EXISTS payments (
  session_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, paid_at INTEGER);
`;

export function open(path = process.env.DB_PATH || './data/svg-agent.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export const run = (sql, ...a) => db.prepare(sql).run(...a);
export const one = (sql, ...a) => db.prepare(sql).get(...a) ?? null;
export const all = (sql, ...a) => db.prepare(sql).all(...a);

/** A synchronous transaction: `fn` must not await. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
