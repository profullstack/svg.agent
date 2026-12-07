/**
 * MCP server (stateless streamable HTTP at /mcp). Auth: Bearer sv_... account key.
 * generate_animation returns a job id to poll, because a model takes longer than
 * the gateway holds a request.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import * as A from './accounts.js';
import * as S from './svg.js';
import { publish } from './hosting.js';
import { presetList } from './motion.js';
import { AppError } from './util.js';
import { SITE, VERSION } from './version.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

export const TOOL_NAMES = ['account', 'prices', 'motion_presets', 'generate_animation', 'refine_animation', 'job_status', 'list_animations', 'get_animation', 'edit_animation', 'animation_versions', 'rollback_animation', 'publish_animation', 'delete_animation', 'top_up'];

export function buildMcpServer(account) {
  const server = new McpServer({ name: 'svg.agent', version: VERSION }, {
    instructions:
      'svg.agent makes animated SVGs from a description: one self-contained file that loops with CSS inside it (no JavaScript), so it plays in an <img>, a README or a CSS background. ' +
      'Typical loop: generate_animation {prompt} (returns a job) -> poll job_status every 5 s until state is done -> the animation has svg (the file), svg_url (a stable address that embeds anywhere) and url (a page to show a person). ' +
      'refine_animation changes one by description; edit_animation replaces its code by hand (free). motion_presets lists the ready-made motion classes (m-bob, m-spin, m-draw, ...) you can put on any group when editing by hand. ' +
      `Pay as you go: the first generations are free, then each one is charged from the balance only when it works (prices). top_up returns a CoinPay checkout link for the person to open. Auth: Bearer sv_... account key (free: POST ${SITE}api/v1/signup).`,
  });
  const run = (fn) => async (args) => {
    try {
      if (!account) throw new AppError(`this needs your account key as the Bearer token (free: POST ${SITE}api/v1/signup)`, 401);
      return text(await fn(args));
    } catch (e) {
      if (e instanceof AppError) return fail(e.message);
      console.error('mcp tool error:', e);
      return fail('Something went wrong');
    }
  };
  const reg = (name, description, inputSchema, fn, annotations) => server.registerTool(name, { description, inputSchema, ...(annotations ? { annotations } : {}) }, run(fn));
  const ro = { readOnlyHint: true };
  const fresh = () => A.getAccount(account.id);

  reg('account', 'Your balance, free generations left and prices.', {}, () => ({ account: A.view(fresh()), balance: A.balance(fresh()), prices: A.PRICES(), topups: A.TOPUPS }), ro);
  reg('prices', 'What a generation and an AI edit cost, the top-up amounts and the styles.', {}, () => ({ ...A.PRICES(), topups: A.TOPUPS, styles: Object.keys(S.STYLES) }), ro);
  reg('motion_presets', 'The ready-made motion classes and their knobs (--d, --delay, --amp), for editing an SVG by hand.', {}, () => ({ presets: presetList(), usage: '<g transform="translate(320 200)"><g class="m-bob" style="--d:2.4s;--delay:-.6s;--amp:6">...</g></g>' }), ro);
  reg('generate_animation', 'Make an animated SVG from a description. Returns a job id at once; poll job_status. Charged only when it works.', {
    prompt: z.string().describe('What to draw and what should move, e.g. "a rocket lifting off through drifting clouds"'),
    style: z.enum(Object.keys(S.STYLES)).optional().describe('An optional look'),
    width: z.number().optional().describe('viewBox width (default 640)'),
    height: z.number().optional().describe('viewBox height (default 400)'),
    seconds: z.number().optional().describe('Rough length of the main loop'),
  }, (a) => S.startGenerate(fresh(), a));
  reg('refine_animation', 'Change an existing animation by description (a new version). Returns a job id; poll job_status.', { id: z.string(), prompt: z.string().describe('What to change') }, ({ id, prompt }) => S.startRefine(fresh(), id, { prompt }));
  reg('job_status', 'Progress and result of a generation or AI edit. When state is done, animation holds the file.', { id: z.string() }, ({ id }) => S.getJob(account, id), ro);
  reg('list_animations', 'Your animations, newest first.', { limit: z.number().optional() }, (a) => S.listAnimations(account, a), ro);
  reg('get_animation', 'One animation with its SVG code and addresses.', { id: z.string() }, ({ id }) => S.getAnimation(account, id), ro);
  reg('edit_animation', 'Rename an animation, list it in the public gallery, or replace its SVG code by hand (free; cleaned before it is saved; makes a new version).', {
    id: z.string(), title: z.string().optional(), svg: z.string().optional(), public: z.boolean().optional(),
  }, ({ id, ...patch }) => S.patchAnimation(account, id, patch));
  reg('animation_versions', 'Earlier versions of an animation.', { id: z.string() }, ({ id }) => S.versions(account, id), ro);
  reg('rollback_animation', 'Make an earlier version current again.', { id: z.string(), version: z.number() }, ({ id, version }) => S.rollback(account, id, version));
  reg('publish_animation', 'Publish a standalone copy as its own c0mpute hosting site under the person\'s c0mpute account. Every animation is already served at its svg_url; this adds a content-addressed copy with three self-healing replicas. Needs their c0mpute API key (c0k_...), used once and not stored. Then read get_animation until hosted_state is live.', {
    id: z.string(), c0mpute_key: z.string().optional().describe('A c0mpute API key from https://c0mpute.com/account'),
  }, ({ id, c0mpute_key }) => publish(account, id, c0mpute_key));
  reg('delete_animation', 'Delete an animation and its versions.', { id: z.string() }, ({ id }) => S.deleteAnimation(account, id), { destructiveHint: true });
  reg('top_up', 'A CoinPay checkout link that adds to the balance (crypto, no card). The account must be signed in with CoinPay. Give the link to the person; do not open it yourself.', {
    cents: z.number().describe('Amount in US cents, e.g. 500 for $5'),
  }, ({ cents }) => A.startTopup(fresh(), cents));
  return server;
}

export async function handleMcp(request, account) {
  const server = buildMcpServer(account);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    server.close().catch(() => {});
  }
}
