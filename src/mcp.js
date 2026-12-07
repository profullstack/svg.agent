/**
 * MCP server (stateless streamable HTTP at /mcp). Auth: Bearer fa_... account key.
 * build_feature returns a job id to poll, because a model takes longer than the
 * gateway holds a request.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import * as A from './accounts.js';
import * as F from './features.js';
import { rt } from './rt.js';
import { FaError } from './util.js';
import { SITE, VERSION } from './version.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

export const TOOL_NAMES = ['account', 'build_feature', 'job_status', 'list_features', 'get_feature', 'set_feature_state', 'edit_feature', 'feature_versions', 'rollback_feature', 'delete_feature', 'share_feature', 'install_shared_feature', 'export_userscript', 'feature_data'];

export function buildMcpServer(account) {
  const server = new McpServer({ name: 'feature.agent', version: VERSION }, {
    instructions:
      'feature.agent builds small features for existing websites: a script plus styles that run inside the page (no iframes) with the visitor\'s own signed-in session, with a hosted key-value backend on c0mpute. ' +
      'Typical loop: build_feature {url, prompt} (returns a job) -> poll job_status every 5-10 s until state is done -> read the feature (name, summary, notes, js, css) -> set_feature_state on, which makes the person\'s extension run it on that site. ' +
      'To change one, call build_feature again with feature_id. export_userscript gives a standalone .user.js. ' +
      `Auth: Bearer fa_... account key (free, 30-day trial, no card: POST ${SITE}api/v1/signup).`,
  });
  const run = (fn) => async (args) => {
    try {
      if (!account) throw new FaError(`this needs your account key as the Bearer token (free: POST ${SITE}api/v1/signup)`, 401);
      return text(await fn(args));
    } catch (e) {
      if (e instanceof FaError) return fail(e.message);
      console.error('mcp tool error:', e);
      return fail('Something went wrong');
    }
  };
  const reg = (name, description, inputSchema, fn, annotations) => server.registerTool(name, { description, inputSchema, ...(annotations ? { annotations } : {}) }, run(fn));
  const ro = { readOnlyHint: true };

  reg('account', 'Your plan (trial, free or pro), today\'s allowance and what is left.', {}, () => ({ account: A.view(account), quota: A.quota(account), plans: A.PLANS }), ro);
  reg('build_feature', 'Build a feature for a website from a description, or change an existing one (pass feature_id). Returns a job id at once; poll job_status.', {
    url: z.string().optional().describe('Full address of the page the feature is for (required for a new feature)'),
    prompt: z.string().describe('What the feature should do, or what to change'),
    feature_id: z.string().optional().describe('Change this existing feature instead of building a new one'),
    page: z.string().optional().describe('An outline of the page structure, if you have it; otherwise the public page at url is read'),
  }, (a) => F.startBuild(account, a));
  reg('job_status', 'Progress and result of a build.', { id: z.string() }, ({ id }) => F.getJob(account, id), ro);
  reg('list_features', 'Your features, newest first. Filter by site origin (https://example.com) or state (draft, on, off).', { origin: z.string().optional(), state: z.enum(['draft', 'on', 'off']).optional() }, (a) => F.listFeatures(account, a), ro);
  reg('get_feature', 'One feature with its code, what it reads and who it talks to.', { id: z.string() }, ({ id }) => F.getFeature(account, id), ro);
  reg('set_feature_state', 'Turn a feature on (the person\'s extension starts running it on that site) or off.', { id: z.string(), state: z.enum(['on', 'off']) }, ({ id, state }) => F.patchFeature(account, id, { state }));
  reg('edit_feature', 'Replace a feature\'s code by hand (checked before it is saved; makes a new version).', {
    id: z.string(), name: z.string().optional(), js: z.string().optional(), css: z.string().optional(), hosts: z.array(z.string()).optional(), paths: z.array(z.string()).optional(),
  }, ({ id, ...patch }) => F.patchFeature(account, id, patch));
  reg('feature_versions', 'Earlier versions of a feature.', { id: z.string() }, ({ id }) => F.versions(account, id), ro);
  reg('rollback_feature', 'Make an earlier version current again.', { id: z.string(), version: z.number() }, ({ id, version }) => F.rollback(account, id, version));
  reg('delete_feature', 'Delete a feature and the data it saved for you.', { id: z.string() }, ({ id }) => F.deleteFeature(account, id), { destructiveHint: true });
  reg('share_feature', 'Make (or remove) a public link other people can install the feature from.', { id: z.string(), on: z.boolean().optional() }, ({ id, on }) => F.share(account, id, on !== false));
  reg('install_shared_feature', 'Copy a shared feature into your account (off until reviewed and turned on).', { slug: z.string().describe('The last part of a /f/<slug> link') }, ({ slug }) => F.installShared(account, slug));
  reg('export_userscript', 'A feature as a standalone .user.js for Tampermonkey or Violentmonkey.', { id: z.string() }, ({ id }) => F.exportUserscript(account, id), ro);
  reg('feature_data', 'Read or write the data a feature keeps on c0mpute. op is store.get, store.set, store.delete, store.list (yours) or shared.* (everyone who installed it).', {
    id: z.string(), op: z.enum(['store.get', 'store.set', 'store.delete', 'store.list', 'shared.get', 'shared.set', 'shared.delete', 'shared.list']), key: z.string().optional(), value: z.any().optional(),
  }, ({ id, op, key, value }) => rt(account, id, op, { key, value }));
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
