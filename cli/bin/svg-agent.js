#!/usr/bin/env node
/**
 * svg-agent: describe an animation, get a self-contained looping animated SVG.
 * Every command is one API call (the ones that wait also poll); `--json` prints what the server said.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Argument, Command, Option } from 'commander';
import { CliError, createClient, openBrowser } from '../lib/api.js';
import * as config from '../lib/config.js';
import { STYLES, bytes, embeds, hostedState, size, slug, stamp, table, usd } from '../lib/format.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const out = (line = '') => process.stdout.write(`${line}\n`);
const err = (line = '') => process.stderr.write(`${line}\n`);
const json = (v) => out(JSON.stringify(v, null, 2));
const sentence = (s) => {
  const t = String(s || '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let client;
const api = () => (client ||= createClient());

/* ----------------------------------------------------------- printing -- */

function printPrices(p, pad = 'Price:        ') {
  out(`${pad}${usd(p.generate_cents)} a generation, ${usd(p.refine_cents)} a refinement`);
}

function printAccount(me) {
  const a = me.account || {};
  const b = me.balance || {};
  const free = Number(b.free_left) || 0;
  out(`Account:      ${a.name || a.id || '(no name)'}${a.coinpay ? ', signed in with CoinPay' : ', anonymous (svg-agent login keeps it for good)'}`);
  out(`Balance:      ${usd(b.cents)}`);
  out(`Free left:    ${plural(free, 'generation')}`);
  if (me.prices) printPrices(me.prices);
  out('Top up:       svg-agent topup (crypto through CoinPay, no card)');
}

function printAnimation(a, say = out) {
  say(a.title || '(no title)');
  say(`  Size:     ${size(a)}, version ${a.version}, ${bytes(a.bytes)}`);
  say(`  Share:    ${a.url}${a.public === false ? ' (private)' : ''}`);
  say(`  File:     ${a.svg_url}`);
  say(`  Own site: ${ownSite(a)}`);
  if (a.prompt) say(`  Asked:    ${a.prompt}`);
  for (const n of a.notes || []) say(`  Note:     ${typeof n === 'string' ? n : JSON.stringify(n)}`);
  if (a.provider || a.model) say(`  Made by:  ${[a.provider, a.model].filter(Boolean).join(' ')}`);
  if (a.updated_at) say(`  Updated:  ${stamp(a.updated_at)}`);
  say(`  Id:       ${a.id}`);
}

/** The standalone copy under the person's own c0mpute account, in a few words. */
function ownSite(a) {
  const state = hostedState(a);
  if (state === 'live') return a.hosted_url || 'live';
  if (state === 'publishing') return 'publishing';
  if (state === 'failed') return `failed${a.hosted_error ? `: ${a.hosted_error}` : ''}`;
  return `none (svg-agent publish ${a.id} makes a standalone copy on your own c0mpute account)`;
}

function printList(animations) {
  if (!animations.length) {
    out('No animations yet. Make one: svg-agent generate "a rocket lifting off, flat style"');
    return;
  }
  const rows = [['ID', 'TITLE', 'SIZE', 'VER', 'BYTES', 'HOSTED', 'UPDATED']];
  for (const a of animations) rows.push([a.id, a.title || '(no title)', size(a), `v${a.version}`, bytes(a.bytes), hostedState(a), stamp(a.updated_at || a.created_at)]);
  for (const line of table(rows)) out(line);
}

/* -------------------------------------------------------------- helpers -- */

/** One line that follows a job: a spinner on a terminal, one line per step elsewhere. */
function spinner() {
  const tty = process.stderr.isTTY;
  const frames = ['|', '/', '-', '\\'];
  let last = '';
  let i = 0;
  let timer = null;
  const draw = () => process.stderr.write(`\r\x1b[2K${frames[i++ % frames.length]} ${last}...`);
  return {
    step(s) {
      if (!s || s === last) return;
      last = s;
      if (!tty) return void process.stderr.write(`${s}...\n`);
      draw();
      timer ||= setInterval(draw, 120);
    },
    end() {
      if (timer) clearInterval(timer);
      timer = null;
      if (tty && last) process.stderr.write('\r\x1b[2K');
    },
  };
}

