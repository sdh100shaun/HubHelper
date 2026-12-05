import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { PolicyEngineResult } from '../policy/engine.js';
import { describeVerdict } from '../services/webhooks/alert-builder.js';
import {
  ComplianceVerdictService,
  type VerdictEngine,
  withComplianceVerdict,
} from '../services/webhooks/compliance-verdict.js';
import { buildSlackMessage } from '../services/webhooks/notifiers/slack-notifier.js';
import { buildTeamsMessage } from '../services/webhooks/notifiers/teams-notifier.js';
import type { ComplianceVerdict, ProtectionChange } from '../services/webhooks/types.js';
import type { Repository } from '../types/index.js';
import { sampleAlert } from './helpers/webhook-alerts.js';

const change: ProtectionChange = {
  deliveryId: 'd',
  event: 'branch_protection_rule',
  action: 'deleted',
  organisation: 'acme',
  repository: 'acme/api',
  target: { kind: 'branch-protection-rule', name: 'main' },
  sender: { login: 'o', type: 'User' },
  installationId: 5,
  occurredAt: '2026-12-04T10:00:00Z',
  changedFields: [],
};

const repository: Repository = {
  name: 'api',
  full_name: 'acme/api',
  private: true,
  actions_enabled: true,
  security_enabled: false,
};

function engineReturning(partial: Partial<PolicyEngineResult>, loadError?: Error) {
  const engine = {
    loadPolicy: jest.fn(async () => {
      if (loadError) throw loadError;
    }),
    evaluate: jest.fn(async () => ({
      issues: [],
      notAssessedControlIds: [],
      statistics: { controlsEvaluated: 1 },
      policy: { controls: [{ id: 'HH-GH-021', state: 'active' }] },
      ...partial,
    })),
  };
  return engine as unknown as VerdictEngine & typeof engine;
}

function service(engine: VerdictEngine, fetchRepository = jest.fn(async () => repository)) {
  const clientFor = jest.fn(() => ({}) as never);
  return {
    svc: new ComplianceVerdictService({
      clientFor,
      profilePath: 'policies/branch-protection.yaml',
      engine,
      fetchRepository,
    }),
    clientFor,
    fetchRepository,
  };
}

describe('ComplianceVerdictService', () => {
  it('does not call a profile compliant when it has controls the webhook cannot assess', async () => {
    const engine = engineReturning({
      statistics: { controlsEvaluated: 3 } as PolicyEngineResult['statistics'],
      policy: {
        controls: [
          { id: 'HH-GH-021', state: 'active' },
          { id: 'HH-GH-004', state: 'active' },
          { id: 'HH-GH-001', state: 'review' },
          { id: 'HH-GH-005', state: 'disabled' },
        ],
      } as unknown as PolicyEngineResult['policy'],
    });
    await expect(service(engine).svc.check(change)).resolves.toEqual({
      status: 'not-assessed',
      reason:
        'the profile includes controls a protection change cannot assess: HH-GH-004, HH-GH-001',
      findings: [],
    });
  });

  it('ignores findings from controls the webhook cannot assess', async () => {
    const engine = engineReturning({
      issues: [
        {
          type: 'disabled-actions',
          severity: 'high',
          repository: 'acme/api',
          description: 'from placeholder data',
        },
      ] as PolicyEngineResult['issues'],
    });
    await expect(service(engine).svc.check(change)).resolves.toEqual({
      status: 'compliant',
      findings: [],
    });
  });

  it('is compliant when no control finds an issue', async () => {
    const engine = engineReturning({});
    const { svc, clientFor, fetchRepository } = service(engine);
    await expect(svc.check(change)).resolves.toEqual({ status: 'compliant', findings: [] });
    expect(clientFor).toHaveBeenCalledWith(5);
    expect(fetchRepository).toHaveBeenCalledWith({}, 'acme/api');
    expect(engine.evaluate).toHaveBeenCalledWith([repository], [], []);
  });

  it('is non-compliant with findings for this repository only', async () => {
    const engine = engineReturning({
      issues: [
        {
          type: 'default-branch-unprotected',
          severity: 'high',
          repository: 'acme/api',
          description: 'gap',
        },
        {
          type: 'disabled-actions',
          severity: 'medium',
          repository: 'acme/other',
          description: 'x',
        },
      ] as PolicyEngineResult['issues'],
    });
    await expect(service(engine).svc.check(change)).resolves.toEqual({
      status: 'non-compliant',
      findings: [{ controlId: 'HH-GH-021', severity: 'high', description: 'gap' }],
    });
  });

  it('is not assessed when every control lacked data', async () => {
    const engine = engineReturning({ notAssessedControlIds: ['HH-GH-021'] });
    await expect(service(engine).svc.check(change)).resolves.toMatchObject({
      status: 'not-assessed',
      reason: 'no control in the profile could assess the change',
    });
  });

  it('does not scan organisation-wide changes', async () => {
    const engine = engineReturning({});
    const verdict = await service(engine).svc.check({ ...change, repository: undefined });
    expect(verdict.status).toBe('not-assessed');
    expect(engine.loadPolicy).not.toHaveBeenCalled();
  });

  it('loads the policy once', async () => {
    const engine = engineReturning({});
    const { svc } = service(engine);
    await svc.check(change);
    await svc.check(change);
    expect(engine.loadPolicy).toHaveBeenCalledTimes(1);
  });

  it('reports a policy that will not load and retries it next time', async () => {
    const engine = engineReturning({}, new Error('bad profile'));
    const { svc } = service(engine);
    await expect(svc.check(change)).resolves.toMatchObject({
      status: 'not-assessed',
      reason: 'could not load policy: bad profile',
    });
    await svc.check(change);
    expect(engine.loadPolicy).toHaveBeenCalledTimes(2);
  });

  it('reports fetch and evaluation failures as not assessed', async () => {
    const fetchFails = jest.fn(async (): Promise<Repository> => {
      throw new Error('403');
    });
    await expect(service(engineReturning({}), fetchFails).svc.check(change)).resolves.toMatchObject(
      {
        reason: 'could not check: 403',
      }
    );
    const engine = engineReturning({});
    engine.evaluate.mockRejectedValueOnce(new Error('evaluator broke'));
    await expect(service(engine).svc.check(change)).resolves.toMatchObject({
      reason: 'could not check: evaluator broke',
    });
  });

  it('uses the real policy engine and fetcher by default', async () => {
    const svc = new ComplianceVerdictService({
      clientFor: () =>
        ({ rest: { repos: { get: async () => Promise.reject(new Error('offline')) } } }) as never,
      profilePath: 'policies/branch-protection.yaml',
    });
    await expect(svc.check(change)).resolves.toMatchObject({ reason: 'could not check: offline' });
  });
});

