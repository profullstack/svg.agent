#!/usr/bin/env node
/**
 * feature-agent: describe a feature, get it running on any website.
 * Every command is one API call; `--json` prints what the server said.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Argument, Command, Option } from 'commander';
import { CliError, createClient } from '../lib/api.js';
import * as config from '../lib/config.js';
import { bySite, runsOn } from '../lib/format.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const DATA_OPS = ['store.get', 'store.set', 'store.delete', 'store.list', 'shared.get', 'shared.set', 'shared.delete', 'shared.list'];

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

function printAccount(me) {
  const a = me.account || {};
  const q = me.quota || {};
  const plan = a.plan || q.plan || 'free';
  const left = plan === 'pro' ? plural(a.pro_days_left ?? 0, 'day') : plan === 'trial' ? plural(a.trial_days_left ?? 0, 'day') : '';
  out(`Plan:           ${plan}${left ? ` (${left} left)` : ''}`);
  out(`Builds today:   ${q.left?.builds ?? '?'} left of ${q.limits?.builds ?? '?'}`);
  out(`AI calls today: ${q.left?.ai ?? '?'} left of ${q.limits?.ai ?? '?'}`);
  out('Resets:         midnight UTC');
  if (plan !== 'pro') out('More:           feature-agent upgrade (crypto, no card)');
}

function printFeature(f, { code = false } = {}) {
  out(f.name || '(no name)');
  if (f.summary) out(`  ${f.summary}`);
  out(`  State:    ${f.state}, version ${f.version}`);
  out(`  Runs on:  ${runsOn(f)}`);
  if (f.hosts?.length) out(`  Talks to: ${f.hosts.join(', ')}`);
  for (const n of f.notes || []) out(`  Note:     ${typeof n === 'string' ? n : JSON.stringify(n)}`);
  if (f.share_url) out(`  Shared:   ${f.share_url}${f.installs ? ` (${plural(f.installs, 'install')})` : ''}`);
  if (f.prompt) out(`  Asked:    ${f.prompt}`);
  out(`  Id:       ${f.id}`);
  if (code) {
    out('\n--- css ---');
    out(f.css || '');
    out('\n--- js ---');
    out(f.js || '');
  }
}

function printList(features) {
  if (!features.length) {
    out('No features yet. Make one: feature-agent build https://example.com "what it should do"');
    return;
  }
  for (const [origin, list] of bySite(features)) {
    out(origin);
    for (const f of list) out(`  ${String(f.state).padEnd(5)} v${String(f.version).padEnd(3)} ${f.name}  (${f.id})`);
  }
}

/* -------------------------------------------------------------- helpers -- */

