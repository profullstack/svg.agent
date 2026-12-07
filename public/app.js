// The dashboard: your plan, your features on every site, and a build box that
// works without the extension (it reads the public page at the address you give).
const FA = window.FA;
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
function toast(text, bad = false) {
  toastEl.textContent = text;
  toastEl.className = `show${bad ? ' bad' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { toastEl.className = ''; }, 4200);
}

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(`/api/v1${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

let me = null;
let features = [];
let job = null; // {id, step}

async function load() {
  try {
    me = await api('/me');
  } catch (e) {
    if (e.status !== 401) throw e;
    // No account in this browser yet: make the free one (trial, no card, no email).
    await api('/signup', { method: 'POST', body: { cookie: true, label: 'dashboard' } });
    me = await api('/me');
  }
  features = (await api('/features')).features;
}

function header() {
  const a = me.account;
  const q = me.quota;
  const plan = a.plan === 'trial' ? `Trial · ${a.trial_days_left} day${a.trial_days_left === 1 ? '' : 's'} left` : a.plan === 'pro' ? `Pro · ${a.pro_days_left} day${a.pro_days_left === 1 ? '' : 's'} left` : 'Free plan';
  return `<div class="card"><div class="meter">
<div><b>${q.left.builds}</b> of ${q.limits.builds} features left today</div>
<div><b>${q.left.ai}</b> of ${q.limits.ai} AI calls left today</div>
<div><span class="pill">${esc(plan)}</span></div></div>
<p class="mute small">No credit card on file, because none is ever asked for. ${a.coinpay ? 'Signed in with CoinPay.' : FA.oauth ? '<a href="/signin?next=/app">Sign in with CoinPay</a> to use this account on other devices.' : 'This account lives in this browser and in your extension.'}
${a.plan !== 'pro' && FA.checkout ? ' <a href="/pricing#buy">Get Pro</a>.' : ''}</p></div>`;
}

function buildBox() {
  return `<div class="card"><h2 style="margin-top:0">Build a feature</h2>
<p class="mute small">Best from the extension, on the page itself, where it can see the signed-in page. From here it reads the public page at the address.</p>
<form id="build" class="form">
<label class="wide">Page address<input name="url" type="url" placeholder="https://example.com/orders" required></label>
<label class="wide">What should it do?<textarea name="prompt" rows="3" placeholder="Add a button above the table that downloads the visible rows as CSV" required></textarea></label>
<div class="wide"><button class="btn primary"${job ? ' disabled' : ''}>${job ? esc(job.step || 'Working…') : 'Build it'}</button> <span class="mute small">${job ? 'This takes up to a minute or two.' : ''}</span></div>
</form></div>`;
}

function featureRow(f) {
  return `<div class="feat" data-id="${esc(f.id)}"><div>
<h4>${esc(f.name)} <span class="state ${esc(f.state)}">${esc(f.state)}</span> <span class="mute small">v${f.version}</span></h4>
<p>${esc(f.summary)}</p>
<p class="mute small">${f.matches.map(esc).join(' · ')}</p>
${f.notes.length ? `<p class="mute small">${f.notes.map(esc).join(' · ')}</p>` : ''}
${f.share_url ? `<p class="small">Shared: <a href="${esc(f.share_url)}">${esc(f.share_url)}</a></p>` : ''}
<details hidden data-code><summary>Code</summary><pre><code></code></pre></details></div>
<div class="acts">
<button class="btn small" data-act="toggle">${f.state === 'on' ? 'Turn off' : 'Turn on'}</button>
<button class="btn small" data-act="code">Code</button>
<button class="btn small" data-act="share">${f.share_url ? 'Unshare' : 'Share'}</button>
<a class="btn small" href="/api/v1/features/${esc(f.id)}/userscript">Export</a>
<button class="btn small" data-act="delete">Delete</button></div></div>`;
}

function list() {
  if (!features.length) return '<div class="card"><p>No features yet. Build one above, or open the extension on any site and say what is missing.</p><p><a class="btn" href="/#install">Install the extension</a></p></div>';
  const sites = new Map();
  for (const f of features) sites.set(f.origin, [...(sites.get(f.origin) || []), f]);
  return [...sites].map(([origin, fs]) => `<h3 class="site-h">${esc(new URL(origin).host)}</h3><div class="card">${fs.map(featureRow).join('')}</div>`).join('');
}

function render() {
  const q = new URLSearchParams(location.search);
  const notice = q.get('notice') || q.get('signin_error');
  view.innerHTML = `<h1>Your features</h1>${notice ? `<p class="card">${esc(notice)}</p>` : ''}${header()}${buildBox()}${list()}
<details class="card"><summary>API key for scripts, the CLI and agents</summary><p><button class="btn small" id="newkey">Make a key</button> <code id="keyout"></code></p><p class="mute small">Shown once. Send it as <code>Authorization: Bearer</code>. <a href="/docs">Docs</a></p></details>`;
}

async function refresh() {
  await load();
  render();
}

async function watch(id) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const j = await api(`/jobs/${id}`);
    if (j.state === 'running') {
      job = { id, step: j.step };
      const b = document.querySelector('#build button');
      if (b) b.textContent = j.step || 'Working…';
      continue;
    }
    job = null;
    if (j.state === 'done') toast(`Built: ${j.result.feature.name}. It is off until you review it and turn it on.`);
    else toast(j.error || 'That did not work.', true);
    return refresh();
  }
}

view.addEventListener('submit', async (e) => {
  if (e.target.id !== 'build') return;
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const r = await api('/features/build', { method: 'POST', body: { url: fd.get('url'), prompt: fd.get('prompt') } });
    job = { id: r.job, step: 'Reading the page' };
    render();
    watch(r.job).catch((err) => { job = null; toast(err.message, true); render(); });
  } catch (err) {
    toast(err.message, true);
  }
});

view.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.id === 'newkey') {
      document.getElementById('keyout').textContent = (await api('/keys', { method: 'POST', body: { label: 'dashboard key' } })).key;
      return;
    }
    const row = b.closest('.feat');
    if (!row) return;
    const f = features.find((x) => x.id === row.dataset.id);
    const act = b.dataset.act;
    if (act === 'toggle') await api(`/features/${f.id}`, { method: 'PATCH', body: { state: f.state === 'on' ? 'off' : 'on' } });
    else if (act === 'share') await api(`/features/${f.id}/share`, { method: 'POST', body: { on: !f.share_url } });
    else if (act === 'delete') {
      if (!confirm(`Delete "${f.name}" and the data it saved for you?`)) return;
      await api(`/features/${f.id}`, { method: 'DELETE' });
    } else if (act === 'code') {
      const d = row.querySelector('[data-code]');
      if (d.hidden) {
        const full = await api(`/features/${f.id}`);
        d.querySelector('code').textContent = `${full.css ? `/* CSS */\n${full.css}\n\n` : ''}// JavaScript\n${full.js}`;
        d.hidden = false;
        d.open = true;
      } else d.hidden = true;
      return;
    }
    await refresh();
  } catch (err) {
    toast(err.message, true);
  }
});

refresh().catch((e) => { view.innerHTML = `<p class="card bad">${esc(e.message)}</p>`; });