async function watching(fn) {
  const s = spinner();
  try {
    return await fn(s.step);
  } finally {
    s.end();
  }
}

function positive(name) {
  return (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new CliError(`${name} is a number above zero`);
    return n;
  };
}

/** Dollars typed by a person ("5", "$2.50") as cents. */
function centsOf(amount) {
  const m = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(String(amount).trim());
  const cents = m ? Math.round(Number(m[1]) * 100) : 0;
  if (cents <= 0) throw new CliError('the amount is in dollars, for example: svg-agent topup 5');
  return cents;
}

/** A file name in this directory that is not taken yet: ball.svg, ball-2.svg, ball-3.svg ... */
function freeName(base) {
  let file = resolve(`${base}.svg`);
  for (let n = 2; existsSync(file); n++) file = resolve(`${base}-${n}.svg`);
  return file;
}

/** Write the SVG where asked. Returns the path, or null when it went to stdout. */
function saveSvg(a, where) {
  const svg = String(a.svg || '');
  if (!svg) throw new CliError('the server did not send the SVG code for that animation');
  if (where === '-') {
    process.stdout.write(svg); // exactly the file: nothing added, so it can be piped
    return null;
  }
  const file = where ? resolve(where) : freeName(slug(a.title, a.id));
  writeFileSync(file, svg.endsWith('\n') ? svg : `${svg}\n`);
  return file;
}

/** The whole animation of a finished job; older servers may leave the code out of the job. */
async function animationOf(job) {
  const a = job.animation;
  if (a?.id && typeof a.svg !== 'string') return api().get(a.id);
  return a;
}

/**
 * What every command that ends in a finished job does with it: save the file,
 * say what was made. `keep: false` writes a file only when -o was given.
 */
async function deliver(job, opts, { verb = 'Made', keep = true, charged = '' } = {}) {
  if (job.state !== 'done') {
    if (opts.json) json(job);
    throw new CliError(job.error || 'the animation did not finish');
  }
  const a = await animationOf(job);
  if (!a) throw new CliError('the job finished without an animation');
  const toStdout = opts.out === '-' && !opts.json;
  const file = toStdout ? saveSvg(a, '-') : keep || opts.out ? saveSvg(a, opts.out === '-' ? undefined : opts.out) : undefined;
  const opened = opts.open ? openBrowser(a.url) : false;
  if (opts.json) return json({ ...job, animation: a, ...(file ? { file } : {}) });
  const say = toStdout ? err : out; // stdout is the SVG itself with `-o -`
  say(`${verb}: ${a.title || a.id}`);
  say(`  Size:     ${size(a)}, version ${a.version}, ${bytes(a.bytes)}`);
  if (file) say(`  Saved:    ${file}`);
  if (charged) say(`  Cost:     ${charged}`);
  say(`  Share:    ${a.url}${opened ? ' (opened in your browser)' : ''}`);
  say(`  File:     ${a.svg_url}`);
  for (const n of a.notes || []) say(`  Note:     ${typeof n === 'string' ? n : JSON.stringify(n)}`);
  say(`  Id:       ${a.id}`);
  say(`\nChange it: svg-agent refine ${a.id} "what should change"   Host it: svg-agent publish ${a.id}`);
}

/** Start a job, then either hand back its id (--no-wait) or follow it to the end. */
async function startAndDeliver(start, opts, verb) {
  const started = await start();
  if (!started?.job_id) throw new CliError('the server did not start a job');
  if (opts.wait === false) {
    if (opts.json) return json(started);
    const say = opts.out === '-' ? err : out;
    say(`Started job ${started.job_id}${started.charged ? ` (${started.charged})` : ''}.`);
    say(`Follow it: svg-agent job ${started.job_id} --wait`);
    return;
  }
  const job = await watching((step) => {
    step('Starting');
    return api().waitForJob(started.job_id, { onStep: step });
  });
  await deliver(job, opts, { verb, charged: started.charged });
}

