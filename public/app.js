// The svg.agent builder. No framework: one page, one module.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = $('main.builder');
const usd = (c) => `$${(c / 100).toFixed(2)}`;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let me = null;
let cur = null; // the animation open in the editor
let sel = null; // the selected element inside the preview
let dirty = false;
let shadow = null;

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show${bad ? ' bad' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.className = ''; }, bad ? 7000 : 3200);
}

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(`/api/v1/${path}`, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `request failed (${r.status})`), { status: r.status });
  return j;
}

/** The account in this browser; made on first use (free, no email). */
async function account(create = false) {
  try {
    me = await api('me');
  } catch (e) {
    if (e.status !== 401) throw e;
    if (!create) {
      me = null;
      return null;
    }
    await api('signup', { method: 'POST', body: { cookie: true, label: 'this browser' } });
    me = await api('me');
  }
  return me;
}

function drawAccount() {
  const box = $('#acct');
  const oauth = main.dataset.oauth === '1';
  if (!me) {
    box.innerHTML = `<span><b>${Number(main.dataset.gen) ? 'Free to try' : 'Free'}</b><br><span class="mute small">Your first animations are free. No email, no card.</span></span>${oauth ? '<a class="btn small" href="/signin?next=/app">Sign in with CoinPay</a>' : ''}`;
    $('#topups').innerHTML = '<p class="mute small">Make an animation first, or sign in.</p>';
    return;
  }
  const b = me.balance;
  box.innerHTML = `<span><b>${usd(b.cents)}</b><br><span class="mute small">balance</span></span>
<span><b>${b.free_left}</b><br><span class="mute small">free animations left</span></span>
<span class="mute small">${esc(me.account.name)}${me.account.coinpay ? ' · signed in with CoinPay' : ' · not signed in (this browser only)'}</span>
<span>${me.account.coinpay ? '<a class="btn small primary" href="#topup">Top up</a>' : oauth ? '<a class="btn small primary" href="/signin?next=/app">Sign in with CoinPay</a>' : ''}</span>`;
  $('#cost').textContent = b.free_left > 0 ? `${b.free_left} free left, then ${usd(me.prices.generate_cents)} each` : `${usd(me.prices.generate_cents)} from your balance`;
  const tu = $('#topups');
  if (!me.account.coinpay) tu.innerHTML = oauth ? '<p><a class="btn primary" href="/signin?next=/app%23topup">Sign in with CoinPay to top up</a></p><p class="mute small">What you made in this browser comes with you.</p>' : '<p class="mute small">Sign-in is being switched on. The free animations work now.</p>';
  else if (!me.checkout) tu.innerHTML = '<p class="mute small">Top-ups are being switched on. The free animations work now.</p>';
  else tu.innerHTML = `<p>${me.topups.map((t) => `<button class="btn" data-topup="${t.cents}">${esc(t.label)}</button>`).join(' ')}</p>`;
  $('#keys').innerHTML = me.keys.map((k) => `<p>${esc(k.label || 'key')} <span class="mute">· ${new Date(k.created_at).toLocaleDateString()}</span> <button class="btn small" data-revoke="${esc(k.id)}">Revoke</button></p>`).join('');
}

async function drawLedger() {
  if (!me) return;
  const { ledger } = await api('ledger?limit=30');
  $('#ledger').innerHTML = ledger.length ? `<table>${ledger.map((l) => `<tr><td>${new Date(l.at).toLocaleString()}</td><td>${esc(l.kind)}</td><td>${l.cents ? (l.cents > 0 ? '+' : '-') + usd(Math.abs(l.cents)) : 'free'}</td></tr>`).join('')}</table>` : '<p class="mute">Nothing yet.</p>';
}

async function drawLibrary() {
  if (!me) return;
  const { animations } = await api('animations?limit=100');
  $('#lib').innerHTML = animations.length
    ? animations.map((a) => `<a class="shot" href="#a=${a.id}" data-open="${a.id}"><img loading="lazy" src="/a/${a.id}.svg?t&v=${a.version}" alt="${esc(a.title)}" width="${a.width}" height="${a.height}"><span>${esc(a.title)}</span></a>`).join('')
    : '<p class="mute">Nothing yet. Describe one above.</p>';
}

/* ------------------------------------------------------------ editor -- */

const HILITE = '#wrap{width:100%}[data-sel]{outline:2px dashed #ffb347;outline-offset:3px}svg{display:block;width:100%;height:auto;max-height:70vh}.paused *{animation-play-state:paused!important}';

