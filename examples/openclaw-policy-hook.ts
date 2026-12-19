// Example: enforcing agent-tap-to-approve in a host-side policy hook, rather than
// relying on the agent to decide to call the request_human_presence MCP tool itself.
//
// This is adapted from a real OpenClaw (https://github.com/openclaw/openclaw) plugin that
// gates specific domains in an agent's browser tool -- domain names and paths below are
// placeholders. The pattern (construct one shared RequestStore and callback server when your
// host process starts; call store.create()/wait() from inside a tool-call interception hook)
// applies to any host framework with an equivalent hook, not just OpenClaw.
//
// Why do this instead of just exposing the MCP tool? A tool is something the agent *chooses*
// to call. A host-side hook intercepts a specific action unconditionally -- the agent never
// gets a chance to skip it, whether by a bug, a bad prompt, or a successful prompt injection.

import fs from "node:fs";
import { RequestStore } from "agent-tap-to-approve/dist/requests.js";
import { publishApprovalRequest, publishConfirmation } from "agent-tap-to-approve/dist/ntfy.js";
import { startCallbackServer } from "agent-tap-to-approve/dist/callbackServer.js";
import { generateSigningKeyPair, randomToken } from "agent-tap-to-approve/dist/crypto.js";

// Domains that require a real human tap before the agent's browser tool may touch them at all.
const GATED_DOMAINS = ["bank.example.com", "brokerage.example.com"];

const KEYS_PATH = "/path/to/your/policy/.presence-keys.json"; // keep this outside the agent's own readable workspace

function loadOrCreateKeys(): { serverSecret: Buffer; privateKeyPem: string } {
  try {
    const j = JSON.parse(fs.readFileSync(KEYS_PATH, "utf8"));
    return { serverSecret: Buffer.from(j.serverSecret, "base64url"), privateKeyPem: j.privateKeyPem };
  } catch {
    const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
    const serverSecret = randomToken(32);
    fs.writeFileSync(KEYS_PATH, JSON.stringify({ serverSecret, privateKeyPem, publicKeyPem }, null, 2), { mode: 0o600 });
    return { serverSecret: Buffer.from(serverSecret, "base64url"), privateKeyPem };
  }
}

// Construct these once, at host process startup -- not per request.
const keys = loadOrCreateKeys();
const store = new RequestStore(keys.serverSecret, keys.privateKeyPem);
const CALLBACK_PORT = Number(process.env.PRESENCE_CALLBACK_PORT || 8788);
const CALLBACK_BASE_URL = process.env.PRESENCE_CALLBACK_BASE_URL || `http://127.0.0.1:${CALLBACK_PORT}`;
const NTFY_TOPIC = process.env.PRESENCE_NTFY_TOPIC || "";
startCallbackServer(store, CALLBACK_PORT);

async function requestPresence(summary: string, action: unknown): Promise<boolean> {
  if (!NTFY_TOPIC) return false; // fail closed if misconfigured, never fail open
  const { id, approveToken, denyToken, wait } = store.create(action, 10 * 60_000);
  const approveUrl = `${CALLBACK_BASE_URL}/resolve/${id}/${encodeURIComponent(approveToken)}`;
  const denyUrl = `${CALLBACK_BASE_URL}/resolve/${id}/${encodeURIComponent(denyToken)}`;
  try {
    await publishApprovalRequest(
      { baseUrl: "https://ntfy.sh", topic: NTFY_TOPIC },
      { title: "Approval requested", message: summary, approveUrl, denyUrl },
    );
  } catch {
    return false; // couldn't even send the push -- fail closed
  }
  const { decision } = await wait();

  // ntfy's action buttons give no feedback of their own when tapped -- send a plain
  // follow-up so the human actually sees "Approved"/"Denied" land, not just silence.
  await publishConfirmation(
    { baseUrl: "https://ntfy.sh", topic: NTFY_TOPIC },
    { title: decision === "approved" ? "Approved ✅" : "Denied ❌", message: summary },
  ).catch(() => {});

  return decision === "approved";
}

// --- the actual hook, in whatever shape your host framework expects ---
// (shown here as a plain async function; wire it into your framework's before-tool-call
// hook signature, e.g. OpenClaw's `api.on("before_tool_call", handler)`)

export async function beforeBrowserToolCall(targetHost: string, action: string): Promise<{ block: boolean; reason?: string }> {
  const gated = GATED_DOMAINS.find((d) => targetHost === d || targetHost.endsWith(`.${d}`));
  if (!gated) return { block: false };

  const approved = await requestPresence(`Agent wants to ${action} on ${targetHost}`, { targetHost, action });
  if (!approved) {
    return { block: true, reason: `${gated} requires a human to approve via push notification, which was not received.` };
  }
  return { block: false };
}