async function confirm(question) {
  if (!process.stdin.isTTY) throw new CliError('add --yes to delete without being asked (this is not a terminal)');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

function readStdin() {
  return new Promise((done, fail) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { text += c; });
    process.stdin.on('end', () => done(text));
    process.stdin.on('error', fail);
  });
}

/* ------------------------------------------------------------- commands -- */

const program = new Command();
program
  .name('svg-agent')
  .description('Describe an animation, get a self-contained looping animated SVG.\nRun with no arguments in a terminal for the dashboard.')
  .version(VERSION)
  .showHelpAfterError('(svg-agent --help lists the commands)')
  .configureOutput({ outputError: (text, write) => write(text) });

/** Register a command with --json, and with errors turned into plain words. */
function cmd(spec, description, build, parent = program) {
  const c = parent.command(spec).description(description);
  build?.(c);
  c.option('--json', 'print the raw JSON the server returned');
  return c;
}

const waitOptions = (c) => c
  .option('-o, --out <file.svg>', 'where to write the SVG when it is done (- prints it; default ./<title>.svg)')
  .option('--no-wait', 'print the job and exit instead of waiting for it')
  .option('--open', 'open the share page in a browser when it is done');

/* account */

cmd('login', 'sign this computer in to your account: confirm a code in a browser (Sign in with CoinPay)', (c) => c
  .option('--no-open', 'only print the link, do not try to open a browser'))
  .action(async (opts) => {
    const d = await api().login();
    const opened = opts.open !== false && !opts.json ? openBrowser(d.verification_uri_complete) : false;
    if (opts.json) err(JSON.stringify({ user_code: d.user_code, verification_uri: d.verification_uri, verification_uri_complete: d.verification_uri_complete, expires_in: d.expires_in }));
    else {
      out(`${opened ? 'Opened in your browser' : 'Open this in a browser'}: ${d.verification_uri_complete}`);
      out(`and confirm the code:   ${d.user_code}`);
      out('Waiting for you to confirm...');
    }
    const done = await d.wait();
    if (opts.json) return json({ signed_in: true, file: done.file });
    out(`Signed in. Your key is saved in ${done.file}.`);
    if (done.overridden) out('SVG_AGENT_KEY is set in this shell and still wins over the saved key.');
  });

cmd('logout', 'forget the key saved on this computer').action((opts) => {
  const file = config.configPath();
  const removed = config.forget();
  if (opts.json) return json({ removed, file });
  out(removed ? `Forgot the account key that was saved in ${file}.` : 'No key was saved on this computer.');
  if (removed) out('An account that was never signed in with CoinPay cannot be reached again without that key.');
  if (process.env.SVG_AGENT_KEY) out('SVG_AGENT_KEY is still set in this shell.');
});

cmd('signup', 'make an anonymous account with a few free generations and save its key', (c) => c
  .option('--name <name>', 'a name for the account')
  .option('--force', 'make a new account even though a key is already saved (the old key is kept beside it)'))
  .action(async (opts) => {
    if (api().hasKey && !opts.force) throw new CliError('this computer already has an account key: `svg-agent whoami` shows the account, `svg-agent logout` forgets it, --force makes another');
    const res = await api().signup({ name: opts.name, quiet: true });
    if (opts.json) return json(res);
    const free = Number(res.balance?.free_left) || 0;
    out(`Made an account${free ? ` with ${plural(free, 'free generation')}` : ''}: no card, no email.`);
    out(`Your key is saved in ${res.file}.`);
    if (res.note) out(sentence(res.note));
    if (res.overridden) out('SVG_AGENT_KEY is set in this shell and still wins over the saved key.');
  });

async function account(opts) {
  const me = await api().me();
  if (opts.json) return json(me);
  printAccount(me);
}
cmd('whoami', 'your account, balance, free generations left and prices').action(account);
cmd('balance', 'your account, balance, free generations left and prices (same as whoami)').action(account);

