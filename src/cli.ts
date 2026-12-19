#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';
import { startDaemon } from './daemon.js';

async function main() {
  const config = loadConfig();

  if (process.argv.includes('--daemon')) {
    // For hosts that re-invoke a fresh, short-lived script per gated action (e.g. a Claude Code
    // PreToolUse hook) rather than holding an MCP connection open -- see the daemon HTTP API's
    // own docs in daemon.ts and the hooks/claude-code-hook.py example.
    const apiPort = Number(process.env.ATTA_DAEMON_API_PORT ?? 8786);
    startDaemon(config, { apiPort });
    console.error(
      `agent-tap-to-approve (daemon mode): API on 127.0.0.1:${apiPort}, callbacks on port ${config.callbackPort}, publishing to ${config.ntfyBaseUrl}/${config.ntfyTopic}`,
    );
    return;
  }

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
