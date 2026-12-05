import { GetSecretValueCommand, type SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SECRET_CACHE_TTL_MS } from '../services/webhooks/defaults.js';
import type { SecretResolver } from '../services/webhooks/notifiers/secrets.js';

/**
 * Resolves secrets from AWS Secrets Manager, caching values for a few minutes
 * so a warm Lambda does not call Secrets Manager on every webhook.
 * Names are prefixed (for example `hubhelper/`) to keep IAM grants narrow.
 */
export class SecretsManagerResolver implements SecretResolver {
  private readonly cache = new Map<string, { value: string; expiresAt: number }>();

  constructor(
    private readonly client: Pick<SecretsManagerClient, 'send'>,
    private readonly options: { prefix?: string; ttlMs?: number; now?: () => number } = {}
  ) {}

  async resolve(name: string): Promise<string> {
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache.get(name);
    if (cached && cached.expiresAt > now) return cached.value;

    const secretId = `${this.options.prefix ?? ''}${name}`;
    const result = await this.client.send(new GetSecretValueCommand({ SecretId: secretId }));
    if (!result.SecretString) {
      throw new Error(`Secret "${secretId}" has no string value`);
    }
    this.cache.set(name, {
      value: result.SecretString,
      expiresAt: now + (this.options.ttlMs ?? SECRET_CACHE_TTL_MS),
    });
    return result.SecretString;
  }
}