cmd('prices', 'what a generation and a refinement cost, and the top-up options (no account needed)').action(async (opts) => {
  const p = await api().prices();
  if (opts.json) return json(p);
  printPrices(p, 'Price:   ');
  out(`Free:    ${plural(Number(p.free_generations) || 0, 'generation')} for a new account`);
  if (p.topups?.length) out(`Top up:  ${p.topups.map((t) => t.label || usd(t.cents)).join(', ')} (crypto through CoinPay, no card)`);
});

/* making animations */

waitOptions(cmd('generate', 'make an animation from a description', (c) => c
  .alias('new')
  .argument('<prompt...>', 'what to animate, in plain words')
  .addOption(new Option('--style <style>', 'visual style').choices(STYLES))
  .option('--width <n>', 'viewBox width (default 640)', positive('--width'))
  .option('--height <n>', 'viewBox height (default 400)', positive('--height'))
  .option('--seconds <n>', 'how long one loop should take', positive('--seconds'))))
  .action(async (words, opts) => {
    const prompt = words.join(' ').trim();
    if (prompt.length < 3) throw new CliError('say what to animate: svg-agent generate "a paper plane looping across the sky"');
    const body = { prompt };
    for (const k of ['style', 'width', 'height', 'seconds']) if (opts[k] !== undefined) body[k] = opts[k];
    await startAndDeliver(() => api().generate(body), opts, 'Made');
  });

waitOptions(cmd('refine', 'change an animation by description (makes a new version)', (c) => c
  .argument('<id>')
  .argument('<prompt...>', 'what should change, in plain words')))
  .action(async (id, words, opts) => {
    const prompt = words.join(' ').trim();
    if (prompt.length < 3) throw new CliError(`say what should change: svg-agent refine ${id} "make it loop slower and turn the ball red"`);
    await startAndDeliver(() => api().refine(id, prompt), opts, 'Changed');
  });

cmd('job', 'look at a job started with --no-wait', (c) => c
  .argument('<job-id>')
  .option('--wait', 'follow it until it is done')
  .option('-o, --out <file.svg>', 'write the SVG there when the job is done (- prints it)')
  .option('--open', 'open the share page in a browser when it is done'))
  .action(async (jobId, opts) => {
    const job = opts.wait
      ? await watching((step) => api().waitForJob(jobId, { onStep: step }))
      : await api().job(jobId);
    if (job.state === 'running') {
      if (opts.json) return json(job);
      out(`Running: ${job.step || 'working'}.`);
      out(`Follow it: svg-agent job ${jobId} --wait`);
      return;
    }
    await deliver(job, opts, { verb: job.kind === 'refine' ? 'Changed' : 'Made', keep: false });
  });

/* looking at them */

cmd('ls', 'your animations, newest first', (c) => c.option('--limit <n>', 'how many to list (default 50)', positive('--limit')))
  .action(async (opts) => {
    const res = await api().list({ limit: opts.limit });
    if (opts.json) return json(res);
    printList(res.animations || []);
  });

cmd('get', 'one animation: links, notes, and its code with -o', (c) => c
  .argument('<id>')
  .option('-o, --out <file.svg>', 'also write the SVG to this file (- prints only the SVG)'))
  .action(async (id, opts) => {
    const a = await api().get(id);
    if (opts.json) return json(a);
    if (opts.out === '-') return void saveSvg(a, '-');
    printAnimation(a);
    if (opts.out) out(`  Saved:    ${saveSvg(a, opts.out)}`);
  });

cmd('open', 'open the share page of an animation in a browser', (c) => c.argument('<id>')).action(async (id, opts) => {
  const a = await api().get(id);
  const opened = openBrowser(a.url);
  if (opts.json) return json({ url: a.url, opened });
  out(a.url);
  if (!opened) err('Could not open a browser here; the link is above.');
});

