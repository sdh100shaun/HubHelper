/**
 * AWS Lambda entry points for hosted mode. Dependencies are built once per
 * cold start and reused while the execution environment stays warm.
 *
 * Deployed by infra/template.yaml; not part of the CLI.
 */

import { resolve } from 'node:path';
import { ApiGatewayManagementApiClient } from '@aws-sdk/client-apigatewaymanagementapi';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { createInstallationClientFactory } from '../services/github-auth.js';
import { ComplianceVerdictService } from '../services/webhooks/compliance-verdict.js';
import {
  HOSTED_NOTIFIER_BUDGET_MS,
  HOSTED_NOTIFIER_HTTP_TIMEOUT_MS,
  HOSTED_OWNER_LOOKUP_TIMEOUT_MS,
  HOSTED_VERDICT_TIMEOUT_MS,
} from '../services/webhooks/defaults.js';
import { WebhookEventHandler } from '../services/webhooks/event-handler.js';
import { NotificationDispatcher } from '../services/webhooks/notifiers/dispatcher.js';
import { parseAlertRouting } from '../services/webhooks/notifiers/routing.js';
import { OctokitMembershipClient, OwnerLookup } from '../services/webhooks/owner-lookup.js';
import type { WebhookLogger } from '../services/webhooks/types.js';
import { readConnectionsTable, readHostedConfig } from './config.js';
import { DynamoConnectionStore } from './connection-store.js';
import { DynamoDeliveryLedger } from './delivery-ledger.js';
import { createReceiver } from './receiver.js';
import { RelayBroadcaster } from './relay-broadcaster.js';
import { SecretsManagerResolver } from './secrets-manager-resolver.js';
import type { HttpApiEvent, HttpApiResult, WebSocketEvent, WebSocketResult } from './types.js';
import { createWebSocketHandlers } from './websocket-handlers.js';

/** Lambda sends stdout and stderr to CloudWatch Logs. */
const cloudWatchLogger: WebhookLogger = {
  info: (message) => process.stdout.write(`${message}\n`),
  warn: (message) => process.stderr.write(`${message}\n`),
};

type Receiver = (event: HttpApiEvent) => Promise<HttpApiResult>;

let receiverPromise: Promise<Receiver> | undefined;
let wsHandlers: ReturnType<typeof createWebSocketHandlers> | undefined;

export async function buildReceiver(env: NodeJS.ProcessEnv = process.env): Promise<Receiver> {
  const config = readHostedConfig(env);
  const secretsClient = new SecretsManagerClient({});
  // Infrastructure secrets are named in full; notifier secrets share a prefix.
  const infraSecrets = new SecretsManagerResolver(secretsClient);
  const notifierSecrets = new SecretsManagerResolver(secretsClient, {
    prefix: config.NOTIFIER_SECRET_PREFIX,
  });

  const [webhookSecret, privateKey] = await Promise.all([
    infraSecrets.resolve(config.WEBHOOK_SECRET_ID),
    infraSecrets.resolve(config.GITHUB_APP_PRIVATE_KEY_SECRET_ID),
  ]);

  const routing = parseAlertRouting(config.ALERT_ROUTING_YAML);
  const clientFor = createInstallationClientFactory({
    mode: 'app',
    appId: config.GITHUB_APP_ID,
    // Every monitored payload names its installation; this default is never used for them.
    installationId: env.GITHUB_APP_INSTALLATION_ID ?? '',
    privateKey,
  });

  const verdict = config.COMPLIANCE_PROFILE
    ? new ComplianceVerdictService({
        clientFor,
        profilePath: resolve(env.LAMBDA_TASK_ROOT ?? process.cwd(), config.COMPLIANCE_PROFILE),
      })
    : undefined;

  const dynamo = new DynamoDBClient({});
  const store = new DynamoConnectionStore(dynamo, config.CONNECTIONS_TABLE);
  const ledger = config.DELIVERIES_TABLE
    ? new DynamoDeliveryLedger(dynamo, config.DELIVERIES_TABLE)
    : undefined;
  const relay = config.RELAY_ENDPOINT
    ? new RelayBroadcaster(
        new ApiGatewayManagementApiClient({ endpoint: config.RELAY_ENDPOINT }),
        store,
        cloudWatchLogger
      )
    : undefined;

  return createReceiver({
    handler: new WebhookEventHandler({
      // GitHub waits 10 s for a response, so every network call here is bounded
      // (see defaults.ts); a slow lookup counts as unknown, which alerts.
      ownerLookup: new OwnerLookup(new OctokitMembershipClient(clientFor), {
        timeoutMs: HOSTED_OWNER_LOOKUP_TIMEOUT_MS,
      }),
      secret: webhookSecret,
      ledger,
      alertOn: routing['alert-on'],
      logger: cloudWatchLogger,
    }),
    dispatcher: new NotificationDispatcher({
      routing,
      secrets: notifierSecrets,
      // Shares GitHub's 10-second delivery timeout with the verdict (see defaults.ts).
      retry: { budgetMs: HOSTED_NOTIFIER_BUDGET_MS },
      httpTimeoutMs: HOSTED_NOTIFIER_HTTP_TIMEOUT_MS,
      logger: cloudWatchLogger,
    }),
    verdict,
    verdictTimeoutMs: HOSTED_VERDICT_TIMEOUT_MS,
    relay,
    ledger,
    logger: cloudWatchLogger,
  });
}

/** POST /webhook from GitHub. */
export async function webhookHandler(event: HttpApiEvent): Promise<HttpApiResult> {
  receiverPromise ??= buildReceiver();
  try {
    return await (await receiverPromise)(event);
  } catch (error) {
    // Let the next invocation rebuild after a failed cold start (e.g. a secret not yet created).
    receiverPromise = undefined;
    cloudWatchLogger.warn(`Webhook receiver failed: ${(error as Error).message}`);
    return { statusCode: 500, body: JSON.stringify({ message: 'internal error' }) };
  }
}

function handlers() {
  wsHandlers ??= createWebSocketHandlers(
    new DynamoConnectionStore(new DynamoDBClient({}), readConnectionsTable()),
    cloudWatchLogger
  );
  return wsHandlers;
}

export const connectHandler = (event: WebSocketEvent): Promise<WebSocketResult> =>
  handlers().connect(event);
export const disconnectHandler = (event: WebSocketEvent): Promise<WebSocketResult> =>
  handlers().disconnect(event);
export const messageHandler = (event: WebSocketEvent): Promise<WebSocketResult> =>
  handlers().message(event);
