import type { Octokit } from '@octokit/rest';
import type { BranchProtectionSnapshot, Repository } from '../types/index.js';

interface BranchRule {
  type: string;
  ruleset_id?: number;
  parameters?: { required_approving_review_count?: number };
}

interface ClassicProtection {
  required_pull_request_reviews?: { required_approving_review_count?: number } | null;
  allow_force_pushes?: { enabled?: boolean } | null;
  allow_deletions?: { enabled?: boolean } | null;
}

function status(error: unknown): number | undefined {
  return (error as { status?: number }).status;
}

/**
 * Read a repository and the effective protection on its default branch,
 * combining classic branch protection with every active ruleset that applies.
 *
 * Needs repository Metadata and Administration read access.
 */
export async function fetchRepositoryWithProtection(
  octokit: Octokit,
  fullName: string
): Promise<Repository> {
  const [owner, repo] = fullName.split('/');
  const { data } = await octokit.rest.repos.get({ owner, repo });
  const branch = data.default_branch;

  const [rules, classic] = await Promise.all([
    // "Get rules for a branch" returns only rules from active rulesets: evaluate mode is excluded.
    // Paginated: a branch can match more than one page of rules.
    octokit.paginate('GET /repos/{owner}/{repo}/rules/branches/{branch}', {
      owner,
      repo,
      branch,
      per_page: 100,
    }) as Promise<BranchRule[]>,
    octokit.rest.repos
      .getBranchProtection({ owner, repo, branch })
      .then((response) => response.data as ClassicProtection)
      .catch((error: unknown) => {
        // 404 means the branch has no classic protection.
        if (status(error) === 404) return null;
        throw error;
      }),
  ]);

  return {
    name: data.name,
    full_name: data.full_name,
    private: data.private,
    archived: data.archived,
    // Not collected for a protection check; the protection controls do not read them.
    actions_enabled: true,
    security_enabled: false,
    default_branch: branch,
    branch_protection: mergeProtection(branch, rules, classic),
  };
}

/** Combine both protection mechanisms: a branch is as protected as its strictest source. */
export function mergeProtection(
  branch: string,
  rules: BranchRule[],
  classic: ClassicProtection | null
): BranchProtectionSnapshot {
  const sources = new Set<string>();
  let requiredApprovals = 0;
  let pullRequestRequired = false;
  let forcePushesBlocked = false;
  let deletionsBlocked = false;

  if (classic) {
    sources.add('classic');
    if (classic.required_pull_request_reviews) {
      pullRequestRequired = true;
      requiredApprovals =
        classic.required_pull_request_reviews.required_approving_review_count ?? 0;
    }
    forcePushesBlocked = classic.allow_force_pushes?.enabled !== true;
    deletionsBlocked = classic.allow_deletions?.enabled !== true;
  }

  for (const rule of rules) {
    if (rule.ruleset_id !== undefined) sources.add(`ruleset:${rule.ruleset_id}`);
    if (rule.type === 'pull_request') {
      pullRequestRequired = true;
      requiredApprovals = Math.max(
        requiredApprovals,
        rule.parameters?.required_approving_review_count ?? 0
      );
    } else if (rule.type === 'non_fast_forward') {
      forcePushesBlocked = true;
    } else if (rule.type === 'deletion') {
      deletionsBlocked = true;
    }
  }

  return {
    branch,
    protected: sources.size > 0,
    requiredApprovals,
    pullRequestRequired,
    forcePushesBlocked,
    deletionsBlocked,
    sources: [...sources].sort(),
  };
}
