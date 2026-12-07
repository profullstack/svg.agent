import { footerHtml } from '@profullstack/footer';
import { PRICES, TOPUPS } from './accounts.js';
import { EXAMPLES } from './examples.js';
import { TOOL_NAMES } from './mcp.js';
import { PRESETS, PRESET_NAMES } from './motion.js';
import { STYLES } from './svg.js';
import { esc, usd } from './util.js';
import { ASSET_V, HOST, NAME, SITE, VERSION } from './version.js';

let pitFooter = { html: '', at: 0 };
/** The pit.world network footer (Moshpit names and *.pit.world only). Cached 1 h; never blocks a page. */
async function pitWorldFooter() {
  if (Date.now() - pitFooter.at < 3600_000) return pitFooter.html;
  try {
    const r = await fetch(`https://pit.world/snippets/footer.html?site=${encodeURIComponent(HOST)}`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) pitFooter = { html: await r.text(), at: Date.now() };
    else pitFooter.at = Date.now() - 3000_000;
  } catch {
    pitFooter.at = Date.now() - 3000_000;
  }
  return pitFooter.html;
}

let ringFooter = { html: '', at: 0 };
/** Site links + the Profullstack webring row (server-rendered so the ring verifier sees it). */
async function siteFooter() {
  if (Date.now() - ringFooter.at < 900_000 && ringFooter.html) return ringFooter.html;
  try {
    const html = await footerHtml({
      site: SITE, name: NAME, since: 2026,
      links: [
        { label: 'Gallery', href: '/gallery' },
        { label: 'Pricing', href: '/pricing' },
        { label: 'Docs', href: '/docs' },
        { label: 'MCP', href: '/docs#mcp' },
        { label: 'llms.txt', href: '/llms.txt' },
      ],
    });
    ringFooter = { html, at: Date.now() };
  } catch {
    ringFooter = { html: '<footer class="site"><p>svg.agent · <a href="/docs">Docs</a> · <a href="/llms.txt">llms.txt</a></p></footer>', at: Date.now() - 600_000 };
  }
  return ringFooter.html;
}

// Site footer, then the webring row (both from @profullstack/footer), then the pit.world footer last.
async function foot() {
  const [ring, pit] = await Promise.all([siteFooter(), pitWorldFooter()]);
  return `${ring}${pit}`;
}

const LOGO = '<svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="7" fill="currentColor" opacity=".14"/><rect x="3" y="3" width="26" height="26" rx="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 20c4-12 6 6 9-3s4-3 7-5" fill="none" stroke="#ffb347" stroke-width="3" stroke-linecap="round"/></svg>';

