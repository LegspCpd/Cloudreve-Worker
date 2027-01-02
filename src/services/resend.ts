/**
 * Resend HTTPS mail transport.
 *
 * Resend exposes a plain HTTPS API (POST https://api.resend.com/emails) and
 * works on every Workers / EdgeOne / Vercel deployment without SMTP TCP
 * sockets. It is enabled when `RESEND_API_KEY` is present in the platform
 * environment (optionally with `RESEND_FROM` / `MAIL_FROM`); when unset,
 * MailService keeps using the admin panel's SMTP settings as before.
 */
import { readResponseTextLimited } from '../lib/bodyLimit';

export interface ResendConfig {
  apiKey: string;
  from: string;
}

export interface ResendMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}

export class ResendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResendError';
  }
}

function envString(env: unknown, key: string): string {
  const value = (env as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Resolve Resend settings from the runtime env; null when not configured. */
export function resendConfigFromEnv(env: unknown): ResendConfig | null {
  const apiKey = envString(env, 'RESEND_API_KEY');
  if (!apiKey) return null;
  return {
    apiKey,
    from: envString(env, 'RESEND_FROM') || envString(env, 'MAIL_FROM'),
  };
}

/** Send one HTML email through Resend. Never logs the API key. */
export async function sendResendMail(config: ResendConfig, message: ResendMessage): Promise<void> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: message.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      }),
      // Constant timeout signal (no setTimeout with request-derived data).
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = await readResponseTextLimited(res, 8 * 1024).catch(() => '');
      let reason = detail.slice(0, 300);
      try {
        const parsed = JSON.parse(detail) as { message?: string; name?: string };
        reason = parsed.message || parsed.name || reason;
      } catch {
        // plain text error
      }
      throw new ResendError(`Resend API failed (${res.status}): ${reason}`);
    }
    await res.body?.cancel().catch(() => undefined);
  } catch (e) {
    if (e instanceof ResendError) throw e;
    throw new ResendError(`Resend request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
