/**
 * Every SVG that enters svg.agent (from a model, the editor, the API) is
 * rebuilt here from an allowlist, never passed through. The output is:
 *
 *   - safe to serve and to inline: no scripts, no event handlers, no
 *     foreignObject, no links, no external references (only #fragment), CSS
 *     with every url() that is not a #fragment removed
 *   - well formed: tags are balanced even when a model was cut off mid-file
 *   - self-contained: the CSS for the motion presets it uses is written in
 *   - scalable: a viewBox and no fixed width/height on the root
 *
 * It also repairs the mistakes small models make most:
 *   - an element with both a transform attribute and a CSS transform animation
 *     (the animation replaces the attribute, so the shape jumps to 0,0): the
 *     position moves to a wrapping <g>
 *   - rotating or scaling around the page corner instead of the shape's own
 *     centre: transform-box / transform-origin defaults are added
 *   - line-drawing without pathLength
 *   - no reduced-motion rule
 *
 * The tokenizer is deliberately simple. That is safe because nothing from the
 * input is copied out verbatim: element and attribute names come from the
 * allowlists below and every value and text node is re-escaped, so a parsing
 * mistake can only lose a shape, never let markup through.
 */
import { LINE_PRESETS, TRANSFORM_PRESETS, motionClasses, presetCss } from './motion.js';

export class SvgError extends Error {}

export const MAX_INPUT = 400_000;
export const MAX_OUTPUT = 200_000;
const MAX_ELEMENTS = 4000;
const MAX_DEPTH = 80;

const ELEMENTS = [
  'svg', 'g', 'defs', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'title', 'desc', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'marker',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap',
  'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode',
  'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
  'animate', 'animateTransform', 'animateMotion', 'set', 'mpath',
];
const CANON_EL = new Map(ELEMENTS.map((n) => [n.toLowerCase(), n]));
CANON_EL.set('a', 'g'); // a link becomes a plain group: its drawing stays, the link goes
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'use']);
const STROKABLE = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const TEXTY = new Set(['text', 'tspan', 'textPath', 'title', 'desc']);
const SMIL = new Set(['animate', 'animateTransform', 'animateMotion', 'set']);
const HREF_OK = new Set(['use', 'textPath', 'mpath', 'linearGradient', 'radialGradient', 'pattern', 'filter']);

const ATTRS = `id class style transform d points x y x1 y1 x2 y2 cx cy r rx ry width height dx dy rotate fx fy fr
fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit
opacity color display visibility overflow clip-path clip-rule mask filter marker-start marker-mid marker-end
font-family font-size font-weight font-style font-variant letter-spacing word-spacing text-anchor text-decoration
dominant-baseline alignment-baseline baseline-shift paint-order vector-effect shape-rendering text-rendering mix-blend-mode isolation
offset stop-color stop-opacity flood-color flood-opacity lighting-color color-interpolation color-interpolation-filters
transform-origin transform-box role lang href
in in2 result mode type values operator k1 k2 k3 k4 scale seed radius order divisor bias azimuth elevation exponent amplitude intercept slope
begin dur end min max restart from to by additive accumulate path origin orient method spacing side
viewBox preserveAspectRatio pathLength gradientUnits gradientTransform spreadMethod clipPathUnits maskUnits maskContentUnits
patternUnits patternContentUnits patternTransform markerWidth markerHeight markerUnits refX refY startOffset textLength lengthAdjust
stdDeviation baseFrequency numOctaves stitchTiles tableValues surfaceScale specularExponent specularConstant diffuseConstant
kernelMatrix kernelUnitLength targetX targetY edgeMode preserveAlpha xChannelSelector yChannelSelector primitiveUnits filterUnits
limitingConeAngle pointsAtX pointsAtY pointsAtZ
attributeName attributeType repeatCount repeatDur keyTimes keySplines keyPoints calcMode`.split(/\s+/).filter(Boolean);
const CANON_ATTR = new Map(ATTRS.map((n) => [n.toLowerCase(), n]));

const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});?/gi, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp < 0x110000 && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
  }
  return ENT[e.toLowerCase()] ?? m;
});
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
const FRAG = /^#[A-Za-z_][\w:.-]*$/;
const BAD_SCHEME = /(javascript|vbscript|livescript|mhtml|data):/;

