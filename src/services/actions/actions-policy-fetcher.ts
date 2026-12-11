/**
 * The organisation's Actions policy for HH-GH-024: which actions may run and
 * whether they must be pinned to a commit SHA. HubHelper checks how the policy
 * is configured rather than repeating its allow-list or pinning checks.
 *
 * Read-only; needs organisation Administration read.
 *
 * @module services/actions/actions-policy-fetcher
 */

import type { Octokit } from '@octokit/rest';
import type { ActionsPolicySnapshot } from '../../types/index.js';
import { describeFailure } from '../sbom/sbom-files.js';

interface OrgActionsPermissions {
  enabled_repositories?: ActionsPolicySnapshot['enabledRepositories'];
  allowed_actions?: ActionsPolicySnapshot['allowedActions'];
  sha_pinning_required?: boolean;
}

interface SelectedActions {
  github_owned_allowed?: boolean;
  verified_allowed?: boolean;
  patterns_allowed?: string[];
}

/** Read the policy. Failures are recorded on the snapshot, never thrown. */
export async function fetchActionsPolicy(
  octokit: Octokit,
  org: string
): Promise<ActionsPolicySnapshot> {
  let permissions: OrgActionsPermissions;
  try {
    const { data } = await octokit.request('GET /orgs/{org}/actions/permissions', { org });
    permissions = data as OrgActionsPermissions;
  } catch (error) {
    return { unavailable: describeFailure('organisation Actions policy', error) };
  }

  const policy: ActionsPolicySnapshot = {
    enabledRepositories: permissions.enabled_repositories,
    allowedActions: permissions.allowed_actions,
    // Absent on servers that predate the setting: left undefined so it is "not assessed".
    shaPinningRequired:
      typeof permissions.sha_pinning_required === 'boolean'
        ? permissions.sha_pinning_required
        : undefined,
  };

  if (policy.allowedActions === 'selected') {
    try {
      const { data } = await octokit.request(
        'GET /orgs/{org}/actions/permissions/selected-actions',
        { org }
      );
      const selected = data as SelectedActions;
      policy.selectedActions = {
        githubOwnedAllowed: selected.github_owned_allowed,
        verifiedAllowed: selected.verified_allowed,
        patternsAllowed: Array.isArray(selected.patterns_allowed)
          ? selected.patterns_allowed.filter((pattern) => typeof pattern === 'string')
          : [],
      };
    } catch (error) {
      policy.unavailable = describeFailure('selected actions', error);
    }
  }

  return policy;
}
