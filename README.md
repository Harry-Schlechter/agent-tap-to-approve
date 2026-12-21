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
6. ntfy's action buttons give no visual feedback of their own when tapped (no checkmark, no disabled state) — the notification just clears. Right after the tap resolves, a plain follow-up push ("Approved ✅" / "Denied ❌") is sent so you actually see the outcome land.

The verdict is signed so it can be verified independently later (via the `verify_presence_verdict` tool) without needing to trust the server live. Verification confirms the server's key really signed that `(requestId, actionHash, decision)` tuple — it does not let a third party recompute `actionHash` from a raw action payload, since that requires the server's own HMAC secret. In practice, trust that the right action was gated still rests on trusting the host process that called `request_human_presence` in the first place.

## Why not something that already exists

This matters most for autonomous agents — something like an OpenClaw agent running unattended for hours over iMessage or a chat gateway, not a human watching a terminal. For an interactive tool like Claude Code, its built-in permission prompts are mostly fine, because a human is already there to see them; the gap is real but narrow. For an autonomous agent with nobody watching the session, "ask for approval in the same channel the agent talks through" isn't a safety boundary at all — if that channel or the agent itself is compromised, it can just answer its own question. That's the actual motivating case for this project, not a terminal tool.

Commercial products (e.g. HumanLayer) and open-source MCP approval servers (Aegis, LoopPause, Loopgate) move the ask to Slack, email, or a similar chat channel, which is a real workflow improvement but still just a different chat app, not a separate trust boundary — approval is still "did a message get sent," not "did a specific device holding a specific secret respond." Major agent frameworks (OpenAI's Agents SDK, LangGraph) leave the entire approval channel up to the integrator, with no specified mechanism at all. The closest prior art — community-built phone-approval hooks for Claude Code, also built on ntfy.sh — get the separate-device idea right, but their own writeups document the ntfy topic name as an unauthenticated shared secret: anything that can read local config can forge a response. That's the exact gap this project closes: every verdict is bound to a single-use random token that only ever leaves the server inside the push notification itself, and signed with Ed25519 so it can't be forged even by something that can read every other file on the machine.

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
| `ATTA_DAEMON_API_PORT` | no | `8786` | Only used with `--daemon` (see below) — local HTTP API port for poll-based hook scripts |

`ATTA_CALLBACK_BASE_URL`'s port must match `ATTA_CALLBACK_PORT` (e.g. `http://100.x.x.x:8787` with `ATTA_CALLBACK_PORT=8787`) — nothing validates this for you, so a mismatch just makes the Approve/Deny buttons point at the wrong port and silently fail to connect.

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

### 5. Tell the agent what to expect — this matters more than it sounds like

An agent that doesn't know this gate exists will treat the wait as an error and either retry in a loop or report a false failure, even though the gate worked correctly. Put something like this in its instructions, next to wherever you tell it to call the tool:

> Calling `request_human_presence` will make the tool call hang for up to several minutes while a human taps a notification on their phone. **This is expected, not a failure or a timeout to retry past.** Do not call it again while waiting. Do not ask the human to "approve" it through this chat — a chat message does nothing here; only the phone tap counts, and that's deliberate. Just wait for the call to return, then act on the verdict it gives you. If it comes back denied (including after a timeout), stop and tell the human plainly that it was denied — don't retry, and don't look for another way to do the same thing.

If you wire several distinct actions behind the gate (e.g. one tier for "any purchase," another for "irreversible account changes"), tell the agent that too — otherwise a correctly-denied low-stakes action and a correctly-denied high-stakes one look identical to it, and it won't know whether retrying with a smaller version of the same request is reasonable or exactly the kind of workaround this exists to prevent.

## Enforcing it in code instead of trusting the agent to call it

`request_human_presence` is a tool the agent *chooses* to call — which means a sufficiently broken or adversarially-prompted agent could simply not call it before doing the thing you wanted gated. For a stronger guarantee, enforce the gate in a `before_tool_call`-style hook on the host side (if your agent framework has one) so a specific action is intercepted and paused *regardless* of whether the agent decided to ask first.

This repo's `src/requests.ts`, `src/ntfy.ts`, and `src/callbackServer.ts` are usable directly as a library (not just through the MCP server) for exactly this: import `RequestStore`, `publishApprovalRequest`, and `startCallbackServer` into your own hook code, construct one shared `RequestStore` when your host process starts, and call `store.create(action, timeoutMs)` / `await wait()` from inside the hook itself. See [`examples/openclaw-policy-hook.ts`](examples/openclaw-policy-hook.ts) for a real example gating specific domains in an agent's browser tool, in a host (OpenClaw) that keeps a long-lived process you can hold a `RequestStore` in directly.

### The exact enforcement boundary — read this before trusting it with anything real

It is worth being precise about what this library can and cannot guarantee, because the honest answer is more specific than "the agent can't approve its own actions":

- **What the library guarantees, and this has been adversarially tested** (forged signatures, racing the callback endpoint, replaying tokens, malformed input, config/network failures): it will never report a decision of `approved` unless the exact single-use random token — the one that only ever leaves the server inside the push notification body — was presented back to it. Every other path either returns `denied`, or throws/errors in a way callers are expected to treat as a failure to get approval, not as an approval.
- **What the library cannot guarantee, by construction**: that the host actually stops the gated action when it gets back anything other than `approved`. The library can correctly refuse to say yes. It has no way to reach into your tool-call dispatcher and force it to actually not run the tool. That part is entirely the host integration's job — specifically:
  1. **Coverage**: the gate only protects whatever you actually wire it to. If a compromised agent has another path to the same consequence that isn't hooked — a raw shell/exec tool, a different tool that reaches the same API, a CLI the hook doesn't intercept — it will take that path instead. Gate *every* route to the thing you're protecting, not just the first one you thought of. (OpenClaw's own example in this repo gates the `browser` tool *and* separately blocks `openclaw browser ...` via its exec tool, specifically because the first without the second would be a bypass.)
  2. **Fail-safe on hook failure**: if your host framework treats an exception thrown inside the hook, or a hook that times out, as "allow" rather than "deny" — that is a bypass, and it lives entirely in the host's own hook-dispatch code, completely outside this library's reach. Know your host's specific behavior here. (Claude Code, for example, discards a command hook's output and falls through to its *normal* permission flow — not an automatic allow — if the hook exceeds its own configured timeout; see the Claude Code section below for why that still means you must enforce your own, shorter deadline inside the hook script itself.)
  3. **Process death mid-wait**: if the process holding the pending request crashes or restarts while a tap is still outstanding, what happens to the tool call that was waiting on it depends entirely on your host's own process-supervision and retry behavior for an in-flight call whose hook vanished. This library fails closed in every scenario it controls; it cannot control what a *different* process does when the one talking to it disappears.

