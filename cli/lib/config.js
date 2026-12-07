/**
 * Where the CLI keeps its account key: ~/.feature-agent.json, mode 0600.
 * The environment wins over the file (FEATURE_AGENT_URL, FEATURE_AGENT_KEY).
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_URL = 'https://feature.agent.pit.world';

export const configPath = () => join(process.env.HOME || homedir(), '.feature-agent.json');

const cleanUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

export function readFile() {
  try {
    const v = JSON.parse(readFileSync(configPath(), 'utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * The server and key to use. A key saved for one server is never sent to
 * another: `mismatch` is that other server's address when it applies.
 */
export function load() {
  const file = readFile();
  const url = cleanUrl(process.env.FEATURE_AGENT_URL) || cleanUrl(file.url) || DEFAULT_URL;
  const envKey = String(process.env.FEATURE_AGENT_KEY || '').trim();
  const savedFor = cleanUrl(file.url) || DEFAULT_URL;
  const fileKey = typeof file.key === 'string' ? file.key : '';
  const usable = fileKey && savedFor === url;
  return {
    url,
    key: envKey || (usable ? fileKey : ''),
    fromEnv: !!envKey,
    mismatch: !envKey && fileKey && !usable ? savedFor : '',
  };
}

/** Save a key for a server. An older, different key is kept beside it rather than lost. */
export function save({ url, key }) {
  const old = readFile();
  const next = { url: cleanUrl(url), key };
  if (typeof old.key === 'string' && old.key && old.key !== key) next.previous = { url: cleanUrl(old.url) || DEFAULT_URL, key: old.key };
  else if (old.previous) next.previous = old.previous;
  const p = configPath();
  writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(p, 0o600); // the mode above only applies when the file is new
  return p;
}

export function forget() {
  const p = configPath();
  if (!existsSync(p)) return false;
  rmSync(p);
  return true;
}