function originOf(value) {
  if (!value) return undefined;
  try {
    return new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`).origin;
  } catch {
    throw new CliError('--origin is a site address, for example https://example.com');
  }
}

/** A shared feature's slug from a slug or a /f/<slug> link. */
function slugOf(value) {
  const m = /\/f\/([^/?#]+)/.exec(String(value));
  const slug = (m ? m[1] : String(value)).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(slug)) throw new CliError('that is not a share link or its code (the last part of a /f/... link)');
  return slug;
}

function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** One line that follows a build: rewritten in place on a terminal, printed once per step elsewhere. */
function stepPrinter() {
  let last = '';
  const tty = process.stderr.isTTY;
  return {
    step(s) {
      if (s === last) return;
      last = s;
      process.stderr.write(tty ? `\r\x1b[2K${s}...` : `${s}...\n`);
    },
    end() {
      if (tty && last) process.stderr.write('\r\x1b[2K');
    },
  };
}

/* ------------------------------------------------------------- commands -- */

const program = new Command();
program
  .name('feature-agent')
  .description('Describe a feature, get it running on any website.\nRun with no arguments in a terminal for the dashboard.')
  .version(VERSION)
  .showHelpAfterError('(feature-agent --help lists the commands)')
  .configureOutput({ outputError: (text, write) => write(text) });

/** Register a command with --json, and with errors turned into plain words. */
function cmd(spec, description, build) {
  const c = program.command(spec).description(description);
  build?.(c);
  c.option('--json', 'print the raw JSON the server returned');
  return c;
}

async function account(opts) {
  const me = await api().me();
  if (opts.json) return json(me);
  printAccount(me);
}
cmd('whoami', 'your plan and what is left today').action(account);
cmd('usage', 'your plan and what is left today (same as whoami)').action(account);

cmd('build', 'build a feature for a page from a description, or change one with --feature', (c) => c
  .argument('<url>', 'full address of the page, for example https://example.com/orders (optional with --feature)')
  .argument('[prompt...]', 'what the feature should do, in plain words')
  .option('--feature <id>', 'change this existing feature instead of making a new one')
  .option('--on', 'turn it on when it is built'))
  .action(async (url, words, opts) => {
    let page = url;
    let prompt = words.join(' ');
    if (opts.feature && !/^https?:\/\//i.test(url)) {
      page = undefined;
      prompt = [url, ...words].join(' ');
    }
    if (!prompt.trim()) throw new CliError('say what the feature should do: feature-agent build <url> "add a CSV export button to the orders table"');
    const body = { prompt };
    if (page) body.url = page;
    if (opts.feature) body.feature_id = opts.feature;
    const p = stepPrinter();
    let job;
    try {
      job = await api().buildAndWait(body, { onStep: p.step });
    } finally {
      p.end();
    }
    if (job.state !== 'done') {
      if (opts.json) json(job);
      throw new CliError(job.error || 'the build did not finish');
    }
    let f = job.result?.feature || {};
    if (opts.on && f.id) {
      f = await api().setState(f.id, 'on');
      job.result.feature = f;
    }
    if (opts.json) return json(job);
    out(`${opts.feature ? 'Changed' : 'Built'}: ${f.name}`);
    if (f.summary) out(`  ${f.summary}`);
    out(`  Runs on:  ${runsOn(f)}`);
    for (const n of f.notes || []) out(`  Note:     ${typeof n === 'string' ? n : JSON.stringify(n)}`);
    out(`  State:    ${f.state}, version ${f.version}`);
    out(`  Id:       ${f.id}`);
    if (f.state !== 'on') out(`\nIt is not running yet. Look it over (feature-agent show ${f.id} --code), then: feature-agent on ${f.id}`);
  });

cmd('ls', 'your features, grouped by site', (c) => c
  .option('--origin <origin>', 'only this site, for example https://example.com')
  .addOption(new Option('--state <state>', 'only features in this state').choices(['draft', 'on', 'off'])))
  .action(async (opts) => {
    const res = await api().list({ origin: originOf(opts.origin), state: opts.state });
    if (opts.json) return json(res);
    printList(res.features || []);
  });

cmd('show', 'one feature: what it does and where it runs', (c) => c.argument('<id>').option('--code', 'also print its JavaScript and CSS'))
  .action(async (id, opts) => {
    const f = await api().get(id);
    if (opts.json) return json(f);
    printFeature(f, { code: opts.code });
  });

for (const state of ['on', 'off']) {
  cmd(state, `turn a feature ${state}`, (c) => c.argument('<id>')).action(async (id, opts) => {
    const f = await api().setState(id, state);
    if (opts.json) return json(f);
    out(`${f.name} is ${f.state}.`);
  });
}

cmd('rm', 'delete a feature and the data it saved for you', (c) => c.argument('<id>')).action(async (id, opts) => {
  const res = await api().remove(id);
  if (opts.json) return json(res);
  out(`Deleted ${res.deleted}.`);
});

cmd('versions', 'earlier versions of a feature', (c) => c.argument('<id>')).action(async (id, opts) => {
  const res = await api().versions(id);
  if (opts.json) return json(res);
  for (const v of res.versions || []) out(`v${String(v.version).padEnd(3)} ${new Date(v.at).toISOString().slice(0, 16).replace('T', ' ')}  ${v.name}${v.prompt ? `  (${v.prompt})` : ''}`);
});

cmd('rollback', 'make an earlier version current again', (c) => c.argument('<id>').argument('<version>', 'a number from `versions`')).action(async (id, version, opts) => {
  const n = Number(String(version).replace(/^v/i, ''));
  if (!Number.isInteger(n) || n < 1) throw new CliError('version is a number from `feature-agent versions <id>`');
  const f = await api().rollback(id, n);
  if (opts.json) return json(f);
  out(`${f.name} is back to what version ${n} was (now version ${f.version}).`);
});

cmd('share', 'make a public link other people can install the feature from', (c) => c.argument('<id>')).action(async (id, opts) => {
  const f = await api().share(id, true);
  if (opts.json) return json(f);
  out(f.share_url);
});
cmd('unshare', 'remove the public link', (c) => c.argument('<id>')).action(async (id, opts) => {
  const f = await api().share(id, false);
  if (opts.json) return json(f);
  out(`${f.name} is no longer shared.`);
});

cmd('install', 'copy a shared feature into your account (off until you turn it on)', (c) => c.argument('<slug-or-url>')).action(async (ref, opts) => {
  const f = await api().install(slugOf(ref));
  if (opts.json) return json(f);
  out(`Installed: ${f.name}`);
  if (f.summary) out(`  ${f.summary}`);
  out(`  Runs on:  ${runsOn(f)}`);
  out(`  Id:       ${f.id}`);
  if (f.state !== 'on') out(`\nIt is not running yet. Look it over (feature-agent show ${f.id} --code), then: feature-agent on ${f.id}`);
});

cmd('export', 'save a feature as a .user.js for Tampermonkey or Violentmonkey', (c) => c.argument('<id>').option('-o, --output <file>', 'where to write it (- for the terminal)'))
  .action(async (id, opts) => {
    const { text, filename } = await api().userscript(id);
    if (opts.output === '-') return void process.stdout.write(text);
    const file = resolve(opts.output || filename);
    writeFileSync(file, text);
    if (opts.json) return json({ file, bytes: Buffer.byteLength(text) });
    out(`Saved ${file}`);
  });

cmd('data', 'read or write the data a feature keeps (store.* is yours, shared.* is everyone who installed it)', (c) => c
  .argument('<id>')
  .argument('<op>', DATA_OPS.join(', '))
  .argument('[key]')
  .argument('[value]', 'JSON when it parses as JSON, otherwise text'))
  .action(async (id, op, key, value, opts) => {
    if (!DATA_OPS.includes(op)) throw new CliError(`the operation is one of: ${DATA_OPS.join(', ')}`);
    const verb = op.split('.')[1];
    if (verb !== 'list' && !key) throw new CliError(`a key is needed for ${op}`);
    if (verb === 'set' && value === undefined) throw new CliError(`a value is needed for ${op}`);
    const args = {};
    if (key !== undefined) args.key = key;
    if (verb === 'set') args.value = parseValue(value);
    const res = await api().rt(id, op, args);
    if (opts.json) return json(res);
    if (verb === 'set') out('Saved.');
    else if (verb === 'delete') out('Deleted.');
    else if (verb === 'list') for (const k of res.value || []) out(k);
    else out(typeof res.value === 'string' ? res.value : JSON.stringify(res.value, null, 2));
  });

cmd('upgrade', 'buy Pro with crypto through CoinPay (no card, nothing renews by itself)', (c) => c
  .addArgument(new Argument('[plan]', 'how long').choices(['month', 'year']).default('month')))
  .action(async (plan, opts) => {
    const res = await api().checkout(plan);
    if (opts.json) return json(res);
    const p = res.plan || {};
    out(`${p.label || 'Pro'}${p.cents ? `: $${(p.cents / 100).toFixed(2)}` : ''}, paid with crypto, no card.`);
    out(`Pay here: ${res.url}`);
  });

cmd('login', 'sign this computer in to an account you already use in a browser').action(async (opts) => {
  const d = await api().login();
  if (opts.json) json({ user_code: d.user_code, verification_uri: d.verification_uri, verification_uri_complete: d.verification_uri_complete, expires_in: d.expires_in });
  else {
    out(`Open this in a browser: ${d.verification_uri_complete}`);
    out(`and confirm the code:   ${d.user_code}`);
    out('Waiting for you to confirm...');
  }
  const done = await d.wait();
  if (opts.json) return json({ signed_in: true, file: done.file });
  out(`Signed in. Your key is saved in ${done.file}.`);
  if (done.overridden) out('FEATURE_AGENT_KEY is set in this shell and still wins over the saved key.');
});

cmd('logout', 'forget the key saved on this computer').action((opts) => {
  const file = config.configPath();
  const removed = config.forget();
  if (opts.json) return json({ removed, file });
  out(removed ? `Removed ${file}.` : 'No key was saved on this computer.');
  if (removed) out('An account that was never signed in with CoinPay cannot be reached again without that key.');
  if (process.env.FEATURE_AGENT_KEY) out('FEATURE_AGENT_KEY is still set in this shell.');
});

program.command('mcp').description('run an MCP server on stdio that passes every tool call to your feature.agent account')
  .action(async () => (await import('../lib/mcp.js')).runMcp(api()));

program.command('tui').description('the dashboard: your features by site, build, change, share, export')
  .action(openTui);

async function openTui() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new CliError('the dashboard needs a terminal; the commands work anywhere (feature-agent --help)');
  await (await import('../lib/tui.js')).runTui(api());
}

program.allowExcessArguments(true).action(async () => {
  if (program.args.length) throw new CliError(`there is no "${program.args[0]}" command; feature-agent --help lists them`);
  if (process.stdin.isTTY && process.stdout.isTTY) return openTui();
  program.outputHelp();
});

/* ------------------------------------------------------------------ run -- */

function fail(e) {
  if (e instanceof CliError) err(sentence(e.message));
  else if (e?.code?.startsWith?.('commander.')) process.exit(e.exitCode ?? 1);
  else err(`Something went wrong in feature-agent: ${e?.message || e}`);
  process.exit(1);
}

// Writing into a closed pipe (`feature-agent ls | head -1`) is not an error worth a stack trace.
process.stdout.on('error', (e) => (e.code === 'EPIPE' ? process.exit(0) : fail(e)));

program.parseAsync(process.argv).catch(fail);