describe('withComplianceVerdict', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the alert unchanged without a service', async () => {
    const alert = sampleAlert();
    await expect(withComplianceVerdict(alert, change, undefined)).resolves.toBe(alert);
  });

  it('attaches the verdict', async () => {
    const verdict: ComplianceVerdict = { status: 'compliant', findings: [] };
    const alert = await withComplianceVerdict(sampleAlert(), change, {
      check: async () => verdict,
    });
    expect(alert.compliance).toBe(verdict);
  });

  it('gives up after the timeout', async () => {
    jest.useFakeTimers();
    const pending = withComplianceVerdict(
      sampleAlert(),
      change,
      { check: () => new Promise<ComplianceVerdict>(() => {}) },
      100
    );
    jest.advanceTimersByTime(100);
    await expect(pending).resolves.toMatchObject({
      compliance: { status: 'not-assessed', reason: 'check took longer than 100 ms' },
    });
  });
});

describe('verdict rendering', () => {
  const nonCompliant: ComplianceVerdict = {
    status: 'non-compliant',
    findings: [{ controlId: 'HH-GH-021', severity: 'high', description: 'deletion <allowed>' }],
  };

  it('describes each status', () => {
    expect(describeVerdict({ status: 'compliant', findings: [] })).toBe(
      'Compliant: the repository still meets policy'
    );
    expect(describeVerdict(nonCompliant)).toBe('Non-compliant: HH-GH-021 deletion <allowed>');
    expect(describeVerdict({ status: 'not-assessed', findings: [], reason: 'r' })).toBe(
      'Not assessed: r'
    );
    expect(describeVerdict({ status: 'not-assessed', findings: [] })).toBe(
      'Not assessed: no reason given'
    );
  });

  it('adds an escaped verdict section to Slack messages', () => {
    const json = JSON.stringify(buildSlackMessage(sampleAlert({ compliance: nonCompliant })));
    expect(json).toContain(':x: *Non-compliant: HH-GH-021 deletion &lt;allowed&gt;*');
    expect(JSON.stringify(buildSlackMessage(sampleAlert()))).not.toContain('compliant');
  });

  it('adds a coloured verdict to Teams cards', () => {
    const json = JSON.stringify(
      buildTeamsMessage(sampleAlert({ compliance: { status: 'compliant', findings: [] } }))
    );
    expect(json).toContain('"text":"Compliant: the repository still meets policy"');
    expect(json).toContain('"color":"Good"');
  });
});
