import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';

/**
 * Verify a GitHub `X-Hub-Signature-256` header against the raw request body.
 *
 * The HMAC must be computed over the bytes GitHub sent: parsing and
 * re-serialising the JSON changes whitespace and key order and breaks the check.
 * Comparison is constant-time so the expected signature cannot be probed.
 *
 * @throws if the secret is empty, which would make every signature forgeable.
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: string | Buffer,
  signatureHeader: string | undefined
): boolean {
  if (!secret) {
    throw new Error('Webhook secret is empty; refusing to verify signatures without one.');
  }
  if (!signatureHeader?.startsWith(SIGNATURE_PREFIX)) {
    return false;
  }

  const received = Buffer.from(signatureHeader.slice(SIGNATURE_PREFIX.length), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();

  // A malformed hex string decodes to fewer bytes; timingSafeEqual needs equal lengths.
  if (received.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(received, expected);
}

/** Compute the header value GitHub would send; used by tests and the local relay. */
export function signWebhookBody(secret: string, rawBody: string | Buffer): string {
  return SIGNATURE_PREFIX + createHmac('sha256', secret).update(rawBody).digest('hex');
}
