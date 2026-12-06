import { describe, expect, it, jest } from '@jest/globals';
import type { Octokit } from '@octokit/rest';
import { DefaultBranchProtectionEvaluator } from '../evaluators/default-branch-protection-evaluator.js';
import { PolicyEngine } from '../policy/engine.js';
import type { EvaluationContext } from '../policy/types.js';
import {
  fetchRepositoryWithProtection,
  mergeProtection,
} from '../services/branch-protection-fetcher.js';
import type { BranchProtectionSnapshot, Repository, SecurityIssue } from '../types/index.js';
import { getControlId } from '../utils/finding-identity.js';

const strong: BranchProtectionSnapshot = {
  branch: 'main',
  protected: true,
  requiredApprovals: 2,
  pullRequestRequired: true,
  forcePushesBlocked: true,
  deletionsBlocked: true,
  sources: ['classic'],
};

function repo(
  protection?: Partial<BranchProtectionSnapshot>,
  extra: Partial<Repository> = {}
): Repository {
  return {
    name: 'api',
    full_name: 'acme/api',
    private: true,
    actions_enabled: true,
    security_enabled: false,
    default_branch: 'main',
    branch_protection: protection ? { ...strong, ...protection } : undefined,
    ...extra,
  };
}

function context(repositories: Repository[]): EvaluationContext {
  return {
    repositories,
    pullRequests: [],
    workflowRuns: [],
    scope: {},
  } as unknown as EvaluationContext;
}

describe('DefaultBranchProtectionEvaluator (HH-GH-021)', () => {
  const evaluator = new DefaultBranchProtectionEvaluator();
  const params = { min_approvals: 1, require_force_push_block: true, require_deletion_block: true };

  async function gaps(protection: Partial<BranchProtectionSnapshot>, parameters = params) {
    const result = await evaluator.evaluate(context([repo(protection)]), parameters, 'high');
    return (result.issues as SecurityIssue[]).map((issue) => issue.details as { gaps: string[] });
  }

  it('passes a fully protected branch', async () => {
    const result = await evaluator.evaluate(context([repo({})]), params, 'high');
    expect(result.issues).toEqual([]);
    expect(result.metadata).toMatchObject({ itemsEvaluated: 1, notAssessed: false });
  });

  it('flags an unprotected branch with a single gap', async () => {
    const result = await evaluator.evaluate(
      context([repo({ protected: false, sources: [] })]),
      params,
      'high'
    );
    expect(result.issues).toEqual([
      expect.objectContaining({
        type: 'default-branch-unprotected',
        severity: 'high',
        repository: 'acme/api',
        description: 'Default branch "main" of acme/api: not protected',
      }),
    ]);
  });

  it('lists every gap', async () => {
    expect(
      await gaps({ requiredApprovals: 0, forcePushesBlocked: false, deletionsBlocked: false })
    ).toEqual([
      expect.objectContaining({
        gaps: [
          'requires 0 approval(s), policy needs 1',
          'force pushes allowed',
          'deletion allowed',
        ],
      }),
    ]);
  });

  it('reports a missing pull request requirement', async () => {
    expect((await gaps({ pullRequestRequired: false, requiredApprovals: 0 }))[0].gaps).toEqual([
      'pull requests are not required',
    ]);
  });

  it('respects relaxed parameters and uses defaults when they are absent', async () => {
    const relaxed = {
      min_approvals: 0,
      require_force_push_block: false,
      require_deletion_block: false,
    };
    expect(
      await gaps(
        {
          pullRequestRequired: false,
          requiredApprovals: 0,
          forcePushesBlocked: false,
          deletionsBlocked: false,
        },
        relaxed
      )
    ).toEqual([]);
    expect(await gaps({ deletionsBlocked: false }, {} as typeof params)).toHaveLength(1);
  });

  it('is not assessed when no repository has a snapshot, and skips archived ones', async () => {
    const result = await evaluator.evaluate(
      context([repo(), repo({ protected: false }, { archived: true })]),
      params,
      'high'
    );
    expect(result.issues).toEqual([]);
    expect(result.metadata?.notAssessed).toBe(true);
  });

  it('validates parameters', () => {
    expect(() => evaluator.validateParameters({ min_approvals: 11 })).toThrow(/between 0 and 10/);
    expect(() => evaluator.validateParameters({ require_deletion_block: 'yes' })).toThrow(
      /boolean/
    );
    expect(() => evaluator.validateParameters(params)).not.toThrow();
  });

  it('maps its findings to HH-GH-021', () => {
    expect(getControlId('default-branch-unprotected')).toBe('HH-GH-021');
  });
});

