import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestStore } from '../requests.js';
import { generateSigningKeyPair, verifyVerdict } from '../crypto.js';

function makeStore() {
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const store = new RequestStore(Buffer.from('test-secret'), privateKeyPem);
  return { store, publicKeyPem };
}

test('approve token resolves the pending request as approved', async () => {
  const { store, publicKeyPem } = makeStore();
  const { id, approveToken, wait } = store.create({ amount: 5 }, 5000);

  const resolved = store.resolveFromCallback(id, approveToken);
  assert.equal(resolved, true);

  const { decision, verdict, signature } = await wait();
  assert.equal(decision, 'approved');
  assert.equal(verdict.decision, 'approved');
  assert.equal(verdict.requestId, id);
  assert.ok(verifyVerdict(publicKeyPem, verdict, signature));
});

test('deny token resolves the pending request as denied', async () => {
  const { store } = makeStore();
  const { id, denyToken, wait } = store.create({ amount: 5 }, 5000);

  const resolved = store.resolveFromCallback(id, denyToken);
  assert.equal(resolved, true);

  const { decision } = await wait();
  assert.equal(decision, 'denied');
});

test('a token can only resolve its request once -- replay is ignored', async () => {
  const { store } = makeStore();
  const { id, approveToken, wait } = store.create({ amount: 5 }, 5000);

  assert.equal(store.resolveFromCallback(id, approveToken), true);
  assert.equal(store.resolveFromCallback(id, approveToken), false); // replay of the same URL
  await wait();
});

test('the losing token (deny) is invalidated once approve wins, and vice versa', async () => {
  const { store } = makeStore();
  const { id, approveToken, denyToken, wait } = store.create({ amount: 5 }, 5000);

  assert.equal(store.resolveFromCallback(id, approveToken), true);
  assert.equal(store.resolveFromCallback(id, denyToken), false); // deny arrives after approve already won
  const { decision } = await wait();
  assert.equal(decision, 'approved');
});

test('an unknown request id never resolves', () => {
  const { store } = makeStore();
  assert.equal(store.resolveFromCallback('not-a-real-id', 'whatever-token'), false);
});

test('a wrong token for a real pending request is rejected, and the real token still works after', async () => {
  const { store } = makeStore();
  const { id, approveToken, wait } = store.create({ amount: 5 }, 5000);
  assert.equal(store.resolveFromCallback(id, 'totally-wrong-token'), false);
  assert.equal(store.resolveFromCallback(id, approveToken), true);
  const { decision } = await wait();
  assert.equal(decision, 'approved');
});

test('verdict is bound to the exact action -- a different action produces a different actionHash', async () => {
  const { store } = makeStore();
  const a = store.create({ amount: 5 }, 5000);
  const b = store.create({ amount: 999 }, 5000);

  store.resolveFromCallback(a.id, a.approveToken);
  store.resolveFromCallback(b.id, b.approveToken);

  const [verdictA, verdictB] = await Promise.all([a.wait(), b.wait()]);
  assert.notEqual(verdictA.verdict.actionHash, verdictB.verdict.actionHash);
});

test('fail-closed: an unresolved request auto-denies after the timeout', async () => {
  const { store } = makeStore();
  const { wait } = store.create({ amount: 5 }, 50); // short timeout, nobody ever calls resolveFromCallback
  // The store's internal timer is unref'd (so a real process can exit while a request is pending) --
  // keep the event loop alive here so the test runner doesn't exit before it fires.
  const keepAlive = setInterval(() => {}, 10);
  try {
    const { decision } = await wait();
    assert.equal(decision, 'denied');
  } finally {
    clearInterval(keepAlive);
  }
});

test('getStatus reports the outcome for a caller that never calls wait() itself', async () => {
  const { store } = makeStore();
  const { id, approveToken } = store.create({ amount: 5 }, 5000);

  assert.equal(store.getStatus(id), undefined); // still pending
  store.resolveFromCallback(id, approveToken);
  const settled = store.getStatus(id);
  assert.ok(settled);
  assert.equal(settled?.decision, 'approved');
});

test('getStatus reflects a fail-closed expiry even when wait() was never called', async () => {
  const { store } = makeStore();
  const { id } = store.create({ amount: 5 }, 50);
  const keepAlive = setInterval(() => {}, 10);
  try {
    await new Promise((r) => setTimeout(r, 150));
    const settled = store.getStatus(id);
    assert.ok(settled);
    assert.equal(settled?.decision, 'denied');
  } finally {
    clearInterval(keepAlive);
  }
});
