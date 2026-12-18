#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';

async function main() {
  const config = loadConfig();
  const { server } = buildServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // MCP servers talk JSON-RPC over stdout -- never console.log here, only stderr.
  console.error(`agent-tap-to-approve: listening for callbacks on port ${config.callbackPort}, publishing to ${config.ntfyBaseUrl}/${config.ntfyTopic}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
