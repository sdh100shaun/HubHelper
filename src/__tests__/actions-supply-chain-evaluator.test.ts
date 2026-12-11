import { ActionsSupplyChainEvaluator } from '../evaluators/actions-supply-chain-evaluator.js';
import { ParameterValidationError } from '../policy/errors.js';
import type { EvaluationContext } from '../policy/types.js';
import type { ActionsSupplyChainSnapshot, ActionUsage, SecurityIssue } from '../types/index.js';

const DEFAULTS = {
  require_restricted_actions: true,
  require_sha_pinning_policy: true,
  forbid_verified_creators_wildcard: false,
  scan_repository_workflows: true,
  max_depth: 3,
};

function snapshot(overrides: Partial<ActionsSupplyChainSnapshot> = {}): ActionsSupplyChainSnapshot {
  return {
    org: 'acme',
    policy: { enabledRepositories: 'all', allowedActions: 'selected', shaPinningRequired: true },
    actions: [],
    workflowsScanned: 3,
    actionsNotChecked: 0,
    repositoriesNotScanned: [],
    ...overrides,
  };
}

function usage(overrides: Partial<ActionUsage> = {}): ActionUsage {
  return {
    action: 'acme/tool',
    ref: 'v1',
    version: '1.0.0',
    usedIn: [{ repository: 'acme/api', workflow: '.github/workflows/ci.yml' }],
    risks: [],
    advisories: [],
    ...overrides,
  };
}

const context = (actionsSupplyChain?: ActionsSupplyChainSnapshot) =>
  ({
    repositories: [],
    pullRequests: [],
    workflowRuns: [],
    scope: { 'lookback-days': 30 },
    actionsSupplyChain,
  }) as EvaluationContext;

