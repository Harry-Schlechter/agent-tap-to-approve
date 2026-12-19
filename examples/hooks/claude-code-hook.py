#!/usr/bin/env python3
"""
Claude Code PreToolUse hook: gate specific tool calls behind a real human tapping a push
notification on their phone, via agent-tap-to-approve running in --daemon mode.

Why a daemon, not the MCP server directly: Claude Code re-invokes this script fresh, as a new
process, on every single matching tool call. It can't hold an in-process RequestStore or receive
the phone's callback HTTP request itself -- there's nothing listening on a callback port between
invocations. So this script is a thin, stateless client: it POSTs a new request to the daemon's
local HTTP API, then polls GET /requests/:id until a real human tap resolves it or its own
deadline passes. The daemon (a separate, always-running process) holds the actual RequestStore
and the callback server the phone's tap talks to.

Start the daemon once, separately, before this hook can do anything:
    ATTA_NTFY_TOPIC=... ATTA_CALLBACK_BASE_URL=http://127.0.0.1:8787 \
        npx agent-tap-to-approve --daemon &

Wire this script into .claude/settings.json (see README's Claude Code section for the matcher
syntax -- e.g. matching only WebSearch/WebFetch, or a Bash command pattern for "curl/wget to a
specific domain").

IMPORTANT -- Claude Code's own default PreToolUse hook timeout is 600 seconds, and on timeout the
hook's output is DISCARDED and the tool call falls through to the *normal* permission flow rather
than being blocked (unless the matcher sets "onFailure": "block" in settings.json, which this
example's README setup instructions tell you to set). Do not rely on that as the real backstop --
this script enforces its own deadline, strictly below that timeout, and always prints an explicit
`deny` before giving the host's own timeout a chance to matter. Set "onFailure": "block" anyway,
as defense in depth against this script itself failing to run at all (e.g. a Python interpreter
missing) -- that is the one failure mode this script cannot defend against by itself.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

DAEMON_API = os.environ.get("ATTA_DAEMON_API", "http://127.0.0.1:8786")
# Which tool names this hook actually gates. Keep this list narrow and explicit -- a hook can
# only protect the tools it's wired to via the settings.json matcher AND checks for here. Gating
# "WebFetch" does nothing to stop a compromised agent from reaching the same URL via Bash/curl;
# gate every path that can reach the thing you're protecting, not just the one you thought of first.
GATED_TOOLS = {"WebSearch", "WebFetch"}
# Must stay comfortably below Claude Code's hook timeout (600s default) -- this script's own
# deadline is the real enforcement; the host's timeout is only a defense-in-depth backstop.
DEADLINE_S = 540
POLL_INTERVAL_S = 3


def emit(decision: str, reason: str) -> None:
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
            "permissionDecisionReason": reason,
        }
    }))
    sys.exit(0)


def post_json(url: str, payload: dict, timeout: float = 10.0) -> dict:
    body = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)


def get_json(url: str, timeout: float = 10.0) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.load(resp)


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        # Can't even parse our own input -- say nothing and let the normal permission flow
        # handle it rather than guessing; this hook has nothing useful to decide here.
        sys.exit(0)

    if payload.get("hook_event_name") != "PreToolUse":
        sys.exit(0)
    tool_name = payload.get("tool_name")
    if tool_name not in GATED_TOOLS:
        sys.exit(0)  # not a tool this hook gates -- stay silent, let normal permissions apply

    tool_input = payload.get("tool_input", {})
    summary = f"Claude wants to call {tool_name}: {json.dumps(tool_input)[:200]}"

    try:
        created = post_json(f"{DAEMON_API}/requests", {
            "summary": summary,
            "action": {"tool_name": tool_name, "tool_input": tool_input},
            "timeoutMs": DEADLINE_S * 1000,
        })
    except (urllib.error.URLError, OSError, ValueError) as e:
        # Daemon unreachable, or any other failure to even create the request -- fail closed.
        # Never fall through to "no output" here: that would let the call through unexamined.
        emit("deny", f"agent-tap-to-approve daemon unreachable, failing closed: {e}")
        return

    request_id = created.get("id")
    if not request_id:
        emit("deny", f"agent-tap-to-approve daemon did not return a request id, failing closed: {created}")
        return

    deadline = time.monotonic() + DEADLINE_S
    while time.monotonic() < deadline:
        try:
            status = get_json(f"{DAEMON_API}/requests/{request_id}")
        except (urllib.error.URLError, OSError, ValueError):
            time.sleep(POLL_INTERVAL_S)
            continue
        if status.get("status") == "approved":
            emit("allow", "Approved by a real human tap on the agent-tap-to-approve push notification.")
        if status.get("status") == "denied":
            emit("deny", "Denied (either a real tap, or the request timed out without one).")
        time.sleep(POLL_INTERVAL_S)

    # Deadline passed without ever seeing a settled status from the daemon -- fail closed
    # ourselves rather than trusting Claude Code's own (longer, fail-OPEN-on-timeout) hook timeout.
    emit("deny", "No approval decision received before this hook's own deadline, failing closed.")


if __name__ == "__main__":
    main()
