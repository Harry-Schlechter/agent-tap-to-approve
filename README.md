# agent-tap-to-approve

An MCP server that gates a consequential AI agent action behind a real human tapping a push notification on their phone.

Works with any MCP-speaking agent (Claude Code, Claude Desktop, OpenClaw, or anything else that can talk to an MCP server). No app to install beyond [ntfy](https://ntfy.sh) — a free, open-source push notification app.

## Why

Agents are increasingly given real capabilities: buying things, booking things, signing up for accounts, sending messages on your behalf. If an agent is compromised, buggy, or just wrong, the thing standing between a bad decision and a real-world consequence is usually... another prompt in the same chat. If whatever can talk to the agent can also "approve" its own actions, that's not a safety boundary, it's theater.

This tool gives agents a real one: before doing something consequential, the agent calls a tool that pushes a notification to your phone over a channel the agent itself never touches. You tap Approve or Deny. The agent gets back a cryptographically signed verdict bound to that exact action. If you don't respond in time, it fails closed — denied, never silently allowed.

## How it works

1. The agent calls `request_human_presence` with a human-readable summary and a structured action payload.
2. The server publishes a push notification (via [ntfy](https://ntfy.sh)) with Approve/Deny buttons, each a unique one-time URL.
3. Your phone — not the agent, not the server — sends the HTTP request when you tap. This is the actual trust boundary: a compromised agent process can't fire that request itself, because the tap has to happen on your device.
4. The server verifies the token, seals a signed verdict (Ed25519) binding the request ID, the action's hash, and the decision, and returns it to the agent.
5. If no tap arrives within the timeout (default 10 minutes), the request auto-denies. Nothing proceeds by default.

The verdict is signed so it can be verified independently later (via the `verify_presence_verdict` tool) without needing to trust the server live.

## What this is not

This is a deliberate speed bump against a rogue, buggy, or hijacked *agent process* — not a defense against a sophisticated attacker who already has full control of the machine the server itself runs on, or of your phone. If someone has both, they can approve anything. The real property this buys you is: **the agent cannot approve its own actions**, because approval requires a human to physically tap a notification on a separate device.

## Install

```bash
npm install -g agent-tap-to-approve
```

Or run it without installing, via `npx` in your MCP client config (see below).

## Setup

### 1. Get a push notification channel (ntfy)

Install the [ntfy app](https://ntfy.sh/app) (iOS/Android/web) and pick a topic name — any string, but make it hard to guess (it's not a secret exactly, but anyone who knows it can subscribe to your notifications). Something like `yourname-agent-approvals-x7k2`.

Subscribe to that topic in the app. That's it — the free public `ntfy.sh` instance works out of the box, no account needed.

If you want more assurance that only you can post to your topic, you can [protect it with an access token](https://docs.ntfy.sh/publish/#access-tokens) on ntfy.sh, or [self-host ntfy](https://docs.ntfy.sh/install/) entirely.

### 2. Make the callback server reachable

When you tap Approve/Deny, **your phone** sends an HTTP request directly to this server's callback endpoint (ntfy's own servers are not involved in that step — they only deliver the notification). That means the callback server needs to be reachable from wherever your phone is when you tap.

- **Same network as your phone** (e.g. a home server, a Tailscale tailnet your phone is also on): use that machine's local/tailnet IP as `ATTA_CALLBACK_BASE_URL`. This is the easiest zero-cost setup if you're running the agent on a home machine and your phone is on the same network/tailnet.
- **Anywhere, any time**: the server needs a public URL — run it on a small VPS, or put a tunnel (e.g. `ngrok`, Cloudflare Tunnel, Tailscale Funnel) in front of a local instance.

### 3. Configure environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `ATTA_NTFY_TOPIC` | yes | — | Your ntfy topic name |
| `ATTA_CALLBACK_BASE_URL` | yes | — | Public/reachable base URL for this server, e.g. `https://approvals.example.com` or `http://100.x.x.x:8787` |
| `ATTA_NTFY_BASE_URL` | no | `https://ntfy.sh` | Set this if self-hosting ntfy |
| `ATTA_NTFY_AUTH_TOKEN` | no | — | ntfy access token, if your topic is protected |
| `ATTA_CALLBACK_PORT` | no | `8787` | Port the callback server listens on |
| `ATTA_DEFAULT_TIMEOUT_MS` | no | `600000` (10 min) | How long to wait for a tap before auto-denying |

A signing keypair and HMAC secret are generated automatically on first run and persisted to `~/.agent-tap-to-approve/keys.json` (mode `0600`). Back this up if you want old verdicts to remain independently verifiable later — otherwise it's fine to let it regenerate.

### 4. Add it to your MCP client

Example for Claude Code / Claude Desktop (`claude_desktop_config.json` or equivalent):

```json
{
  "mcpServers": {
    "agent-tap-to-approve": {
      "command": "npx",
      "args": ["agent-tap-to-approve"],
      "env": {
        "ATTA_NTFY_TOPIC": "yourname-agent-approvals-x7k2",
        "ATTA_CALLBACK_BASE_URL": "http://100.x.x.x:8787"
      }
    }
  }
}
```

Then tell your agent (in its system prompt / instructions) when to use it — e.g. "Before spending money, submitting an order, or signing up for an account on the user's behalf, call `request_human_presence` and wait for approval."

## Tools exposed

### `request_human_presence`

Pauses and asks a human to approve or deny an action. Returns a signed verdict (or a fail-closed denial on timeout).

**Input:**
- `summary` (string) — shown in the push notification
- `action` (object) — the structured payload this approval is bound to
- `timeoutSeconds` (number, optional) — overrides the default timeout

### `verify_presence_verdict`

Independently verifies a signed verdict against the server's public key, without needing to trust the server live.

**Input:**
- `verdict` (object) — `{requestId, actionHash, decision, resolvedAt}`
- `signature` (string)

## Development

```bash
npm install
npm run build
npm test
```

## License

MIT