function head(title, desc, { canonical = '', noindex = false, image = `${SITE}examples/sailboat.svg` } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
${canonical !== null ? `<link rel="canonical" href="${SITE}${canonical}">` : ''}${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="${SITE}${canonical || ''}"><meta property="og:image" content="${esc(image)}">
<meta name="theme-color" content="#0b0f14"><link rel="icon" href="/static/icon.svg" type="image/svg+xml"><link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/static/site.css?v=${ASSET_V}">
<script type="module" data-webmcp src="https://cdn.jsdelivr.net/npm/@profullstack/webmcp@0/src/embed.js" data-mcp="/mcp"></script></head>`;
}

function nav(active = '') {
  const a = (href, label) => `<a href="${href}"${active === href ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<header class="top"><a class="brand" href="/">${LOGO}<span>svg<b>.agent</b></span></a>
<nav>${a('/gallery', 'Gallery')}${a('/pricing', 'Pricing')}${a('/docs', 'Docs')}<a class="btn small primary" href="/app">Make one</a></nav></header>`;
}

const priceLine = () => {
  const P = PRICES();
  return { P, gen: usd(P.generate_cents), ref: usd(P.refine_cents) };
};

const card = (a, src) => `<a class="shot" href="${src ? '/app' : `/s/${esc(a.id)}`}"><img loading="lazy" src="${src || `/a/${esc(a.id)}.svg`}" alt="${esc(a.title)}" width="${a.width}" height="${a.height}"><span>${esc(a.title)}</span></a>`;

const USAGE = '<g transform="translate(320 200)">\n  <g class="m-bob" style="--d:2.4s;--delay:-.6s;--amp:6">\n    ...shapes drawn around 0,0...\n  </g>\n</g>';

export async function homePage({ recent = [] } = {}) {
  const { P, gen, ref } = priceLine();
  const title = 'svg.agent: animated SVGs from a sentence';
  const desc = `Describe an animation and get one self-contained SVG that loops with CSS inside the file: no JavaScript, no GIF, plays in an <img>. Made on the c0mpute network. ${P.free_generations} free, then ${gen} each.`;
  return `${head(title, desc, { canonical: '' })}<body>${nav()}
<main>
<section class="hero">
  <p class="eyebrow">AI animated SVG builder</p>
  <h1>Say it.<br>Watch it move.</h1>
  <p class="lede">Describe an animation and get one small SVG file that loops by itself. The motion is CSS inside the file, so it plays in an <code>&lt;img&gt;</code>, a README, a slide or a CSS background. No JavaScript, no GIF, no player.</p>
  <form class="tryit" action="/app" method="get"><input name="prompt" maxlength="300" placeholder="a rocket lifting off through drifting clouds" aria-label="Describe an animation"><button class="btn primary big">Animate it</button></form>
  <p class="mute small">${P.free_generations} free to start, no card and no email. Then ${gen} per animation, paid from a balance you top up with crypto.</p>
</section>

<section class="shots">${EXAMPLES.map((e) => card(e, `/examples/${e.id}.svg`)).join('')}</section>
<p class="mute small center">These four are plain <code>.svg</code> files in <code>&lt;img&gt;</code> tags. Right-click one and open it in a new tab.</p>

<section class="steps">
  <div><span>1</span><h3>Describe</h3><p>One or two sentences: what is in the picture and what moves. Pick a look if you want one: ${Object.keys(STYLES).slice(0, 5).join(', ')} and more.</p></div>
  <div><span>2</span><h3>Tune</h3><p>Click any part of the drawing and give it a motion: bob, spin, sway, draw, flow, twinkle. Drag the speed, the offset and how far it goes. Or ask for the change in words.</p></div>
  <div><span>3</span><h3>Use it</h3><p>Every animation has a stable address on c0mpute that works in an <code>&lt;img&gt;</code> anywhere. Download the file, copy the embed code, or publish a copy as your own c0mpute site.</p></div>
</section>

<section>
  <h2>How the files move</h2>
  <div class="grid2">
    <div class="card"><p>The trick the best hand-made animated diagrams use is small: draw the picture as ordinary shapes, put each moving part in its own group, and let a few lines of CSS inside the file move the groups. A row of things is staggered by giving each a <b>negative delay</b>, so they are already mid-motion when the file opens and never start with a pause.</p>
    <p>svg.agent gives the model that vocabulary ready-made: ${PRESET_NAMES.length} motion classes with three knobs. The model only has to draw and tag. You can retag by hand.</p></div>
    <div class="card"><pre><code>${esc(USAGE)}</code></pre><p class="mute small"><code>--d</code> loop length, <code>--delay</code> start offset, <code>--amp</code> how far. The CSS for the classes a file uses is written into the file, so it stays one file.</p></div>
  </div>
</section>

<section class="features">
  <h2>What you get</h2>
  <div class="grid">
    <article><h3>One file, no runtime</h3><p>CSS animation inside the SVG. It plays wherever an image plays: web pages, GitHub READMEs, Notion, slides, email clients that render SVG.</p></article>
    <article><h3>Small</h3><p>Most animations are 2 to 15 KB. A GIF of the same thing is hundreds of times larger and blurry when scaled.</p></article>
    <article><h3>Checked before you get it</h3><p>Every file is rebuilt from an allowlist: no scripts, no event handlers, no outside requests. Safe to inline in your own page.</p></article>
    <article><h3>A real editor</h3><p>Click a part, choose a motion, drag its timing, see it at once. Edit the code directly if you prefer. Every save is a version you can go back to.</p></article>
    <article><h3>Respects reduced motion</h3><p>Files stop moving for people who ask their system for less motion. That rule is in the file too.</p></article>
    <article><h3>Hosted on c0mpute</h3><p>The app and every animation live on the c0mpute peer network, replicated across nodes. Publish a standalone copy as your own c0mpute hosting site in one step.</p></article>
    <article><h3>API, MCP, CLI, TUI</h3><p>Every action is an API call, an MCP tool for your AI agent, and a <code>svg-agent</code> command with a terminal dashboard.</p></article>
    <article><h3>Pay as you go</h3><p>${gen} per animation and ${ref} per AI edit, only when it works. Editing by hand, hosting and downloads are free. Top up with crypto through CoinPay.</p></article>
    <article><h3>Open models first</h3><p>Open models on c0mpute nodes draw the pictures, with a hosted model as the fallback when the network is busy.</p></article>
  </div>
</section>

${recent.length ? `<section><h2>From the gallery</h2><div class="shots">${recent.map((a) => card(a)).join('')}</div><p class="center"><a class="btn" href="/gallery">See the gallery</a></p></section>` : ''}

<section class="hero">
  <h2>Start with a sentence</h2>
  <p><a class="btn primary big" href="/app">Make an animation</a> <a class="btn big" href="/docs#cli">Use the CLI</a></p>
</section>
</main>${await foot()}</body></html>`;
}

export async function pricingPage({ checkout = false } = {}) {
  const { P, gen, ref } = priceLine();
  return `${head('Pricing · svg.agent', `Pay as you go: ${gen} per animated SVG, ${ref} per AI edit, charged only when it works. ${P.free_generations} free to start. Top up with crypto through CoinPay, no card.`, { canonical: 'pricing' })}<body>${nav('/pricing')}
<main>
<h1>Pay for what you make</h1>
<p class="lede">No plan, no subscription, nothing that renews. A balance you top up when you want, and prices small enough to not think about.</p>
<div class="packs">
  <div class="pack featured"><h3>To start</h3><p class="price">$0</p><p><b>${P.free_generations} animations free</b></p><p class="mute">No card, no email. They are used first.</p></div>
  <div class="pack"><h3>New animation</h3><p class="price">${gen}</p><p><b>per animation</b></p><p class="mute">From a description. Charged only when a usable file comes back.</p></div>
  <div class="pack"><h3>AI edit</h3><p class="price">${ref}</p><p><b>per change</b></p><p class="mute">"Make the clouds slower and add stars." A new version each time.</p></div>
  <div class="pack"><h3>Everything else</h3><p class="price">$0</p><p><b>free</b></p><p class="mute">Editing by hand, versions, downloads, embeds and hosting on c0mpute.</p></div>
</div>
<h2>Topping up</h2>
<p>Sign in with CoinPay, pick an amount (${TOPUPS.map((t) => t.label).join(', ')} or your own from $3), and pay with crypto. The balance does not expire. ${checkout ? '' : '<b>Top-ups are being switched on; the free animations work today.</b>'}</p>
<p><a class="btn primary" href="/app#topup">Top up</a> <a class="btn" href="/app">Make an animation first</a></p>
<section class="faq"><h2>Questions</h2>
<details><summary>What if the result is bad?</summary><p>If the model returns something that does not draw or does not move, the job fails and nothing is charged. If it draws something you do not like, describe the change (an AI edit) or fix it in the editor for free.</p></details>
<details><summary>Why sign in to top up?</summary><p>So the money belongs to you and not to one browser. Sign-in is CoinPay over OAuth 2.1. The free animations need no account at all, and anything you made before signing in comes with you.</p></details>
<details><summary>Who owns the animations?</summary><p>You do. Use them anywhere, commercially too.</p></details>
<details><summary>Is there an API price?</summary><p>The same. The API, the CLI and the MCP server spend from the same balance at the same prices.</p></details>
</section>
</main>${await foot()}</body></html>`;
}

const CURL = `# 1. a free account (no email); keep the key
curl -s -X POST ${SITE}api/v1/signup

# 2. start an animation
curl -s -X POST ${SITE}api/v1/animations \\
  -H "Authorization: Bearer sv_..." -H "Content-Type: application/json" \\
  -d '{"prompt":"a rocket lifting off through drifting clouds","style":"flat"}'

# 3. poll the job until state is "done"; animation.svg is the file
curl -s ${SITE}api/v1/jobs/JOB_ID -H "Authorization: Bearer sv_..."`;

const API_ROWS = [
  ['POST', '/api/v1/signup', 'A free account and its key. No auth.'],
  ['GET', '/api/v1/me', 'Account, balance, free animations left, prices, keys.'],
  ['GET', '/api/v1/prices', 'Prices, top-up amounts, styles. No auth.'],
  ['GET', '/api/v1/motion', 'The motion classes and their knobs. No auth.'],
  ['POST', '/api/v1/animations', '{prompt, style?, width?, height?, seconds?}. Returns a job (202).'],
  ['GET', '/api/v1/jobs/:id', 'state running, done or failed; step; the animation when done.'],
  ['GET', '/api/v1/animations', 'Your animations, newest first.'],
  ['GET', '/api/v1/animations/:id', 'One animation with its SVG code.'],
  ['PATCH', '/api/v1/animations/:id', '{title?, svg?, public?}. svg replaces the code by hand: free, cleaned, a new version.'],
  ['POST', '/api/v1/animations/:id/refine', '{prompt}. Change it by description. Returns a job.'],
  ['GET', '/api/v1/animations/:id/versions', 'Earlier versions.'],
  ['POST', '/api/v1/animations/:id/rollback', '{version}. Make an earlier version current.'],
  ['POST', '/api/v1/animations/:id/publish', '{c0mpute_key}. A standalone copy as your own c0mpute hosting site.'],
  ['DELETE', '/api/v1/animations/:id', 'Delete it and its versions.'],
  ['POST', '/api/v1/topup', '{cents}. A CoinPay checkout link. Needs a CoinPay sign-in.'],
  ['GET', '/api/v1/ledger', 'Top-ups, charges and refunds.'],
  ['POST', '/api/v1/auth/device', 'Start a device sign-in (CLI): a code and a link.'],
  ['POST', '/api/v1/auth/device/token', '{device_code}. The key once the person approved.'],
  ['GET', '/a/:id.svg', 'The file itself. Public, embeddable anywhere. Add ?dl to download.'],
];

export async function docsPage() {
  const { P, gen, ref } = priceLine();
  return `${head('Docs · svg.agent', 'API, CLI, terminal dashboard and MCP server for svg.agent, plus the motion classes every file can use.', { canonical: 'docs' })}<body>${nav('/docs')}
<main class="docs">
<h1>Docs</h1>
<p class="lede">Everything the web app does is an API call, a CLI command and an MCP tool. Version ${VERSION}.</p>

<h2 id="quick">Quick start</h2>
<pre><code>${esc(CURL)}</code></pre>
<p>A generation takes 15 seconds to a couple of minutes. ${P.free_generations} are free; after that ${gen} each (${ref} for an AI edit), charged only when a usable file comes back.</p>

<h2 id="files">The files</h2>
<p>An animation is one SVG: shapes, plus CSS inside the file that moves them. There is no JavaScript in it and it loads nothing from anywhere. Use it like any image:</p>
<pre><code>${esc(`<img src="${SITE}a/ID.svg" alt="..." width="640">\n\n![alt](${SITE}a/ID.svg)\n\n.hero { background: url(${SITE}a/ID.svg) center / contain no-repeat; }`)}</code></pre>
<p>Files honour <code>prefers-reduced-motion</code>. Every file that enters svg.agent, from a model or from you, is rebuilt from an allowlist of SVG elements and attributes: scripts, event handlers, links, <code>foreignObject</code> and anything that points outside the file are removed.</p>

<h2 id="motion">Motion classes</h2>
<p>Put a class on a group (or a shape) and tune it in its <code>style</code>. Position with <code>transform</code> on an outer group and animate an inner one; if you forget, saving fixes it for you.</p>
<pre><code>${esc(USAGE)}</code></pre>
<table><tr><th>Class</th><th>What it does</th><th>--d</th><th>--amp</th></tr>
${PRESET_NAMES.map((n) => `<tr><td><code>m-${n}</code></td><td>${esc(PRESETS[n].label)}${PRESETS[n].line ? ' <span class="pill">strokes</span>' : ''}</td><td>${PRESETS[n].d}s</td><td>${PRESETS[n].amp} ${PRESETS[n].unit}</td></tr>`).join('')}</table>
<p><code>--delay</code> shifts the start. Use negative values (<code>-.3s</code>, <code>-.6s</code>, <code>-.9s</code>) to stagger a row so nothing waits at the beginning. You can also write your own <code>@keyframes</code> in a <code>&lt;style&gt;</code> element; class names starting with <code>m-</code> are reserved.</p>

<h2 id="api">API</h2>
<p>Base <code>${SITE}</code>. Send <code>Authorization: Bearer sv_...</code>. Errors are <code>{"error": "..."}</code> with a 4xx or 5xx status; 402 means the balance is too low and says how to top up.</p>
<table><tr><th></th><th>Path</th><th></th></tr>${API_ROWS.map(([m, p, d]) => `<tr><td><code>${m}</code></td><td><code>${esc(p)}</code></td><td>${esc(d)}</td></tr>`).join('')}</table>
<p>Styles: ${Object.keys(STYLES).map((s) => `<code>${s}</code>`).join(', ')}.</p>

<h2 id="cli">CLI and terminal dashboard</h2>
<pre><code>${esc(`curl -fsSL ${SITE}install.sh | sh      # or: npm i -g ${SITE}svg-agent-cli.tgz

svg-agent generate "a lighthouse with a turning beam" --style flat -o lighthouse.svg
svg-agent refine ID "make it night, add stars"
svg-agent ls
svg-agent embed ID
svg-agent login          # sign in with CoinPay (device code)
svg-agent topup 5        # a CoinPay checkout link for $5
svg-agent                # the dashboard`)}</code></pre>
<p>The first command makes a free account by itself. <code>svg-agent login</code> signs in with CoinPay through a device code, and what you made before signing in moves to your account.</p>

<h2 id="mcp">MCP</h2>
<p>Streamable HTTP at <code>${SITE}mcp</code> with the same Bearer key, or <code>svg-agent mcp</code> over stdio.</p>
<pre><code>${esc(JSON.stringify({ mcpServers: { 'svg-agent': { type: 'http', url: `${SITE}mcp`, headers: { Authorization: 'Bearer sv_...' } } } }, null, 2))}</code></pre>
<p>Tools: ${TOOL_NAMES.map((t) => `<code>${t}</code>`).join(', ')}.</p>

<h2 id="hosting">Hosting</h2>
<p>svg.agent runs on c0mpute Apps and its data is snapshotted to standby nodes, so every animation is on the c0mpute network from the moment it exists, at <code>${SITE}a/ID.svg</code>. <b>Publish</b> adds a standalone copy as its own c0mpute hosting site (content-addressed, three self-healing copies, served by every gateway) under your own c0mpute account. It needs a c0mpute API key from <a href="https://c0mpute.com/account">c0mpute.com/account</a>, which is used for that one push and not stored.</p>

<h2 id="signin">Signing in and paying</h2>
<p>Sign-in is CoinPay over OAuth 2.1 (authorization code with PKCE); the CLI uses a device code. Accounts are bound to the CoinPay subject, never an email address. Top-ups are CoinPay checkouts paid in crypto. Nothing is stored about how you paid.</p>
</main>${await foot()}</body></html>`;
}

export async function galleryPage(items) {
  return `${head('Gallery · svg.agent', 'Animated SVGs people made with svg.agent and chose to share. Each one is a single file that loops by itself.', { canonical: 'gallery' })}<body>${nav('/gallery')}
<main>
<h1>Gallery</h1>
<p class="lede">Animations their makers chose to list. Each one is a single <code>.svg</code> file.</p>
<div class="shots">${EXAMPLES.map((e) => card(e, `/examples/${e.id}.svg`)).join('')}${items.map((a) => card(a)).join('')}</div>
<p class="center"><a class="btn primary" href="/app">Make your own</a></p>
</main>${await foot()}</body></html>`;
}

export async function sharePage(a) {
  if (!a) {
    return `${head('Not found · svg.agent', 'This animation does not exist.', { canonical: null, noindex: true })}<body>${nav()}<main class="narrow"><h1>Not found</h1><p>This animation does not exist, or it was deleted.</p><p><a class="btn primary" href="/app">Make one</a></p></main>${await foot()}</body></html>`;
  }
  const src = `${SITE}a/${a.id}.svg`;
  return `${head(`${a.title} · svg.agent`, `${a.title}: an animated SVG made from a sentence${a.prompt ? ` ("${a.prompt.slice(0, 120)}")` : ''}. One file, ${Math.max(1, Math.round(a.bytes / 1024))} KB, no JavaScript.`, { canonical: `s/${a.id}`, noindex: !a.public, image: src })}<body>${nav()}
<main>
<div class="stage big"><img src="/a/${esc(a.id)}.svg" alt="${esc(a.title)}" width="${a.width}" height="${a.height}"></div>
<h1>${esc(a.title)}</h1>
${a.prompt ? `<p class="lede">"${esc(a.prompt)}"</p>` : ''}
<p class="mute small">${a.width} x ${a.height} · ${(a.bytes / 1024).toFixed(1)} KB · version ${a.version} · one SVG file, CSS animation, no JavaScript</p>
<p><a class="btn primary" href="/a/${esc(a.id)}.svg?dl">Download .svg</a> <a class="btn" href="/app?prompt=${encodeURIComponent(a.prompt || a.title)}">Make one like it</a></p>
<div class="card"><h3 style="margin-top:0">Embed</h3><pre><code>${esc(`<img src="${src}" alt="${a.title.replace(/"/g, '')}" width="${a.width}">`)}</code></pre><pre><code>${esc(`![${a.title}](${src})`)}</code></pre></div>
</main>${await foot()}</body></html>`;
}

export async function appPage({ oauth = false, checkout = false } = {}) {
  const { P, gen, ref } = priceLine();
  return `${head('Make an animation · svg.agent', 'The svg.agent builder: describe an animation, tune its motion, embed it.', { canonical: 'app', noindex: true })}<body>${nav('/app')}
<main class="builder" data-oauth="${oauth ? 1 : 0}" data-checkout="${checkout ? 1 : 0}" data-gen="${P.generate_cents}" data-ref="${P.refine_cents}">
<div id="acct" class="card meter"><span class="mute">Loading your account…</span></div>
<div id="notice" class="card ok" hidden></div>

<form id="compose" class="card form">
  <label class="wide">Describe the animation
    <textarea name="prompt" rows="3" maxlength="1500" required placeholder="a lighthouse on a cliff at night, the beam turning, waves below, stars twinkling"></textarea></label>
  <label>Look<select name="style"><option value="">Let the model choose</option>${Object.keys(STYLES).map((s) => `<option>${s}</option>`).join('')}</select></label>
  <label>Canvas<select name="size"><option value="640x400">Wide 640 x 400</option><option value="800x450">16:9 800 x 450</option><option value="400x400">Square 400 x 400</option><option value="400x600">Tall 400 x 600</option><option value="200x200">Icon or loader 200 x 200</option><option value="1200x300">Banner 1200 x 300</option></select></label>
  <div><button class="btn primary" id="go">Animate it</button> <span class="mute small" id="cost">${gen} each after the free ones</span></div>
</form>

<div id="job" class="card" hidden><b id="jobstep">Starting…</b> <span class="mute" id="jobtime"></span><div class="bar"><i></i></div><p class="mute small">A c0mpute node is drawing it. This usually takes 20 seconds to 2 minutes; you can leave this page open.</p></div>

<section id="work" hidden>
  <div class="work">
    <div>
      <div class="stage" id="stage" data-bg="checker"></div>
      <div class="tools"><button class="btn small" data-bg="checker">Checker</button><button class="btn small" data-bg="dark">Dark</button><button class="btn small" data-bg="light">Light</button><button class="btn small" id="pause">Pause</button><span class="mute small" id="meta"></span></div>
    </div>
    <div class="panel card">
      <input id="title" aria-label="Title" maxlength="80">
      <div class="tabs" role="tablist"><button data-tab="motion" class="on">Motion</button><button data-tab="refine">Ask for a change</button><button data-tab="code">Code</button><button data-tab="embed">Use it</button><button data-tab="versions">Versions</button></div>

      <div data-pane="motion">
        <p class="mute small" id="selhint">Click a part of the drawing to select it. Click again to select the group around it.</p>
        <div id="sel" hidden>
          <p><b id="selname"></b> <button class="btn small" id="selup" type="button">Select its group</button></p>
          <label>Motion<select id="mclass"><option value="">None</option>${PRESET_NAMES.map((n) => `<option value="m-${n}" data-d="${PRESETS[n].d}" data-amp="${PRESETS[n].amp}" data-unit="${PRESETS[n].unit}"${PRESETS[n].line ? ' data-line="1"' : ''}>${esc(PRESETS[n].label)}</option>`).join('')}</select></label>
          <label>Loop length <output id="od"></output><input type="range" id="md" min="0.2" max="20" step="0.1"></label>
          <label>Start offset <output id="odl"></output><input type="range" id="mdl" min="-10" max="0" step="0.1"></label>
          <label>How far <output id="oa"></output><input type="range" id="ma" min="0" max="400" step="1"></label>
        </div>
        <p><button class="btn primary" id="savemotion" disabled>Save changes</button> <span class="mute small">Free. Saving makes a new version.</span></p>
      </div>

      <div data-pane="refine" hidden>
        <form id="refine"><textarea name="prompt" rows="4" maxlength="1500" required placeholder="make the clouds drift slower, add three birds, change the sky to dawn"></textarea>
        <p><button class="btn primary">Change it</button> <span class="mute small">${ref} per change, only when it works</span></p></form>
      </div>

      <div data-pane="code" hidden>
        <textarea id="code" rows="16" spellcheck="false" class="mono"></textarea>
        <p><button class="btn primary" id="savecode">Save code</button> <span class="mute small">Free. Scripts, links and outside references are removed on save.</span></p>
      </div>

      <div data-pane="embed" hidden>
        <p><a class="btn primary" id="dl">Download .svg</a> <a class="btn" id="sharelink" target="_blank" rel="noopener">Open its page</a> <label class="check small"><input type="checkbox" id="pub"> List in the gallery</label></p>
        <p class="mute small">Hosted on c0mpute at a stable address. Paste any of these:</p>
        <pre><code id="e-img"></code></pre><pre><code id="e-md"></code></pre><pre><code id="e-css"></code></pre>
        <details><summary>Publish a copy as your own c0mpute site</summary>
          <p class="mute small">A standalone copy with three self-healing replicas under your c0mpute account. Paste a c0mpute API key from <a href="https://c0mpute.com/account" target="_blank" rel="noopener">c0mpute.com/account</a>. It is used for this one push and not stored.</p>
          <div class="inline"><input id="c0key" type="password" placeholder="c0k_..." autocomplete="off"><button class="btn" id="publish" type="button">Publish</button></div>
          <p id="hosted" class="small"></p>
        </details>
      </div>

      <div data-pane="versions" hidden><div id="vers"></div></div>
      <p><button class="btn small" id="del" type="button">Delete this animation</button></p>
    </div>
  </div>
</section>

<h2>Your animations</h2>
<div id="lib" class="shots"><p class="mute">Nothing yet. Describe one above.</p></div>

<section id="topup" class="card">
  <h3 style="margin-top:0">Balance</h3>
  <p class="mute">${gen} per animation and ${ref} per AI edit, charged only when it works. Everything else is free. Top up with crypto through CoinPay: no card, no subscription.</p>
  <div id="topups"></div>
  <details><summary>History</summary><div id="ledger" class="small"></div></details>
  <details><summary>API keys</summary><div id="keys" class="small"></div><p><button class="btn small" id="newkey" type="button">New key</button> <a class="btn small" href="/signout">Sign out of this browser</a></p></details>
</section>
</main>
<div id="toast" role="status"></div>
<script type="module" src="/static/app.js?v=${ASSET_V}"></script>
${await foot()}</body></html>`;
}

export function llmsTxt() {
  const { P, gen, ref } = priceLine();
  return `# svg.agent

> Animated SVGs from a sentence. Describe an animation and get one self-contained SVG file that loops with CSS inside it: no JavaScript, plays in an <img>. Made by open models on the c0mpute network. Pay as you go: ${P.free_generations} free, then ${gen} per animation and ${ref} per AI edit, charged only when it works.

- Web app: ${SITE}app
- Docs (API, CLI, MCP, motion classes): ${SITE}docs
- Pricing: ${SITE}pricing
- Gallery: ${SITE}gallery
- MCP server (streamable HTTP, Bearer sv_... key): ${SITE}mcp
- CLI: npm i -g ${SITE}svg-agent-cli.tgz  (then: svg-agent generate "a rocket lifting off")

## For agents

1. POST ${SITE}api/v1/signup -> {key}. No email. Send it as Authorization: Bearer sv_...
2. POST ${SITE}api/v1/animations {"prompt": "...", "style": "flat"} -> {job_id}
3. GET ${SITE}api/v1/jobs/<job_id> every 5 s until state is "done"; animation.svg is the file, animation.svg_url is a stable public address (${SITE}a/<id>.svg) that works in an <img> anywhere.
4. To change it: POST ${SITE}api/v1/animations/<id>/refine {"prompt": "..."} (AI edit), or PATCH ${SITE}api/v1/animations/<id> {"svg": "..."} (by hand, free).
5. A 402 means the balance is too low: the person signs in with CoinPay and tops up (POST ${SITE}api/v1/topup {"cents": 500} returns a checkout link for them).

Styles: ${Object.keys(STYLES).join(', ')}.
Motion classes for hand edits (GET ${SITE}api/v1/motion): ${PRESET_NAMES.map((n) => `m-${n}`).join(', ')}. Knobs in the style attribute: --d (loop length), --delay (start offset, negative to stagger), --amp (how far).
MCP tools: ${TOOL_NAMES.join(', ')}.
`;
}
