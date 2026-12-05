import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { WebhookReporter } from '../reporters/webhook-reporter.js';
import { WebhookWatchRunner } from '../services/webhook-watch.js';
import { OwnerLookup } from '../services/webhooks/owner-lookup.js';
import { FakeSocket, relayFixtureMessage as message } from './helpers/relay-fakes.js';
import { sampleAlert, sampleChange } from './helpers/webhook-alerts.js';

const RELAY_URL = 'wss://abc123.execute-api.eu-west-2.amazonaws.com/prod';

describe('WebhookWatchRunner', () => {
  let log: ReturnType<typeof jest.spyOn>;
  let warn: ReturnType<typeof jest.spyOn>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
    globalThis.fetch = originalFetch;
    delete process.env.HUBHELPER_SLACK_SECURITY_WEBHOOK_URL;
    delete process.env.HUBHELPER_TEAMS_SECURITY_WEBHOOK_URL;
  });

  const output = () => log.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');

  async function started(
    config: Partial<ConstructorParameters<typeof WebhookWatchRunner>[0]> = {},
    getRole = jest.fn(async (_org: string, login: string) =>
      login === 'owner-user' ? ('admin' as const) : ('member' as const)
    )
  ) {
    const sockets: FakeSocket[] = [];
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        verbose: true,
        ...config,
      },
      {
        connectUrl: async () => `${RELAY_URL}?signed=1`,
        createSocket: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        ownerLookup: new OwnerLookup({ getRole }),
      }
    );
    const done = runner.start();
    // Wait until it has loaded its config and opened the relay socket.
    while (sockets.length === 0) await new Promise((resolve) => setImmediate(resolve));
    return { runner, done, sockets, getRole };
  }

  it('rejects a relay URL that is not API Gateway before connecting', () => {
    expect(
      () =>
        new WebhookWatchRunner({
          relayUrl: 'wss://example.com',
          authConfig: { mode: 'pat', token: 'x' },
          organisations: [],
          alertOn: 'owners',
          verbose: false,
        })
    ).toThrow(/API Gateway/);
  });

  it('refuses to process before it has started', async () => {
    const runner = new WebhookWatchRunner({
      relayUrl: RELAY_URL,
      authConfig: { mode: 'pat', token: 'x' },
      organisations: [],
      alertOn: 'owners',
      verbose: false,
    });
    await expect(
      runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted'))
    ).rejects.toThrow(/not been started/);
  });

  it('prints the header and connection status, and stops cleanly', async () => {
    const { runner, done, sockets } = await started();
    sockets[0].onopen?.({});
    expect(output()).toContain('HubHelper — Webhook Org Monitor');
    expect(output()).toContain('Relay: abc123.execute-api.eu-west-2.amazonaws.com');
    expect(output()).toContain('Connected to relay');
    runner.stop();
    await expect(done).resolves.toBeUndefined();
  });

  it('handles deliveries that arrive on the relay socket', async () => {
    const { runner, sockets } = await started();
    sockets[0].onmessage?.({
      data: JSON.stringify(message('branch_protection_rule', 'branch-protection-rule-deleted')),
    });
    while (!output().includes('ALERT')) await new Promise((resolve) => setImmediate(resolve));
    expect(output()).toContain('Branch protection rule "main" deleted in example-org/api');
    runner.stop();
  });

  it('warns when a relayed delivery cannot be handled', async () => {
    const { runner, sockets } = await started();
    jest.spyOn(runner, 'process').mockRejectedValueOnce(new Error('boom'));
    sockets[0].onmessage?.({
      data: JSON.stringify(
        message('branch_protection_rule', 'branch-protection-rule-deleted', 'd-9')
      ),
    });
    while (warn.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve));
    expect(String(warn.mock.calls[0][0])).toContain('Failed to handle delivery d-9: boom');
    runner.stop();
  });

  it('signs the relay URL with AWS credentials by default', async () => {
    const saved = { ...process.env };
    process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
    const urls: string[] = [];
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        verbose: false,
      },
      {
        createSocket: (url) => {
          urls.push(url);
          return new FakeSocket(url);
        },
        ownerLookup: new OwnerLookup({ getRole: async () => 'member' }),
      }
    );
    try {
      const done = runner.start();
      while (urls.length === 0) await new Promise((resolve) => setImmediate(resolve));
      expect(urls[0]).toContain('X-Amz-Signature=');
      runner.stop();
      await done;
    } finally {
      process.env = saved;
    }
  });

  it('prints owner changes as alerts and member changes as logged lines', async () => {
    const { runner } = await started();
    const alert = await runner.process(
      message('branch_protection_rule', 'branch-protection-rule-deleted')
    );
    expect(alert?.status).toBe('alert');
    const logged = await runner.process(
      message('branch_protection_rule', 'branch-protection-rule-edited')
    );
    expect(logged?.status).toBe('logged');
    expect(output()).toContain(
      'ALERT high Branch protection rule "main" deleted in example-org/api'
    );
    expect(output()).toContain(
      'logged branch_protection_rule.edited in example-org/api by member-user'
    );
    runner.stop();
  });

  it('reports ignored and duplicate deliveries in verbose output', async () => {
    const { runner } = await started();
    await runner.process(message('push', 'branch-protection-rule-deleted', 'p'));
    await runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted', 'd'));
    await runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted', 'd'));
    expect(output()).toContain('Delivery p ignored: event "push" is not monitored');
    expect(output()).toContain('Delivery d duplicate: duplicate');
    runner.stop();
  });

  it('filters organisations before looking anything up', async () => {
    const { runner, getRole } = await started({ organisations: ['Second-Org'] });
    await expect(
      runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted'))
    ).resolves.toBeUndefined();
    expect(getRole).not.toHaveBeenCalled();
    const kept = await runner.process(
      message('branch_protection_configuration', 'branch-protection-configuration-disabled')
    );
    expect(kept?.status).toBe('alert');
    await expect(
      runner.process({ type: 'webhook', deliveryId: 'x', event: 'e', body: 'not json' })
    ).resolves.toBeUndefined();
    runner.stop();
  });

  it('adds a compliance verdict when a profile is configured', async () => {
    const check = jest.fn(async () => ({ status: 'compliant' as const, findings: [] }));
    const sockets: FakeSocket[] = [];
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        complianceProfilePath: 'policies/branch-protection.yaml',
        verbose: false,
      },
      {
        connectUrl: async () => RELAY_URL,
        createSocket: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        ownerLookup: new OwnerLookup({ getRole: async () => 'admin' }),
        verdict: { check } as never,
      }
    );
    const done = runner.start();
    while (sockets.length === 0) await new Promise((resolve) => setImmediate(resolve));
    await runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted'));
    expect(check).toHaveBeenCalledTimes(1);
    expect(output()).toContain('Compliance check: policies/branch-protection.yaml');
    expect(output()).toContain('Compliant: the repository still meets policy');
    runner.stop();
    await done;
  });

  it('builds its own compliance service from the profile path', async () => {
    const sockets: FakeSocket[] = [];
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        complianceProfilePath: 'policies/branch-protection.yaml',
        verbose: false,
      },
      {
        connectUrl: async () => RELAY_URL,
        createSocket: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      }
    );
    const done = runner.start();
    while (sockets.length === 0) await new Promise((resolve) => setImmediate(resolve));
    runner.stop();
    await done;
  });

  it('alerts on every sender with alertOn all', async () => {
    const { runner } = await started({ alertOn: 'all' });
    const outcome = await runner.process(
      message('branch_protection_rule', 'branch-protection-rule-edited')
    );
    expect(outcome?.status).toBe('alert');
    runner.stop();
  });

  it('forwards alerts to Slack and Teams with --notify and shows delivery results', async () => {
    process.env.HUBHELPER_SLACK_SECURITY_WEBHOOK_URL = 'https://hooks.slack.com/services/x';
    const fetchMock = jest.fn(async () => new Response(null, { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { runner } = await started({ notifyConfigPath: 'config/alert-routing.example.yaml' });
    await runner.process(message('branch_protection_rule', 'branch-protection-rule-deleted'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(output()).toContain('→ security-slack (slack): sent');
    expect(output()).toContain(
      '→ security-teams (teams): failed (Secret "HUBHELPER_TEAMS_SECURITY_WEBHOOK_URL" is not set in the environment)'
    );
    expect(warn).toHaveBeenCalled();
    expect(output()).toContain('Forward alerts: config/alert-routing.example.yaml');
    runner.stop();
  });

  it('builds its own owner lookup from the auth config', async () => {
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        verbose: false,
      },
      { connectUrl: async () => RELAY_URL, createSocket: () => new FakeSocket() }
    );
    const done = runner.start();
    runner.stop();
    await expect(done).resolves.toBeUndefined();
  });

  it('does not connect when stopped while loading the routing config', async () => {
    const createSocket = jest.fn(() => new FakeSocket());
    const runner = new WebhookWatchRunner(
      {
        relayUrl: RELAY_URL,
        authConfig: { mode: 'pat', token: 'ghp_x' },
        organisations: [],
        alertOn: 'owners',
        notifyConfigPath: 'config/alert-routing.example.yaml',
        verbose: false,
      },
      { connectUrl: async () => RELAY_URL, createSocket }
    );
    const done = runner.start();
    runner.stop();
    await expect(done).resolves.toBeUndefined();
    expect(createSocket).not.toHaveBeenCalled();
  });
});

describe('WebhookReporter', () => {
  let log: ReturnType<typeof jest.spyOn>;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it('prints a reconnecting status with and without detail', () => {
    const reporter = new WebhookReporter();
    reporter.printStatus('reconnecting', 'closed');
    reporter.printStatus('reconnecting');
    expect(log.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      '○ Relay disconnected: closed',
      '○ Relay disconnected',
    ]);
  });

  it('stays quiet about logged changes and debug lines unless verbose', () => {
    const reporter = new WebhookReporter(false);
    reporter.printDebug('x');
    reporter.printLogged(sampleChange({ event: 'repository_ruleset', action: 'edited' }), 'member');
    expect(log).not.toHaveBeenCalled();
  });

  it('colours each verdict status', () => {
    const reporter = new WebhookReporter();
    for (const status of ['compliant', 'non-compliant', 'not-assessed'] as const) {
      reporter.printAlert(sampleAlert({ compliance: { status, findings: [], reason: 'r' } }));
    }
    const text = log.mock.calls.map((c: unknown[]) => c[0]).join('\n');
    expect(text).toContain('Compliant: the repository still meets policy');
    expect(text).toContain('Non-compliant: ');
    expect(text).toContain('Not assessed: r');
  });

  it('prints medium alerts without a setting link, and every organisation', () => {
    const reporter = new WebhookReporter();
    reporter.printHeader('relay', [], 'all');
    reporter.printAlert(
      sampleAlert({
        severity: 'medium',
        title: 'T',
        occurredAt: '2026-12-04T10:00:00Z',
        links: { auditLog: 'https://audit' },
      })
    );
    const text = log.mock.calls.map((c: unknown[]) => c[0]).join('\n');
    expect(text).toContain('Organisations: all');
    expect(text).toContain('Alert on: every sender');
    expect(text).toContain('10:00:00 ALERT medium T');
    expect(text).not.toContain('Setting:');
  });
});
