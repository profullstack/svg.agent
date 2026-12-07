/**
 * Example animations shown on the site. They are written the way a model is
 * asked to write them (shapes + motion classes) and go through the same
 * sanitiser, so what the home page shows is what the product makes.
 */
import { extractReply, sanitizeSvg } from './sanitize.js';
import { SYSTEM } from './svg.js';

const RAW = [
  { id: 'sailboat', title: 'Sunset sailboat', prompt: 'a sailboat on the sea at sunset', svg: extractReply(SYSTEM.slice(SYSTEM.lastIndexOf('TITLE:'))).svg },
  {
    id: 'pipeline', title: 'Data pipeline', prompt: 'a diagram: three services passing data to a database, dashes flowing along the wires',
    svg: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg">
<rect width="640" height="400" fill="#0f172a"/>
<g fill="none" stroke="#38bdf8" stroke-width="3" stroke-linecap="round">
<path class="m-flow" style="--d:1s" d="M150 90C260 90 300 200 420 200"/>
<path class="m-flow" style="--d:1s;--delay:-.3s" d="M150 200H420"/>
<path class="m-flow" style="--d:1s;--delay:-.6s" d="M150 310C260 310 300 200 420 200"/>
</g>
<g font-family="system-ui, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0" text-anchor="middle">
<g transform="translate(95 90)"><g class="m-bob" style="--d:3s;--amp:4"><rect x="-58" y="-26" width="116" height="52" rx="12" fill="#1e293b" stroke="#334155" stroke-width="2"/><text y="5">ingest</text></g></g>
<g transform="translate(95 200)"><g class="m-bob" style="--d:3s;--delay:-1s;--amp:4"><rect x="-58" y="-26" width="116" height="52" rx="12" fill="#1e293b" stroke="#334155" stroke-width="2"/><text y="5">transform</text></g></g>
<g transform="translate(95 310)"><g class="m-bob" style="--d:3s;--delay:-2s;--amp:4"><rect x="-58" y="-26" width="116" height="52" rx="12" fill="#1e293b" stroke="#334155" stroke-width="2"/><text y="5">enrich</text></g></g>
<g transform="translate(500 200)"><g class="m-pulse" style="--d:2s;--amp:5"><ellipse cy="-34" rx="62" ry="18" fill="#0ea5e9"/><path d="M-62 -34v68a62 18 0 0 0 124 0v-68" fill="#0369a1"/><ellipse cy="-34" rx="62" ry="18" fill="#38bdf8"/><path d="M-62 0a62 18 0 0 0 124 0" fill="none" stroke="#7dd3fc" stroke-width="2"/><text y="26" fill="#e0f2fe">store</text></g></g>
</g>
<g fill="#facc15">
<g transform="translate(285 200)"><circle class="m-travel" style="--d:2s;--amp:250" r="6"/></g>
<g transform="translate(285 200)"><circle class="m-travel" style="--d:2s;--delay:-1s;--amp:250" r="6"/></g>
</g>
<g transform="translate(590 60)"><g class="m-spin" style="--d:6s"><path d="M0 -18l5 8 9-3-3 9 8 4-8 4 3 9-9-3-5 8-5-8-9 3 3-9-8-4 8-4-3-9 9 3z" fill="#f472b6"/></g></g>
</svg>`,
  },
  {
    id: 'loader', title: 'Orbit loader', prompt: 'a loading indicator: three dots orbiting a pulsing core',
    svg: `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(100 100)">
<g class="m-pulse" style="--d:1.6s;--amp:22"><circle r="16" fill="#8b5cf6"/></g>
<g class="m-spin" style="--d:2.4s"><circle cx="52" r="9" fill="#22d3ee"/></g>
<g class="m-spin" style="--d:2.4s;--delay:-.8s"><circle cx="52" r="7" fill="#f472b6"/></g>
<g class="m-spin" style="--d:2.4s;--delay:-1.6s"><circle cx="52" r="5" fill="#facc15"/></g>
<circle class="m-draw" style="--d:2.4s" r="74" fill="none" stroke="#8b5cf6" stroke-width="4" stroke-linecap="round" opacity=".5"/>
</g>
</svg>`,
  },
  {
    id: 'neon', title: 'Open late', prompt: 'a neon sign that says OPEN with a flickering arrow',
    svg: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg">
<defs><filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<rect width="640" height="400" fill="#0b0613"/>
<g fill="none" stroke-linecap="round" stroke-linejoin="round" filter="url(#glow)">
<rect class="m-draw" style="--d:6s" x="110" y="90" width="420" height="190" rx="28" stroke="#ff3d9a" stroke-width="7"/>
<g class="m-flicker" style="--d:3.4s"><text x="320" y="218" text-anchor="middle" font-family="system-ui, sans-serif" font-size="110" font-weight="800" stroke="#39e6ff" stroke-width="4">OPEN</text></g>
<g transform="translate(320 330)"><g class="m-slide-x" style="--d:1.2s;--amp:26"><g class="m-flicker" style="--d:2.1s;--delay:-.7s"><path d="M-70 0h130m-26 -22l26 22l-26 22" stroke="#ffe14d" stroke-width="7"/></g></g></g>
</g>
<g fill="#fff"><g transform="translate(70 60)"><circle class="m-twinkle" style="--d:2.4s" r="2.5"/></g><g transform="translate(580 70)"><circle class="m-twinkle" style="--d:2.4s;--delay:-1.1s" r="2"/></g><g transform="translate(560 340)"><circle class="m-twinkle" style="--d:2.4s;--delay:-1.7s" r="2.5"/></g></g>
</svg>`,
  },
];

export const EXAMPLES = RAW.map((e) => {
  const clean = sanitizeSvg(e.svg, { title: e.title });
  return { id: e.id, title: e.title, prompt: e.prompt, svg: clean.svg, width: clean.width, height: clean.height };
});
