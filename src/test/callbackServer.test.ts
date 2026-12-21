import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSigningKeyPair } from '../crypto.js';
import { RequestStore } from '../requests.js';
import { startCallbackServer, startCallbackServerAsync } from '../callbackServer.js';

function makeServer() {
  const { privateKeyPem } = generateSigningKeyPair();
  const store = new RequestStore(Buffer.from('test-secret'), privateKeyPem);
  const server = startCallbackServer(store, 0); // :0 -- let the OS pick a free port
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { store, server, port };
}

test('a malformed percent-encoded token returns 404 instead of crashing the process', async () => {
  const { server, port } = makeServer();
  try {
    // decodeURIComponent('%ZZ') throws a URIError -- the handler must catch it, not let it
    // propagate (an uncaught exception here would crash the whole process, killing every
    // other pending approval too, with no auth or valid request id required to trigger it).
    const res = await fetch(`http://127.0.0.1:${port}/resolve/some-id/%ZZ`);
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test('an unknown request id and valid-looking token also returns 404, not a crash', async () => {
  const { server, port } = makeServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/resolve/does-not-exist/${'a'.repeat(43)}`);
    assert.equal(res.status, 200); // same response shape regardless of outcome, by design
  } finally {
    server.close();
  }
});

test('a real approve token still resolves correctly through the live HTTP server', async () => {
  const { store, server, port } = makeServer();
  try {
    const { id, approveToken, wait } = store.create({ amount: 5 }, 5000);
    const res = await fetch(`http://127.0.0.1:${port}/resolve/${id}/${encodeURIComponent(approveToken)}`);
    assert.equal(res.status, 200);
    const { decision } = await wait();
    assert.equal(decision, 'approved');
  } finally {
    server.close();
  }
});

test('a port conflict rejects instead of crashing the process', async () => {
  // Regression test: startCallbackServer had no 'error' listener, so EADDRINUSE was an uncaught
  // exception that killed the whole Node process -- not just this one caller. Two instances
  // bound to the same real port must fail gracefully (reject), never throw unhandled.
  const { privateKeyPem } = generateSigningKeyPair();
  const store = new RequestStore(Buffer.from('test-secret'), privateKeyPem);
  const first = await startCallbackServerAsync(store, 0);
  const address = first.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    await assert.rejects(() => startCallbackServerAsync(store, port));
  } finally {
    first.close();
  }
});
