import {
  type ComplianceVerdictService,
  withComplianceVerdict,
} from '../services/webhooks/compliance-verdict.js';
import { HOSTED_VERDICT_TIMEOUT_MS } from '../services/webhooks/defaults.js';
import type { WebhookEventHandler } from '../services/webhooks/event-handler.js';
import type { NotificationDispatcher } from '../services/webhooks/notifiers/dispatcher.js';
import type { DeliveryResult } from '../services/webhooks/notifiers/types.js';
import {
  type DeliveryLedger,
  silentLogger,
  type WebhookLogger,
} from '../services/webhooks/types.js';
import type { RelayBroadcaster } from './relay-broadcaster.js';
import type { HttpApiEvent, HttpApiResult } from './types.js';

export interface ReceiverDependencies {
  handler: Pick<WebhookEventHandler, 'handle'> & Partial<Pick<WebhookEventHandler, 'forget'>>;
  dispatcher: Pick<NotificationDispatcher, 'dispatch'>;
  /** Optional phase 2 check that adds a compliance verdict to each alert. */
  verdict?: Pick<ComplianceVerdictService, 'check'>;
  /** Longest the verdict may hold up an alert. Default {@link HOSTED_VERDICT_TIMEOUT_MS}. */
  verdictTimeoutMs?: number;
  /** Optional: without a relay, the receiver only alerts. */
  relay?: Pick<RelayBroadcaster, 'broadcast'>;
  /** Optional: records handled deliveries so other instances skip redeliveries. */
  ledger?: Pick<DeliveryLedger, 'record'>;
  logger?: WebhookLogger;
}

function respond(statusCode: number, message: string): HttpApiResult {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  };
}

/**
 * The hosted webhook endpoint: verify and classify the delivery with the shared
 * core, alert Slack and Teams for owner changes, and relay monitored events to
 * local listeners.
 *
 * Accepted deliveries get 202 even when a notifier fails, because GitHub
 * redelivering would not fix a Slack or Teams outage; failures are logged.
 */
export function createReceiver(deps: ReceiverDependencies) {
  const logger = deps.logger ?? silentLogger;

  return async (event: HttpApiEvent): Promise<HttpApiResult> => {
    // HTTP APIs base64-encode bodies they consider binary; the signature is over the decoded bytes.
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body ?? '', 'base64')
      : (event.body ?? '');

    const outcome = await deps.handler.handle({ headers: event.headers ?? {}, rawBody });

    switch (outcome.status) {
      case 'rejected':
        return respond(outcome.reason === 'invalid signature' ? 401 : 400, outcome.reason);
      case 'ignored':
        return respond(202, `ignored: ${outcome.reason}`);
      case 'duplicate':
        return respond(202, 'duplicate delivery');
    }

    const { change } = outcome;
    const tasks: Promise<unknown>[] = [];
    let deliveries: DeliveryResult[] | undefined;

    if (outcome.status === 'alert') {
      tasks.push(
        withComplianceVerdict(
          outcome.alert,
          change,
          deps.verdict,
          deps.verdictTimeoutMs ?? HOSTED_VERDICT_TIMEOUT_MS
        )
          .then((alert) => deps.dispatcher.dispatch(alert))
          .then((results) => {
            deliveries = results;
            const failed = results.filter((r) => !r.ok).length;
            logger.info(
              `Alert ${outcome.alert.id} sent to ${results.length - failed}/${results.length} destinations`
            );
          })
      );
    }

    if (deps.relay) {
      tasks.push(
        deps.relay.broadcast({
          type: 'webhook',
          deliveryId: change.deliveryId,
          event: change.event,
          body: rawBody.toString(),
        })
      );
    }

    const settled = await Promise.allSettled(tasks);
    for (const result of settled) {
      if (result.status === 'rejected') {
        logger.warn(`Delivery ${change.deliveryId}: ${(result.reason as Error).message}`);
      }
    }

    // Only a delivery that reached someone counts as handled; when every
    // destination failed, a manual redelivery should try again.
    const handled =
      outcome.status !== 'alert' ||
      (deliveries !== undefined && (deliveries.length === 0 || deliveries.some((d) => d.ok)));
    if (handled) {
      await deps.ledger?.record(change.deliveryId).catch((error: Error) => {
        logger.warn(`Could not record delivery ${change.deliveryId}: ${error.message}`);
      });
    } else {
      deps.handler.forget?.(change.deliveryId);
    }

    return respond(202, outcome.status === 'alert' ? 'alerted' : 'logged');
  };
}
