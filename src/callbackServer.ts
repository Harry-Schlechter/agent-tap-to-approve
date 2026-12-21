import { createServer, type Server } from 'node:http';
import type { RequestStore } from './requests.js';

/** Minimal HTTP server exposing GET /resolve/:id/:token -- the two URLs ntfy's action buttons call when tapped. */
export function startCallbackServer(store: RequestStore, port: number): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = url.pathname.match(/^\/resolve\/([^/]+)\/([^/]+)$/);
    if (req.method === 'GET' && match) {
      const [, id, rawToken] = match;
      let token: string;
      try {
        token = decodeURIComponent(rawToken);
      } catch {
        // Malformed percent-encoding (e.g. a stray "%ZZ"). Treat exactly like an unknown/invalid
        // token -- same 404, no crash, no hint to the caller about what went wrong.
        res.writeHead(404);
        res.end();
        return;
      }
      store.resolveFromCallback(id, token);
      // Always the same response regardless of outcome -- don't leak whether the token was valid, expired, or unknown.
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on('clientError', (_err, socket) => {
    // A malformed raw HTTP request (not just a bad URL) should drop that one connection,
    // never take the whole process down.
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  // A bind failure (EADDRINUSE, EACCES, ...) is an async 'error' event, not a synchronous throw --
  // without a listener here, Node treats it as uncaught and crashes the whole process. Callers that
  // care (e.g. to retry on a different port) can listen for 'error' on the returned server; callers
  // that don't still get a server that fails safely instead of taking the host process down with it.
  server.on('error', () => {});
  server.listen(port);
  return server;
}

/** Like startCallbackServer, but resolves only once actually listening, and rejects on bind failure
 *  (EADDRINUSE, EACCES, ...) instead of leaving that as an unobservable background 'error' event. */
export function startCallbackServerAsync(store: RequestStore, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = startCallbackServer(store, port);
    server.once('error', reject);
    server.once('listening', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
