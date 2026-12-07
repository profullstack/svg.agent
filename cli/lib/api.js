/**
 * The svg.agent HTTP API, one method per route.
 *
 * With no key yet, the first call that needs one makes an anonymous account
 * with a few free generations (POST /api/v1/signup) and saves its key. That key
 * is never printed.
 */
import { spawn } from 'node:child_process';
import * as config from './config.js';

/** An error whose message is fit to show a person as it is. */
export class CliError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How often to ask again. SVG_AGENT_POLL_MS overrides every interval (the tests use it). */
const override = () => Math.max(0, Number(process.env.SVG_AGENT_POLL_MS) || 0);
export const POLL_MS = () => Math.max(10, override() || 3000); // a job
const PUBLISH_POLL_MS = () => Math.max(10, override() || 5000); // a publish
const JOB_LIMIT_MS = 10 * 60_000; // a job takes 15 to 150 seconds
const PUBLISH_LIMIT_MS = 15 * 60_000;

const reason = (e) => String(e?.cause?.code || e?.cause?.message || e?.message || e);

/**
 * Try to open a web address in the person's browser. Never throws and never
 * waits: returns whether it was attempted, so the caller always prints the link too.
 */
export function openBrowser(url) {
  if (process.env.SVG_AGENT_NO_BROWSER || !/^https?:\/\//i.test(String(url || ''))) return false;
  let cmd;
  let args;
  if (process.platform === 'darwin') [cmd, args] = ['open', [url]];
  else if (process.platform === 'win32') [cmd, args] = ['rundll32', ['url.dll,FileProtocolHandler', url]];
  else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) [cmd, args] = ['xdg-open', [url]];
  else return false; // a server or an ssh session: there is no browser to open
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function createClient({ say = (line) => process.stderr.write(`${line}\n`) } = {}) {
  let cfg = config.load();

  async function send(method, path, { body, auth = true } = {}) {
    if (auth === true && !cfg.key) await firstKey();
    const headers = { accept: 'application/json' };
    // 'if-saved': send the key when there is one, never make an account for it (device login uses this so the
    // server can move what an anonymous account made into the account that signs in).
    if (auth === true || (auth === 'if-saved' && cfg.key && !cfg.mismatch)) headers.authorization = `Bearer ${cfg.key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(`${cfg.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new CliError(`could not reach ${cfg.url} (${reason(e)})`);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch { /* not JSON: handled below */ }
    if (res.ok && data !== null) return data;
    if (res.ok) throw new CliError(`${cfg.url} did not answer like svg.agent (is SVG_AGENT_URL right?)`);
    const said = data && typeof data.error === 'string' && data.error ? data.error : '';
    if (res.status === 401 && auth === true) {
      // The server's own words first, then what to do about it. The key itself is never shown.
      const hint = cfg.fromEnv
        ? 'The key in SVG_AGENT_KEY was not accepted by the server.'
        : 'The saved key was not accepted by the server; run `svg-agent login` to sign in again.';
      throw new CliError(said ? `${said}\n${hint}` : hint, 401);
    }
    throw new CliError(said || `The server answered HTTP ${res.status} without an explanation.`, res.status);
  }

  function keep(key) {
    const file = config.save({ url: cfg.url, key });
    cfg = config.load();
    return file;
  }

  /** Make an anonymous account and save its key. `quiet` leaves the telling to the caller. */
  async function signup({ name, label = 'cli', quiet = false } = {}) {
    if (cfg.mismatch) {
      throw new CliError(`the saved key belongs to ${cfg.mismatch}, not ${cfg.url}; set SVG_AGENT_KEY for this server or run \`svg-agent login\``);
    }
    const body = { label };
    if (name) body.name = name;
    const out = await send('POST', '/api/v1/signup', { body, auth: false });
    if (!out || typeof out.key !== 'string') throw new CliError('the server did not return an account key');
    const file = keep(out.key);
    const free = Number(out.balance?.free_left);
    if (!quiet) say(`Made you an svg.agent account${free > 0 ? ` with ${free} free generation${free === 1 ? '' : 's'}` : ''}: no card, no email. Your key is saved in ${file}.`);
    const { key: _key, ...rest } = out; // the key stays in the file
    return { ...rest, file, overridden: cfg.fromEnv };
  }

  /** Two calls made at once (the dashboard loads in parallel) must still make only one account. */
  let signing = null;
  const firstKey = () => (signing ||= signup().finally(() => { signing = null; }));

  const id = (v) => encodeURIComponent(String(v));

  /** Poll until `done(value)` says stop; rides out the few seconds a deploy restarts the server. */
  async function poll(fetchOnce, done, { signal, stopped, slow, every = POLL_MS, limit = JOB_LIMIT_MS }) {
    const until = Date.now() + limit;
    let failures = 0;
    for (;;) {
      if (signal?.aborted) throw new CliError(stopped);
      let value;
      try {
        value = await fetchOnce();
        failures = 0;
      } catch (e) {
        const passing = e instanceof CliError && (e.status === 0 || e.status >= 500);
        if (!passing || ++failures > 5) throw e;
      }
      if (value && done(value)) return value;
      if (Date.now() > until) throw new CliError(slow);
      await sleep(every());
    }
  }

  const api = {
    get url() { return cfg.url; },
    get hasKey() { return !!cfg.key; },

    signup,
    me: () => send('GET', '/api/v1/me'),
    prices: () => send('GET', '/api/v1/prices', { auth: false }),
    addKey: (label) => send('POST', '/api/v1/keys', { body: { label } }),
    removeKey: (keyId) => send('DELETE', `/api/v1/keys/${id(keyId)}`),
    topup: (cents) => send('POST', '/api/v1/topup', { body: { cents } }),
    ledger: () => send('GET', '/api/v1/ledger'),

    generate: (body) => send('POST', '/api/v1/animations', { body }),
    refine: (aid, prompt) => send('POST', `/api/v1/animations/${id(aid)}/refine`, { body: { prompt } }),
    job: (jobId) => send('GET', `/api/v1/jobs/${id(jobId)}`),
    list: ({ limit = 50 } = {}) => send('GET', `/api/v1/animations?limit=${Number(limit) || 50}`),
    get: (aid) => send('GET', `/api/v1/animations/${id(aid)}`),
    edit: (aid, changes) => send('PATCH', `/api/v1/animations/${id(aid)}`, { body: changes }),
    remove: (aid) => send('DELETE', `/api/v1/animations/${id(aid)}`),
    versions: (aid) => send('GET', `/api/v1/animations/${id(aid)}/versions`),
    rollback: (aid, version) => send('POST', `/api/v1/animations/${id(aid)}/rollback`, { body: { version } }),
    /**
     * Make a standalone copy as its own c0mpute hosting site under the person's
     * c0mpute account. The key comes from the argument, else C0MPUTE_API_KEY, else
     * the config file; with none the server explains (400) and that is passed on.
     */
    publish: (aid, c0mputeKey) => {
      const key = config.c0mputeKey(c0mputeKey);
      return send('POST', `/api/v1/animations/${id(aid)}/publish`, { body: key ? { c0mpute_key: key } : {} });
    },

    /** Follow a job to the end. Returns the finished job (state done or failed). */
    waitForJob(jobId, { onStep = () => {}, signal } = {}) {
      return poll(async () => {
        const job = await api.job(jobId);
        if (job?.step) onStep(job.step);
        return job;
      }, (job) => job.state === 'done' || job.state === 'failed', {
        signal,
        stopped: 'stopped watching; the animation carries on at the server',
        slow: `that is taking longer than ten minutes; check on it with \`svg-agent job ${jobId}\``,
      });
    },

    /** Publish and wait until the standalone copy is live (asks every 5 s, up to 15 min). Returns the animation. */
    async publishAndWait(aid, { c0mputeKey, onStep = () => {}, signal } = {}) {
      onStep('Publishing');
      const first = await api.publish(aid, c0mputeKey);
      if (first?.hosted_state !== 'live' && first?.hosted_state !== 'failed') onStep('Copying to your c0mpute hosting site');
      const a = await poll(() => api.get(aid), (v) => v.hosted_state === 'live' || v.hosted_state === 'failed', {
        signal,
        every: PUBLISH_POLL_MS,
        limit: PUBLISH_LIMIT_MS,
        stopped: 'stopped watching; publishing carries on at the server',
        slow: `publishing is taking longer than fifteen minutes; look again with \`svg-agent get ${aid}\``,
      });
      if (a.hosted_state === 'failed') throw new CliError(a.hosted_error || 'publishing did not work, and the server did not say why', 1);
      return a;
    },

    /** Device login: returns the pending request; `wait()` resolves once a person approves it in a browser. */
    async login() {
      const d = await send('POST', '/api/v1/auth/device', { body: { label: 'cli' }, auth: 'if-saved' });
      if (!d?.device_code) throw new CliError('the server did not start a sign-in');
      return {
        user_code: d.user_code,
        verification_uri: d.verification_uri,
        verification_uri_complete: d.verification_uri_complete || d.verification_uri,
        expires_in: d.expires_in,
        async wait() {
          let interval = Math.max(1, Number(d.interval) || 5) * 1000;
          if (process.env.SVG_AGENT_POLL_MS) interval = POLL_MS();
          const until = Date.now() + (Number(d.expires_in) || 600) * 1000;
          for (;;) {
            await sleep(interval);
            let res;
            let out = {};
            try {
              res = await fetch(`${cfg.url}/api/v1/auth/device/token`, {
                method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ device_code: d.device_code }),
              });
              out = await res.json();
            } catch (e) {
              if (Date.now() > until) throw new CliError(`could not reach ${cfg.url} (${reason(e)})`);
              continue;
            }
            if (res.ok && typeof out?.key === 'string') {
              const file = keep(out.key);
              return { file, overridden: cfg.fromEnv };
            }
            if (out?.error === 'authorization_pending') { /* keep waiting */ } else if (out?.error === 'slow_down') interval += override() ? 0 : 5000;
            else if (out?.error === 'expired_token') throw new CliError('that code expired before it was confirmed; run `svg-agent login` again');
            else throw new CliError(typeof out?.error === 'string' ? out.error : `the server answered HTTP ${res.status}`, res.status);
            if (Date.now() > until) throw new CliError('that code expired before it was confirmed; run `svg-agent login` again');
          }
        },
      };
    },
  };
  return api;
}
