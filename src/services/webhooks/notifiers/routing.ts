import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/** Secret names may be environment variable names or secrets-store names. */
const secretNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_+=.@/-]{1,256}$/, 'must be a secret or environment variable name');

const destinationSchema = z.object({
  type: z.enum(['slack', 'teams']),
  /** Name of the secret holding the webhook URL. URLs are never stored in this file. */
  'webhook-url-secret': secretNameSchema,
});

const routeSchema = z.object({
  /** Organisation logins, or `*` for organisations no other route matches. */
  organisations: z.array(z.string().min(1)).min(1),
  destinations: z.array(z.string().min(1)).min(1),
});

export const alertRoutingSchema = z
  .object({
    version: z.literal(1),
    'alert-on': z.enum(['owners', 'all']).default('owners'),
    destinations: z.record(z.string().min(1), destinationSchema),
    routes: z.array(routeSchema).min(1),
  })
  .superRefine((config, ctx) => {
    config.routes.forEach((route, index) => {
      for (const name of route.destinations) {
        if (!Object.hasOwn(config.destinations, name)) {
          ctx.addIssue({
            code: 'custom',
            path: ['routes', index, 'destinations'],
            message: `unknown destination "${name}"`,
          });
        }
      }
    });
  });

export type AlertRoutingConfig = z.infer<typeof alertRoutingSchema>;
export type DestinationConfig = z.infer<typeof destinationSchema>;

const WILDCARD = '*';

/** Parse and validate routing config from YAML text. */
export function parseAlertRouting(yamlText: string): AlertRoutingConfig {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (error) {
    throw new Error(`Alert routing config is not valid YAML: ${(error as Error).message}`);
  }
  const result = alertRoutingSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid alert routing config: ${details}`);
  }
  return result.data;
}

export async function loadAlertRouting(filePath: string): Promise<AlertRoutingConfig> {
  return parseAlertRouting(await readFile(filePath, 'utf8'));
}

/**
 * Destination names for an organisation: every route that names it, or the
 * wildcard routes when none does. Matching ignores case, as GitHub logins do.
 */
export function destinationsFor(config: AlertRoutingConfig, organisation: string): string[] {
  const org = organisation.toLowerCase();
  const named = config.routes.filter((route) =>
    route.organisations.some((entry) => entry.toLowerCase() === org)
  );
  const routes =
    named.length > 0
      ? named
      : config.routes.filter((route) => route.organisations.includes(WILDCARD));
  return [...new Set(routes.flatMap((route) => route.destinations))];
}
