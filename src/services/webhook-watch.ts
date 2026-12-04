import { WebhookReporter } from '../reporters/webhook-reporter.js';
import { type AuthConfig, createInstallationClientFactory } from './github-auth.js';
import { ComplianceVerdictService, withComplianceVerdict } from './webhooks/compliance-verdict.js';
import { WebhookEventHandler } from './webhooks/event-handler.js';
import { NotificationDispatcher } from './webhooks/notifiers/dispatcher.js';
import { loadAlertRouting } from './webhooks/notifiers/routing.js';
import { EnvSecretResolver } from './webhooks/notifiers/secrets.js';
import { OctokitMembershipClient, OwnerLookup } from './webhooks/owner-lookup.js';
import { RelayClient, type WebSocketFactory } from './webhooks/relay-client.js';
import { parseRelayUrl, presignRelayUrl } from './webhooks/relay-presigner.js';
import type { RelayMessage } from './webhooks/relay-protocol.js';
import type { AlertPolicy, HandleOutcome } from './webhooks/types.js';

export interface WebhookWatchConfig {
  /** wss:// URL of the hosted relay (the `RelayUrl` stack output). */
  relayUrl: string;
  /** GitHub credentials for the owner lookup. */
  authConfig: AuthConfig;
  /** Only report these organisations; empty means every organisation the relay sends. */
  organisations: string[];
  /** Overridden by `alert-on` in the routing file when one is given. */
  alertOn: AlertPolicy;
  /** Policy profile for a compliance verdict on each alert; off when unset. */
  complianceProfilePath?: string;
  /** Routing config path; when set, alerts are also sent to Slack and Teams. */
  notifyConfigPath?: string;
  verbose: boolean;
}

export interface WebhookWatchDependencies {
  reporter?: WebhookReporter;
  /** Override URL signing, e.g. in tests. */
  connectUrl?: () => Promise<string>;
  createSocket?: WebSocketFactory;
  /** Override the owner lookup's GitHub client factory, e.g. in tests. */
  ownerLookup?: OwnerLookup;
  /** Override the compliance check, e.g. in tests. */
  verdict?: ComplianceVerdictService;
}

/**
 * Local `watch --mode webhook`: listen on the relay and run each event through
 * the same core as the hosted receiver, printing alerts to the console and
 * optionally forwarding them to Slack and Teams.
 */
export class WebhookWatchRunner {
  private readonly reporter: WebhookReporter;
  private readonly organisations: Set<string>;
  private client?: RelayClient;
  private dispatcher?: NotificationDispatcher;
  private handler?: WebhookEventHandler;
  private verdict?: ComplianceVerdictService;
  private stopped = false;

  constructor(
    private readonly config: WebhookWatchConfig,
    private readonly deps: WebhookWatchDependencies = {}
  ) {
    // Fail fast on a bad URL before any network activity.
    parseRelayUrl(config.relayUrl);
    this.reporter = deps.reporter ?? new WebhookReporter(config.verbose);
    this.organisations = new Set(config.organisations.map((org) => org.toLowerCase()));
  }

  async start(): Promise<void> {
    let alertOn = this.config.alertOn;
    if (this.config.notifyConfigPath) {
      const routing = await loadAlertRouting(this.config.notifyConfigPath);
      alertOn = routing['alert-on'];
      this.dispatcher = new NotificationDispatcher({
        routing,
        secrets: new EnvSecretResolver(),
        logger: { info: () => {}, warn: (m) => this.reporter.printWarning(m) },
      });
    }

    const clientFor = createInstallationClientFactory(this.config.authConfig);
    const ownerLookup =
      this.deps.ownerLookup ?? new OwnerLookup(new OctokitMembershipClient(clientFor));
    if (this.config.complianceProfilePath) {
      this.verdict =
        this.deps.verdict ??
        new ComplianceVerdictService({
          clientFor,
          profilePath: this.config.complianceProfilePath,
        });
    }

    // The relay is reached over TLS with IAM authorisation and only carries
    // deliveries the hosted receiver has verified, so it is a trusted source.
    this.handler = new WebhookEventHandler({ ownerLookup, trustedSource: true, alertOn });

    this.reporter.printHeader(
      parseRelayUrl(this.config.relayUrl).url.host,
      this.config.organisations,
      alertOn,
      this.config.notifyConfigPath,
      this.config.complianceProfilePath
    );

    // Stopped (Ctrl-C) while the routing config was loading.
    if (this.stopped) return;
    this.client = new RelayClient({
      connectUrl: this.deps.connectUrl ?? (() => presignRelayUrl(this.config.relayUrl)),
      onMessage: async (message) => {
        await this.process(message);
      },
      onStatus: (status, detail) => this.reporter.printStatus(status, detail),
      createSocket: this.deps.createSocket,
      logger: { info: () => {}, warn: (m) => this.reporter.printWarning(m) },
    });
    await this.client.start();
  }

  stop(): void {
    this.stopped = true;
    this.client?.stop();
  }

  /** Handle one relayed delivery; exposed for tests. */
  async process(message: RelayMessage): Promise<HandleOutcome | undefined> {
    if (!this.handler) throw new Error('Runner has not been started');
    if (!this.wanted(message.body)) {
      this.reporter.printDebug(`Skipped delivery ${message.deliveryId}: organisation not watched`);
      return undefined;
    }

    const outcome = await this.handler.handle({
      headers: { 'x-github-event': message.event, 'x-github-delivery': message.deliveryId },
      rawBody: message.body,
    });

    if (outcome.status === 'alert') {
      // Locally there is no delivery deadline, so the check may take as long as it needs.
      const alert = await withComplianceVerdict(
        outcome.alert,
        outcome.change,
        this.verdict,
        30_000
      );
      const deliveries = this.dispatcher ? await this.dispatcher.dispatch(alert) : [];
      this.reporter.printAlert(alert, deliveries);
    } else if (outcome.status === 'logged') {
      this.reporter.printLogged(outcome.change, outcome.role);
    } else {
      const detail = 'reason' in outcome ? outcome.reason : outcome.status;
      this.reporter.printDebug(`Delivery ${message.deliveryId} ${outcome.status}: ${detail}`);
    }
    return outcome;
  }

  /** Cheap organisation filter before any GitHub API call. */
  private wanted(body: string): boolean {
    if (this.organisations.size === 0) return true;
    try {
      const login = (JSON.parse(body) as { organization?: { login?: unknown } }).organization
        ?.login;
      return typeof login === 'string' && this.organisations.has(login.toLowerCase());
    } catch {
      return false;
    }
  }
}