function show(a) {
  cur = a;
  sel = null;
  dirty = false;
  $('#work').hidden = false;
  const stage = $('#stage');
  if (!shadow) shadow = stage.attachShadow({ mode: 'open' });
  // The file was rebuilt from an allowlist by the server; a shadow root keeps its CSS to itself.
  shadow.innerHTML = `<style>${HILITE}</style><div id="wrap">${a.svg}</div>`;
  shadow.querySelector('svg')?.addEventListener('click', pick);
  $('#title').value = a.title;
  $('#code').value = a.svg;
  $('#meta').textContent = `${a.width} x ${a.height} · ${(a.bytes / 1024).toFixed(1)} KB · v${a.version}${a.model ? ` · ${a.model.split('/').pop()}` : ''}`;
  $('#sel').hidden = true;
  $('#selhint').hidden = false;
  $('#savemotion').disabled = true;
  $('#pub').checked = a.public;
  $('#dl').href = `/a/${a.id}.svg?dl`;
  $('#sharelink').href = a.url;
  $('#e-img').textContent = `<img src="${a.svg_url}" alt="${a.title.replace(/"/g, '')}" width="${a.width}">`;
  $('#e-md').textContent = `![${a.title}](${a.svg_url})`;
  $('#e-css').textContent = `background: url(${a.svg_url}) center / contain no-repeat;`;
  drawHosted();
  history.replaceState(null, '', `#a=${a.id}`);
  if (a.notes?.length) toast(a.notes[a.notes.length - 1]);
}

function drawHosted() {
  const h = $('#hosted');
  if (!cur) return;
  if (cur.hosted_state === 'live') h.innerHTML = `Published: <a href="${esc(cur.hosted_url)}" target="_blank" rel="noopener">${esc(cur.hosted_url)}</a>`;
  else if (cur.hosted_state === 'publishing') h.textContent = 'Publishing on c0mpute… this can take a few minutes.';
  else if (cur.hosted_state === 'failed') h.innerHTML = `<span class="bad">${esc(cur.hosted_error || 'Publishing failed.')}</span>`;
  else h.textContent = '';
}

const NAMES = { g: 'Group', path: 'Path', rect: 'Rectangle', circle: 'Circle', ellipse: 'Ellipse', line: 'Line', polygon: 'Polygon', polyline: 'Line', text: 'Text', use: 'Copy' };
const NO_TRANSFORM = new Set(['m-draw', 'm-flow', 'm-blink', 'm-fade', 'm-flicker']);
const motionOf = (el) => [...el.classList].find((c) => c.startsWith('m-') && $(`#mclass option[value="${c}"]`)) || '';
const getVar = (el, k) => (new RegExp(`${k}\\s*:\\s*(-?[\\d.]+)`).exec(el.getAttribute('style') || '') || [])[1];
function setVar(el, k, v) {
  const parts = (el.getAttribute('style') || '').split(';').map((s) => s.trim()).filter((s) => s && !s.startsWith(`${k}:`));
  if (v !== null) parts.push(`${k}:${v}`);
  if (parts.length) el.setAttribute('style', parts.join(';'));
  else el.removeAttribute('style');
}

function pick(ev) {
  const svg = shadow.querySelector('svg');
  let el = ev.target;
  if (!el || el === svg) return;
  // Clicking the same spot again walks out to the group around the selection.
  if (sel && pick.last === el && sel.parentNode !== svg) el = sel.parentNode;
  else pick.last = el;
  select(el);
}

function select(el) {
  const svg = shadow.querySelector('svg');
  if (!el || el === svg || !svg.contains(el) || ['style', 'defs', 'title'].includes(el.localName)) return;
  sel?.removeAttribute('data-sel');
  sel = el;
  el.setAttribute('data-sel', '');
  $('#sel').hidden = false;
  $('#selhint').hidden = true;
  $('#selname').textContent = `${NAMES[el.localName] || el.localName}${el.id ? ` #${el.id}` : ''}`;
  $('#selup').hidden = el.parentNode === svg;
  const m = motionOf(el);
  $('#mclass').value = m;
  syncKnobs(m);
}

function syncKnobs(m) {
  const opt = $(`#mclass option[value="${m}"]`);
  const on = !!m && !!opt;
  for (const id of ['md', 'mdl', 'ma']) $(`#${id}`).disabled = !on;
  if (!on) {
    $('#od').textContent = $('#odl').textContent = $('#oa').textContent = '';
    return;
  }
  const d = Number(getVar(sel, '--d') ?? opt.dataset.d);
  const dl = Number(getVar(sel, '--delay') ?? 0);
  const amp = Number(getVar(sel, '--amp') ?? opt.dataset.amp);
  const unit = opt.dataset.unit;
  $('#ma').max = unit === 'px' ? 600 : unit === 'deg' ? 720 : 100;
  $('#md').value = d;
  $('#mdl').value = dl;
  $('#ma').value = amp;
  $('#od').textContent = `${d}s`;
  $('#odl').textContent = `${dl}s`;
  $('#oa').textContent = `${amp}${unit === 'deg' ? '°' : unit === '%' ? '%' : 'px'}`;
}

