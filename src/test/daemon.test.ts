import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';

/** startDaemon()/startCallbackServer() call .listen() but return before it actually completes --
 *  fine for real use (nothing hits the daemon in the same tick it starts), but a test that reads
 *  .address() synchronously right after can race it. Wait for the real 'listening' event. */
function portOf(server: Server): Promise<number> {
  return new Promise((resolve) => {
    const check = () => {
      const address = server.address();
      if (typeof address === 'object' && address) resolve(address.port);
    };
    if (server.listening) check();
    else server.once('listening', check);
  });
}
import { generateSigningKeyPair, randomToken } from '../crypto.js';
import { startDaemon } from '../daemon.js';
import type { Config } from '../config.js';

/** A fake ntfy that actually parses the publish body and hands back the real approve/deny URLs,
 *  so tests can drive the full POST /requests -> tap -> GET /requests/:id flow without the real
 *  internet. Mirrors the one thing these tests need from ntfy's contract: POST to the base URL
 *  with topic/title/message/actions in a JSON body, 200 back. */
function startFakeNtfy(): Promise<{ server: Server; port: number; lastActions: () => Array<{ label: string; url: string }> }> {
  let lastActions: Array<{ label: string; url: string }> = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          lastActions = parsed.actions ?? [];
        } catch {
          lastActions = [];
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, port, lastActions: () => lastActions });
    });
  });
}

async function makeConfig(ntfyPort: number, overrides: Partial<Config> = {}): Promise<Config> {
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  return {
    ntfyBaseUrl: `http://127.0.0.1:${ntfyPort}`,
    ntfyTopic: 'test-topic',
    callbackBaseUrl: 'http://127.0.0.1:0', // overwritten below once the real callback port is known
    callbackPort: 0,
    defaultTimeoutMs: 60_000,
    serverSecret: Buffer.from(randomToken(32), 'base64url'),
    privateKeyPem,
    publicKeyPem,
    ...overrides,
  };
}

test('POST /requests fails closed (non-2xx) when the ntfy publish itself fails', async () => {
  const handle = startDaemon(
    await makeConfig(0, { ntfyBaseUrl: 'http://127.0.0.1:0' }), // nothing listening -- publish must fail
    { apiPort: 0 },
  );
  const port = await portOf(handle.httpServer);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'test', action: { x: 1 } }),
    });
    assert.notEqual(res.status, 201);
    const body = await res.json();
    assert.ok(body.error, 'expected an error field when the push could not be sent');
  } finally {
    handle.close();
  }
});

test('full flow: POST /requests -> real tap on the returned approve URL -> GET reports approved', async () => {
  const fakeNtfy = await startFakeNtfy();
  const handle = startDaemon(await makeConfig(fakeNtfy.port, { callbackPort: 0 }), { apiPort: 0 });
  const apiPort = await portOf(handle.httpServer);
  const cbPort = await portOf(handle.callbackServer);

  try {
    const created = await (
      await fetch(`http://127.0.0.1:${apiPort}/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: 'test action', action: { x: 1 } }),
      })
    ).json();
    assert.ok(created.id);

    // Before any tap, status is pending.
    const pending = await (await fetch(`http://127.0.0.1:${apiPort}/requests/${created.id}`)).json();
    assert.equal(pending.status, 'pending');

    const actions = fakeNtfy.lastActions();
    const approve = actions.find((a) => a.label === 'Approve');
    assert.ok(approve, 'fake ntfy should have received an Approve action URL');
    // The daemon built the approve URL from config.callbackBaseUrl, which this test set to a
    // placeholder -- rewrite the host:port onto the real ephemeral callback port we actually got.
    const realApproveUrl = approve!.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, `http://127.0.0.1:${cbPort}`);
    const tapRes = await fetch(realApproveUrl);
    assert.equal(tapRes.status, 200);

    const resolved = await (await fetch(`http://127.0.0.1:${apiPort}/requests/${created.id}`)).json();
    assert.equal(resolved.status, 'approved');
    assert.ok(resolved.verdict);
    assert.ok(resolved.signature);
  } finally {
    handle.close();
    fakeNtfy.server.close();
  }
});

test('GET /requests/:id for an unknown id reports pending, never an error', async () => {
  const fakeNtfy = await startFakeNtfy();
  const handle = startDaemon(await makeConfig(fakeNtfy.port), { apiPort: 0 });
  const port = await portOf(handle.httpServer);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/requests/not-a-real-id`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'pending');
  } finally {
    handle.close();
    fakeNtfy.server.close();
  }
});
