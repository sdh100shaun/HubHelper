import { describe, expect, it, jest } from '@jest/globals';
import { NotificationDispatcher, redact } from '../services/webhooks/notifiers/dispatcher.js';
import type { FetchLike } from '../services/webhooks/notifiers/http.js';
import { NotifierHttpError } from '../services/webhooks/notifiers/retry.js';
import {
  destinationsFor,
  loadAlertRouting,
  parseAlertRouting,
} from '../services/webhooks/notifiers/routing.js';
import { EnvSecretResolver } from '../services/webhooks/notifiers/secrets.js';
import type { AlertNotifier } from '../services/webhooks/notifiers/types.js';
import type { WebhookLogger } from '../services/webhooks/types.js';
import { sampleAlert } from './helpers/webhook-alerts.js';

const ROUTING_YAML = `
version: 1
destinations:
  sec-slack:
    type: slack
    webhook-url-secret: SLACK_URL
  sec-teams:
    type: teams
    webhook-url-secret: TEAMS_URL
  labs-slack:
    type: slack
    webhook-url-secret: LABS_SLACK_URL
routes:
  - organisations: [Example-Org]
    destinations: [sec-slack, sec-teams]
  - organisations: [example-org, labs]
    destinations: [labs-slack, sec-slack]
  - organisations: ["*"]
    destinations: [sec-slack]
`;

const ENV = {
  SLACK_URL: 'https://hooks.slack.com/services/a',
  TEAMS_URL: 'https://teams.example/workflow',
  LABS_SLACK_URL: 'https://hooks.slack.com/services/b',
};

describe('parseAlertRouting', () => {
  it('applies defaults and keeps destinations', () => {
    const config = parseAlertRouting(ROUTING_YAML);
    expect(config['alert-on']).toBe('owners');
    expect(Object.keys(config.destinations)).toEqual(['sec-slack', 'sec-teams', 'labs-slack']);
  });

  it('rejects routes to unknown destinations', () => {
    const yaml = `version: 1
destinations:
  a: { type: slack, webhook-url-secret: A }
routes:
  - organisations: [x]
    destinations: [a, b]
`;
    expect(() => parseAlertRouting(yaml)).toThrow(
      'Invalid alert routing config: routes.0.destinations: unknown destination "b"'
    );
  });

  it('rejects unsupported channels and bad secret names', () => {
    const yaml = `version: 1
destinations:
  a: { type: email, webhook-url-secret: "has spaces" }
routes:
  - organisations: [x]
    destinations: [a]
`;
    expect(() => parseAlertRouting(yaml)).toThrow(/destinations\.a\.type/);
  });

  it('rejects destination names that are only inherited object properties', () => {
    const yaml = `version: 1
destinations:
  a: { type: slack, webhook-url-secret: A }
routes:
  - organisations: ["*"]
    destinations: [toString]
`;
    expect(() => parseAlertRouting(yaml)).toThrow('unknown destination "toString"');
  });

  it('rejects invalid YAML and missing sections', () => {
    expect(() => parseAlertRouting('version: [1')).toThrow(/not valid YAML/);
    expect(() => parseAlertRouting('')).toThrow(/\(root\)/);
  });

  it('loads the bundled example file', async () => {
    const config = await loadAlertRouting('config/alert-routing.example.yaml');
    expect(destinationsFor(config, 'example-org')).toEqual(['security-slack', 'security-teams']);
    expect(destinationsFor(config, 'other')).toEqual(['security-slack']);
  });
});

describe('destinationsFor', () => {
  const config = parseAlertRouting(ROUTING_YAML);

  it('merges every matching route, case-insensitively, without duplicates', () => {
    expect(destinationsFor(config, 'EXAMPLE-ORG')).toEqual([
      'sec-slack',
      'sec-teams',
      'labs-slack',
    ]);
  });

  it('falls back to wildcard routes', () => {
    expect(destinationsFor(config, 'unlisted')).toEqual(['sec-slack']);
  });

  it('returns nothing when no route matches and there is no wildcard', () => {
    const noWildcard = parseAlertRouting(ROUTING_YAML.replace('["*"]', '[other]'));
    expect(destinationsFor(noWildcard, 'unlisted')).toEqual([]);
  });
});

describe('EnvSecretResolver', () => {
  it('reads from the environment', async () => {
    await expect(new EnvSecretResolver({ A: 'x' }).resolve('A')).resolves.toBe('x');
  });

  it('fails clearly when a secret is missing', async () => {
    await expect(new EnvSecretResolver({}).resolve('A')).rejects.toThrow(
      'Secret "A" is not set in the environment'
    );
  });

  it('defaults to process.env', async () => {
    process.env.HUBHELPER_TEST_SECRET = 'y';
    try {
      await expect(new EnvSecretResolver().resolve('HUBHELPER_TEST_SECRET')).resolves.toBe('y');
    } finally {
      delete process.env.HUBHELPER_TEST_SECRET;
    }
  });
});

