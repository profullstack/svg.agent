/**
 * The dashboard, built on @profullstack/hqtui.
 *
 *   header      plan and what is left today
 *   left pane   your features grouped by site (state, version, name)
 *   right pane  the selected feature: summary, where it runs, notes, share link
 *
 * Keys: enter/space on/off, b build, c change, x delete, s share, e export,
 * r refresh, q quit. The mouse selects (click), toggles (double-click),
 * scrolls (wheel) and presses the key bar and dialog buttons.
 *
 * `createDashboard` holds the state and draws; it knows nothing about a real
 * terminal, so tests render it with hqtui's `renderToScreen`.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, editText, insertText, widgets } from '@profullstack/hqtui';
import { bySite, runsOn } from './format.js';

const sentence = (s) => {
  const t = String(s || '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};

export function createDashboard(api, { invalidate = () => {}, quit = () => {}, cwd = () => process.cwd() } = {}) {
  const state = {
    me: null,
    rows: [], // { site } headings and { f } features, in the order drawn
    sel: -1, // index into rows; always a feature row (or -1)
    offset: 0,
    loaded: false,
    notice: null, // { text, kind: 'info' | 'ok' | 'error' }
    dialog: null,
  };

  const selected = () => state.rows[state.sel]?.f || null;
  const say = (text, kind = 'info') => {
    state.notice = text ? { text: sentence(text), kind } : null;
    invalidate();
  };

  function setFeatures(features, keepId = selected()?.id) {
    const rows = [];
    for (const [origin, list] of bySite(features)) {
      rows.push({ site: origin });
      for (const f of list) rows.push({ f });
    }
    state.rows = rows;
    const at = rows.findIndex((r) => r.f && r.f.id === keepId);
    state.sel = at >= 0 ? at : rows.findIndex((r) => r.f);
  }

  function replace(f) {
    const row = state.rows.find((r) => r.f?.id === f.id);
    if (row) row.f = f;
  }

  function move(delta) {
    let i = state.sel;
    for (let n = Math.abs(delta); n > 0; n--) {
      let j = i + Math.sign(delta);
      while (state.rows[j] && !state.rows[j].f) j += Math.sign(delta);
      if (!state.rows[j]) break;
      i = j;
    }
    state.sel = i;
    invalidate();
  }

  /** Run something that talks to the server; a failure becomes a line on screen, never a crash. */
  const act = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      say(e?.message || String(e), 'error');
    }
    invalidate();
  };

  const refresh = async (keepId) => {
    const [me, list] = await Promise.all([api.me(), api.list()]);
    state.me = me;
    setFeatures(list.features || [], keepId);
    state.loaded = true;
    invalidate();
  };

  const toggle = act(async () => {
    const f = selected();
    if (!f) return;
    const next = await api.setState(f.id, f.state === 'on' ? 'off' : 'on');
    replace(next);
    say(`${next.name} is ${next.state}.`, 'ok');
  });

  const share = act(async () => {
    const f = selected();
    if (!f) return;
    const next = await api.share(f.id, !f.share_url);
    replace(next);
    say(next.share_url ? `Shared: ${next.share_url}` : `${next.name} is no longer shared.`, 'ok');
  });

  const exportJs = act(async () => {
    const f = selected();
    if (!f) return;
    const { text, filename } = await api.userscript(f.id);
    const file = resolve(cwd(), filename);
    writeFileSync(file, text);
    say(`Saved ${file}`, 'ok');
  });

  const runJob = act(async (title, body) => {
    const abort = new AbortController();
    const dialog = { type: 'job', title, step: 'Starting', abort };
    state.dialog = dialog;
    invalidate();
    try {
      const job = await api.buildAndWait(body, {
        signal: abort.signal,
        onStep: (s) => {
          dialog.step = s;
          invalidate();
        },
      });
      if (job.state !== 'done') throw new Error(job.error || 'the build did not finish');
      const f = job.result?.feature;
      await refresh(f?.id);
      say(f ? `${body.feature_id ? 'Changed' : 'Built'}: ${f.name}.${f.state === 'on' ? '' : ' Press enter to turn it on.'}` : 'Done.', 'ok');
    } catch (e) {
      if (!abort.signal.aborted) throw e;
    } finally {
      if (state.dialog === dialog) state.dialog = null;
    }
  });

  function askBuild() {
    const origin = selected()?.origin;
    const url = origin ? `${origin}/` : 'https://';
    state.dialog = {
      type: 'input', title: 'Build a feature', ok: 'Build', active: 0,
      fields: [
        { label: 'Page address', placeholder: 'https://example.com/orders', value: url, cursor: url.length },
        { label: 'What should it do?', placeholder: 'add a CSV export button to the orders table', value: '', cursor: 0 },
      ],
      submit: ([page, prompt]) => {
        if (!/^https?:\/\/\S+/i.test(page.trim())) return 'The page address starts with https://';
        if (prompt.trim().length < 4) return 'Say what the feature should do';
        runJob('Building', { url: page.trim(), prompt: prompt.trim() });
        return null;
      },
    };
    invalidate();
  }

  function askChange() {
    const f = selected();
    if (!f) return say('Nothing is selected. Press b to build a feature.');
    state.dialog = {
      type: 'input', title: `Change: ${f.name}`, ok: 'Change', active: 0,
      fields: [{ label: 'What should change?', placeholder: 'make the button green and move it to the top', value: '', cursor: 0 }],
      submit: ([prompt]) => {
        if (prompt.trim().length < 4) return 'Say what should change';
        runJob('Changing', { feature_id: f.id, prompt: prompt.trim() });
        return null;
      },
    };
    invalidate();
  }

  function askDelete() {
    const f = selected();
    if (!f) return;
    state.dialog = {
      type: 'confirm',
      title: 'Delete this feature?',
      message: `${f.name}\nIt goes, with the data it saved for you.`,
      yes: act(async () => {
        state.dialog = null;
        await api.remove(f.id);
        await refresh();
        say(`Deleted ${f.name}.`, 'ok');
      }),
    };
    invalidate();
  }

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

  const reload = act(async () => {
    say('Refreshing...');
    await refresh();
    say(null);
  });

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
    if (d?.type === 'job') {
      if (e.name === 'escape') {
        d.abort.abort();
        state.dialog = null;
        say('Stopped watching. The build carries on; press r in a moment to see it.');
      }
      return undefined;
    }
    switch (e.key) {
      case 'q': return quit();
      case 'up': case 'k': return move(-1);
      case 'down': case 'j': return move(1);
      case 'pageup': return move(-10);
      case 'pagedown': return move(10);
      case 'home': case 'g': return move(-state.rows.length);
      case 'end': case 'shift+g': case 'G': return move(state.rows.length);
      case 'enter': case 'space': return toggle();
      case 'b': return askBuild();
      case 'c': return askChange();
      case 'x': case 'delete': return askDelete();
      case 's': return share();
      case 'e': return exportJs();
      case 'r': return reload();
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

  /* ---------------------------------------------------------------- view -- */

  function header(ui, theme) {
    const a = state.me?.account;
    const q = state.me?.quota;
    const spans = [{ text: ' feature.agent ', fg: theme.title, bold: true }];
    if (a && q) {
      const days = a.plan === 'pro' ? a.pro_days_left : a.plan === 'trial' ? a.trial_days_left : null;
      spans.push(
        { text: ` ${a.plan}`, fg: a.plan === 'free' ? theme.warning : theme.success, bold: true },
        { text: days === null ? '' : `, ${days} day${days === 1 ? '' : 's'} left`, fg: theme.foreground },
        { text: '   left today: ', fg: theme.muted },
        { text: `${q.left.builds} of ${q.limits.builds} builds`, fg: q.left.builds ? theme.foreground : theme.danger },
        { text: ', ', fg: theme.muted },
        { text: `${q.left.ai} of ${q.limits.ai} AI calls`, fg: q.left.ai ? theme.foreground : theme.danger },
      );
    } else spans.push({ text: ' loading your account...', fg: theme.muted });
    ui.text(spans);
  }

  function listPane(p, theme) {
    if (!state.rows.length) {
      p.label(state.loaded ? 'No features yet.' : 'Loading...');
      if (state.loaded) p.text('Press b to build one: give it a page address and say what it should do.', { wrap: true });
      return;
    }
    const colors = { on: theme.success, off: theme.muted, draft: theme.warning };
    const items = state.rows.map((r) => (r.site !== undefined
      ? { label: r.site.replace(/^https?:\/\//, ''), color: theme.title }
      : { label: `  ${String(r.f.state).padEnd(5)} v${String(r.f.version).padEnd(3)} ${r.f.name}`, color: colors[r.f.state] || theme.foreground }));
    p.draw((surface) => {
      // Keep the selection on screen, and its site heading with it when there is room.
      const cap = surface.height;
      if (state.sel >= 0) {
        if (state.sel < state.offset) state.offset = state.sel;
        if (state.sel >= state.offset + cap) state.offset = state.sel - cap + 1;
        if (state.sel > 0 && state.sel === state.offset && state.rows[state.sel - 1].site !== undefined && cap > 1) state.offset--;
      }
      state.offset = Math.max(0, Math.min(state.offset, Math.max(0, items.length - cap)));
      widgets.drawList(surface, { items, selected: state.sel, offset: state.offset, scrollbar: items.length > cap });
      const offset = state.offset;
      p.ctx.hit({
        rect: surface.hitRect(),
        onScroll: (delta) => move(delta),
        onClick: (_x, y, button, clicks = 1) => {
          const i = offset + y;
          if (button !== 'left' || !state.rows[i]?.f) return;
          state.sel = i;
          if (clicks >= 2) toggle();
          invalidate();
        },
      });
    });
  }

  function detailPane(p, theme, f) {
    if (!f) {
      p.label('Select a feature to see what it does and where it runs.');
      return;
    }
    if (f.summary) {
      p.text(f.summary, { wrap: true });
      p.spacer(1);
    }
    const rows = [{ label: 'State', value: `${f.state}, version ${f.version}`, color: f.state === 'on' ? theme.success : f.state === 'draft' ? theme.warning : theme.muted }];
    const matches = f.matches?.length ? f.matches : [runsOn(f)];
    matches.forEach((m, i) => rows.push({ label: i ? '' : 'Runs on', value: m }));
    (f.hosts || []).forEach((h, i) => rows.push({ label: i ? '' : 'Talks to', value: h }));
    rows.push({ label: 'Share link', value: f.share_url || 'not shared (s makes a link)', color: f.share_url ? theme.info : theme.muted });
    if (f.share_url && f.installs) rows.push({ label: 'Installs', value: String(f.installs) });
    rows.push({ label: 'Id', value: f.id, color: theme.muted });
    p.keyValues(rows, { gap: 2 });
    if (f.notes?.length) {
      p.spacer(1);
      p.heading('Notes');
      for (const n of f.notes) p.text(`- ${typeof n === 'string' ? n : JSON.stringify(n)}`, { wrap: true });
    }
    if (f.prompt) {
      p.spacer(1);
      p.heading('Asked for');
      p.text(f.prompt, { wrap: true, fg: theme.muted });
    }
  }

  function dialogs(ui, theme, width) {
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
    } else if (d.type === 'job') {
      ui.modal({ title: d.title, width: Math.min(wide, 60), height: 9 }, (m) => {
        m.spinner({ label: `${d.step}...` });
        m.spacer(1);
        m.label('This usually takes under a minute. esc stops watching; the build carries on.', { wrap: true });
      });
    } else if (d.type === 'input') {
      ui.modal({
        title: d.title, width: wide, height: d.fields.length * 3 + 6,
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

  function view({ ui, theme, width }) {
    const f = selected();
    header(ui, theme);
    ui.row({ size: 'fill' }, (row) => {
      row.panel({ title: 'Your features', size: '42%', borderColor: theme.borderFocused }, (p) => listPane(p, theme));
      row.panel({ title: f ? f.name : 'Feature' }, (p) => detailPane(p, theme, f));
    });
    const tone = { info: theme.muted, ok: theme.success, error: theme.danger };
    ui.text(state.notice ? ` ${state.notice.text}` : ' ', { wrap: true, fg: tone[state.notice?.kind] || theme.muted });
    const idle = () => !state.dialog;
    const key = (k, label, run) => ({ key: k, label, onPress: () => idle() && run() });
    ui.statusBar({
      items: [
        key('enter', 'on/off', toggle), key('b', 'build', askBuild), key('c', 'change', askChange), key('x', 'delete', askDelete),
        key('s', 'share', share), key('e', 'export', exportJs), key('r', 'refresh', reload),
      ],
      right: [key('q', 'quit', quit)],
    });
    dialogs(ui, theme, width);
  }

  return { state, view, onKey, onPaste, refresh, say, selected };
}

export async function runTui(api) {
  const fresh = !api.hasKey;
  let app = null;
  const dash = createDashboard(api, { invalidate: () => app?.invalidate(), quit: () => app?.quit() });
  // Load before taking over the screen, so a first-run message or a failure is printed in the open.
  await dash.refresh();
  if (fresh) dash.say('Welcome: this is a free trial account, no card. Press b to build your first feature.');

  // q is ours to handle: it must be typeable in a prompt. Focus is ours too: the only inputs are in dialogs.
  app = await createApp({ quitKeys: ['ctrl+c'], focusNavigation: false });
  app.on('key', dash.onKey);
  app.on('paste', dash.onPaste);
  app.render(dash.view);
  await app.start();
}