None of this is a flaw to be fixed in a future version — it is the actual shape of the guarantee, true of this library and of any approval mechanism, regardless of how good its cryptography is. The strongest honest claim is: **this library will never lie and say a human approved something when one didn't.** Whether that correct "no" actually stops the action is a property of your host integration, not of this package.

### Example: a Claude Code `PreToolUse` hook

Unlike OpenClaw's always-running gateway process, Claude Code runs a **fresh, short-lived script process on every single matching tool call** — there's nothing to hold an in-process `RequestStore` across calls, and no persistent server to receive the phone's callback HTTP request between invocations. For hosts shaped like this, run the included daemon mode as one long-lived background process, and make the hook script itself a thin, stateless HTTP client against it:

```bash
# Start once, keep running (e.g. under a process manager, or just a background shell):
ATTA_NTFY_TOPIC=yourname-agent-approvals-x7k2 \
ATTA_CALLBACK_BASE_URL=http://100.x.x.x:8787 \
  npx agent-tap-to-approve --daemon
```

The daemon exposes a small local HTTP API (`ATTA_DAEMON_API_PORT`, default `8786`) in front of the same `RequestStore`/callback server used everywhere else in this package — `POST /requests` to create a request (and publish the push), `GET /requests/:id` to poll its status (`pending` / `approved` / `denied`, with the signed verdict once settled).

See [`examples/hooks/claude-code-hook.py`](examples/hooks/claude-code-hook.py) for a complete, runnable hook script against that API — tested end-to-end (create → real tap on the returned URL → poll resolves to `allow`; and separately, daemon unreachable → fails closed to `deny`). Wire it into `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "WebSearch|WebFetch",
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/agent-tap-to-approve/examples/hooks/claude-code-hook.py",
            "timeout": 600,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

Two details that matter and are easy to get wrong by analogy with the OpenClaw example:
- Claude Code's own default hook timeout (600s) **does not fail closed on its own** — a hook that times out has its output discarded and the call falls through to the normal permission flow, not to a denial. That's why the example script enforces its own deadline (540s, comfortably under 600) and always prints an explicit `deny` well before Claude Code's own timeout could matter. `"onFailure": "block"` in the config above is defense in depth for the one failure mode the script can't defend against itself — not running at all.
- The `matcher` only gates the tool names you list. As above: gate every tool that can reach what you're protecting, not just the one you thought of first.

## Other hosts

The core library (MCP server, CLI, and `--daemon` HTTP mode) doesn't assume anything about OpenClaw or Claude Code specifically — any host that can run a pre-tool-call hook and make an HTTP call can use it. [Hermes Agent](https://hermes-agent.nousresearch.com/), for example, supports Python `pre_tool_call` hooks that could poll the daemon's `/requests`/`/requests/:id` API the same way the Claude Code hook does. Two things to get right if you build this: Hermes hooks default to a 30-second timeout *and fail open* on timeout or error (the call proceeds), so the hook needs its own shorter internal deadline and must explicitly return a `block` action rather than relying on any host default — unlike Claude Code's `onFailure: "block"` setting, there's no equivalent fail-closed knob to lean on. PRs adding a Hermes (or any other host's) integration under `examples/hooks/` are welcome.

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
