// A small, long-lived HTTP API in front of RequestStore, for hosts that cannot hold the store
// in-process across a single gated action -- e.g. a hook framework (like Claude Code's PreToolUse
// hooks) that re-invokes a fresh, short-lived script process on every tool call. That script can't
// itself be the thing a phone taps a callback URL against, and it can't just `await wait()` and
// hold a process open for minutes without exceeding the host's own hook timeout. Instead it talks
// to this daemon, which runs once, continuously, and holds the real RequestStore + callback server.
//
// POST /requests   { summary, action, timeoutMs? } -> { id }
// GET  /requests/:id -> { status: "pending" } | { status: "approved"|"denied", verdict, signature }
//
// This is intentionally a *local* API: bind it to loopback (or a private network your hook script
// can reach) and never expose it publicly -- it has no auth of its own beyond "can reach this port,"
// the same trust boundary as the plain library usage already assumes for the process that imports
// RequestStore directly.
import { createServer, type Server } from 'node:http';
import { RequestStore } from './requests.js';
import { publishApprovalRequest, publishConfirmation } from './ntfy.js';
import { startCallbackServer } from './callbackServer.js';
import type { Config } from './config.js';

export interface DaemonHandle {
  httpServer: Server;
  callbackServer: Server;
  close(): void;
}

export function startDaemon(config: Config, opts: { apiPort: number; apiHost?: string }): DaemonHandle {
  const store = new RequestStore(config.serverSecret, config.privateKeyPem);
  const callbackServer = startCallbackServer(store, config.callbackPort);

  const httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'POST' && url.pathname === '/requests') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1_000_000) req.destroy(); // guard against an unbounded body
      });
      req.on('end', () => {
        (async () => {
          let parsed: { summary?: unknown; action?: unknown; timeoutMs?: unknown };
          try {
            parsed = JSON.parse(body || '{}');
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid JSON body' }));
            return;
          }
          const summary = typeof parsed.summary === 'string' ? parsed.summary : 'Agent approval requested';
          const action = parsed.action ?? {};
          const timeoutMs = typeof parsed.timeoutMs === 'number' && parsed.timeoutMs > 0 ? parsed.timeoutMs : config.defaultTimeoutMs;

          const { id, approveToken, denyToken, wait } = store.create(action, timeoutMs);
          const approveUrl = `${config.callbackBaseUrl}/resolve/${id}/${encodeURIComponent(approveToken)}`;
          const denyUrl = `${config.callbackBaseUrl}/resolve/${id}/${encodeURIComponent(denyToken)}`;

          try {
            await publishApprovalRequest(
              { baseUrl: config.ntfyBaseUrl, topic: config.ntfyTopic, authToken: config.ntfyAuthToken },
              { title: 'Agent approval requested', message: summary, approveUrl, denyUrl },
            );
          } catch (e) {
            // Couldn't even send the push -- the request stays pending in the store and will
            // fail-closed on its own timeout; report that honestly rather than pretending it's live.
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id, error: `failed to publish notification: ${String(e).slice(0, 200)}` }));
            return;
          }

          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id }));

          // Fire the confirmation push once this resolves, without blocking the HTTP response above.
          wait().then(({ decision }) => {
            publishConfirmation(
              { baseUrl: config.ntfyBaseUrl, topic: config.ntfyTopic, authToken: config.ntfyAuthToken },
              { title: decision === 'approved' ? 'Approved ✅' : 'Denied ❌', message: summary },
            ).catch(() => {});
          });
        })().catch((e) => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: String(e).slice(0, 200) }));
          }
        });
      });
      return;
    }

    const statusMatch = req.method === 'GET' && url.pathname.match(/^\/requests\/([^/]+)$/);
    if (statusMatch) {
      const id = statusMatch[1];
      const settled = store.getStatus(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!settled) {
        res.end(JSON.stringify({ status: 'pending' }));
      } else {
        res.end(JSON.stringify({ status: settled.decision, verdict: settled.verdict, signature: settled.signature }));
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  httpServer.listen(opts.apiPort, opts.apiHost ?? '127.0.0.1');

  return {
    httpServer,
    callbackServer,
    close() {
      httpServer.close();
      callbackServer.close();
    },
  };
}
