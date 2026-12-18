import { createServer, type Server } from 'node:http';
import type { RequestStore } from './requests.js';

/** Minimal HTTP server exposing GET /resolve/:id/:token -- the two URLs ntfy's action buttons call when tapped. */
export function startCallbackServer(store: RequestStore, port: number): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = url.pathname.match(/^\/resolve\/([^/]+)\/([^/]+)$/);
    if (req.method === 'GET' && match) {
      const [, id, token] = match;
      store.resolveFromCallback(id, decodeURIComponent(token));
      // Always the same response regardless of outcome -- don't leak whether the token was valid, expired, or unknown.
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(port);
  return server;
}