cmd('rm', 'delete an animation and all its versions', (c) => c.argument('<id>').option('-y, --yes', 'do not ask first'))
  .action(async (id, opts) => {
    if (!opts.yes) {
      if (!process.stdin.isTTY) throw new CliError('add --yes to delete without being asked (this is not a terminal)');
      const a = await api().get(id);
      if (!(await confirm(`Delete "${a.title || id}" and all its versions?`))) return void out('Kept it.');
    }
    const res = await api().remove(id);
    if (opts.json) return json(res);
    out(`Deleted ${typeof res.deleted === 'string' ? res.deleted : id}.`);
  });

cmd('versions', 'earlier versions of an animation', (c) => c.argument('<id>')).action(async (id, opts) => {
  const res = await api().versions(id);
  if (opts.json) return json(res);
  const rows = (res.versions || []).map((v) => [`v${v.version}`, stamp(v.at), v.kind || '', bytes(v.bytes), v.prompt || '']);
  for (const line of table(rows)) out(line);
});

cmd('rollback', 'make an earlier version current again', (c) => c.argument('<id>').argument('<version>', 'a number from `versions`')).action(async (id, version, opts) => {
  const n = Number(String(version).replace(/^v/i, ''));
  if (!Number.isInteger(n) || n < 1) throw new CliError('version is a number from `svg-agent versions <id>`');
  const a = await api().rollback(id, n);
  if (opts.json) return json(a);
  out(`${a.title || id} is back to what version ${n} was (now version ${a.version}).`);
});

/* changing them by hand */

cmd('push', 'replace the code of an animation with a local .svg file (free; the server cleans it)', (c) => c
  .argument('<id>')
  .argument('<file.svg>', 'the file to send (- reads it from stdin)'))
  .action(async (id, file, opts) => {
    let svg;
    try {
      svg = file === '-' ? await readStdin() : readFileSync(resolve(file), 'utf8');
    } catch (e) {
      throw new CliError(`could not read ${file} (${e.code || e.message})`);
    }
    if (!/<svg[\s>]/i.test(svg)) throw new CliError(`${file === '-' ? 'what came in on stdin' : file} does not look like an SVG file`);
    const a = await api().edit(id, { svg });
    if (opts.json) return json(a);
    out(`Replaced the code of ${a.title || id} (now version ${a.version}, ${bytes(a.bytes)}).`);
  });

cmd('rename', 'give an animation a new title', (c) => c.argument('<id>').argument('<title...>')).action(async (id, words, opts) => {
  const title = words.join(' ').trim();
  if (!title) throw new CliError('the new title is empty');
  const a = await api().edit(id, { title });
  if (opts.json) return json(a);
  out(`Renamed to ${a.title}.`);
});

cmd('public', 'make the share page public (on) or private (off)', (c) => c
  .argument('<id>')
  .addArgument(new Argument('[state]', 'on or off').choices(['on', 'off']).default('on')))
  .action(async (id, state, opts) => {
    const a = await api().edit(id, { public: state === 'on' });
    if (opts.json) return json(a);
    out(a.public ? `${a.title || id} is public: ${a.url}` : `${a.title || id} is private.`);
  });

/* hosting and embedding */

cmd('publish', 'make a standalone copy as its own c0mpute hosting site under your c0mpute account, and wait until it is live', (c) => c
  .argument('<id>')
  .option('--c0mpute-key <key>', 'your c0mpute API key (else C0MPUTE_API_KEY, else `svg-agent config set c0mpute-key`)'))
  .action(async (id, opts) => {
    const c0mputeKey = config.c0mputeKey(opts.c0mputeKey);
    if (!c0mputeKey) {
      // Say where the file already is, when the server will tell us; the explanation stands either way.
      const a = api().hasKey ? await api().get(id) : null;
      throw new CliError(config.noC0mputeKeyHelp(a?.svg_url), 2);
    }
    const a = await watching((step) => api().publishAndWait(id, { c0mputeKey, onStep: step }));
    if (opts.json) return json(a);
    err('Live on your own c0mpute hosting site:');
    out(a.hosted_url);
  });

