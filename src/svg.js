/**
 * Making animations.
 *
 * A generation takes a description, asks the model for one SVG whose moving
 * parts are tagged with motion classes (src/motion.js) or its own @keyframes,
 * rebuilds it through the sanitiser (src/sanitize.js), and stores it as a
 * versioned animation. If the first answer does not draw or does not move, the
 * model gets one repair pass with the reason; if the picture is fine but still,
 * gentle motion is added to its main groups rather than charging for nothing.
 *
 * Generations are jobs (a model answers slower than the c0mpute gateway holds a
 * request). The price is held when a job starts and given back if it fails.
 */
import { all, one, run, tx } from './db.js';
import { charge, refund } from './accounts.js';
import { generate } from './ai.js';
import { PRESET_NAMES, presetGuide } from './motion.js';
import { SvgError, authorSvg, extractReply, sanitizeSvg } from './sanitize.js';
import { AppError, newId, now, parse, str } from './util.js';
import { SITE } from './version.js';

export const MAX_PROMPT = 1500;
const MAX_VERSIONS = 30;
const MAX_RUNNING = 2;

export const STYLES = {
  flat: 'flat vector illustration: solid fills, no outlines, soft rounded shapes, a limited friendly palette',
  line: 'line art: no fills except the background, even 2.5px strokes with round caps and joins, one accent colour',
  isometric: 'isometric illustration: 30 degree faces drawn as polygons, three tones per object (top light, left mid, right dark)',
  neon: 'neon sign on a very dark background: bright strokes, no fills, a blurred copy of each stroke behind it as glow',
  'hand-drawn': 'hand-drawn sketch: slightly uneven paths, round caps, warm paper background, a few loose accent fills',
  diagram: 'explanatory diagram: labelled boxes and arrows, generous spacing, small beads or dashes moving along the connectors',
  logo: 'logo mark: one bold simple symbol centred on a plain background, at most three colours, subtle looping motion',
  loader: 'loading indicator: one small centred shape system, perfectly seamless loop, transparent background',
};

