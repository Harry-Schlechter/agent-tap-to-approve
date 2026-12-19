import { createHmac, randomBytes, generateKeyPairSync, sign as edSign, verify as edVerify } from 'node:crypto';

/** Binds a request to its exact action payload so a resolved verdict can never be replayed against a different action. */
export function actionHash(serverSecret: Buffer, action: unknown): string {
  return createHmac('sha256', serverSecret).update(stableStringify(action)).digest('hex');
}

/** JSON.stringify with object keys sorted recursively, so semantically identical payloads
 *  (e.g. {a:1,b:2} vs {b:2,a:1}) always hash the same regardless of key insertion order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function generateSigningKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export interface Verdict {
  requestId: string;
  actionHash: string;
  decision: 'approved' | 'denied';
  resolvedAt: string;
}

/** Signs a verdict so any holder of the public key can verify it later without trusting the server live. */
export function signVerdict(privateKeyPem: string, verdict: Verdict): string {
  const payload = Buffer.from(JSON.stringify(verdict));
  const sig = edSign(null, payload, privateKeyPem);
  return sig.toString('base64url');
}

export function verifyVerdict(publicKeyPem: string, verdict: Verdict, signatureB64Url: string): boolean {
  const payload = Buffer.from(JSON.stringify(verdict));
  const sig = Buffer.from(signatureB64Url, 'base64url');
  return edVerify(null, payload, publicKeyPem, sig);
}
