/**
 * One SQLite file in /data (node:sqlite). c0mpute snapshots /data to the standby
 * holders and restores it on failover, so this file is the whole state.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, coinpay_sub TEXT UNIQUE, signup_ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, trial_until INTEGER NOT NULL, pro_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS account_keys (
  key_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_used INTEGER);
CREATE INDEX IF NOT EXISTS account_keys_account ON account_keys(account_id);
CREATE TABLE IF NOT EXISTS device_logins (
  device_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', key_plain TEXT, account_id TEXT, link_account TEXT,
  expires_at INTEGER NOT NULL, last_poll INTEGER);
CREATE TABLE IF NOT EXISTS link_intents (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS features (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, root_id TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', matches TEXT NOT NULL, js TEXT NOT NULL, css TEXT NOT NULL DEFAULT '', hosts TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'draft', version INTEGER NOT NULL DEFAULT 1, prompt TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', share_slug TEXT UNIQUE, installs INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS features_account ON features(account_id, origin);
CREATE INDEX IF NOT EXISTS features_root ON features(root_id);
CREATE TABLE IF NOT EXISTS feature_versions (
  feature_id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL, js TEXT NOT NULL, css TEXT NOT NULL,
  hosts TEXT NOT NULL, matches TEXT NOT NULL, prompt TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (feature_id, version));
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'running', step TEXT NOT NULL DEFAULT '',
  result TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kv (
  root_id TEXT NOT NULL, scope TEXT NOT NULL, owner TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (root_id, scope, owner, k));
CREATE TABLE IF NOT EXISTS usage (
  account_id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account_id, day, kind));
CREATE TABLE IF NOT EXISTS payments (
  session_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plan TEXT NOT NULL, cents INTEGER NOT NULL, days INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, paid_at INTEGER);
`;

export function open(path = process.env.DB_PATH || './data/feature-agent.db') {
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
