import { randomUUID } from 'node:crypto';
import { randomToken, actionHash, signVerdict, type Verdict } from './crypto.js';

export type Decision = 'approved' | 'denied';

type Settled = { decision: Decision; verdict: Verdict; signature: string };

interface PendingRequest {
  id: string;
  actionHash: string;
  approveToken: string;
  denyToken: string;
  status: 'pending' | 'resolved' | 'expired' | 'cancelled';
  createdAt: number;
  settled?: Settled; // set as soon as a decision lands, even before anyone calls wait()
  notify?: (settled: Settled) => void; // set only while wait() has a live listener
  timer?: NodeJS.Timeout; // the pending timeout from wait(), cleared on early resolution/cancellation
}

/** Holds requests awaiting a tap. Each request's tokens are single-use: the first valid callback wins, every later one is ignored. */
export class RequestStore {
  private requests = new Map<string, PendingRequest>();

  constructor(
    private serverSecret: Buffer,
    private privateKeyPem: string,
  ) {}

  /** Creates a pending request and returns everything needed to publish the notification and wait for a tap. */
  create(action: unknown): { id: string; approveToken: string; denyToken: string; wait: (timeoutMs: number) => Promise<Settled> } {
    const id = randomUUID();
    const approveToken = randomToken();
    const denyToken = randomToken();
    const hash = actionHash(this.serverSecret, action);

    const record: PendingRequest = {
      id,
      actionHash: hash,
      approveToken,
      denyToken,
      status: 'pending',
      createdAt: Date.now(),
    };
    this.requests.set(id, record);

    // A callback can land before wait() is ever called (e.g. in tests, or a very fast tap) --
    // record.settled carries the result forward so wait() picks it up immediately rather than hanging.
    const wait = (timeoutMs: number) =>
      new Promise<Settled>((resolvePromise) => {
        if (record.settled) {
          resolvePromise(record.settled);
          return;
        }
        record.notify = resolvePromise;
        const timer = setTimeout(() => {
          if (record.status !== 'pending') return;
          record.status = 'expired';
          this.requests.delete(id);
          resolvePromise(this.sealVerdict(id, hash, 'denied'));
        }, timeoutMs);
        timer.unref?.();
        record.timer = timer;
      });

    return { id, approveToken, denyToken, wait };
  }

  /** Called by the HTTP callback. Returns true only on the first valid token match for a still-pending request. */
  resolveFromCallback(id: string, token: string): boolean {
    const record = this.requests.get(id);
    if (!record || record.status !== 'pending') return false; // already resolved/expired/unknown -- ignore silently, don't leak which

    let decision: Decision | undefined;
    if (timingSafeStringEqual(token, record.approveToken)) decision = 'approved';
    else if (timingSafeStringEqual(token, record.denyToken)) decision = 'denied';
    if (!decision) return false;

    record.status = 'resolved';
    if (record.timer) clearTimeout(record.timer);
    this.requests.delete(id); // invalidate both tokens immediately -- a replay of either URL now hits the "unknown" branch above
    const settled = this.sealVerdict(id, record.actionHash, decision);
    record.settled = settled;
    record.notify?.(settled);
    return true;
  }

  /** Cancels a still-pending request (e.g. the underlying tool call was itself aborted). A later callback for this id is ignored. */
  cancel(id: string): boolean {
    const record = this.requests.get(id);
    if (!record || record.status !== 'pending') return false;
    record.status = 'cancelled';
    if (record.timer) clearTimeout(record.timer);
    this.requests.delete(id);
    return true;
  }

  private sealVerdict(id: string, hash: string, decision: Decision) {
    const verdict: Verdict = { requestId: id, actionHash: hash, decision, resolvedAt: new Date().toISOString() };
    const signature = signVerdict(this.privateKeyPem, verdict);
    return { decision, verdict, signature };
  }
}

function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
