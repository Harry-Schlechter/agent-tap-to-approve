import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair } from './crypto.js';

export interface Config {
  ntfyBaseUrl: string;
  ntfyTopic: string;
  ntfyAuthToken?: string;
  callbackBaseUrl: string; // public URL the phone/ntfy can reach, e.g. https://example.com or http://100.x.x.x:8080
  callbackPort: number;
  defaultTimeoutMs: number;
  serverSecret: Buffer;
  privateKeyPem: string;
  publicKeyPem: string;
}

interface PersistedKeys {
  serverSecret: string; // base64url
  privateKeyPem: string;
  publicKeyPem: string;
}

function stateDir(): string {
  const dir = join(homedir(), '.agent-tap-to-approve');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Loads or generates the long-lived signing key + HMAC secret, persisted in ~/.agent-tap-to-approve/keys.json. */
function loadOrCreateKeys(): PersistedKeys {
  const path = join(stateDir(), 'keys.json');
  if (existsSync(path)) {
    return JSON.parse(readFileSync(path, 'utf8')) as PersistedKeys;
  }
  const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
  const keys: PersistedKeys = {
    serverSecret: randomBytes(32).toString('base64url'),
    privateKeyPem,
    publicKeyPem,
  };
  writeFileSync(path, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return keys;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing required environment variable ${name}. See README for setup (you need an ntfy topic and a publicly reachable callback URL).`,
    );
  }
  return v;
}

export function loadConfig(): Config {
  const keys = loadOrCreateKeys();
  const callbackPort = Number(process.env.ATTA_CALLBACK_PORT ?? 8787);
  return {
    ntfyBaseUrl: process.env.ATTA_NTFY_BASE_URL ?? 'https://ntfy.sh',
    ntfyTopic: required('ATTA_NTFY_TOPIC'),
    ntfyAuthToken: process.env.ATTA_NTFY_AUTH_TOKEN,
    callbackBaseUrl: required('ATTA_CALLBACK_BASE_URL').replace(/\/$/, ''),
    callbackPort,
    defaultTimeoutMs: Number(process.env.ATTA_DEFAULT_TIMEOUT_MS ?? 10 * 60 * 1000),
    serverSecret: Buffer.from(keys.serverSecret, 'base64url'),
    privateKeyPem: keys.privateKeyPem,
    publicKeyPem: keys.publicKeyPem,
  };
}
