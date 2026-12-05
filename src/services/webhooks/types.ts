/**
 * Types for webhook-driven organisation monitoring (`watch --mode webhook`).
 *
 * GitHub App webhooks for branch protection and ruleset changes are verified,
 * normalised into a {@link ProtectionChange}, checked against the sender's
 * organisation role and, when they warrant it, turned into a {@link ProtectionAlert}.
 *
 * @module services/webhooks/types
 */

/** Webhook events the monitor subscribes to. */
export const MONITORED_EVENTS = [
  'branch_protection_rule',
  'repository_ruleset',
  'branch_protection_configuration',
] as const;

export type MonitoredEventName = (typeof MONITORED_EVENTS)[number];

export function isMonitoredEvent(name: string): name is MonitoredEventName {
  return (MONITORED_EVENTS as readonly string[]).includes(name);
}

/** What was changed: a classic rule, a ruleset, or protection as a whole. */
export type ProtectionTarget =
  | { kind: 'branch-protection-rule'; name: string; id?: number }
  | {
      kind: 'ruleset';
      name: string;
      id: number;
      /** Rulesets can belong to one repository or to the whole organisation. */
      scope: 'repository' | 'organization';
      enforcement?: string;
      htmlUrl?: string;
    }
  | { kind: 'branch-protection-configuration' };

export interface ChangeSender {
  login: string;
  /** GitHub account type, e.g. `User` or `Bot`. */
  type: string;
  htmlUrl?: string;
}

/** A branch protection or ruleset change, normalised from any monitored event. */
export interface ProtectionChange {
  deliveryId: string;
  event: MonitoredEventName;
  action: string;
  organisation: string;
  /** `owner/name`; absent for organisation-level rulesets. */
  repository?: string;
  repositoryUrl?: string;
  target: ProtectionTarget;
  sender: ChangeSender;
  /** GitHub App installation that delivered the event (one per organisation). */
  installationId?: number;
  /** ISO timestamp of the change, or of receipt when the payload has none. */
  occurredAt: string;
  /** Top-level fields reported as changed on `edited` actions. */
  changedFields: string[];
}

/**
 * The sender's standing in the organisation.
 * `owner` maps to the membership API's `admin` role.
 */
export type SenderRole = 'owner' | 'member' | 'non-member' | 'bot' | 'unknown';

export type AlertSeverity = 'high' | 'medium';

export interface ComplianceFinding {
  controlId: string;
  severity: string;
  description: string;
}

/** Phase 2: whether the repository still meets policy after the change. */
export interface ComplianceVerdict {
  status: 'compliant' | 'non-compliant' | 'not-assessed';
  /** Why the verdict is not-assessed. */
  reason?: string;
  findings: ComplianceFinding[];
}

/** Channel-neutral alert; notifiers render it for Slack, Teams or the console. */
export interface ProtectionAlert {
  /** The webhook delivery ID, so redeliveries can be recognised downstream. */
  id: string;
  severity: AlertSeverity;
  title: string;
  summary: string;
  organisation: string;
  repository?: string;
  targetLabel: string;
  action: string;
  actor: string;
  actorRole: SenderRole;
  occurredAt: string;
  changedFields: string[];
  links: {
    /** The setting that changed (branch settings page or ruleset). */
    setting?: string;
    /** The organisation audit log, filtered to the actor. */
    auditLog: string;
  };
  /** Added when a compliance profile is configured. */
  compliance?: ComplianceVerdict;
}

/** Which senders raise an alert; everyone else is logged only. */
export type AlertPolicy = 'owners' | 'all';

export type HandleOutcome =
  | { status: 'rejected'; reason: string }
  | { status: 'ignored'; reason: string }
  | { status: 'duplicate'; deliveryId: string }
  | { status: 'logged'; change: ProtectionChange; role: SenderRole }
  | { status: 'alert'; change: ProtectionChange; role: SenderRole; alert: ProtectionAlert };

/**
 * A record of deliveries already handled, shared by every receiver instance,
 * so a redelivery handled by another instance is still recognised.
 */
export interface DeliveryLedger {
  /** Whether this delivery was handled successfully before. */
  seen(deliveryId: string): Promise<boolean>;
  /** Mark a delivery as handled. */
  record(deliveryId: string): Promise<void>;
}

/** A webhook request as received over HTTP or forwarded by the relay. */
export interface WebhookRequest {
  /** Header names are matched case-insensitively. */
  headers: Record<string, string | undefined>;
  /** The exact bytes GitHub sent; signatures are computed over these, not re-serialised JSON. */
  rawBody: string | Buffer;
}

/** Minimal logger so the core stays silent unless a caller wires output up. */
export interface WebhookLogger {
  info(message: string): void;
  warn(message: string): void;
}

export const silentLogger: WebhookLogger = {
  info: () => {},
  warn: () => {},
};
