/**
 * Fetching a page someone typed, safely. safeFetch refuses anything that resolves
 * to a private, loopback, link-local or metadata address (SSRF), caps the body,
 * and follows redirects by hand so every hop is checked.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { FaError } from './util.js';

const UA = 'feature.agent/0.1 (+https://feature.agent.pit.world/bot)';

export function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  if (s.startsWith('::ffff:')) return privateAddress(s.slice(7));
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('ff');
}

let allowPrivate = false;
/** Tests talk to a local server. */
export const setAllowPrivate = (v) => { allowPrivate = !!v; };

export function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new FaError('a URL is needed');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new FaError(`not a URL: ${String(raw).slice(0, 100)}`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new FaError('only http and https URLs');
  u.hash = '';
  return u;
}

async function checkHost(u) {
  if (allowPrivate) return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new FaError('that address is not reachable from here');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new FaError(`could not find ${host}`);
  if (addrs.some((a) => privateAddress(a.address))) throw new FaError('that address is not reachable from here');
}

/**
 * fetch() with SSRF checks on every hop, a timeout and a body cap.
 * Returns { status, ok, url, headers, text }.
 */
export async function safeFetch(raw, { method = 'GET', headers = {}, body, timeoutMs = 12_000, maxBytes = 2_000_000, redirects = 4 } = {}) {
  let u = normalizeUrl(raw);
  for (let hop = 0; ; hop++) {
    await checkHost(u);
    const r = await fetch(u, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.5', ...headers },
    });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location') && method === 'GET') {
      if (hop >= redirects) throw new FaError('too many redirects');
      u = new URL(r.headers.get('location'), u);
      continue;
    }
    const reader = r.body?.getReader();
    const chunks = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
      }
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    return { status: r.status, ok: r.ok, url: u.toString(), headers: r.headers, text };
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export const decode = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z0-9#]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

