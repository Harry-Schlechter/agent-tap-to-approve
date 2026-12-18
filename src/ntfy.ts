export interface NtfyConfig {
  baseUrl: string; // e.g. "https://ntfy.sh" (public, free) or a self-hosted instance
  topic: string;
  authToken?: string; // optional ntfy access token, for protecting a topic on a self-hosted or paid instance
}

/** Publishes an approve/deny push notification with tap-to-resolve action buttons. */
export async function publishApprovalRequest(cfg: NtfyConfig, opts: { title: string; message: string; approveUrl: string; denyUrl: string }): Promise<void> {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/${encodeURIComponent(cfg.topic)}`;
  const actions = [
    { action: 'http', label: 'Approve', url: opts.approveUrl, method: 'GET', clear: true },
    { action: 'http', label: 'Deny', url: opts.denyUrl, method: 'GET', clear: true },
  ];
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.authToken ? { Authorization: `Bearer ${cfg.authToken}` } : {}),
    },
    body: JSON.stringify({
      topic: cfg.topic,
      title: opts.title,
      message: opts.message,
      priority: 4,
      actions,
    }),
  });
  if (!res.ok) throw new Error(`ntfy publish failed: ${res.status} ${await res.text().catch(() => '')}`);
}
