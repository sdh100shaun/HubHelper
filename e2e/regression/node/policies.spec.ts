import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  buildFixtureStore,
  FIXTURE_RANGE,
} from '../../../src/__tests__/helpers/copilot-fixtures.js';
import { PolicyEngine } from '../../../src/policy/index.js';
import { ComplianceReporter } from '../../../src/reporters/compliance-reporter.js';
import { SarifReporter } from '../../../src/reporters/sarif-reporter.js';
import { CopilotUsageAggregator } from '../../../src/services/copilot/usage-aggregator.js';
import type { PullRequest, Repository } from '../../../src/types/index.js';

const POLICIES = resolve(import.meta.dirname, '../../../policies');
const profiles = readdirSync(POLICIES).filter((f) => f.endsWith('.yaml') && f !== 'catalog.yaml');

test('bundled profiles are present', () => {
  for (const p of ['default.yaml', 'strict.yaml', 'copilot.yaml']) {
    expect(profiles).toContain(p);
  }
});

for (const profile of profiles) {
  test.describe(`profile ${profile}`, () => {
    test('loads and evaluates empty data without findings or crashes', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const result = await engine.evaluate([], [], []);
      expect(result.issues).toEqual([]);
    });

    test('SARIF output is a valid 2.1.0 log', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const sarif = new SarifReporter().generateSarif(await engine.evaluate([], [], []));
      expect(sarif.version).toBe('2.1.0');
      expect(sarif.runs).toHaveLength(1);
      expect(JSON.parse(new SarifReporter().toString(await engine.evaluate([], [], [])))).toEqual(
        sarif
      );
    });

    test('compliance report renders in every format', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const reporter = new ComplianceReporter();
      const reports = reporter.generateReport(await engine.evaluate([], [], []));
      expect(typeof reporter.generateTextSummary(reports)).toBe('string');
      expect(typeof reporter.generateMarkdown(reports)).toBe('string');
      expect(reporter.generateHTML(reports)).toContain('<html');
    });
  });
}

test('evaluating before loading a policy throws', async () => {
  await expect(new PolicyEngine().evaluate([], [], [])).rejects.toThrow(/Policy not loaded/);
});

test('a missing profile file is rejected', async () => {
  await expect(new PolicyEngine().loadPolicy(resolve(POLICIES, 'nope.yaml'))).rejects.toThrow();
});

for (const [profile, severity] of [
  ['default.yaml', 'medium'],
  ['strict.yaml', 'high'],
] as const) {
  test(`${profile} detects self-merges and disabled Actions`, async () => {
    const repositories: Repository[] = [
      {
        name: 'api',
        full_name: 'acme/api',
        private: true,
        actions_enabled: false,
        security_enabled: true,
      },
      {
        name: 'archived',
        full_name: 'acme/archived',
        private: true,
        actions_enabled: false,
        security_enabled: true,
        archived: true,
      },
      {
        name: 'web',
        full_name: 'acme/web',
        private: true,
        actions_enabled: true,
        security_enabled: true,
      },
    ];
    const pullRequests: PullRequest[] = [
      {
        number: 42,
        title: 'Update docs',
        url: 'https://github.com/acme/api/pull/42',
        author: 'alice',
        merged_by: 'alice',
        merged_at: '2026-01-02T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        repository: 'acme/api',
        labels: [],
        is_security_related: false,
        files_changed: ['README.md'],
        approved_by: [],
      },
      {
        number: 43,
        title: 'Update docs',
        url: 'https://github.com/acme/web/pull/43',
        author: 'alice',
        merged_by: 'bob',
        merged_at: '2026-01-02T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        repository: 'acme/web',
        labels: [],
        is_security_related: false,
        files_changed: ['README.md'],
        approved_by: ['bob'],
      },
    ];
    const engine = new PolicyEngine();
    await engine.loadPolicy(resolve(POLICIES, profile));
    const { issues } = await engine.evaluate(repositories, pullRequests, []);
    expect(issues.filter((issue) => issue.type === 'disabled-actions')).toMatchObject([
      { repository: 'acme/api', severity },
    ]);
    expect(issues.filter((issue) => issue.type === 'self-merge')).toMatchObject([
      { repository: 'acme/api', details: { pr_number: 42 } },
    ]);
  });
}

test('copilot profile detects an idle seat from usage data', async () => {
  const scope = { kind: 'org' as const, org: 'acme' };
  const { store } = await buildFixtureStore(scope);
  try {
    const model = new CopilotUsageAggregator(store).build(scope, FIXTURE_RANGE);
    const engine = new PolicyEngine();
    await engine.loadPolicy(resolve(POLICIES, 'copilot.yaml'));
    const { issues } = await engine.evaluate([], [], [], undefined, model);
    expect(issues.filter((issue) => issue.type === 'copilot-idle-seat')).toMatchObject([
      { repository: 'acme', details: { login: 'frank', control_id: 'HH-GH-011' } },
    ]);
  } finally {
    store.close();
  }
});
