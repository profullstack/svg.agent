/**
 * The feature.agent HTTP API, one method per route.
 *
 * With no key yet, the first call that needs one makes a free anonymous
 * account (POST /api/v1/signup) and saves its key. The key is never printed.
 */
import * as config from './config.js';

/** An error whose message is fit to show a person as it is. */
export class CliError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const POLL_MS = () => Math.max(10, Number(process.env.FEATURE_AGENT_POLL_MS) || 3000);
const JOB_LIMIT_MS = 10 * 60_000;

const reason = (e) => String(e?.cause?.code || e?.cause?.message || e?.message || e);

export function createClient({ say = (line) => process.stderr.write(`${line}\n`) } = {}) {
  let cfg = config.load();

  async function send(method, path, { body, auth = true, raw = false } = {}) {
    if (auth === true && !cfg.key) await firstKey();
    const headers = { accept: raw ? '*/*' : 'application/json' };
    // 'if-saved': send the key when there is one, never make an account for it (device login uses this so the
    // server can move what an anonymous account built into the account that signs in).
    if (auth === true || (auth === 'if-saved' && cfg.key && !cfg.mismatch)) headers.authorization = `Bearer ${cfg.key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(`${cfg.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new CliError(`could not reach ${cfg.url} (${reason(e)})`);
    }
    if (raw && res.ok) return res;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch { /* not JSON: handled below */ }
    if (res.ok && data !== null) return data;
    if (res.ok) throw new CliError(`${cfg.url} did not answer like feature.agent (is FEATURE_AGENT_URL right?)`);
    if (res.status === 401 && auth === true) {
      throw new CliError(cfg.fromEnv
        ? 'the key in FEATURE_AGENT_KEY was not accepted by the server'
        : 'the saved key was not accepted by the server; run `feature-agent login` to sign in again', 401);
    }
    const message = data && typeof data.error === 'string' && data.error ? data.error : `the server answered HTTP ${res.status} without an explanation`;
    throw new CliError(message, res.status);
  }

  /** Quietly make the free account a first-time user needs, and say so once. */
  async function signup() {
    if (cfg.mismatch) {
      throw new CliError(`the saved key belongs to ${cfg.mismatch}, not ${cfg.url}; set FEATURE_AGENT_KEY for this server or run \`feature-agent login\``);
    }
    const out = await send('POST', '/api/v1/signup', { body: { label: 'cli' }, auth: false });
    if (!out || typeof out.key !== 'string') throw new CliError('the server did not return an account key');
    const file = config.save({ url: cfg.url, key: out.key });
    cfg = config.load();
    const days = out.account?.trial_days_left;
    say(`Made you a free feature.agent account: ${days ? `${days}-day ` : ''}trial, no card, no email. Your key is saved in ${file}.`);
    return out;
  }

  /** Two calls made at once (the dashboard loads in parallel) must still make only one account. */
  let signing = null;
  const firstKey = () => (signing ||= signup().finally(() => { signing = null; }));

  const id = (v) => encodeURIComponent(String(v));
  const query = (o) => {
    const q = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));
    return q.size ? `?${q}` : '';
  };

  const api = {
    get url() { return cfg.url; },
    get hasKey() { return !!cfg.key; },
    /** For the MCP bridge only: the key goes in a header, never to a screen. */
    async bearer() {
      if (!cfg.key) await firstKey();
      return cfg.key;
    },

    me: () => send('GET', '/api/v1/me'),
    build: (body) => send('POST', '/api/v1/features/build', { body }),
    job: (jobId) => send('GET', `/api/v1/jobs/${id(jobId)}`),
    list: ({ origin, state } = {}) => send('GET', `/api/v1/features${query({ origin, state })}`),
    get: (fid) => send('GET', `/api/v1/features/${id(fid)}`),
    setState: (fid, state) => send('PATCH', `/api/v1/features/${id(fid)}`, { body: { state } }),
    remove: (fid) => send('DELETE', `/api/v1/features/${id(fid)}`),
    versions: (fid) => send('GET', `/api/v1/features/${id(fid)}/versions`),
    rollback: (fid, version) => send('POST', `/api/v1/features/${id(fid)}/rollback`, { body: { version } }),
    share: (fid, on) => send('POST', `/api/v1/features/${id(fid)}/share`, { body: { on } }),
    install: (slug) => send('POST', `/api/v1/shared/${id(slug)}/install`, { body: {} }),
    rt: (fid, op, args) => send('POST', `/api/v1/features/${id(fid)}/rt`, { body: { op, args } }),
    checkout: (plan) => send('POST', '/api/v1/checkout', { body: { plan } }),

    /** The userscript as text, with the file name the server suggests. */
    async userscript(fid) {
      const res = await send('GET', `/api/v1/features/${id(fid)}/userscript`, { raw: true });
      const m = /filename="?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '');
      // The name comes from the server: keep only a plain file name, never a path.
      const name = (m ? m[1] : '').replace(/[^A-Za-z0-9._-]/g, '').replace(/^\.+/, '');
      return { text: await res.text(), filename: name || `${String(fid).replace(/[^A-Za-z0-9_-]/g, '') || 'feature'}.user.js` };
    },

    /** Start a build (or a change to `feature_id`) and follow it to the end. Returns the finished job. */
    async buildAndWait(body, { onStep = () => {}, signal } = {}) {
      const started = await api.build(body);
      onStep('Reading the page');
      return api.waitForJob(started.job, { onStep, signal });
    },

    async waitForJob(jobId, { onStep = () => {}, signal } = {}) {
      const until = Date.now() + JOB_LIMIT_MS;
      let failures = 0;
      for (;;) {
        if (signal?.aborted) throw new CliError('stopped watching; the build carries on at the server');
        let job;
        try {
          job = await api.job(jobId);
          failures = 0;
        } catch (e) {
          // A deploy restarts the server for a few seconds: ride that out, give up on anything else.
          const passing = e instanceof CliError && (e.status === 0 || e.status >= 500);
          if (!passing || ++failures > 5) throw e;
        }
        if (job) {
          if (job.step) onStep(job.step);
          if (job.state === 'done' || job.state === 'failed') return job;
        }
        if (Date.now() > until) throw new CliError('that is taking longer than ten minutes; look for the feature with `feature-agent ls` in a while');
        await sleep(POLL_MS());
      }
    },

    /** Device login: returns the pending request; `wait()` resolves once a person approves it in a browser. */
    async login() {
      const d = await send('POST', '/api/v1/auth/device', { body: { label: 'cli' }, auth: 'if-saved' });
      if (!d?.device_code) throw new CliError('the server did not start a sign-in');
      return {
        user_code: d.user_code,
        verification_uri: d.verification_uri,
        verification_uri_complete: d.verification_uri_complete,
        expires_in: d.expires_in,
        async wait() {
          let interval = Math.max(1, Number(d.interval) || 5) * 1000;
          if (process.env.FEATURE_AGENT_POLL_MS) interval = POLL_MS();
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
              const file = config.save({ url: cfg.url, key: out.key });
              cfg = config.load();
              return { file, overridden: cfg.fromEnv };
            }
            if (out?.error === 'authorization_pending') { /* keep waiting */ } else if (out?.error === 'slow_down') interval += 5000;
            else if (out?.error === 'expired_token') throw new CliError('that code expired before it was confirmed; run `feature-agent login` again');
            else throw new CliError(typeof out?.error === 'string' ? out.error : `the server answered HTTP ${res.status}`, res.status);
            if (Date.now() > until) throw new CliError('that code expired before it was confirmed; run `feature-agent login` again');
          }
        },
      };
    },
  };
  return api;
}
