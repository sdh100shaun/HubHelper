import { NOTIFIER_HTTP_TIMEOUT_MS } from '../defaults.js';
import type { ProtectionAlert, WebhookLogger } from '../types.js';
import { silentLogger } from '../types.js';
import type { FetchLike } from './http.js';
import { type RetryOptions, withRetry } from './retry.js';
import { type AlertRoutingConfig, type DestinationConfig, destinationsFor } from './routing.js';
import type { SecretResolver } from './secrets.js';
import { SlackNotifier } from './slack-notifier.js';
import { TeamsNotifier } from './teams-notifier.js';
import type { AlertNotifier, DeliveryResult } from './types.js';

export interface NotificationDispatcherOptions {
  routing: AlertRoutingConfig;
  secrets: SecretResolver;
  retry?: RetryOptions;
  logger?: WebhookLogger;
  fetchImpl?: FetchLike;
  /** Timeout for one request to Slack or Teams. Default {@link NOTIFIER_HTTP_TIMEOUT_MS}. */
  httpTimeoutMs?: number;
  /** Override notifier construction, e.g. in tests or to add a channel. */
  createNotifier?: (name: string, config: DestinationConfig, url: string) => AlertNotifier;
}

/**
 * Routes each alert to its organisation's destinations and sends to all of
 * them in parallel. A failing destination is retried, then logged; it never
 * stops the others.
 */
export class NotificationDispatcher {
  private readonly notifiers = new Map<string, Promise<AlertNotifier>>();
  private readonly logger: WebhookLogger;

  private readonly httpTimeoutMs: number;

  constructor(private readonly options: NotificationDispatcherOptions) {
    this.logger = options.logger ?? silentLogger;
    this.httpTimeoutMs = options.httpTimeoutMs ?? NOTIFIER_HTTP_TIMEOUT_MS;
  }

  async dispatch(alert: ProtectionAlert): Promise<DeliveryResult[]> {
    const names = destinationsFor(this.options.routing, alert.organisation);
    if (names.length === 0) {
      this.logger.warn(`No alert destinations are routed for ${alert.organisation}`);
      return [];
    }
    return Promise.all(names.map((name) => this.deliver(name, alert)));
  }

  private async deliver(name: string, alert: ProtectionAlert): Promise<DeliveryResult> {
    const channel = this.options.routing.destinations[name].type;
    try {
      const notifier = await this.notifierFor(name);
      await withRetry(() => notifier.send(alert), {
        attemptTimeoutMs: this.httpTimeoutMs,
        ...this.options.retry,
      });
      return { destination: name, channel, ok: true };
    } catch (error) {
      const message = (error as Error).message;
      this.logger.warn(`Alert ${alert.id} not delivered to ${name} (${channel}): ${message}`);
      return { destination: name, channel, ok: false, error: message };
    }
  }

  /** Notifiers are built once per destination; a failed secret lookup is retried next time. */
  private notifierFor(name: string): Promise<AlertNotifier> {
    let notifier = this.notifiers.get(name);
    if (!notifier) {
      notifier = this.buildNotifier(name);
      this.notifiers.set(name, notifier);
      notifier.catch(() => this.notifiers.delete(name));
    }
    return notifier;
  }

  private async buildNotifier(name: string): Promise<AlertNotifier> {
    const config = this.options.routing.destinations[name];
    const url = await this.options.secrets.resolve(config['webhook-url-secret']);
    if (this.options.createNotifier) {
      return this.options.createNotifier(name, config, url);
    }
    return config.type === 'slack'
      ? new SlackNotifier(name, url, this.options.fetchImpl, this.httpTimeoutMs)
      : new TeamsNotifier(name, url, this.options.fetchImpl, this.httpTimeoutMs);
  }
}