export const SYSTEM = `You draw animated SVG illustrations. Reply in exactly this format and nothing else:

TITLE: <2 to 5 words>
PLAN:
- <one line per thing in the picture, back to front: what it is, its centre x,y, its width x height, its colours, how it moves>
\`\`\`svg
<svg viewBox="0 0 W H" xmlns="http://www.w3.org/2000/svg">
...
</svg>
\`\`\`

Write the PLAN first and then draw exactly what it says. A thing in the plan must look like what it is: build it from several shapes (a lighthouse is a tapered tower, stripes, a lamp room, a roof and a beam; a tree is a trunk and a crown), never one circle or one triangle standing in for it. The subject of the request is the biggest thing in the picture, at least a third of the canvas, and stands on the ground or horizon, not floating.

How to build the file:
1. Draw the picture with plain SVG shapes (rect, circle, ellipse, path, line, polygon, polyline, and gradients in <defs>). Start with a background rect that covers the whole viewBox unless a transparent background is asked for. Make the main subject large and centred, and use 4 to 6 colours that go together.
2. Put every part that moves in its own group. Position it with transform on an OUTER group and put the motion class on an INNER group whose shapes are drawn around 0,0:
   <g transform="translate(320 200)"><g class="m-bob" style="--d:2.4s;--delay:-.6s">...shapes around 0,0...</g></g>
3. These motion classes already exist. Do not write CSS for them:
${presetGuide()}
   Tune each one in the style attribute: --d is the loop length, --delay the start offset, --amp how far (the unit is listed above).
4. To stagger a row of things, give them the same class and different NEGATIVE delays (--delay:-.3s, -.6s, -.9s) so they are already moving when the file opens.
5. A stroked path or line with m-draw is drawn on, held and erased. m-flow makes dashes run along it (data moving through a wire, water in a pipe).
6. For motion the classes do not cover, add one <style> element with your own @keyframes and classes (names must NOT start with m-). The last frame must equal the first frame, or use "alternate", so the loop has no jump. Always "infinite".

Rules:
- At least three different parts must move, with different timing. Nothing should sit perfectly still except the background.
- No <script>, <image>, <foreignObject> or <a>. No links, no external fonts or files. No width or height on <svg>. No comments.
- Text only when the request asks for words; use font-family="system-ui, sans-serif".
- Keep it under 140 lines. Close every tag.

A complete example reply, for the request "a sailboat on the sea at sunset" on a 640 by 400 canvas:

TITLE: Sunset sailboat
PLAN:
- sky: full canvas 640x400, gradient deep blue down to orange, still
- sun: centre 320,250, 140x140, pale yellow, pulses slowly
- two clouds: centres 120,90 and 480,130, about 90x30, white half transparent, drift sideways at different speeds
- sailboat (the subject): centre 320,262, 120x130, dark hull, two cream sails, mast; sways and bobs
- sea: band from y 282 to 400, dark blue
- two wave lines: y 300 and y 330, light blue strokes, slide sideways out of step
- three stars: 250,60 and 560,50 and 60,40, white dots, twinkle out of step
\`\`\`svg
<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2d6e"/><stop offset="1" stop-color="#ff9a5a"/></linearGradient></defs>
<rect width="640" height="400" fill="url(#sky)"/>
<g transform="translate(320 250)"><g class="m-pulse" style="--d:4s;--amp:6"><circle r="70" fill="#ffd27a"/></g></g>
<g transform="translate(120 90)"><g class="m-slide-x" style="--d:14s;--amp:80"><ellipse rx="46" ry="14" fill="#ffffff" opacity=".55"/><ellipse cx="30" cy="-10" rx="30" ry="12" fill="#ffffff" opacity=".55"/></g></g>
<g transform="translate(480 130)"><g class="m-slide-x" style="--d:18s;--delay:-6s;--amp:60"><ellipse rx="38" ry="11" fill="#ffffff" opacity=".4"/></g></g>
<g transform="translate(320 262)"><g class="m-sway" style="--d:3.2s;--amp:4"><g class="m-bob" style="--d:3.2s;--amp:5">
<path d="M-60 0h120l-18 26h-84z" fill="#3a2a4a"/><path d="M0 -4v-96l52 96z" fill="#fff4dc"/><path d="M-6 -4v-78l-40 78z" fill="#ffd9b0"/><line x1="0" y1="0" x2="0" y2="-104" stroke="#3a2a4a" stroke-width="4" stroke-linecap="round"/>
</g></g></g>
<rect y="282" width="640" height="118" fill="#1f3c88"/>
<g transform="translate(320 300)"><g class="m-slide-x" style="--d:5s;--amp:30"><path d="M-360 0q20 -10 40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0" fill="none" stroke="#7fb2ff" stroke-width="3" stroke-linecap="round"/></g></g>
<g transform="translate(320 330)"><g class="m-slide-x" style="--d:7s;--delay:-2s;--amp:40"><path d="M-360 0q20 -8 40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0t40 0" fill="none" stroke="#4f7fd6" stroke-width="3" stroke-linecap="round"/></g></g>
<g transform="translate(250 60)"><circle class="m-twinkle" style="--d:2.2s" r="2.5" fill="#fff"/></g>
<g transform="translate(560 50)"><circle class="m-twinkle" style="--d:2.2s;--delay:-.8s" r="2" fill="#fff"/></g>
<g transform="translate(60 40)"><circle class="m-twinkle" style="--d:2.2s;--delay:-1.5s" r="2" fill="#fff"/></g>
</svg>
\`\`\``;

const clampSize = (v, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 16 && n <= 4000 ? n : d;
};

/** What the model is asked. */
export function userPrompt({ prompt, style, width, height, seconds }) {
  const lines = [`Animation: ${prompt}`, `Canvas: viewBox="0 0 ${width} ${height}"`];
  if (style && STYLES[style]) lines.push(`Style: ${STYLES[style]}`);
  if (seconds) lines.push(`Loop length: the main motion takes about ${seconds} seconds`);
  return lines.join('\n');
}

/** Why a sanitised answer is not good enough to keep (null when it is). */
export function problem(r) {
  if (r.stats.shapes < 3) return 'it draws almost nothing (fewer than 3 shapes). Draw the whole picture.';
  if (!r.stats.animated) return `nothing in it moves. Put each moving part in a group with a motion class (${PRESET_NAMES.slice(0, 6).map((n) => `m-${n}`).join(', ')}, ...) or add your own @keyframes.`;
  return null;
}

/** Last resort for a good picture that does not move: bob its main groups, staggered. */
export function rescueMotion(svg) {
  let n = 0;
  let depth = 0;
  const out = svg.replace(/<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (m, close, name, attrs) => {
    const self = /\/\s*$/.test(attrs);
    if (close) {
      depth--;
      return m;
    }
    const at = depth;
    if (!self) depth++;
    if (at !== 1 || name !== 'g' || /\sclass=/.test(attrs) || n >= 8) return m;
    n++;
    return `<g class="m-bob" style="--d:${(2.4 + (n % 3) * 0.5).toFixed(1)}s;--delay:-${(n * 0.4).toFixed(1)}s;--amp:5"${attrs}>`;
  });
  return n >= 1 ? out : null;
}