describe('ActionsSupplyChainEvaluator', () => {
  const evaluator = new ActionsSupplyChainEvaluator();
  const evaluate = async (
    data: ActionsSupplyChainSnapshot | undefined,
    params: Record<string, unknown> = DEFAULTS,
    severity: 'low' | 'medium' | 'high' | 'critical' = 'medium'
  ) => {
    const result = await evaluator.evaluate(context(data), params, severity);
    return { ...result, issues: result.issues as SecurityIssue[] };
  };

  it('is not assessed without collected data', async () => {
    const result = await evaluate(undefined);
    expect(result.issues).toEqual([]);
    expect(result.metadata?.notAssessed).toBe(true);
  });

  it('is compliant with a restrictive policy and clean actions', async () => {
    const result = await evaluate(snapshot({ actions: [usage()] }));
    expect(result.issues).toEqual([]);
    expect(result.metadata).toMatchObject({ itemsEvaluated: 1, notAssessed: false });
  });

  it('reports an unrestricted policy and one that does not require pinning', async () => {
    const { issues } = await evaluate(
      snapshot({ policy: { allowedActions: 'all', shaPinningRequired: false } })
    );
    expect(issues.map((i) => [i.type, i.repository, i.severity])).toEqual([
      ['actions-policy-unrestricted', 'acme', 'medium'],
      ['actions-policy-pinning-not-required', 'acme', 'medium'],
    ]);
    expect(issues[1].description).toBe(
      'The Actions policy in acme does not require actions to be pinned to a full commit SHA'
    );

    const off = await evaluate(
      snapshot({ policy: { allowedActions: 'all', shaPinningRequired: false } }),
      {
        ...DEFAULTS,
        require_restricted_actions: false,
        require_sha_pinning_policy: false,
      }
    );
    expect(off.issues).toEqual([]);
  });

  it('does not assess pinning when GitHub did not return the setting', async () => {
    const { issues } = await evaluate(snapshot({ policy: { allowedActions: 'selected' } }));
    expect(issues).toEqual([]);
  });

  it('reports no policy findings where Actions is off for the whole organisation', async () => {
    const { issues } = await evaluate(
      snapshot({
        policy: { enabledRepositories: 'none', allowedActions: 'all', shaPinningRequired: false },
      })
    );
    expect(issues).toEqual([]);
  });

  it('reports every verified creator being allowed only when the profile forbids it', async () => {
    const data = snapshot({
      policy: {
        allowedActions: 'selected',
        shaPinningRequired: true,
        selectedActions: { verifiedAllowed: true, patternsAllowed: ['acme/*'] },
      },
    });
    expect((await evaluate(data)).issues).toEqual([]);
    const { issues } = await evaluate(data, {
      ...DEFAULTS,
      forbid_verified_creators_wildcard: true,
    });
    expect(issues).toEqual([
      expect.objectContaining({
        type: 'actions-policy-verified-creators',
        details: {
          finding_subject: 'policy:actions-policy-verified-creators',
          verified_allowed: true,
          patterns_allowed: ['acme/*'],
        },
      }),
    ]);
  });

  it('reports a risky action once per repository that uses it, raising advisories to high', async () => {
    const data = snapshot({
      actions: [
        usage({
          ref: 'a'.repeat(40),
          risks: ['vulnerable', 'unreachable-sha'],
          advisories: [{ ghsaId: 'GHSA-1', severity: 'critical' }],
          usedIn: [
            { repository: 'acme/api', workflow: '.github/workflows/ci.yml' },
            {
              repository: 'acme/api',
              workflow: '.github/workflows/release.yml',
              via: 'acme/wrapper',
            },
            { repository: 'acme/web', workflow: '.github/workflows/ci.yml' },
          ],
        }),
      ],
    });
    const { issues } = await evaluate(data);
    expect(issues.map((i) => [i.repository, i.severity])).toEqual([
      ['acme/api', 'high'],
      ['acme/web', 'high'],
    ]);
    expect(issues[0]).toMatchObject({
      type: 'action-supply-chain-risk',
      description: `acme/api uses acme/tool@${'a'.repeat(40)}, which has known advisories for the version in use; is pinned to a commit that is not in the action's own repository`,
      details: {
        finding_subject: `action:acme/tool@${'a'.repeat(40)}`,
        action: 'acme/tool',
        version: '1.0.0',
        risks: ['vulnerable', 'unreachable-sha'],
        advisories: [{ ghsaId: 'GHSA-1', severity: 'critical' }],
        workflows: ['.github/workflows/ci.yml', '.github/workflows/release.yml'],
        via: ['acme/wrapper'],
      },
    });

    // A critical profile severity is not lowered.
    expect((await evaluate(data, DEFAULTS, 'critical')).issues[0].severity).toBe('critical');
  });

  it('keeps the control severity for advisories that are not high or critical', async () => {
    const { issues } = await evaluate(
      snapshot({
        actions: [
          usage({ risks: ['vulnerable'], advisories: [{ ghsaId: 'GHSA-2', severity: 'low' }] }),
        ],
      })
    );
    expect(issues.map((i) => i.severity)).toEqual(['medium']);
  });

  it('uses the control severity for risks other than known advisories', async () => {
    const { issues } = await evaluate(
      snapshot({ actions: [usage({ risks: ['unmaintained', 'advisory-version-unknown'] })] }),
      DEFAULTS,
      'low'
    );
    expect(issues.map((i) => i.severity)).toEqual(['low']);
    expect(issues[0].description).toBe(
      'acme/api uses acme/tool@v1, which comes from an archived or disabled repository; has advisories, and HubHelper could not tell which version is in use'
    );
  });

  it('is not assessed when the policy could not be read and no workflow was scanned', async () => {
    const result = await evaluate(
      snapshot({ policy: { unavailable: 'HTTP 403' }, workflowsScanned: 0 })
    );
    expect(result.metadata?.notAssessed).toBe(true);
  });

  describe('validateParameters', () => {
    it('accepts the defaults and no parameters', () => {
      expect(() => evaluator.validateParameters(DEFAULTS)).not.toThrow();
      expect(() => evaluator.validateParameters({})).not.toThrow();
    });

    it.each([
      [{ max_depth: 0 }, 'max_depth must be a whole number from 1 to 5'],
      [{ max_depth: 6 }, 'max_depth must be a whole number from 1 to 5'],
      [{ max_depth: 1.5 }, 'max_depth must be a whole number from 1 to 5'],
      [{ max_depth: '3' }, 'max_depth'],
      [{ scan_repository_workflows: 'yes' }, 'scan_repository_workflows'],
    ])('rejects %p', (params, message) => {
      expect(() => evaluator.validateParameters(params)).toThrow(ParameterValidationError);
      expect(() => evaluator.validateParameters(params)).toThrow(message);
    });
  });
});
