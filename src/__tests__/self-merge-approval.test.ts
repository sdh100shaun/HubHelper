import { SelfMergeEvaluator } from '../evaluators/self-merge-evaluator';
import { UnreviewedSecurityPREvaluator } from '../evaluators/unreviewed-security-pr-evaluator';
import type { EvaluationContext } from '../policy/types';
import type { PullRequest, SecurityIssue } from '../types/index';

const pr = (overrides: Partial<PullRequest>): PullRequest => ({
  number: 1,
  title: 'Update auth',
  url: 'https://github.com/org/repo-a/pull/1',
  author: 'alice',
  merged_by: 'alice',
  merged_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  repository: 'org/repo-a',
  labels: [],
  is_security_related: true,
  files_changed: [],
  approved_by: [],
  ...overrides,
});

const securityPR = (repository: string, prNumber: number) => ({
  type: 'security-pr',
  repository,
  details: { pr_number: prNumber },
});

const context = (pullRequests: PullRequest[], classified = [securityPR('org/repo-a', 1)]) =>
  ({
    pullRequests,
    classifierResults: new Map([['HH-GH-003', classified]]),
  }) as unknown as EvaluationContext;

const prNumbers = (issues: unknown[]) =>
  (issues as SecurityIssue[]).map((i) => i.details.pr_number);

describe('self-merge approval handling', () => {
  const approved = pr({ approved_by: ['bob'] });
  const unapproved = pr({ number: 2, url: 'https://github.com/org/repo-a/pull/2' });

  it('does not flag self-merges approved by someone else', async () => {
    const result = await new SelfMergeEvaluator().evaluate(
      context([approved, unapproved]),
      {},
      'medium'
    );

    expect(prNumbers(result.issues)).toEqual([2]);
  });

  it('flags approved self-merges when ignore_externally_approved is false', async () => {
    const result = await new SelfMergeEvaluator().evaluate(
      context([approved]),
      { ignore_externally_approved: false },
      'medium'
    );

    expect(result.issues).toHaveLength(1);
    expect((result.issues[0] as SecurityIssue).details.approved_by).toEqual(['bob']);
  });

  it('does not treat unavailable approval data as confirmed no approval', async () => {
    const unknownApproval = pr({ approved_by: undefined });
    const result = await new SelfMergeEvaluator().evaluate(
      context([unknownApproval]),
      {},
      'medium'
    );

    expect(result.issues).toHaveLength(0);
  });

  it('preserves unknown approval status when the exemption is disabled', async () => {
    const unknownApproval = pr({ approved_by: undefined });
    const result = await new SelfMergeEvaluator().evaluate(
      context([unknownApproval]),
      { ignore_externally_approved: false },
      'medium'
    );

    expect((result.issues[0] as SecurityIssue).details.approved_by).toBeUndefined();
  });

  it('does not report approved security PRs as unreviewed', async () => {
    const classified = [securityPR('org/repo-a', 1), securityPR('org/repo-a', 2)];
    const result = await new UnreviewedSecurityPREvaluator().evaluate(
      context([approved, unapproved], classified),
      {},
      'critical'
    );

    expect(prNumbers(result.issues)).toEqual([2]);
  });

  it('does not report unknown approval status as an unreviewed security PR', async () => {
    const result = await new UnreviewedSecurityPREvaluator().evaluate(
      context([pr({ approved_by: undefined })]),
      {},
      'critical'
    );

    expect(result.issues).toHaveLength(0);
  });

  it('matches classifier results by repository as well as PR number', async () => {
    const otherRepo = pr({ repository: 'org/repo-b' });
    const result = await new UnreviewedSecurityPREvaluator().evaluate(
      context([otherRepo]),
      {},
      'critical'
    );

    expect(result.issues).toHaveLength(0);
  });
});