cmd('embed', 'ready-to-paste code for an animation: HTML, Markdown and CSS', (c) => c.argument('<id>')).action(async (id, opts) => {
  const a = await api().get(id);
  const e = embeds(a);
  if (opts.json) return json({ id: a.id, svg_url: a.svg_url, hosted_url: a.hosted_url || null, snippets: e });
  const block = (title, s) => {
    out(title);
    out(`  HTML:      ${s.img}`);
    out(`  Markdown:  ${s.markdown}`);
    out(`  CSS:       ${s.css}`);
  };
  block(`From svg.agent (${a.svg_url})`, e);
  if (e.hosted) {
    out();
    block(`From your own c0mpute hosting site (${a.hosted_url})`, e.hosted);
  }
});

/* settings */

function setting(name) {
  const known = config.SETTINGS[config.settingName(name)];
  if (!known) throw new CliError(`there is no "${name}" setting; the settings are: ${Object.keys(config.SETTINGS).join(', ')}`);
  return { name: config.settingName(name), ...known };
}

/** One setting as it is in effect: the environment wins over the file. Secrets are masked. */
function settingView(name) {
  const s = setting(name);
  const fromEnv = String(process.env[s.env] || '').trim();
  const saved = config.readFile()[s.field];
  const fromFile = typeof saved === 'string' ? saved : '';
  let value = fromEnv || fromFile;
  let source = fromEnv ? s.env : fromFile ? 'file' : 'not set';
  if (s.name === 'url' && !value) [value, source] = [config.DEFAULT_URL, 'default'];
  return { name: s.name, value: s.secret ? config.mask(value) : value, source };
}

const cfgCmd = program.command('config').description('settings saved on this computer (your c0mpute API key for publish)');
cmd('set', 'save a setting: svg-agent config set c0mpute-key c0k_...', (c) => c.argument('<name>').argument('<value>'), cfgCmd).action((name, value, opts) => {
  const s = setting(name);
  if (!s.settable) throw new CliError(s.name === 'key' ? 'the account key is saved by `svg-agent login` or `svg-agent signup`' : `set ${s.env} in your shell to use another server`);
  const v = String(value).trim();
  if (!v) throw new CliError('the value is empty');
  const file = config.setValue(s.field, v);
  if (opts.json) return json({ name: s.name, value: config.mask(v), file });
  out(`Saved ${s.name} (${config.mask(v)}) in ${file}.`);
  if (process.env[s.env]) out(`${s.env} is set in this shell and still wins over the saved one.`);
});
cmd('get', 'show the settings in effect, or one of them (secrets are masked)', (c) => c.argument('[name]'), cfgCmd).action((name, opts) => {
  const views = (name ? [name] : Object.keys(config.SETTINGS)).map(settingView);
  if (opts.json) return json(name ? views[0] : { file: config.configPath(), settings: views });
  if (!name) out(`File: ${config.configPath()}`);
  for (const line of table(views.map((v) => [v.name, v.value || '(not set)', v.value ? `(${v.source})` : '']))) out(line);
});
cmd('unset', 'remove a saved setting', (c) => c.argument('<name>'), cfgCmd).action((name, opts) => {
  const s = setting(name);
  if (s.name !== 'c0mpute-key') throw new CliError(s.name === 'key' ? '`svg-agent logout` forgets the account key' : `the server address is not saved on its own; unset ${s.env} in your shell`);
  const removed = config.unsetValue(s.field);
  if (opts.json) return json({ name: s.name, removed });
  out(removed ? `Removed ${s.name}.` : `${s.name} was not saved.`);
  if (process.env[s.env]) out(`${s.env} is still set in this shell.`);
});

/* money */

