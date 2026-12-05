import { z } from 'zod';

/** Environment the hosted Lambdas read; set by the SAM template. */
const hostedEnvSchema = z.object({
  /** Secrets Manager ID of the GitHub App webhook secret. */
  WEBHOOK_SECRET_ID: z.string().min(1),
  GITHUB_APP_ID: z.string().regex(/^\d+$/, 'must be the numeric App ID'),
  /** Secrets Manager ID of the GitHub App private key (PEM). */
  GITHUB_APP_PRIVATE_KEY_SECRET_ID: z.string().min(1),
  /** Alert routing config as YAML text (see config/alert-routing.example.yaml). */
  ALERT_ROUTING_YAML: z.string().min(1),
  /** Prefix applied to notifier secret names from the routing config. */
  NOTIFIER_SECRET_PREFIX: z.string().default('hubhelper/'),
  CONNECTIONS_TABLE: z.string().min(1),
  /**
   * Policy profile for the phase 2 compliance verdict, relative to the Lambda
   * package root. An empty value turns the verdict off.
   */
  COMPLIANCE_PROFILE: z.string().default('policies/branch-protection.yaml'),
  /** Table of handled delivery IDs; omit to de-duplicate per instance only. */
  DELIVERIES_TABLE: z.string().min(1).optional(),
  /** https://{api-id}.execute-api.{region}.amazonaws.com/{stage}; omit to disable the relay. */
  RELAY_ENDPOINT: z.string().url().optional(),
});

export type HostedConfig = z.infer<typeof hostedEnvSchema>;

export function readHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const result = hostedEnvSchema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Hosted receiver is misconfigured: ${fields.join('; ')}`);
  }
  return result.data;
}

/** Only the connection table is needed by the WebSocket route handlers. */
export function readConnectionsTable(env: NodeJS.ProcessEnv = process.env): string {
  const table = env.CONNECTIONS_TABLE;
  if (!table) throw new Error('Hosted relay is misconfigured: CONNECTIONS_TABLE is not set');
  return table;
}
