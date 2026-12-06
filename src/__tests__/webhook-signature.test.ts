import { describe, expect, it } from '@jest/globals';
import { signWebhookBody, verifyWebhookSignature } from '../services/webhooks/signature.js';

const SECRET = "It's a Secret to Everybody";
const BODY = 'Hello, World!';
// Example from GitHub's "Validating webhook deliveries" documentation.
const GITHUB_DOC_SIGNATURE =
  'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';

describe('verifyWebhookSignature', () => {
  it('accepts the signature from GitHub documentation', () => {
    expect(verifyWebhookSignature(SECRET, BODY, GITHUB_DOC_SIGNATURE)).toBe(true);
  });

  it('accepts a Buffer body', () => {
    expect(verifyWebhookSignature(SECRET, Buffer.from(BODY), GITHUB_DOC_SIGNATURE)).toBe(true);
  });

  it('rejects a body that has been altered', () => {
    expect(verifyWebhookSignature(SECRET, `${BODY} `, GITHUB_DOC_SIGNATURE)).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verifyWebhookSignature('other', BODY, GITHUB_DOC_SIGNATURE)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifyWebhookSignature(SECRET, BODY, undefined)).toBe(false);
  });

  it('rejects the legacy sha1 header format', () => {
    expect(verifyWebhookSignature(SECRET, BODY, 'sha1=abcdef')).toBe(false);
  });

  it('rejects a truncated or malformed digest without throwing', () => {
    expect(verifyWebhookSignature(SECRET, BODY, 'sha256=757107ea')).toBe(false);
    expect(verifyWebhookSignature(SECRET, BODY, 'sha256=not-hex')).toBe(false);
  });

  it('refuses to verify with an empty secret', () => {
    expect(() => verifyWebhookSignature('', BODY, GITHUB_DOC_SIGNATURE)).toThrow(/secret is empty/);
  });
});

describe('signWebhookBody', () => {
  it('produces a header that verifies', () => {
    const header = signWebhookBody(SECRET, BODY);
    expect(header).toBe(GITHUB_DOC_SIGNATURE);
    expect(verifyWebhookSignature(SECRET, BODY, header)).toBe(true);
  });
});
