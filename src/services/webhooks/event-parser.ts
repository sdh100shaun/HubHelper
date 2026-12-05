import { z } from 'zod';
import {
  isMonitoredEvent,
  type MonitoredEventName,
  type ProtectionChange,
  type ProtectionTarget,
} from './types.js';

/**
 * Payload schemas cover only the fields the monitor reads. Unknown fields are
 * stripped, so GitHub adding fields never breaks parsing.
 */
const accountSchema = z.object({
  login: z.string().min(1),
  type: z.string().default('User'),
  html_url: z.string().optional(),
});

const repositorySchema = z.object({
  full_name: z.string().min(1),
  html_url: z.string().optional(),
});

const commonSchema = z.object({
  action: z.string().min(1),
  // Absent when the repository belongs to a user account: nothing to monitor then.
  organization: z.object({ login: z.string().min(1) }).optional(),
  repository: repositorySchema.optional(),
  sender: accountSchema,
  installation: z.object({ id: z.number().int() }).optional(),
  changes: z.record(z.string(), z.unknown()).optional(),
});

const branchProtectionRuleSchema = commonSchema.extend({
  rule: z.object({
    id: z.number().int().optional(),
    name: z.string().min(1),
    updated_at: z.string().optional(),
  }),
});

const rulesetSchema = commonSchema.extend({
  repository_ruleset: z.object({
    id: z.number().int(),
    name: z.string().min(1),
    source_type: z.string().optional(),
    enforcement: z.string().optional(),
    updated_at: z.string().optional(),
    _links: z.object({ html: z.object({ href: z.string() }).optional() }).optional(),
  }),
});

type CommonPayload = z.infer<typeof commonSchema>;

export type ParseResult = { ok: true; change: ProtectionChange } | { ok: false; reason: string };

/**
 * Turn a webhook payload into a {@link ProtectionChange}.
 *
 * Returns a reason instead of throwing for anything that is not a monitored
 * organisation change, so callers can log and acknowledge it.
 */
export function parseProtectionEvent(
  eventName: string,
  deliveryId: string,
  payload: unknown,
  receivedAt: Date = new Date()
): ParseResult {
  if (!isMonitoredEvent(eventName)) {
    return { ok: false, reason: `event "${eventName}" is not monitored` };
  }

  const parsed = schemaFor(eventName).safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason: `malformed ${eventName} payload at "${issue?.path.join('.') ?? ''}"`,
    };
  }

  const data = parsed.data;
  if (!data.organization) {
    return { ok: false, reason: 'event is not from an organisation' };
  }

  const { target, updatedAt } = targetFor(eventName, data);

  return {
    ok: true,
    change: {
      deliveryId,
      event: eventName,
      action: data.action,
      organisation: data.organization.login,
      repository: data.repository?.full_name,
      repositoryUrl: data.repository?.html_url,
      target,
      sender: {
        login: data.sender.login,
        type: data.sender.type,
        htmlUrl: data.sender.html_url,
      },
      installationId: data.installation?.id,
      occurredAt: validIso(updatedAt) ?? receivedAt.toISOString(),
      changedFields: data.changes ? Object.keys(data.changes).sort() : [],
    },
  };
}

function schemaFor(eventName: MonitoredEventName) {
  switch (eventName) {
    case 'branch_protection_rule':
      return branchProtectionRuleSchema;
    case 'repository_ruleset':
      return rulesetSchema;
    case 'branch_protection_configuration':
      return commonSchema.extend({ repository: repositorySchema });
  }
}

function targetFor(
  eventName: MonitoredEventName,
  data: CommonPayload
): { target: ProtectionTarget; updatedAt?: string } {
  if (eventName === 'branch_protection_rule') {
    const { rule } = data as z.infer<typeof branchProtectionRuleSchema>;
    return {
      target: { kind: 'branch-protection-rule', name: rule.name, id: rule.id },
      updatedAt: rule.updated_at,
    };
  }

  if (eventName === 'repository_ruleset') {
    const ruleset = (data as z.infer<typeof rulesetSchema>).repository_ruleset;
    // Organisation rulesets arrive without a repository and with source_type "Organization".
    const scope =
      ruleset.source_type === 'Organization' || !data.repository ? 'organization' : 'repository';
    return {
      target: {
        kind: 'ruleset',
        name: ruleset.name,
        id: ruleset.id,
        scope,
        enforcement: ruleset.enforcement,
        htmlUrl: ruleset._links?.html?.href,
      },
      updatedAt: ruleset.updated_at,
    };
  }

  return { target: { kind: 'branch-protection-configuration' } };
}

function validIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}