function touched() {
  dirty = true;
  $('#savemotion').disabled = false;
}

$('#mclass').addEventListener('change', async (e) => {
  if (!sel) return;
  const m = e.target.value;
  const old = motionOf(sel);
  if (old) sel.classList.remove(old);
  for (const k of ['--d', '--delay', '--amp']) setVar(sel, k, null);
  if (m) {
    // A CSS transform animation replaces a transform attribute: keep the position on a wrapping group.
    if (!NO_TRANSFORM.has(m) && sel.hasAttribute('transform')) {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('transform', sel.getAttribute('transform'));
      sel.removeAttribute('transform');
      sel.replaceWith(g);
      g.append(sel);
    }
    if (e.target.selectedOptions[0].dataset.line && sel.localName !== 'g') sel.setAttribute('pathLength', '1');
    sel.classList.add(m);
  }
  if (!sel.getAttribute('class')) sel.removeAttribute('class');
  touched();
  syncKnobs(m);
  await previewSave();
});

for (const [id, k, unit] of [['md', '--d', 's'], ['mdl', '--delay', 's'], ['ma', '--amp', '']]) {
  $(`#${id}`).addEventListener('input', (e) => {
    if (!sel) return;
    setVar(sel, k, `${e.target.value}${unit}`);
    touched();
    syncKnobs(motionOf(sel));
  });
}
$('#selup').addEventListener('click', () => sel && select(sel.parentNode));

const serialize = () => {
  const svg = shadow.querySelector('svg').cloneNode(true);
  svg.querySelectorAll('[data-sel]').forEach((n) => n.removeAttribute('data-sel'));
  return new XMLSerializer().serializeToString(svg);
};

/**
 * A newly chosen motion needs its CSS, which the server writes into the file:
 * save right away (free) so the preview is the real file, and keep the selection.
 */
async function previewSave() {
  const path = [];
  for (let n = sel; n && n.localName !== 'svg'; n = n.parentNode) path.unshift([...n.parentNode.children].indexOf(n));
  await save({ svg: serialize() }, 'Motion saved');
  let n = shadow.querySelector('svg');
  for (const i of path) n = n?.children[i];
  if (n) select(n);
}

