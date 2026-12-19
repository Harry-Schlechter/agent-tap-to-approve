import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { RequestStore } from './requests.js';
import { publishApprovalRequest, publishConfirmation } from './ntfy.js';
import { startCallbackServer } from './callbackServer.js';
import { verifyVerdict } from './crypto.js';
import type { Config } from './config.js';

/** Builds the MCP server. Separate from cli.ts so tests can construct one without touching stdio/env. */
export function buildServer(config: Config) {
  const store = new RequestStore(config.serverSecret, config.privateKeyPem);
  const callbackServer = startCallbackServer(store, config.callbackPort);

  const server = new McpServer({
    name: 'agent-tap-to-approve',
    version: '0.2.0',
  });

  server.registerTool(
    'request_human_presence',
    {
      title: 'Request human presence approval',
      description:
        'Pauses and asks a real human to approve or deny a consequential action by tapping a push notification on their phone. ' +
        'Use this before any action with real-world consequences you are not fully authorized to take unattended -- ' +
        'for example spending money, submitting an order, signing up for an account, or sending something on the user\'s behalf. ' +
        'Returns a cryptographically signed verdict. If the human does not respond within the timeout, the request is denied automatically (fail-closed) -- it is never silently approved.',
      inputSchema: {
        summary: z.string().describe('A short, human-readable description of exactly what is being approved, shown in the push notification. Be specific (e.g. "Buy flight NYC->LAX for $412 on United").'),
        action: z.record(z.string(), z.unknown()).describe('The structured action payload this approval is bound to (e.g. {type:"purchase", amount:412, vendor:"united.com"}). The signed verdict is only valid for this exact payload.'),
        timeoutSeconds: z.number().int().positive().optional().describe('How long to wait for a response before auto-denying. Defaults to the server configuration (commonly 600s).'),
      },
    },
    async ({ summary, action, timeoutSeconds }) => {
      const timeoutMs = (timeoutSeconds ? timeoutSeconds * 1000 : config.defaultTimeoutMs);
      const { id, approveToken, denyToken, wait } = store.create(action, timeoutMs);
      const approveUrl = `${config.callbackBaseUrl}/resolve/${id}/${encodeURIComponent(approveToken)}`;
      const denyUrl = `${config.callbackBaseUrl}/resolve/${id}/${encodeURIComponent(denyToken)}`;

      await publishApprovalRequest(
        { baseUrl: config.ntfyBaseUrl, topic: config.ntfyTopic, authToken: config.ntfyAuthToken },
        { title: 'Agent approval requested', message: summary, approveUrl, denyUrl },
      );

      const { decision, verdict, signature } = await wait();

      // ntfy's action buttons give no feedback of their own when tapped -- send a plain
      // follow-up so the human actually sees "Approved"/"Denied" land, not just silence.
      await publishConfirmation(
        { baseUrl: config.ntfyBaseUrl, topic: config.ntfyTopic, authToken: config.ntfyAuthToken },
        {
          title: decision === 'approved' ? 'Approved ✅' : 'Denied ❌',
          message: summary,
        },
      ).catch(() => {}); // best-effort -- never let a confirmation-push failure affect the real verdict

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ decision, verdict, signature }, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    'verify_presence_verdict',
    {
      title: 'Verify a presence approval verdict',
      description:
        'Independently verifies a signed verdict from request_human_presence against the server\'s public key, ' +
        'without needing to trust the verifier server live. Use this to double-check a verdict before acting on it, ' +
        'especially if it was received or stored out of band.',
      inputSchema: {
        verdict: z.object({
          requestId: z.string(),
          actionHash: z.string(),
          decision: z.enum(['approved', 'denied']),
          resolvedAt: z.string(),
        }),
        signature: z.string(),
      },
    },
    async ({ verdict, signature }) => {
      const valid = verifyVerdict(config.publicKeyPem, verdict, signature);
      return {
        content: [{ type: 'text', text: JSON.stringify({ valid }) }],
      };
    },
  );

  return { server, callbackServer };
}
