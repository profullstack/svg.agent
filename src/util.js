import { createHash, randomBytes } from 'node:crypto';

/** An error whose message is safe to show the caller, with an HTTP status. */
export class FaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
export const newId = (n = 12) => Array.from(randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join('');
export const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
export const str = (v, max = 500) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
export const now = () => Date.now();
export const DAY = 86_400_000;
/** The UTC day a quota counts against. */
export const today = () => new Date().toISOString().slice(0, 10);
export const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};
