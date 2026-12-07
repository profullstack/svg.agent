/**
 * `feature-agent mcp`: an MCP server on stdio that hands every tool listing
 * and tool call to the hosted server at <url>/mcp, signed with the saved key.
 * For MCP hosts that only speak stdio, or that cannot send a Bearer header.
 *
 * stdout carries the protocol, so nothing else may be written to it.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const INFO = { name: 'feature-agent', version: '0.1.0' };

export async function runMcp(api) {
  let remote = null;
  /** One connection to the hosted server, made on first use and remade after a failure. */
  const connect = () => (remote ||= (async () => {
    const key = await api.bearer();
    const client = new Client(INFO, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${api.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }));
    return client;
  })().catch((e) => {
    remote = null;
    throw e;
  }));

  const forward = async (call) => {
    try {
      return await call(await connect());
    } catch (e) {
      remote = null; // the next request starts a fresh connection
      throw new Error(`feature.agent at ${api.url} could not be reached: ${String(e?.message || e).slice(0, 300)}`);
    }
  };

  const server = new Server(INFO, {
    capabilities: { tools: {} },
    instructions: 'feature.agent builds small features for existing websites. Typical loop: build_feature {url, prompt} returns a job; poll job_status until state is done; read the feature; set_feature_state on.',
  });
  server.setRequestHandler(ListToolsRequestSchema, (req) => forward((c) => c.listTools(req.params)));
  server.setRequestHandler(CallToolRequestSchema, (req) => forward((c) => c.callTool(req.params)));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  await new Promise((done) => {
    server.onclose = done;
    process.stdin.on('end', done);
    process.on('SIGINT', done);
    process.on('SIGTERM', done);
  });
  await server.close().catch(() => {});
  if (remote) await remote.then((c) => c.close()).catch(() => {});
}
