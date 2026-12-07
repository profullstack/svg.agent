/**
 * The dashboard, built on @profullstack/hqtui.
 *
 *   account     name, balance, free generations left, price per generation
 *   left pane   your animations (title, size, version, hosted state, age)
 *   right pane  the selected animation: what was asked, notes, links, the first lines of its code
 *   job         what is being made or published right now, and how the last one ended
 *
 * Keys: n new, r refine, o open, p publish, s save .svg, t top up, d delete,
 * enter more/less code, f5 refresh, ? help, q quit. The mouse selects (click),
 * unfolds the code (click the selected row, or double-click), highlights the
 * row under it (hover), scrolls (wheel) and presses the key bar and dialog buttons.
 *
 * `createDashboard` holds the state and draws; it knows nothing about a real
 * terminal, so tests render it with hqtui's `renderToScreen`.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, editText, insertText, widgets } from '@profullstack/hqtui';
import { openBrowser } from './api.js';
import * as config from './config.js';
import { STYLES, ago, bytes, hostedState, size, slug, usd } from './format.js';

const sentence = (s) => {
  const t = String(s || '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const SOURCE_LINES = 8; // folded; unfolded shows as much as fits

const HELP = [
  ['n', 'new animation: describe it, pick a style if you like'],
  ['r', 'refine the selected animation by description (a new version)'],
  ['o', 'open its share page in a browser'],
  ['p', 'publish a standalone copy on your own c0mpute account'],
  ['s', 'save its .svg file in the current directory'],
  ['t', 'top up your balance with crypto through CoinPay'],
  ['d', 'delete it, with all its versions'],
  ['enter', 'show more or less of its code'],
  ['up/down', 'move (also j/k, page up/down, home/end, the wheel)'],
  ['f5', 'refresh'],
  ['esc', 'stop watching a job (it carries on at the server)'],
  ['q', 'quit'],
];

export function createDashboard(api, {
  invalidate = () => {},
  quit = () => {},
  cwd = () => process.cwd(),
  open = openBrowser,
  c0mputeKey = () => config.c0mputeKey(),
  now = () => Date.now(),
} = {}) {
  const state = {
    me: null,
    list: [], // animation summaries, newest first
    sel: -1,
    offset: 0,
    hover: -1, // the row under the mouse, or -1
    listRect: null, // where the list was last drawn, to know when the mouse left it
    unfolded: false, // show as much of the code as fits
    details: new Map(), // id -> the whole animation (svg, notes), for the version in the list
    loaded: false,
    notice: null, // { text, kind: 'info' | 'ok' | 'error' }
    job: null, // { title, step, started, abort }
    last: null, // how the last job ended: { text, kind }
    dialog: null,
  };

  const selected = () => state.list[state.sel] || null;
  const say = (text, kind = 'info') => {
    state.notice = text ? { text: sentence(text), kind } : null;
    invalidate();
  };

  /** Run something that talks to the server; a failure becomes a line on screen, never a crash. */
  const act = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      say(e?.message || String(e), 'error');
    }
    invalidate();
  };

  const detailOf = (a) => {
    const d = a && state.details.get(a.id);
    return d && d.version === a.version ? d : null;
  };

  /** Fetch the code and notes of the selected animation, once per version. */
  async function loadDetail() {
    const a = selected();
    if (!a || detailOf(a)) return detailOf(a);
    const full = await api.get(a.id);
    state.details.set(a.id, full);
    invalidate();
    return full;
  }
  const wantDetail = () => void loadDetail().catch((e) => say(e?.message || String(e), 'error'));

  function select(i) {
    if (i < 0 || i >= state.list.length) return;
    if (i !== state.sel) state.unfolded = false;
    state.sel = i;
    wantDetail();
    invalidate();
  }

  const move = (delta) => {
    if (state.list.length) select(Math.max(0, Math.min(state.list.length - 1, Math.max(0, state.sel) + delta)));
  };

  const toggleSource = () => {
    if (!selected()) return;
    state.unfolded = !state.unfolded;
    invalidate();
  };

  const refresh = async (keepId = selected()?.id) => {
    const [me, res] = await Promise.all([api.me(), api.list()]);
    state.me = me;
    state.list = res.animations || [];
    const at = state.list.findIndex((a) => a.id === keepId);
    state.sel = at >= 0 ? at : state.list.length ? 0 : -1;
    state.loaded = true;
    invalidate();
    await loadDetail().catch(() => {}); // the list is what matters; the code can come later
  };

  const reload = act(async () => {
    say('Refreshing...');
    await refresh();
    say(null);
  });

  /* ---------------------------------------------------------------- jobs -- */

  /** One job at a time in the job area. `work(job)` does it and returns the line to end on. */
  const runJob = act(async (title, work) => {
    if (state.job) return say('One thing at a time: wait for the job that is running, or press esc to stop watching it.');
    const job = { title, step: 'Starting', started: now(), abort: new AbortController() };
    job.onStep = (s) => {
      if (s) job.step = s;
      invalidate();
    };
    state.job = job;
    state.last = null;
    invalidate();
    try {
      const text = await work(job);
      state.last = { text: sentence(text), kind: 'ok' };
    } catch (e) {
      if (job.abort.signal.aborted) state.last = { text: `Stopped watching: ${title.toLowerCase()} carries on at the server. Press f5 in a moment.`, kind: 'info' };
      else state.last = { text: e?.message || String(e), kind: 'error' };
    } finally {
      if (state.job === job) state.job = null;
    }
  });

  /** Start a generation or a refinement and follow it to the end. */
  const make = (title, verb, start) => runJob(title, async (job) => {
    const started = await start();
    if (!started?.job_id) throw new Error('the server did not start a job');
    const done = await api.waitForJob(started.job_id, { signal: job.abort.signal, onStep: job.onStep });
    if (done.state !== 'done') throw new Error(done.error || 'the animation did not finish');
    const a = done.animation;
    if (a?.id) state.details.delete(a.id);
    await refresh(a?.id);
    return `${verb}: ${a?.title || a?.id || 'done'}${started.charged ? ` (${started.charged})` : ''}. Press s to save the .svg file.`;
  });

  function askNew() {
    state.dialog = {
      type: 'input', title: 'New animation', ok: 'Make it', active: 0,
      fields: [
        { label: 'What should it show?', placeholder: 'a paper plane looping across the sky', value: '', cursor: 0 },
        { label: 'Style (optional)', placeholder: STYLES.join(' '), value: '', cursor: 0 },
      ],
      submit: ([prompt, style]) => {
        const p = prompt.trim();
        const s = style.trim().toLowerCase();
        if (p.length < 3) return 'Say what to animate';
        if (s && !STYLES.includes(s)) return `The styles are: ${STYLES.join(', ')}`;
        make('Making', 'Made', () => api.generate(s ? { prompt: p, style: s } : { prompt: p }));
        return null;
      },
    };
    invalidate();
  }

  function askRefine() {
    const a = selected();
    if (!a) return say('Nothing is selected. Press n to make an animation.');
    state.dialog = {
      type: 'input', title: `Refine: ${a.title || a.id}`, ok: 'Change it', active: 0,
      fields: [{ label: 'What should change?', placeholder: 'make it loop slower and turn the ball red', value: '', cursor: 0 }],
      submit: ([prompt]) => {
        if (prompt.trim().length < 3) return 'Say what should change';
        make('Refining', 'Changed', () => api.refine(a.id, prompt.trim()));
        return null;
      },
    };
    invalidate();
  }

  function info(title, text, color) {
    state.dialog = { type: 'info', title, text, color };
    invalidate();
  }

  function publish() {
    const a = selected();
    if (!a) return say('Nothing is selected.');
    const key = c0mputeKey();
    if (!key) return info('Publish needs your c0mpute API key', config.noC0mputeKeyHelp(a.svg_url));
    return runJob('Publishing', async (job) => {
      const live = await api.publishAndWait(a.id, { c0mputeKey: key, signal: job.abort.signal, onStep: job.onStep });
      state.details.set(live.id, live);
      await refresh(a.id);
      return `Live on your own c0mpute hosting site: ${live.hosted_url}`;
    });
  }

  const openPage = () => {
    const a = selected();
    if (!a) return say('Nothing is selected.');
    return say(open(a.url) ? `Opened ${a.url}` : `Could not open a browser here. The share page: ${a.url}`, 'ok');
  };

  const save = act(async () => {
    const a = selected();
    if (!a) return say('Nothing is selected.');
    const full = await loadDetail();
    const svg = String(full?.svg || '');
    if (!svg) throw new Error('the server did not send the SVG code for that animation');
    const base = slug(a.title, a.id);
    let file = resolve(cwd(), `${base}.svg`);
    for (let n = 2; existsSync(file); n++) file = resolve(cwd(), `${base}-${n}.svg`);
    writeFileSync(file, svg.endsWith('\n') ? svg : `${svg}\n`);
    return say(`Saved ${file}`, 'ok');
  });

  function askTopup() {
    const options = state.me?.topups || [];
    if (!options.length) return say('There are no top-up options right now.');
    state.dialog = {
      type: 'choose', title: 'Top up with crypto through CoinPay', active: 0, hover: -1,
      options: options.map((t) => ({ label: t.label || usd(t.cents), cents: t.cents })),
      pick: act(async (option) => {
        state.dialog = null;
        say(`Starting a ${usd(option.cents)} top-up...`);
        const res = await api.topup(option.cents);
        const opened = open(res.url);
        say(null);
        info(`Top up ${usd(res.cents ?? option.cents)}`, `${opened ? 'Opened the CoinPay checkout in your browser:' : 'Pay at this CoinPay checkout:'}\n${res.url}\nYour balance goes up once the payment is confirmed. Press f5 to see it.`);
      }),
    };
    return invalidate();
  }

  function askDelete() {
    const a = selected();
    if (!a) return;
    state.dialog = {
      type: 'confirm',
      title: 'Delete this animation?',
      message: `${a.title || a.id}\nIt goes, with all its versions. This cannot be undone.`,
      yes: act(async () => {
        state.dialog = null;
        await api.remove(a.id);
        state.details.delete(a.id);
        await refresh();
        say(`Deleted ${a.title || a.id}.`, 'ok');
      }),
    };
    invalidate();
  }

  const help = () => info('Keys', HELP.map(([k, what]) => `${k.padEnd(8)} ${what}`).join('\n'));

  const close = () => {
    state.dialog = null;
    invalidate();
  };

  function submitInput(d) {
    const problem = d.submit(d.fields.map((f) => f.value));
    if (problem) {
      d.problem = problem;
      invalidate();
    } else if (state.dialog === d) close();
  }

  /* --------------------------------------------------------------- input -- */

  function onKey(e) {
    const d = state.dialog;
    if (d?.type === 'input') {
      const n = d.fields.length;
      if (e.name === 'escape') close();
      else if (e.name === 'enter') {
        if (d.active < n - 1) d.active++;
        else submitInput(d);
      } else if (e.name === 'tab' || e.name === 'down' || e.name === 'up') d.active = (d.active + (e.name === 'up' || e.shift ? n - 1 : 1)) % n;
      else {
        const field = d.fields[d.active];
        const next = editText(field, e);
        if (next) Object.assign(field, next);
        d.problem = null;
      }
      return invalidate();
    }
    if (d?.type === 'confirm') {
      if (e.key === 'y') d.yes();
      else if (e.key === 'n' || e.name === 'escape') close();
      return undefined;
    }
    if (d?.type === 'choose') {
      const n = d.options.length;
      if (e.name === 'escape' || e.key === 'q') close();
      else if (e.name === 'up' || e.key === 'k') d.active = (d.active + n - 1) % n;
      else if (e.name === 'down' || e.key === 'j' || e.name === 'tab') d.active = (d.active + 1) % n;
      else if (e.name === 'enter') return d.pick(d.options[d.active]);
      else if (/^[1-9]$/.test(e.key) && d.options[Number(e.key) - 1]) return d.pick(d.options[Number(e.key) - 1]);
      return invalidate();
    }
    if (d?.type === 'info') {
      if (e.name === 'escape' || e.name === 'enter' || e.key === 'q' || e.key === 'space') close();
      return undefined;
    }
    if (e.key === '?' || e.char === '?') return help();
    if (e.char === 'G') return move(state.list.length);
    switch (e.key) {
      case 'q': return quit();
      case 'escape':
        if (state.job) state.job.abort.abort();
        return undefined;
      case 'up': case 'k': return move(-1);
      case 'down': case 'j': return move(1);
      case 'pageup': return move(-10);
      case 'pagedown': return move(10);
      case 'home': case 'g': return move(-state.list.length);
      case 'end': return move(state.list.length);
      case 'enter': case 'space': return toggleSource();
      case 'n': return askNew();
      case 'r': return askRefine();
      case 'o': return openPage();
      case 'p': return publish();
      case 's': return save();
      case 't': return askTopup();
      case 'd': case 'delete': return askDelete();
      case 'f5': case 'ctrl+r': return reload();
      default: return undefined;
    }
  }

  function onPaste(e) {
    const d = state.dialog;
    if (d?.type !== 'input') return;
    const field = d.fields[d.active];
    Object.assign(field, insertText(field, typeof e === 'string' ? e : e?.text || ''));
    invalidate();
  }

  /** The app tells us about every mouse move: drop the highlight once the pointer leaves the list. */
  function onMouse(e) {
    if (!e || (e.action !== 'move' && e.action !== 'drag') || state.hover < 0) return;
    const r = state.listRect;
    const inside = r && !state.dialog && e.x >= r.x && e.x < r.x + r.width && e.y >= r.y && e.y < r.y + r.height;
    if (!inside) {
      state.hover = -1;
      invalidate();
    }
  }

  /* ---------------------------------------------------------------- view -- */

  function accountPane(p, theme) {
    const a = state.me?.account;
    const b = state.me?.balance;
    if (!a || !b) return void p.text([{ text: 'Loading your account...', fg: theme.muted }]);
    const free = Number(b.free_left) || 0;
    const price = state.me.prices;
    const spans = [
      { text: a.name || a.id || 'your account', fg: theme.foreground, bold: true },
      { text: a.coinpay ? '  CoinPay' : '  anonymous', fg: a.coinpay ? theme.success : theme.warning },
      { text: '   balance ', fg: theme.muted },
      { text: usd(b.cents), fg: Number(b.cents) > 0 ? theme.success : theme.foreground, bold: true },
      { text: '   free left ', fg: theme.muted },
      { text: plural(free, 'generation'), fg: free ? theme.success : theme.muted },
    ];
    if (price) spans.push({ text: '   price ', fg: theme.muted }, { text: `${usd(price.generate_cents)} a generation, ${usd(price.refine_cents)} a refinement`, fg: theme.foreground });
    p.text(spans);
  }

  function listPane(p, theme) {
    if (!state.list.length) {
      p.label(state.loaded ? 'No animations yet.' : 'Loading...');
      if (state.loaded) p.text('Press n to make one: describe it in plain words.', { wrap: true });
      return;
    }
    const colors = { live: theme.success, publishing: theme.warning, failed: theme.danger };
    const t = now();
    p.draw((surface) => {
      const room = Math.max(8, surface.width - 34);
      const items = state.list.map((a) => {
        const title = String(a.title || '(no title)');
        const name = title.length > room ? `${title.slice(0, room - 1)}~` : title.padEnd(room);
        return {
          label: `${name} ${size(a).padEnd(9)} v${String(a.version).padEnd(3)} ${hostedState(a).padEnd(10)} ${ago(a.updated_at || a.created_at, t)}`,
          color: colors[hostedState(a)] || theme.foreground,
        };
      });
      const cap = surface.height;
      if (state.sel >= 0) {
        if (state.sel < state.offset) state.offset = state.sel;
        if (state.sel >= state.offset + cap) state.offset = state.sel - cap + 1;
      }
      state.offset = Math.max(0, Math.min(state.offset, Math.max(0, items.length - cap)));
      const offset = state.offset;
      widgets.drawList(surface, { items, selected: state.sel, hovered: state.hover, offset, scrollbar: items.length > cap });
      const rect = surface.hitRect();
      state.listRect = rect;
      p.ctx.hit({
        rect,
        onScroll: (delta) => move(delta),
        onHover: (_x, y) => {
          const i = offset + y;
          const next = state.list[i] ? i : -1;
          if (next === state.hover) return;
          state.hover = next;
          invalidate();
        },
        onClick: (_x, y, button, clicks = 1) => {
          const i = offset + y;
          if (button !== 'left' || !state.list[i]) return;
          // A click selects; a click on what is already selected, or a double-click, unfolds its code.
          if (i === state.sel || clicks >= 2) {
            select(i);
            toggleSource();
          } else select(i);
        },
      });
    });
  }

  function detailPane(p, theme, a) {
    if (!a) {
      p.label('Select an animation to see what was asked, its links and its code.');
      return;
    }
    const full = detailOf(a);
    const state_ = hostedState(a);
    const own = state_ === 'live' ? a.hosted_url || 'live'
      : state_ === 'publishing' ? 'publishing...'
        : state_ === 'failed' ? `failed${a.hosted_error ? `: ${a.hosted_error}` : ''} (p tries again)`
          : 'none (p publishes a copy)';
    p.keyValues([
      { label: 'Size', value: `${size(a)}, version ${a.version}, ${bytes(a.bytes)}${a.style ? `, ${a.style}` : ''}${a.public === false ? ', private' : ''}` },
      { label: 'Share', value: String(a.url || ''), color: theme.info },
      { label: 'File', value: String(a.svg_url || ''), color: theme.info },
      { label: 'Own site', value: own, color: state_ === 'live' ? theme.success : state_ === 'failed' ? theme.danger : theme.muted },
      { label: 'Id', value: String(a.id), color: theme.muted },
    ], { gap: 2 });
    if (a.prompt) {
      p.spacer(1);
      p.heading('Asked for');
      p.text(a.prompt, { wrap: true, fg: theme.muted });
    }
    if (full?.notes?.length) {
      p.spacer(1);
      p.heading('Notes');
      for (const n of full.notes) p.text(`- ${typeof n === 'string' ? n : JSON.stringify(n)}`, { wrap: true });
    }
    p.spacer(1);
    if (!full) return void p.label('Loading the code...');
    const lines = String(full.svg || '').replace(/\n+$/, '').split('\n');
    const shown = state.unfolded ? lines : lines.slice(0, SOURCE_LINES);
    const more = lines.length - shown.length;
    p.heading(`Code${more > 0 ? ` (first ${shown.length} of ${plural(lines.length, 'line')}; enter or a click shows more)` : state.unfolded && lines.length > SOURCE_LINES ? ' (enter or a click shows less)' : ''}`);
    p.draw((surface) => {
      shown.slice(0, surface.height).forEach((line, y) => surface.text(0, y, line.replace(/\t/g, '  ').slice(0, surface.width), { fg: theme.muted }));
    }, { size: 'fill' });
  }

  function jobPane(p, theme) {
    const j = state.job;
    if (j) {
      const secs = Math.max(0, Math.round((now() - j.started) / 1000));
      p.spinner({ label: `${j.title}: ${j.step}...`, text: `${secs}s` });
      p.label('Takes 15 to 150 seconds. esc stops watching.');
      return;
    }
    const tone = { info: theme.muted, ok: theme.success, error: theme.danger };
    if (state.last) p.text(state.last.text, { wrap: true, fg: tone[state.last.kind] || theme.muted });
    else p.label('Nothing is running. n new, r refine.');
  }

  function dialogs(ui, theme, width, height) {
    const d = state.dialog;
    if (!d) return;
    const wide = Math.max(30, Math.min(76, width - 4));
    if (d.type === 'confirm') {
      ui.modal({
        title: d.title, message: d.message, width: Math.min(wide, 60), color: theme.danger, onDismiss: close,
        buttons: [
          { label: 'y  Delete', variant: 'danger', focused: false, onPress: () => d.yes() },
          { label: 'n  Keep it', variant: 'ghost', focused: false, onPress: close },
        ],
      });
    } else if (d.type === 'info') {
      const inner = wide - 4;
      const rows = d.text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / inner)), 0);
      ui.modal({
        title: d.title, width: wide, height: Math.min(Math.max(8, height - 2), rows + 6), color: d.color, onDismiss: close,
        buttons: [{ label: 'enter  Close', variant: 'primary', focused: false, onPress: close }],
      }, (m) => {
        for (const line of d.text.split('\n')) m.text(line, { wrap: true });
      });
    } else if (d.type === 'choose') {
      ui.modal({
        title: d.title, width: Math.min(wide, 56), height: d.options.length + 8, onDismiss: close,
        buttons: [
          { label: 'enter  Checkout', variant: 'primary', focused: false, onPress: () => d.pick(d.options[d.active]) },
          { label: 'esc  Cancel', variant: 'ghost', focused: false, onPress: close },
        ],
      }, (m) => {
        m.label('No card. Pick an amount:');
        m.draw((surface) => {
          widgets.drawList(surface, { items: d.options.map((o, i) => `${i + 1}  ${o.label}`), selected: d.active, hovered: d.hover });
          m.ctx.hit({
            rect: surface.hitRect(),
            onHover: (_x, y) => {
              const next = d.options[y] ? y : -1;
              if (next === d.hover) return;
              d.hover = next;
              invalidate();
            },
            onClick: (_x, y, button, clicks = 1) => {
              if (button !== 'left' || !d.options[y]) return;
              if (y === d.active || clicks >= 2) return void d.pick(d.options[y]);
              d.active = y;
              invalidate();
            },
          });
        }, { size: d.options.length });
      });
    } else if (d.type === 'input') {
      ui.modal({
        title: d.title, width: wide, height: d.fields.length * 3 + 6, onDismiss: close,
        buttons: [
          { label: `enter  ${d.ok}`, variant: 'primary', focused: false, onPress: () => submitInput(d) },
          { label: 'esc  Cancel', variant: 'ghost', focused: false, onPress: close },
        ],
      }, (m) => {
        d.fields.forEach((f, i) => {
          m.label(f.label, i === d.active ? { fg: theme.foreground } : {});
          m.textInput({ value: f.value, cursor: f.cursor, placeholder: f.placeholder, focused: i === d.active });
          m.spacer(1);
        });
        if (d.problem) m.text(d.problem, { fg: theme.danger });
      });
    }
  }

  function view({ ui, theme, width, height }) {
    const a = selected();
    ui.panel({ title: 'svg.agent', size: 3 }, (p) => accountPane(p, theme));
    ui.row({ size: 'fill' }, (row) => {
      row.panel({ title: `Your animations${state.list.length ? ` (${state.list.length})` : ''}`, size: '46%', borderColor: theme.borderFocused }, (p) => listPane(p, theme));
      row.column({}, (col) => {
        col.panel({ title: a ? a.title || a.id : 'Animation', size: 'fill', onClick: () => !state.dialog && toggleSource() }, (p) => detailPane(p, theme, a));
        col.panel({ title: 'Job', size: 4, borderColor: state.job ? theme.borderFocused : undefined }, (p) => jobPane(p, theme));
      });
    });
    const tone = { info: theme.muted, ok: theme.success, error: theme.danger };
    ui.text(state.notice ? ` ${state.notice.text}` : ' ', { fg: tone[state.notice?.kind] || theme.muted });
    const idle = () => !state.dialog;
    const key = (k, label, run) => ({ key: k, label, onPress: () => idle() && run() });
    ui.statusBar({
      items: [
        key('n', 'new', askNew), key('r', 'refine', askRefine), key('o', 'open', openPage), key('p', 'publish', publish),
        key('s', 'save', save), key('t', 'top up', askTopup), key('d', 'delete', askDelete),
      ],
      right: [key('?', 'help', help), key('q', 'quit', quit)],
    });
    dialogs(ui, theme, width, height ?? 24);
  }

  return { state, view, onKey, onPaste, onMouse, refresh, say, selected };
}

export async function runTui(api) {
  const fresh = !api.hasKey;
  let app = null;
  const dash = createDashboard(api, { invalidate: () => app?.invalidate(), quit: () => app?.quit() });
  // Load before taking over the screen, so a first-run message or a failure is printed in the open.
  await dash.refresh();
  if (fresh) {
    const free = Number(dash.state.me?.balance?.free_left) || 0;
    dash.say(`Welcome: this is a new account${free ? ` with ${plural(free, 'free generation')}` : ''}, no card. Press n to make your first animation.`);
  }

  // q is ours to handle: it must be typeable in a prompt. Focus is ours too: the only inputs are in dialogs.
  app = await createApp({ quitKeys: ['ctrl+c'], focusNavigation: false });
  app.on('key', dash.onKey);
  app.on('paste', dash.onPaste);
  app.on('mouse', dash.onMouse);
  // Keep the spinner and the seconds moving while a job runs.
  const tick = setInterval(() => dash.state.job && app.invalidate(), 200);
  tick.unref?.();
  app.render(dash.view);
  try {
    await app.start();
  } finally {
    clearInterval(tick);
  }
}
