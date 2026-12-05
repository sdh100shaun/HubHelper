import { buildProtectionAlert } from './alert-builder.js';
import { DELIVERY_DEDUPE_WINDOW } from './defaults.js';
import { parseProtectionEvent } from './event-parser.js';
import type { OwnerLookup } from './owner-lookup.js';
import { verifyWebhookSignature } from './signature.js';
import {
  type AlertPolicy,
  type DeliveryLedger,
  type HandleOutcome,
  type SenderRole,
  silentLogger,
  type WebhookLogger,
  type WebhookRequest,
} from './types.js';

export interface WebhookEventHandlerOptions {
  ownerLookup: OwnerLookup;
  /**
   * The GitHub App's webhook secret. Required unless `trustedSource` is set.
   */
  secret?: string;
  /**
   * Skip signature verification because an authenticated relay already did it.
   * Only the local WebSocket client may set this; a public endpoint never should.
   */
  trustedSource?: boolean;
  /** Which senders raise an alert. Default `owners`. */
  alertOn?: AlertPolicy;
  /** How many delivery IDs to remember for de-duplicating redeliveries. Default 1000. */
  dedupeWindow?: number;
  /**
   * Deliveries handled by any instance. The in-memory window only covers this
   * instance; the ledger catches redeliveries that reach another one.
   */
  ledger?: Pick<DeliveryLedger, 'seen'>;
  logger?: WebhookLogger;
  now?: () => Date;
}

/**
 * The shared event-handling core used by both the hosted receiver and the
 * local `watch --mode webhook` client: verify, parse, check the sender's role,
 * and decide whether the change is alerted or only logged.
 */
export class WebhookEventHandler {
  private readonly ownerLookup: OwnerLookup;
  private readonly secret?: string;
  private readonly trustedSource: boolean;
  private readonly alertOn: AlertPolicy;
  private readonly dedupeWindow: number;
  private readonly ledger?: Pick<DeliveryLedger, 'seen'>;
  private readonly logger: WebhookLogger;
  private readonly now: () => Date;
  private readonly seenDeliveries = new Set<string>();

  constructor(options: WebhookEventHandlerOptions) {
    if (!options.trustedSource && !options.secret) {
      throw new Error(
        'A webhook secret is required to verify deliveries (set GITHUB_WEBHOOK_SECRET).'
      );
    }
    this.ownerLookup = options.ownerLookup;
    this.secret = options.secret;
    this.trustedSource = options.trustedSource ?? false;
    this.alertOn = options.alertOn ?? 'owners';
    this.dedupeWindow = Math.max(1, options.dedupeWindow ?? DELIVERY_DEDUPE_WINDOW);
    this.ledger = options.ledger;
    this.logger = options.logger ?? silentLogger;
    this.now = options.now ?? (() => new Date());
  }

  async handle(request: WebhookRequest): Promise<HandleOutcome> {
    const eventName = header(request.headers, 'x-github-event');
    const deliveryId = header(request.headers, 'x-github-delivery');

    if (!this.trustedSource) {
      const signature = header(request.headers, 'x-hub-signature-256');
      if (!verifyWebhookSignature(this.secret as string, request.rawBody, signature)) {
        this.logger.warn(`Rejected delivery ${deliveryId ?? '(no id)'}: invalid signature`);
        return { status: 'rejected', reason: 'invalid signature' };
      }
    }

    if (!eventName || !deliveryId) {
      return { status: 'rejected', reason: 'missing X-GitHub-Event or X-GitHub-Delivery header' };
    }
    if (eventName === 'ping') {
      return { status: 'ignored', reason: 'ping' };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(request.rawBody.toString());
    } catch {
      return { status: 'rejected', reason: 'body is not valid JSON' };
    }

    const parsed = parseProtectionEvent(eventName, deliveryId, payload, this.now());
    if (!parsed.ok) {
      return { status: 'ignored', reason: parsed.reason };
    }

    // GitHub redelivers on failure and operators can redeliver by hand.
    if (!this.remember(deliveryId) || (await this.seenElsewhere(deliveryId))) {
      return { status: 'duplicate', deliveryId };
    }

    const { change } = parsed;
    const role = await this.ownerLookup.resolveRole(
      change.organisation,
      change.sender,
      change.installationId
    );

    if (!this.shouldAlert(role)) {
      this.logger.info(
        `Logged ${change.event}.${change.action} in ${change.repository ?? change.organisation} ` +
          `by ${change.sender.login} (${role})`
      );
      return { status: 'logged', change, role };
    }

    return { status: 'alert', change, role, alert: buildProtectionAlert(change, role) };
  }

  /**
   * Forget a delivery so a redelivery is handled again, e.g. because every
   * alert destination failed the first time.
   */
  forget(deliveryId: string): void {
    this.seenDeliveries.delete(deliveryId);
  }

  private async seenElsewhere(deliveryId: string): Promise<boolean> {
    if (!this.ledger) return false;
    try {
      return await this.ledger.seen(deliveryId);
    } catch (error) {
      // A missed duplicate costs one extra alert; a missed alert costs more.
      this.logger.warn(
        `Could not check delivery ${deliveryId} for duplicates: ${(error as Error).message}`
      );
      return false;
    }
  }

  private shouldAlert(role: SenderRole): boolean {
    if (this.alertOn === 'all') return true;
    // A failed lookup could hide an owner, so it errs towards alerting.
    return role === 'owner' || role === 'unknown';
  }

  private remember(deliveryId: string): boolean {
    if (this.seenDeliveries.has(deliveryId)) return false;
    this.seenDeliveries.add(deliveryId);
    if (this.seenDeliveries.size > this.dedupeWindow) {
      const oldest = this.seenDeliveries.values().next().value as string;
      this.seenDeliveries.delete(oldest);
    }
    return true;
  }
}

function header(headers: Record<string, string | undefined>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}