describe('branch-protection profile', () => {
  it('loads from the catalog and runs HH-GH-021 through the engine', async () => {
    const engine = new PolicyEngine();
    await engine.loadPolicy('policies/branch-protection.yaml');
    const result = await engine.evaluate([repo({ deletionsBlocked: false })], [], []);
    expect(engine.getPolicy()?.controls.map((c) => c.id)).toEqual(['HH-GH-021']);
    expect(result.issues).toHaveLength(1);
    expect(result.notAssessedControlIds).toEqual([]);
  });
});

describe('mergeProtection', () => {
  it('reports an unprotected branch when there is nothing', () => {
    expect(mergeProtection('main', [], null)).toEqual({
      branch: 'main',
      protected: false,
      requiredApprovals: 0,
      pullRequestRequired: false,
      forcePushesBlocked: false,
      deletionsBlocked: false,
      sources: [],
    });
  });

  it('reads classic protection, where force pushes and deletion are blocked unless allowed', () => {
    expect(
      mergeProtection('main', [], {
        required_pull_request_reviews: { required_approving_review_count: 2 },
        allow_force_pushes: { enabled: false },
        allow_deletions: { enabled: true },
      })
    ).toMatchObject({
      protected: true,
      requiredApprovals: 2,
      pullRequestRequired: true,
      forcePushesBlocked: true,
      deletionsBlocked: false,
      sources: ['classic'],
    });
    expect(mergeProtection('main', [], {})).toMatchObject({
      pullRequestRequired: false,
      forcePushesBlocked: true,
      deletionsBlocked: true,
    });
    expect(
      mergeProtection('main', [], { required_pull_request_reviews: {} }).requiredApprovals
    ).toBe(0);
  });

  it('takes the strictest of classic protection and every active ruleset', () => {
    const snapshot = mergeProtection(
      'main',
      [
        { type: 'pull_request', ruleset_id: 7, parameters: { required_approving_review_count: 3 } },
        { type: 'pull_request', ruleset_id: 2 },
        { type: 'non_fast_forward', ruleset_id: 7 },
        { type: 'deletion', ruleset_id: 2 },
        { type: 'required_signatures' },
      ],
      {
        required_pull_request_reviews: { required_approving_review_count: 1 },
        allow_force_pushes: { enabled: true },
      }
    );
    expect(snapshot).toMatchObject({
      protected: true,
      requiredApprovals: 3,
      forcePushesBlocked: true,
      deletionsBlocked: true,
      sources: ['classic', 'ruleset:2', 'ruleset:7'],
    });
  });
});

describe('fetchRepositoryWithProtection', () => {
  function octokit(classic: () => Promise<unknown>) {
    // paginate returns every page's items as one array.
    const paginate = jest.fn(async (_route: string, _params?: unknown) => [
      { type: 'deletion', ruleset_id: 9 },
    ]);
    const client = {
      paginate,
      rest: {
        repos: {
          get: jest.fn(async () => ({
            data: {
              name: 'api',
              full_name: 'acme/api',
              private: true,
              archived: false,
              default_branch: 'trunk',
            },
          })),
          getBranchProtection: jest.fn(classic),
        },
      },
    } as unknown as Octokit;
    return { client, paginate };
  }

  it('reads the default branch, its rules and its classic protection', async () => {
    const { client, paginate } = octokit(async () => ({
      data: { required_pull_request_reviews: { required_approving_review_count: 1 } },
    }));
    const result = await fetchRepositoryWithProtection(client, 'acme/api');
    expect(paginate).toHaveBeenCalledWith('GET /repos/{owner}/{repo}/rules/branches/{branch}', {
      owner: 'acme',
      repo: 'api',
      branch: 'trunk',
      per_page: 100,
    });
    expect(result).toMatchObject({
      full_name: 'acme/api',
      default_branch: 'trunk',
      archived: false,
      branch_protection: {
        branch: 'trunk',
        requiredApprovals: 1,
        deletionsBlocked: true,
        sources: ['classic', 'ruleset:9'],
      },
    });
  });

  it('treats 404 from classic protection as none', async () => {
    const { client } = octokit(async () => {
      throw Object.assign(new Error('Branch not protected'), { status: 404 });
    });
    const result = await fetchRepositoryWithProtection(client, 'acme/api');
    expect(result.branch_protection?.sources).toEqual(['ruleset:9']);
  });

  it('passes on other errors, such as missing permissions', async () => {
    const { client } = octokit(async () => {
      throw Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    });
    await expect(fetchRepositoryWithProtection(client, 'acme/api')).rejects.toThrow(
      /not accessible/
    );
  });
});