let delayStub = null;
/** Tests can run jobs inline. */
export const setInline = (v) => { delayStub = v; };

const setStep = (id, step) => run('UPDATE jobs SET step=?, updated_at=? WHERE id=?', step, now(), id);

/** Ask, check, repair once, rescue. Returns {clean, title, provider, model, notes}. */
async function draw(jobId, system, user, { title = '' } = {}) {
  let reply = await generate({ system, user });
  let got = extractReply(reply.text);
  let clean = null;
  let why = '';
  try {
    clean = sanitizeSvg(got.svg, { title: got.title || title });
    why = problem(clean) || '';
  } catch (e) {
    if (!(e instanceof SvgError)) throw e;
    why = `${e.message}.`;
  }
  if (why) {
    setStep(jobId, 'fixing the first draft');
    const again = await generate({
      system,
      user: `${user}\n\nYour previous answer was rejected: ${why}\n${got.svg ? `Previous answer:\n\`\`\`svg\n${got.svg.slice(0, 12_000)}\n\`\`\`\n` : ''}Reply again in the exact format, with the whole file, fixed.`,
      temperature: 0.4,
    });
    const got2 = extractReply(again.text);
    try {
      const clean2 = sanitizeSvg(got2.svg, { title: got2.title || got.title || title });
      if (!clean || !problem(clean2) || clean2.stats.shapes >= clean.stats.shapes) {
        clean = clean2;
        reply = again;
        got = got2;
      }
    } catch (e) {
      if (!(e instanceof SvgError)) throw e;
    }
  }
  if (!clean) throw new AppError('the model did not return a usable SVG this time; nothing was charged. Try again, or say it more simply.', 502);
  const notes = [...clean.notes];
  let p = problem(clean);
  if (p && clean.stats.shapes >= 3) {
    const moved = rescueMotion(clean.svg);
    if (moved) {
      clean = sanitizeSvg(moved, { title: clean.title });
      notes.push('the model drew a still picture, so gentle motion was added to its main groups; change it in the editor or ask for specific motion');
      p = problem(clean);
    }
  }
  if (p) throw new AppError(`the drawing was not usable (${p.split('.')[0]}); nothing was charged. Try again, or describe what should move.`, 502);
  return { clean, title: clean.title || got.title || title || 'Untitled', provider: reply.provider, model: reply.model, notes };
}

function startJob(account, kind, animationId, work) {
  const running = one("SELECT count(*) AS n FROM jobs WHERE account_id=? AND state='running'", account.id).n;
  if (running >= MAX_RUNNING) throw new AppError(`you already have ${running} animations being made; wait for one to finish`, 429);
  const hold = charge(account.id, kind, animationId || '');
  const id = newId(14);
  const t = now();
  run('INSERT INTO jobs (id, account_id, kind, step, animation_id, charge, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, account.id, kind, 'waiting for a c0mpute node', animationId, JSON.stringify(hold), t, t);
  const runIt = async () => {
    try {
      const animId = await work(id);
      run("UPDATE jobs SET state='done', step='done', animation_id=?, updated_at=? WHERE id=?", animId, now(), id);
    } catch (e) {
      refund(account.id, hold, `job ${id}`);
      const msg = e instanceof AppError ? e.message : 'the model did not answer in time; nothing was charged. Please try again.';
      if (!(e instanceof AppError)) console.error('job failed', id, String(e?.message || e).slice(0, 300));
      run("UPDATE jobs SET state='failed', error=?, updated_at=? WHERE id=?", msg, now(), id);
    }
  };
  const p = runIt();
  if (delayStub) delayStub(p);
  return { job_id: id, state: 'running', kind, poll: `${SITE}api/v1/jobs/${id}`, charged: hold.free ? 'one free generation' : `$${(hold.cents / 100).toFixed(2)}` };
}

/** A new animation from a description. Returns the job to poll. */
export function startGenerate(account, input = {}) {
  const prompt = str(input.prompt, MAX_PROMPT + 1);
  if (prompt.length < 3) throw new AppError('describe the animation: {"prompt": "a rocket lifting off through clouds"}');
  if (prompt.length > MAX_PROMPT) throw new AppError(`keep the description under ${MAX_PROMPT} characters`);
  const style = str(input.style, 20).toLowerCase();
  if (style && !STYLES[style]) throw new AppError(`unknown style; pick one of: ${Object.keys(STYLES).join(', ')}`);
  const width = clampSize(input.width, 640);
  const height = clampSize(input.height, 400);
  const seconds = Math.min(60, Math.max(0, Number(input.seconds) || 0));
  return startJob(account, 'generate', null, async (jobId) => {
    setStep(jobId, 'drawing');
    const r = await draw(jobId, SYSTEM, userPrompt({ prompt, style, width, height, seconds }));
    return saveNew(account.id, { ...r, prompt, style });
  });
}

/** Change an animation by description. Makes a new version. */
export function startRefine(account, id, input = {}) {
  const a = own(account, id);
  const prompt = str(input.prompt, MAX_PROMPT + 1);
  if (prompt.length < 3) throw new AppError('say what to change: {"prompt": "make the clouds drift slower and add stars"}');
  if (prompt.length > MAX_PROMPT) throw new AppError(`keep the request under ${MAX_PROMPT} characters`);
  const current = authorSvg(a.svg);
  if (current.length > 60_000) throw new AppError('this file is too large to change by description; edit its code by hand instead');
  return startJob(account, 'refine', a.id, async (jobId) => {
    setStep(jobId, 'redrawing');
    const user = `This is the current file (canvas viewBox="0 0 ${a.width} ${a.height}"):\n\`\`\`svg\n${current}\n\`\`\`\n\nChange it like this: ${prompt}\n\nReply in the exact format with the whole file, changed as asked. Keep everything that was not asked to change, including the title unless the subject changed.`;
    const r = await draw(jobId, SYSTEM, user, { title: a.title });
    saveVersion(a, { svg: r.clean.svg, width: r.clean.width, height: r.clean.height, bytes: r.clean.stats.bytes, notes: r.notes, title: r.title, kind: 'refine', prompt, provider: r.provider, model: r.model });
    return a.id;
  });
}

