// Validate absolute redirect destinations before passing them to Hono/Response.
//
// Redirect builders in this codebase produce absolute http(s) URLs from site
// settings or signed storage credentials. Passing them through this helper
// guarantees that no `javascript:`, `data:` or control-character payload can
// ever reach a Location header, even if a downstream builder regresses.
export function safeRedirectUrl(raw: string): string {
  if (typeof raw !== 'string' || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw new Error('Unsafe redirect target');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Unsafe redirect target');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsafe redirect protocol');
  }
  return parsed.toString();
}