/** CSS a file may carry: no imports, no fonts or images from elsewhere, nothing that can leave the <style> element. */
export function cleanCss(css, { decls = false } = {}) {
  let s = String(css ?? '').replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/[\\<]/g, '').replace(CTRL, '');
  s = s.replace(/@(import|charset|namespace)\b[^;{}]*;?/gi, '').replace(/@font-face\s*\{[^{}]*\}?/gi, '');
  s = s.replace(/url\(\s*(['"]?)(#[A-Za-z_][\w:.-]*)\1\s*\)/gi, '\u0001$2\u0002').replace(/url\s*\([^)]*\)?/gi, 'none').replace(/\u0001([^\u0002]*)\u0002/g, 'url($1)');
  s = s.replace(/(-webkit-image-set|image-set|cross-fade|element|image|src|expression)\s*\([^)]*\)?/gi, 'none');
  s = s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s)'";}]*/gi, '');
  s = s.replace(/(javascript|vbscript|data)\s*:/gi, '').replace(/-moz-binding|behavior\s*:/gi, 'x:');
  if (decls) return s.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '{') depth++;
    if (ch === '}') {
      if (!depth) continue; // a stray closer would end someone else's rule
      depth--;
    }
    out += ch;
  }
  return (out + '}'.repeat(depth)).replace(/\s+/g, ' ').trim();
}