async function save(patch, msg) {
  try {
    const a = await api(`animations/${cur.id}`, { method: 'PATCH', body: patch });
    show(a);
    toast(msg);
    drawLibrary();
    return a;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

$('#savemotion').addEventListener('click', async () => {
  if (dirty) await previewSave();
});
$('#savecode').addEventListener('click', () => save({ svg: $('#code').value }, 'Code saved'));
$('#title').addEventListener('change', (e) => e.target.value.trim() && save({ title: e.target.value.trim() }, 'Renamed'));
$('#pub').addEventListener('change', (e) => save({ public: e.target.checked }, e.target.checked ? 'Listed in the gallery' : 'Removed from the gallery'));
$('#pause').addEventListener('click', (e) => {
  const on = shadow.querySelector('#wrap').classList.toggle('paused');
  e.target.textContent = on ? 'Play' : 'Pause';
});
$$('.tools [data-bg]').forEach((b) => b.addEventListener('click', () => { $('#stage').dataset.bg = b.dataset.bg; }));
$$('.tabs button').forEach((b) => b.addEventListener('click', () => {
  $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  $$('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
  if (b.dataset.tab === 'versions') drawVersions();
}));

async function drawVersions() {
  const { versions } = await api(`animations/${cur.id}/versions`);
  $('#vers').innerHTML = versions.map((v) => `<p><b>v${v.version}</b> <span class="mute">${esc(v.kind)} · ${new Date(v.at).toLocaleString()} · ${(v.bytes / 1024).toFixed(1)} KB</span>${v.prompt ? `<br><span class="small">${esc(v.prompt.slice(0, 140))}</span>` : ''}${v.version !== cur.version ? ` <button class="btn small" data-rollback="${v.version}">Use this version</button>` : ' <span class="pill">current</span>'}</p>`).join('');
}

$('#del').addEventListener('click', async () => {
  if (!cur || !confirm(`Delete "${cur.title}"? Its address stops working.`)) return;
  await api(`animations/${cur.id}`, { method: 'DELETE' });
  cur = null;
  $('#work').hidden = true;
  history.replaceState(null, '', location.pathname);
  drawLibrary();
  toast('Deleted');
});

$('#publish').addEventListener('click', async () => {
  try {
    await api(`animations/${cur.id}/publish`, { method: 'POST', body: { c0mpute_key: $('#c0key').value.trim() } });
    $('#c0key').value = '';
    const id = cur.id;
    for (let i = 0; i < 200 && cur?.id === id; i++) {
      const a = await api(`animations/${id}`);
      Object.assign(cur, { hosted_state: a.hosted_state, hosted_url: a.hosted_url, hosted_error: a.hosted_error });
      drawHosted();
      if (a.hosted_state !== 'publishing') break;
      await sleep(5000);
    }
  } catch (e) {
    toast(e.message, true);
  }
});

/* -------------------------------------------------------------- jobs -- */

async function runJob(start) {
  const box = $('#job');
  box.hidden = false;
  $('#go').disabled = true;
  const t0 = Date.now();
  const tick = setInterval(() => { $('#jobtime').textContent = `${Math.round((Date.now() - t0) / 1000)}s`; }, 1000);
  try {
    const { job_id: id } = await start();
    localStorage.setItem('sv_job', id);
    for (;;) {
      await sleep(2500);
      const j = await api(`jobs/${id}`);
      $('#jobstep').textContent = j.step ? j.step[0].toUpperCase() + j.step.slice(1) : 'Working';
      if (j.state === 'done') {
        show(j.animation);
        $('#work').scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      if (j.state === 'failed') throw new Error(j.error || 'That did not work. Nothing was charged.');
    }
  } catch (e) {
    toast(e.message, true);
    if (e.status === 402) location.hash = '#topup';
  } finally {
    clearInterval(tick);
    localStorage.removeItem('sv_job');
    box.hidden = true;
    $('#jobstep').textContent = 'Starting…';
    $('#go').disabled = false;
    await account().catch(() => {});
    drawAccount();
    drawLibrary();
    drawLedger().catch(() => {});
  }
}

$('#compose').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const [width, height] = String(f.get('size')).split('x').map(Number);
  await account(true).catch((err) => toast(err.message, true));
  if (!me) return;
  runJob(() => api('animations', { method: 'POST', body: { prompt: f.get('prompt'), style: f.get('style') || undefined, width, height } }));
});

$('#refine').addEventListener('submit', (e) => {
  e.preventDefault();
  const prompt = new FormData(e.target).get('prompt');
  runJob(() => api(`animations/${cur.id}/refine`, { method: 'POST', body: { prompt } })).then(() => e.target.reset());
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-open],[data-topup],[data-revoke],[data-rollback]');
  if (!t) return;
  try {
    if (t.dataset.open) {
      e.preventDefault();
      show(await api(`animations/${t.dataset.open}`));
      $('#work').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (t.dataset.topup) {
      t.disabled = true;
      const r = await api('topup', { method: 'POST', body: { cents: Number(t.dataset.topup) } });
      location.href = r.url;
    } else if (t.dataset.revoke) {
      if (!confirm('Revoke this key? Anything using it stops working.')) return;
      await api(`keys/${t.dataset.revoke}`, { method: 'DELETE' });
      await account();
      drawAccount();
    } else if (t.dataset.rollback) {
      show(await api(`animations/${cur.id}/rollback`, { method: 'POST', body: { version: Number(t.dataset.rollback) } }));
      drawVersions();
      drawLibrary();
      toast('Version restored');
    }
  } catch (err) {
    t.disabled = false;
    toast(err.message, true);
  }
});

$('#newkey').addEventListener('click', async () => {
  try {
    await account(true);
    const { key } = await api('keys', { method: 'POST', body: { label: `api key ${new Date().toISOString().slice(0, 10)}` } });
    prompt('Your new key. Copy it now; it is not shown again.', key);
    await account();
    drawAccount();
  } catch (e) {
    toast(e.message, true);
  }
});

/* -------------------------------------------------------------- boot -- */

const q = new URLSearchParams(location.search);
if (q.get('prompt')) $('#compose [name=prompt]').value = q.get('prompt');
for (const k of ['notice', 'signin_error']) {
  if (q.get(k)) {
    const n = $('#notice');
    n.hidden = false;
    n.textContent = q.get(k);
    if (k === 'signin_error') n.classList.replace('ok', 'bad');
  }
}
if (q.has('notice') || q.has('signin_error')) history.replaceState(null, '', location.pathname + location.hash);

await account().catch(() => {});
drawAccount();
drawLibrary().catch(() => {});
drawLedger().catch(() => {});
const open = /^#a=([a-z0-9]+)/.exec(location.hash);
if (open && me) api(`animations/${open[1]}`).then(show).catch(() => {});
const pending = localStorage.getItem('sv_job');
if (pending && me) runJob(async () => ({ job_id: pending }));
