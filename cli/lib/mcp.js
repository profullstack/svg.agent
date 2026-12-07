/**
 * `svg-agent mcp`: an MCP server on stdio. Every tool is one call to the
 * svg.agent API, signed with the saved key, and matches a subcommand of the CLI.
 * For MCP hosts that only speak stdio, or that cannot send a Bearer header
 * (the hosted endpoint is <url>/mcp).
 *
 * stdout carries the protocol, so nothing else may be written to it.
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { STYLES } from './format.js';

const INFO = { name: 'svg-agent', version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version };

const animationId = z.string().min(1).describe('The animation id, from list_animations or a finished job');
const none = z.object({});

/** name, what it does, its arguments, and the one API call it makes. */
export const TOOLS = [
  {
    name: 'account',
    description: 'The account: name, balance in US cents and dollars, free generations left, prices, top-up options and API keys (ids and labels, never the keys themselves).',
    input: none,
    run: (api) => api.me(),
  },
  {
    name: 'prices',
    description: 'What a generation and a refinement cost in US cents, how many free generations a new account gets, the top-up options and the styles.',
    input: none,
    run: (api) => api.prices(),
  },
  {
    name: 'generate_animation',
    description: 'Start making a self-contained looping animated SVG from a description (CSS @keyframes inside the file, no JavaScript). Returns a job; poll job_status every 3 seconds until state is done (a job takes 15 to 150 seconds). Costs one generation.',
    input: z.object({
      prompt: z.string().min(3).describe('What to animate, in plain words'),
      style: z.enum(STYLES).optional().describe('Visual style'),
      width: z.number().int().positive().optional().describe('viewBox width, default 640'),
      height: z.number().int().positive().optional().describe('viewBox height, default 400'),
      seconds: z.number().positive().optional().describe('Loop length hint in seconds'),
    }),
    run: (api, a) => api.generate(a),
  },
  {
    name: 'refine_animation',
    description: 'Change an existing animation by description. Makes a new version. Returns a job; poll job_status until state is done.',
    input: z.object({ id: animationId, prompt: z.string().min(3).describe('What should change') }),
    run: (api, a) => api.refine(a.id, a.prompt),
  },
  {
    name: 'job_status',
    description: 'One job: state (running, done or failed), the step it is on, the error when it failed, and the whole animation (with its SVG code) when it is done.',
    input: z.object({ job_id: z.string().min(1).describe('The job_id that generate_animation or refine_animation returned') }),
    run: (api, a) => api.job(a.job_id),
  },
  {
    name: 'list_animations',
    description: 'The animations in the account, newest first: id, title, size, version, share page (url), raw file (svg_url, usable in an <img>), hosted_state and the standalone copy (hosted_url) when published.',
    input: z.object({ limit: z.number().int().min(1).optional().describe('How many, default 50') }),
    run: (api, a) => api.list({ limit: a.limit }),
  },
  {
    name: 'get_animation',
    description: 'One animation with its SVG code, notes and links.',
    input: z.object({ id: animationId }),
    run: (api, a) => api.get(a.id),
  },
  {
    name: 'edit_animation',
    description: 'Rename an animation, make it public or private, or replace its SVG code by hand (free, cleaned by the server, makes a new version).',
    input: z.object({
      id: animationId,
      title: z.string().min(1).optional().describe('New title'),
      svg: z.string().min(1).optional().describe('New SVG code for the whole file'),
      public: z.boolean().optional().describe('Whether the share page is public'),
    }),
    run: (api, { id, ...changes }) => {
      if (!Object.keys(changes).length) throw new Error('give at least one of title, svg or public');
      return api.edit(id, changes);
    },
  },
  {
    name: 'publish_animation',
    description: 'Make a standalone copy of an animation as its own c0mpute hosting site under the person\'s own c0mpute account. Every animation is already served at its svg_url without this. Needs their c0mpute API key (c0k_..., from https://c0mpute.com/account under "CLI / API / MCP keys"): pass c0mpute_key, or leave it out to use C0MPUTE_API_KEY or the key saved with `svg-agent config set c0mpute-key`. The key is used for that one push and never stored by the server. Returns hosted_state "publishing"; read get_animation every 5 seconds (up to about 15 minutes) until hosted_state is "live" (hosted_url is the address) or "failed" (hosted_error says why).',
    input: z.object({ id: animationId, c0mpute_key: z.string().min(1).optional().describe('The person\'s c0mpute API key (c0k_...)') }),
    run: (api, a) => api.publish(a.id, a.c0mpute_key),
  },
  {
    name: 'delete_animation',
    description: 'Delete an animation and all its versions. This cannot be undone.',
    input: z.object({ id: animationId }),
    run: (api, a) => api.remove(a.id),
  },
  {
    name: 'top_up',
    description: 'Start a crypto top-up of the balance through CoinPay. Returns a checkout url for a person to open in a browser; nothing is charged until they pay there. The account must be signed in with CoinPay first.',
    input: z.object({ cents: z.number().int().positive().describe('Amount in US cents, for example 500 for $5; the account tool lists the options') }),
    run: (api, a) => api.topup(a.cents),
  },
];

const listed = () => TOOLS.map((t) => {
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(t.input);
  return { name: t.name, description: t.description, inputSchema };
});

const failed = (message) => ({ isError: true, content: [{ type: 'text', text: String(message) }] });

export async function callTool(api, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return failed(`there is no "${name}" tool; the tools are: ${TOOLS.map((t) => t.name).join(', ')}`);
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) return failed(parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
  try {
    const result = await tool.run(api, parsed.data);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (e) {
    return failed(e?.message || e);
  }
}

export async function runMcp(api) {
  const server = new Server(INFO, {
    capabilities: { tools: {} },
    instructions: 'svg.agent makes looping animated SVG files from a description. Typical loop: generate_animation {prompt} returns a job; poll job_status every 3 seconds until state is done; the animation has svg (the code), url (share page) and svg_url (the raw file, usable in an <img>). refine_animation changes it by description; edit_animation renames it or replaces the code by hand. Every animation is already hosted at its svg_url; publish_animation makes a standalone copy as a c0mpute hosting site under their own c0mpute account. Each generation is paid from the account balance (see account); top_up returns a CoinPay checkout link for a person to open.',
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed() }));
  server.setRequestHandler(CallToolRequestSchema, (req) => callTool(api, req.params.name, req.params.arguments));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  await new Promise((done) => {
    server.onclose = done;
    process.stdin.on('end', done);
    process.on('SIGINT', done);
    process.on('SIGTERM', done);
  });
  await server.close().catch(() => {});
}
