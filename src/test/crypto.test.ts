import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionHash, generateSigningKeyPair, signVerdict, verifyVerdict, randomToken, type Verdict } from '../crypto.js';

test('actionHash is deterministic for the same action and secret', () => {
  const secret = Buffer.from('a-test-secret');
  const action = { type: 'purchase', amount: 10 };
  assert.equal(actionHash(secret, action), actionHash(secret, action));
});

test('actionHash differs for different actions', () => {
  const secret = Buffer.from('a-test-secret');
  assert.notEqual(
    actionHash(secret, { amount: 10 }),
    actionHash(secret, { amount: 20 }),
  );
});

test('actionHash differs for different secrets, same action', () => {
  const action = { amount: 10 };
  assert.notEqual(
    actionHash(Buffer.from('secret-a'), action),
    actionHash(Buffer.from('secret-b'), action),
  );
});

test('randomToken produces distinct, non-empty tokens', () => {
  const a = randomToken();
  const b = randomToken();
  assert.notEqual(a, b);
  assert.ok(a.length > 0);
});

test('signVerdict + verifyVerdict round-trips correctly', () => {
  const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
  const verdict: Verdict = {
    requestId: 'req-1',
    actionHash: 'abc123',
    decision: 'approved',
    resolvedAt: new Date().toISOString(),
  };
  const signature = signVerdict(privateKeyPem, verdict);
  assert.ok(verifyVerdict(publicKeyPem, verdict, signature));
});

test('verifyVerdict rejects a tampered verdict', () => {
  const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
  const verdict: Verdict = {
    requestId: 'req-1',
    actionHash: 'abc123',
    decision: 'denied',
    resolvedAt: new Date().toISOString(),
  };
  const signature = signVerdict(privateKeyPem, verdict);
  const tampered: Verdict = { ...verdict, decision: 'approved' };
  assert.equal(verifyVerdict(publicKeyPem, tampered, signature), false);
});

test('verifyVerdict rejects a signature from a different key pair', () => {
  const pairA = generateSigningKeyPair();
  const pairB = generateSigningKeyPair();
  const verdict: Verdict = {
    requestId: 'req-1',
    actionHash: 'abc123',
    decision: 'approved',
    resolvedAt: new Date().toISOString(),
  };
  const signature = signVerdict(pairA.privateKeyPem, verdict);
  assert.equal(verifyVerdict(pairB.publicKeyPem, verdict, signature), false);
});
