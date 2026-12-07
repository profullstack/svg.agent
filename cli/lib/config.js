/**
 * Where the CLI keeps its account key: ~/.config/svg-agent/config.json, mode 0600
 * ($XDG_CONFIG_HOME/svg-agent/config.json when that is set).
 * The environment wins over the file (SVG_AGENT_URL, SVG_AGENT_KEY, C0MPUTE_API_KEY).
 *
 * The file also holds `c0mpute_key`: the person's own c0mpute API key, sent
 * along with a publish and nowhere else.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_URL = 'https://svg.agent.pit.world';

export const configDir = () => join(String(process.env.XDG_CONFIG_HOME || '').trim() || join(process.env.HOME || homedir(), '.config'), 'svg-agent');
export const configPath = () => join(configDir(), 'config.json');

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
  const url = cleanUrl(process.env.SVG_AGENT_URL) || cleanUrl(file.url) || DEFAULT_URL;
  const envKey = String(process.env.SVG_AGENT_KEY || '').trim();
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

function write(next) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const p = configPath();
  writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(p, 0o600); // the mode above only applies when the file is new
  return p;
}

/** Save a key for a server. An older, different key is kept beside it rather than lost. */
export function save({ url, key }) {
  const old = readFile();
  const next = { ...old, url: cleanUrl(url), key };
  if (typeof old.key === 'string' && old.key && old.key !== key) next.previous = { url: cleanUrl(old.url) || DEFAULT_URL, key: old.key };
  return write(next);
}

/** Forget the account key (and the one kept beside it). Other settings stay. */
export function forget() {
  const p = configPath();
  if (!existsSync(p)) return false;
  const { url: _url, key, previous: _previous, ...rest } = readFile();
  if (Object.keys(rest).length) write(rest);
  else rmSync(p);
  return typeof key === 'string' && !!key;
}

/* ---- settings a person can set by name: `svg-agent config set c0mpute-key ...` ---- */

/** name on the command line -> { field in the file, env that wins over it, secret } */
export const SETTINGS = {
  'c0mpute-key': { field: 'c0mpute_key', env: 'C0MPUTE_API_KEY', secret: true, settable: true },
  key: { field: 'key', env: 'SVG_AGENT_KEY', secret: true, settable: false },
  url: { field: 'url', env: 'SVG_AGENT_URL', secret: false, settable: false },
};

export const settingName = (name) => String(name || '').trim().toLowerCase().replace(/_/g, '-');

export function setValue(field, value) {
  return write({ ...readFile(), [field]: value });
}

export function unsetValue(field) {
  const old = readFile();
  if (!(field in old)) return false;
  const { [field]: _gone, ...rest } = old;
  if (Object.keys(rest).length) write(rest);
  else rmSync(configPath());
  return true;
}

/** A secret with only its ends showing: "c0k_ab...wxyz". Short ones show nothing. */
export function mask(secret) {
  const s = String(secret || '');
  if (!s) return '';
  return s.length < 12 ? '*'.repeat(s.length) : `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/**
 * The c0mpute API key for a publish: the one given, else C0MPUTE_API_KEY,
 * else the one saved with `config set c0mpute-key`. Empty when there is none.
 */
export function c0mputeKey(given) {
  const pick = (v) => (typeof v === 'string' ? v.trim() : '');
  return pick(given) || pick(process.env.C0MPUTE_API_KEY) || pick(readFile().c0mpute_key);
}

/** What to tell a person who has no c0mpute key yet. `svgUrl` is where the file already is. */
export function noC0mputeKeyHelp(svgUrl) {
  return [
    'Publishing makes a standalone copy as its own c0mpute hosting site under your own c0mpute account, so it needs your c0mpute API key (c0k_...).',
    'Get one at https://c0mpute.com/account under "CLI / API / MCP keys", then do one of:',
    '  svg-agent publish <id> --c0mpute-key c0k_...',
    '  export C0MPUTE_API_KEY=c0k_...',
    '  svg-agent config set c0mpute-key c0k_...',
    'The key is used for that one push; svg.agent never stores it.',
    svgUrl
      ? `You do not need it to use the animation: it is already served at ${svgUrl}`
      : 'You do not need it to use the animation: it is already served at its svg_url (svg-agent get <id>).',
  ].join('\n');
}