cmd('topup', 'add to your balance with crypto through CoinPay; with no amount, list the options', (c) => c
  .argument('[amount]', 'dollars, for example 5')
  .option('--no-open', 'only print the checkout link, do not try to open a browser'))
  .action(async (amount, opts) => {
    if (amount === undefined) {
      const me = await api().me();
      if (opts.json) return json({ balance: me.balance, topups: me.topups || [], checkout: me.checkout, coinpay_signin: me.coinpay_signin });
      out(`Balance: ${usd(me.balance?.cents)}`);
      if (!me.topups?.length) return void out('There are no top-up options right now.');
      out('Top up with crypto through CoinPay, no card:');
      for (const line of table(me.topups.map((t) => [`  ${t.label || usd(t.cents)}`, `svg-agent topup ${(t.cents / 100).toFixed(2).replace(/\.00$/, '')}`]))) out(line);
      if (!me.account?.coinpay) out('Sign in with CoinPay first: svg-agent login');
      return;
    }
    const cents = centsOf(amount);
    let res;
    try {
      res = await api().topup(cents);
    } catch (e) {
      if (e instanceof CliError && e.status === 403) throw new CliError(`${e.message}\nSign in with CoinPay: svg-agent login`, e.status);
      throw e;
    }
    const opened = opts.open !== false && !opts.json ? openBrowser(res.url) : false;
    if (opts.json) return json(res);
    out(`Top up ${usd(res.cents ?? cents)} with crypto through CoinPay, no card.`);
    out(`Pay here: ${res.url}`);
    out(opened ? 'Opened it in your browser. Your balance goes up once the payment is confirmed.' : 'Your balance goes up once the payment is confirmed.');
  });

cmd('ledger', 'what went in and out of your balance').action(async (opts) => {
  const res = await api().ledger();
  if (opts.json) return json(res);
  const list = res.ledger || [];
  if (!list.length) return void out('Nothing yet.');
  const rows = list.map((l) => [stamp(l.at), l.kind, `${l.cents > 0 ? '+' : ''}${usd(l.cents)}`, l.ref || '']);
  for (const line of table(rows)) out(line);
});

/* keys */

const keys = cmd('keys', 'the API keys of your account').action(async (opts) => {
  const me = await api().me();
  if (opts.json) return json({ keys: me.keys || [] });
  const list = me.keys || [];
  if (!list.length) return void out('No keys.');
  const rows = [['ID', 'LABEL', 'CREATED', 'LAST USED']];
  for (const k of list) rows.push([k.id, k.label || '', stamp(k.created_at), k.last_used ? stamp(k.last_used) : 'never']);
  for (const line of table(rows)) out(line);
});
cmd('add', 'make another key, for a script or another computer (shown once)', (c) => c.argument('<label>'), keys).action(async (label, opts) => {
  const res = await api().addKey(label);
  if (opts.json) return json(res);
  out(res.key);
  err('That key is shown once. Use it as SVG_AGENT_KEY.');
});
cmd('rm', 'revoke a key', (c) => c.argument('<id>'), keys).action(async (id, opts) => {
  const res = await api().removeKey(id);
  if (opts.json) return json(res);
  out(`Revoked ${typeof res.revoked === 'string' ? res.revoked : id}.`);
});

/* the other two ways in */

program.command('mcp').description('run an MCP server on stdio whose tools are these commands, for AI agents')
  .action(async () => (await import('../lib/mcp.js')).runMcp(api()));

program.command('tui').description('the dashboard: your animations; make, refine, publish, save, top up')
  .action(openTui);

async function openTui() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new CliError('the dashboard needs a terminal; the commands work anywhere (svg-agent --help)');
  await (await import('../lib/tui.js')).runTui(api());
}

program.allowExcessArguments(true).action(async () => {
  if (program.args.length) throw new CliError(`there is no "${program.args[0]}" command; svg-agent --help lists them`);
  if (process.stdin.isTTY && process.stdout.isTTY) return openTui();
  program.outputHelp();
});

/* ------------------------------------------------------------------ run -- */

function fail(e) {
  // What the server said is shown as it is; our own words get a capital letter.
  if (e instanceof CliError) err(e.status ? e.message : sentence(e.message));
  else if (e?.code?.startsWith?.('commander.')) process.exit(e.exitCode ?? 1);
  else err(`Something went wrong in svg-agent: ${e?.message || e}`);
  process.exit(1);
}

// Writing into a closed pipe (`svg-agent ls | head -1`) is not an error worth a stack trace.
process.stdout.on('error', (e) => (e.code === 'EPIPE' ? process.exit(0) : fail(e)));

program.parseAsync(process.argv).catch(fail);