/** What the author's CSS animates: which classes, and which of them move with a CSS transform. */
function readCss(css) {
  const frames = new Map(); // keyframes name -> uses transform
  const KF = /@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g;
  for (const m of css.matchAll(KF)) frames.set(m[1], /transform\s*:/.test(m[2]) || frames.get(m[1]) === true);
  const flat = css.replace(KF, '').replace(/@media[^{]*\{/g, '');
  const animated = new Set();
  const moving = new Set();
  const noOrigin = new Set();
  let uses = false;
  for (const m of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const a = /animation(?:-name)?\s*:([^;]+)/.exec(m[2]);
    if (!a) continue;
    const names = [...frames.keys()].filter((k) => new RegExp(`(^|[\\s,])${k}([\\s,;]|$)`).test(a[1]));
    if (names.length) uses = true;
    const moves = names.some((k) => frames.get(k));
    for (const c of m[1].matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
      animated.add(c[1]);
      if (moves) {
        moving.add(c[1]);
        if (!/transform-origin\s*:/.test(m[2])) noOrigin.add(c[1]);
      }
    }
  }
  return { frames, animated, moving, noOrigin, uses };
}

function parseAttrs(raw) {
  const out = [];
  for (const m of String(raw).matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g)) out.push([m[1], m[2] ?? m[3] ?? m[4] ?? '']);
  return out;
}

/** One attribute, cleaned, or null when it must not survive. */
function cleanAttr(el, rawName, rawValue) {
  let lname = rawName.toLowerCase();
  if (lname === 'xlink:href') lname = 'href';
  const name = CANON_ATTR.get(lname) || (/^(aria|data)-[a-z0-9-]{1,40}$/.test(lname) ? lname : null);
  if (!name) return null;
  let v = decode(rawValue).replace(CTRL, '');
  if (v.length > 120_000) return null;
  if (BAD_SCHEME.test(v.replace(/[\s\u0000- ]+/g, '').toLowerCase())) return null;
  if (name === 'href') return HREF_OK.has(el) && FRAG.test(v.trim()) ? [name, v.trim()] : null;
  if (name === 'style') v = cleanCss(v, { decls: true });
  if (/url\s*\(/i.test(v) && v.replace(/url\(\s*(['"]?)#[A-Za-z_][\w:.-]*\1\s*\)/gi, '').match(/url\s*\(/i)) return null;
  if (name === 'id') return /^[A-Za-z_][\w:.-]{0,80}$/.test(v) ? [name, v] : null;
  if (name === 'class') v = v.split(/\s+/).filter((c) => /^-?[_a-zA-Z][\w-]{0,60}$/.test(c)).join(' ');
  if ((name === 'style' || name === 'class') && !v) return null;
  return [name, v];
}

const num = (v) => (Number.isFinite(Number.parseFloat(v)) ? Number.parseFloat(v) : null);

/**
 * Rebuild an SVG. Returns {svg, width, height, title, stats, notes}; throws SvgError
 * with a message a person (or a model, on the repair pass) can act on.
 */
export function sanitizeSvg(input, { title = '' } = {}) {
  let src = String(input ?? '').replace(/^﻿/, '');
  if (src.length > MAX_INPUT) throw new SvgError(`the SVG is too large (${Math.round(src.length / 1000)} KB; the limit is ${MAX_INPUT / 1000} KB)`);
  const start = src.search(/<svg[\s>]/i);
  if (start < 0) throw new SvgError('no <svg> element found');
  src = src.slice(start);

  // The author's CSS, from every <style> except the one this function writes.
  const css = cleanCss([...src.matchAll(/<style\b([^>]*)>([\s\S]*?)(?:<\/style\s*>|$)/gi)].filter((m) => !/data-motion/i.test(m[1])).map((m) => m[2]).join('\n'));
  const info = readCss(css);

  const out = [];
  const stack = []; // {name, wrapped}
  const removed = new Map();
  const used = new Set();
  const notes = [];
  let root = null;
  let skip = 0;
  let elements = 0;
  let shapes = 0;
  let smil = 0;
  let wrapped = 0;
  let lines = 0;
  let inlineAnim = false;
  let foundTitle = '';
  let done = false;

  const closeTop = () => {
    const top = stack.pop();
    if (!top.mute) out.push(`</${top.name}>`);
    if (top.wrapped) out.push('</g>');
    if (!stack.length) done = true;
  };

  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[!?][^>]*>?|<\/\s*([A-Za-z][\w:.-]*)[^>]*>|<([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
  let m;
  while (!done && (m = re.exec(src))) {
    const [, closeName, openName, rawAttrs, text] = m;

    if (text !== undefined) {
      if (skip || !stack.length) continue;
      const top = stack[stack.length - 1];
      if (!TEXTY.has(top.name)) continue;
      const t = decode(text).replace(CTRL, '');
      if (top.mute) foundTitle += t;
      else out.push(escText(t));
      continue;
    }

    if (closeName) {
      if (skip) {
        skip--;
        continue;
      }
      const name = CANON_EL.get(closeName.toLowerCase());
      if (!name || !stack.some((s) => s.name === name)) continue;
      while (stack.length && stack[stack.length - 1].name !== name) closeTop();
      if (stack.length) closeTop();
      continue;
    }

    if (!openName) continue; // a comment, CDATA, doctype, processing instruction or a stray "<"

    const lower = openName.toLowerCase();
    const selfClosing = /\/\s*$/.test(rawAttrs);
    if (lower === 'style' || lower === 'script') {
      // Their content is not markup: jump past the end tag. (Styles were collected above; scripts are dropped.)
      if (!selfClosing) {
        const rest = src.slice(re.lastIndex);
        const end = rest.search(new RegExp(`</${lower}\\s*>`, 'i'));
        re.lastIndex = end < 0 ? src.length : re.lastIndex + end + rest.slice(end).indexOf('>') + 1;
      }
      if (lower === 'script') removed.set('script', (removed.get('script') || 0) + 1);
      continue;
    }
    if (skip) {
      if (!selfClosing) skip++;
      continue;
    }
    const name = CANON_EL.get(lower);
    const drop = () => {
      removed.set(lower, (removed.get(lower) || 0) + 1);
      if (!selfClosing) skip = 1;
    };
    if (!name || (!root && name !== 'svg')) {
      drop();
      continue;
    }
    if (++elements > MAX_ELEMENTS) throw new SvgError(`the SVG has more than ${MAX_ELEMENTS} elements; simplify it`);
    if (stack.length >= MAX_DEPTH) throw new SvgError('the SVG is nested too deeply');

    const attrs = new Map();
    for (const [k, v] of parseAttrs(rawAttrs.replace(/\/\s*$/, ''))) {
      const a = cleanAttr(name, k, v);
      if (a && !attrs.has(a[0])) attrs.set(a[0], a[1]);
    }

    if (SMIL.has(name)) {
      const target = String(attrs.get('attributeName') || '').trim();
      if (/^(xlink:)?href$/i.test(target) || /^on/i.test(target)) {
        drop();
        continue;
      }
      smil++;
    }

    if (!root) {
      const vb = String(attrs.get('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      let box = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 ? vb : null;
      if (!box) {
        const w = num(attrs.get('width'));
        const h = num(attrs.get('height'));
        box = w > 0 && h > 0 ? [0, 0, w, h] : [0, 0, 640, 400];
        notes.push('added a viewBox so the drawing scales');
      }
      root = { box, par: attrs.get('preserveAspectRatio') || '' };
      stack.push({ name: 'svg', wrapped: false });
      out.push('\u0000ROOT\u0000');
      if (selfClosing) closeTop();
      continue;
    }

    // The file's own title is written once, at the top (from the title given, or this one).
    if (name === 'title' && stack.length === 1) {
      if (!selfClosing) stack.push({ name, wrapped: false, mute: true });
      continue;
    }
    if (name === 'use' && !attrs.has('href')) {
      drop();
      continue;
    }

    const cls = attrs.get('class') || '';
    const motion = motionClasses(cls);
    for (const c of motion) used.add(c);
    const st = attrs.get('style') || '';
    if (/animation(-name)?\s*:/.test(st) && [...info.frames.keys()].some((k) => st.includes(k))) inlineAnim = true;
    if (SHAPES.has(name)) shapes++;

    // A line preset measures the stroke as 1 unit long.
    if (motion.some((c) => LINE_PRESETS.has(c)) && STROKABLE.has(name)) {
      if (!attrs.has('pathLength')) lines++;
      attrs.set('pathLength', '1');
    }

    // A CSS transform animation replaces the transform attribute: keep the position on a wrapper.
    const moves = motion.some((c) => TRANSFORM_PRESETS.has(c)) || cls.split(/\s+/).some((c) => info.moving.has(c));
    let wrap = false;
    if (moves && attrs.has('transform') && name !== 'svg') {
      out.push(`<g transform="${escAttr(attrs.get('transform'))}">`);
      attrs.delete('transform');
      wrap = true;
      wrapped++;
    }

    const body = [...attrs].map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
    if (selfClosing) {
      out.push(`<${name}${body}/>`);
      if (wrap) out.push('</g>');
    } else {
      out.push(`<${name}${body}>`);
      stack.push({ name, wrapped: wrap });
    }
  }
  if (!root) throw new SvgError('no <svg> element found');
  const cut = stack.length > 0;
  while (stack.length) closeTop();
  if (cut) notes.push('the file ended early; open tags were closed');

  // The stylesheets: presets this file uses + defaults for the author's own animations, then the author's CSS.
  const origin = [...info.noOrigin].filter((c) => !c.startsWith('m-'));
  const house = presetCss(used)
    + (origin.length ? `${origin.map((c) => `.${c}`).join(',')}{transform-box:fill-box;transform-origin:center}` : '')
    + (info.uses && !/prefers-reduced-motion/.test(css) ? '@media (prefers-reduced-motion:reduce){*{animation:none!important}}' : '');
  const label = (String(title || '').trim() || foundTitle.trim()).replace(/\s+/g, ' ').slice(0, 120);
  const [bx, by, bw, bh] = root.box;
  const r = (n) => Math.round(n * 100) / 100;
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r(bx)} ${r(by)} ${r(bw)} ${r(bh)}"${root.par ? ` preserveAspectRatio="${escAttr(root.par)}"` : ''} role="img"${label ? ` aria-label="${escAttr(label)}"` : ''}>`
    + (label ? `<title>${escText(label)}</title>` : '')
    + (house ? `<style data-motion="svg.agent">${escText(house).replace(/&gt;/g, '>')}</style>` : '')
    + (css ? `<style>${escText(css).replace(/&gt;/g, '>')}</style>` : '');
  const svg = out.join('').replace('\u0000ROOT\u0000', open);
  if (svg.length > MAX_OUTPUT) throw new SvgError(`the SVG is too large (${Math.round(svg.length / 1000)} KB; the limit is ${MAX_OUTPUT / 1000} KB)`);

  if (removed.size) notes.push(`removed what an animated image may not contain: ${[...removed].map(([k, n]) => `${k}${n > 1 ? ` x${n}` : ''}`).join(', ')}`);
  if (wrapped) notes.push(`kept ${wrapped} animated element${wrapped > 1 ? 's' : ''} in place (their position moved to a wrapping group)`);
  if (origin.length) notes.push('animations now turn around each shape\'s own centre');
  if (lines) notes.push('added pathLength to drawn lines');

  const animated = used.size > 0 || smil > 0 || info.uses || inlineAnim;
  return {
    svg, width: r(bw), height: r(bh), title: label,
    stats: { elements, shapes, smil, animated, presets: [...used].sort(), keyframes: [...info.frames.keys()], bytes: Buffer.byteLength(svg) },
    notes,
  };
}

/** Pull the title and the SVG out of a model's reply (fenced or not, cut off or not). */
export function extractReply(reply) {
  const s = String(reply ?? '');
  const title = (/^\s*TITLE\s*:\s*(.+)$/im.exec(s)?.[1] || '').replace(/[`*"]/g, '').trim().slice(0, 80);
  const from = s.search(/<svg[\s>]/i);
  if (from < 0) return { title, svg: '' };
  const end = s.toLowerCase().lastIndexOf('</svg>');
  let svg = end > from ? s.slice(from, end + 6) : s.slice(from).replace(/```\s*$/, '');
  if (end <= from) svg = svg.replace(/<[^<>]*$/, ''); // a tag the model did not finish
  return { title, svg };
}

/** The author's part of a stored file: without the stylesheet this module writes (what a model is shown when refining). */
export const authorSvg = (svg) => String(svg).replace(/<style data-motion="svg\.agent">[\s\S]*?<\/style>/, '');