describe('NotificationDispatcher', () => {
  const noSleep = async () => {};

  function setup(fetchImpl: FetchLike, env: Record<string, string> = ENV) {
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML),
      secrets: new EnvSecretResolver(env),
      retry: { sleep: noSleep },
      logger,
      fetchImpl,
    });
    return { dispatcher, logger };
  }

  it('sends to every routed destination', async () => {
    const fetchImpl = jest.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const { dispatcher } = setup(fetchImpl);
    const results = await dispatcher.dispatch(sampleAlert());
    expect(results).toEqual([
      { destination: 'sec-slack', channel: 'slack', ok: true },
      { destination: 'sec-teams', channel: 'teams', ok: true },
      { destination: 'labs-slack', channel: 'slack', ok: true },
    ]);
    expect(fetchImpl.mock.calls.map((call) => call[0]).sort()).toEqual(
      [ENV.LABS_SLACK_URL, ENV.SLACK_URL, ENV.TEAMS_URL].sort()
    );
  });

  it('keeps delivering to other channels when one fails', async () => {
    const fetchImpl = jest.fn<FetchLike>(async (url) =>
      url === ENV.TEAMS_URL ? { ok: false, status: 500 } : { ok: true, status: 200 }
    );
    const { dispatcher, logger } = setup(fetchImpl);
    const results = await dispatcher.dispatch(sampleAlert());
    expect(results.find((r) => r.destination === 'sec-teams')).toEqual({
      destination: 'sec-teams',
      channel: 'teams',
      ok: false,
      error: 'Teams webhook responded with HTTP 500',
    });
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    // Three attempts for the failing destination, one each for the others.
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(logger.warn).toHaveBeenCalledWith(
      'Alert delivery-1 not delivered to sec-teams (teams): Teams webhook responded with HTTP 500'
    );
  });

  it('reports a missing secret and retries the lookup on the next alert', async () => {
    const env: Record<string, string> = { SLACK_URL: ENV.SLACK_URL };
    const fetchImpl = jest.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const { dispatcher } = setup(fetchImpl, env);
    const alert = sampleAlert({ organisation: 'unlisted' });
    await expect(dispatcher.dispatch(alert)).resolves.toEqual([
      { destination: 'sec-slack', channel: 'slack', ok: true },
    ]);

    const first = await dispatcher.dispatch(sampleAlert({ organisation: 'labs' }));
    expect(first.find((r) => r.destination === 'labs-slack')?.error).toBe(
      'Secret "LABS_SLACK_URL" is not set in the environment'
    );
    env.LABS_SLACK_URL = ENV.LABS_SLACK_URL;
    const second = await dispatcher.dispatch(sampleAlert({ organisation: 'labs' }));
    expect(second.every((r) => r.ok)).toBe(true);
  });

  it('reads the webhook URL on every delivery, so a rotated URL takes effect', async () => {
    const secrets = { resolve: jest.fn(async (_name: string) => ENV.SLACK_URL) };
    const send = jest.fn(async () => {});
    const createNotifier = jest.fn(
      (name: string): AlertNotifier => ({ channel: 'slack', destination: name, send })
    );
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML),
      secrets,
      createNotifier,
    });
    await dispatcher.dispatch(sampleAlert({ organisation: 'unlisted' }));
    await dispatcher.dispatch(sampleAlert({ organisation: 'unlisted' }));
    expect(createNotifier).toHaveBeenCalledTimes(2);
    expect(secrets.resolve).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('applies its HTTP timeout to each request and to the retry budget', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    const fetchImpl = jest.fn<FetchLike>(async () => ({ ok: false, status: 500 }));
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML),
      secrets: new EnvSecretResolver(ENV),
      // 100 ms delay + 950 ms attempt overruns a 1 s budget, so nothing is retried.
      retry: { sleep: noSleep, baseDelayMs: 100, budgetMs: 1000 },
      httpTimeoutMs: 950,
      fetchImpl,
    });
    try {
      await dispatcher.dispatch(sampleAlert());
      expect(timeout).toHaveBeenCalledWith(950);
      expect(fetchImpl).toHaveBeenCalledTimes(3); // one attempt per destination
    } finally {
      timeout.mockRestore();
    }
  });

  it('never logs or returns the secret webhook URL from an error', async () => {
    const leakyUrl = 'https://hooks.slack.com/services/T/B/secret-token';
    const fetchImpl = jest.fn<FetchLike>(async (url) => {
      throw new TypeError(`Failed to parse URL from ${url}`);
    });
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML),
      secrets: new EnvSecretResolver({ ...ENV, SLACK_URL: leakyUrl }),
      retry: { attempts: 1 },
      logger,
      fetchImpl,
    });
    const results = await dispatcher.dispatch(sampleAlert({ organisation: 'unlisted' }));
    expect(results[0].error).toBe('Failed to parse URL from [webhook URL]');
    const logged = JSON.stringify((logger.warn as jest.Mock).mock.calls);
    expect(logged).not.toContain('secret-token');
  });

  it('leaves messages alone when no URL is known', () => {
    expect(redact('Secret "X" is not set', undefined)).toBe('Secret "X" is not set');
  });

  it('warns when an organisation has no destinations', async () => {
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML.replace('["*"]', '[other]')),
      secrets: new EnvSecretResolver(ENV),
      logger,
    });
    await expect(dispatcher.dispatch(sampleAlert({ organisation: 'nobody' }))).resolves.toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith('No alert destinations are routed for nobody');
  });

  it('reports a destination whose notifier rejects the alert', async () => {
    const dispatcher = new NotificationDispatcher({
      routing: parseAlertRouting(ROUTING_YAML),
      secrets: new EnvSecretResolver(ENV),
      retry: { attempts: 1 },
      createNotifier: (name) => ({
        channel: 'slack',
        destination: name,
        send: async () => {
          throw new NotifierHttpError('Slack', 400);
        },
      }),
    });
    const [result] = await dispatcher.dispatch(sampleAlert({ organisation: 'unlisted' }));
    expect(result.ok).toBe(false);
  });
});