function saveNew(accountId, { clean, title, provider, model, notes, prompt, style }) {
  const id = newId(12);
  const t = now();
  tx(() => {
    run(`INSERT INTO animations (id, account_id, title, prompt, style, svg, width, height, bytes, notes, provider, model, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, accountId, str(title, 80), prompt, style, clean.svg, clean.width, clean.height, clean.stats.bytes, JSON.stringify(notes), provider, model, t, t);
    run('INSERT INTO animation_versions (animation_id, version, kind, title, prompt, svg, bytes, at) VALUES (?,?,?,?,?,?,?,?)', id, 1, 'generate', str(title, 80), prompt, clean.svg, clean.stats.bytes, t);
  });
  return id;
}

function saveVersion(a, { svg, width, height, bytes, notes, title, kind, prompt = '', provider = null, model = null }) {
  const t = now();
  tx(() => {
    const v = one('SELECT max(version) AS v FROM animation_versions WHERE animation_id=?', a.id).v + 1;
    run('INSERT INTO animation_versions (animation_id, version, kind, title, prompt, svg, bytes, at) VALUES (?,?,?,?,?,?,?,?)', a.id, v, kind, str(title, 80), prompt, svg, bytes, t);
    run('DELETE FROM animation_versions WHERE animation_id=? AND version <= ?', a.id, v - MAX_VERSIONS);
    run(`UPDATE animations SET svg=?, width=?, height=?, bytes=?, notes=?, title=?, version=?, updated_at=?,
      provider=coalesce(?, provider), model=coalesce(?, model) WHERE id=?`, svg, width, height, bytes, JSON.stringify(notes), str(title, 80), v, t, provider, model, a.id);
  });
}

/* ------------------------------------------------------------- reading -- */

export const urls = (id) => ({ url: `${SITE}s/${id}`, svg_url: `${SITE}a/${id}.svg` });

const summary = (a) => ({
  id: a.id, title: a.title, prompt: a.prompt, style: a.style, width: a.width, height: a.height, version: a.version, public: !!a.public,
  ...urls(a.id), hosted_state: a.hosted_state, hosted_url: a.hosted_url || null, ...(a.hosted_error ? { hosted_error: a.hosted_error } : {}),
  bytes: a.bytes, views: a.views, created_at: a.created_at, updated_at: a.updated_at,
});
const full = (a) => ({ ...summary(a), svg: a.svg, notes: parse(a.notes, []), provider: a.provider, model: a.model });

function own(account, id) {
  const a = one('SELECT * FROM animations WHERE id=? AND account_id=?', str(id, 40), account.id);
  if (!a) throw new AppError('no such animation', 404);
  return a;
}

export function getJob(account, id) {
  const j = one('SELECT * FROM jobs WHERE id=? AND account_id=?', str(id, 40), account.id);
  if (!j) throw new AppError('no such job', 404);
  const out = { id: j.id, kind: j.kind, state: j.state, step: j.step, created_at: j.created_at, updated_at: j.updated_at };
  if (j.state === 'failed') out.error = j.error;
  if (j.state === 'done' && j.animation_id) {
    const a = one('SELECT * FROM animations WHERE id=?', j.animation_id);
    if (a) out.animation = full(a);
  }
  return out;
}

export const listAnimations = (account, { limit = 50 } = {}) => all('SELECT * FROM animations WHERE account_id=? ORDER BY updated_at DESC LIMIT ?', account.id, Math.min(200, Math.max(1, Number(limit) || 50))).map(summary);
export const getAnimation = (account, id) => full(own(account, id));

/** Rename, show in the gallery, or replace the code by hand (free; sanitised; a new version). */
export function patchAnimation(account, id, patch = {}) {
  const a = own(account, id);
  if (patch.svg !== undefined) {
    let clean;
    try {
      clean = sanitizeSvg(String(patch.svg), { title: patch.title !== undefined ? str(patch.title, 80) : a.title });
    } catch (e) {
      if (e instanceof SvgError) throw new AppError(e.message);
      throw e;
    }
    if (clean.stats.shapes < 1) throw new AppError('that SVG draws nothing');
    if (clean.svg !== a.svg) {
      saveVersion(a, { svg: clean.svg, width: clean.width, height: clean.height, bytes: clean.stats.bytes, notes: clean.notes, title: patch.title !== undefined ? str(patch.title, 80) || a.title : a.title, kind: 'edit' });
    }
  } else if (patch.title !== undefined) {
    const title = str(patch.title, 80);
    if (!title) throw new AppError('a title cannot be empty');
    // The title is also written inside the file (its <title> and aria-label).
    const clean = sanitizeSvg(a.svg, { title });
    run('UPDATE animations SET title=?, svg=?, bytes=?, updated_at=? WHERE id=?', title, clean.svg, clean.stats.bytes, now(), a.id);
  }
  if (patch.public !== undefined) run('UPDATE animations SET public=?, updated_at=? WHERE id=?', patch.public ? 1 : 0, now(), a.id);
  return full(own(account, id));
}

export function deleteAnimation(account, id) {
  const a = own(account, id);
  tx(() => {
    run('DELETE FROM animation_versions WHERE animation_id=?', a.id);
    run('DELETE FROM animations WHERE id=?', a.id);
  });
  return { deleted: a.id };
}

export function versions(account, id) {
  const a = own(account, id);
  return all('SELECT version, kind, title, prompt, bytes, at FROM animation_versions WHERE animation_id=? ORDER BY version DESC', a.id);
}

export function rollback(account, id, version) {
  const a = own(account, id);
  const v = one('SELECT * FROM animation_versions WHERE animation_id=? AND version=?', a.id, Number(version));
  if (!v) throw new AppError('no such version', 404);
  const clean = sanitizeSvg(v.svg, { title: v.title });
  saveVersion(a, { svg: clean.svg, width: clean.width, height: clean.height, bytes: clean.stats.bytes, notes: [`restored version ${v.version}`], title: v.title, kind: 'rollback', prompt: v.prompt });
  return full(own(account, id));
}

/* -------------------------------------------------------------- public -- */

/** Anyone with the link may see an animation (ids are unguessable); the gallery lists only public ones. */
export function publicById(id, { count = false } = {}) {
  const a = one('SELECT * FROM animations WHERE id=?', str(id, 40));
  if (!a) return null;
  if (count) run('UPDATE animations SET views=views+1 WHERE id=?', a.id);
  return a;
}
export const gallery = (limit = 60) => all('SELECT * FROM animations WHERE public=1 ORDER BY updated_at DESC LIMIT ?', Math.min(120, limit)).map(summary);
export const publicView = (a) => ({ ...summary(a), svg: a.svg });

/** After a restart nothing is running any more: give held prices back and say so. */
export function recoverJobs() {
  for (const j of all("SELECT * FROM jobs WHERE state='running'")) {
    refund(j.account_id, parse(j.charge, null), `job ${j.id} interrupted`);
    run("UPDATE jobs SET state='failed', error=?, updated_at=? WHERE id=?", 'the server restarted while this was being made; nothing was charged. Please start it again.', now(), j.id);
  }
  run("UPDATE animations SET hosted_state='failed', hosted_error='the server restarted while this was publishing; publish it again' WHERE hosted_state='publishing'");
  run('DELETE FROM jobs WHERE updated_at < ?', now() - 7 * 86_400_000);
}
