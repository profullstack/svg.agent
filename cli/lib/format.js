/** Small shared helpers for showing animations, money and times. */

export const STYLES = ['flat', 'line', 'isometric', 'neon', 'hand-drawn', 'diagram', 'logo', 'loader'];

/** Cents as dollars: 150 -> "$1.50", -8 -> "-$0.08". */
export function usd(cents) {
  const n = Number(cents) || 0;
  return `${n < 0 ? '-' : ''}$${(Math.abs(n) / 100).toFixed(2)}`;
}

export function bytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} kB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

/** A time from the server as ms: a number of ms or of seconds, or a date string. */
export function when(v) {
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  const t = Date.parse(String(v || ''));
  return Number.isNaN(t) ? 0 : t;
}

export function ago(v, now = Date.now()) {
  const t = when(v);
  if (!t) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const stamp = (v) => {
  const t = when(v);
  return t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '';
};

export const size = (a) => `${a?.width ?? '?'}x${a?.height ?? '?'}`;

/** The state of the standalone c0mpute copy: none, publishing, live or failed. */
export const hostedState = (a) => String(a?.hosted_state || 'none');

/** A file name made from a title: "Bouncing Ball!" -> "bouncing-ball". Never a path. */
export function slug(title, fallback = 'animation') {
  const s = String(title || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s || String(fallback || '').replace(/[^A-Za-z0-9_-]/g, '') || 'animation';
}

const attr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const mdAlt = (s) => String(s ?? '').replace(/[[\]\\]/g, '').replace(/\s+/g, ' ').trim();

function snippetsFor(a, src) {
  return {
    img: `<img src="${attr(src)}" alt="${attr(a.title || 'animation')}" width="${Number(a.width) || 640}" height="${Number(a.height) || 400}">`,
    markdown: `![${mdAlt(a.title) || 'animation'}](${src})`,
    css: `background: url("${src}") center / contain no-repeat;`,
  };
}

/** Ready-to-paste embed code for an animation; `hosted` is there once it is published. */
export function embeds(a) {
  const out = snippetsFor(a, a.svg_url);
  if (a.hosted_url) out.hosted = snippetsFor(a, a.hosted_url);
  return out;
}

/** Rows of cells as aligned text lines. */
export function table(rows) {
  const widths = [];
  for (const r of rows) r.forEach((c, i) => { widths[i] = Math.max(widths[i] || 0, String(c).length); });
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(widths[i]))).join('  ').trimEnd());
}
