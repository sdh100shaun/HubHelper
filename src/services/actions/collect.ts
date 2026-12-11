/**
 * Collect HH-GH-023 data for `analyze`: the organisation's Actions policy, the
 * workflows of `<org>/.github` and (unless turned off) of every active
 * repository, and a check of each action they use.
 *
 * @module services/actions/collect
 */

import type { Octokit } from '@octokit/rest';
import type { ActionsSupplyChainSnapshot, Repository } from '../../types/index.js';
import { mapWithConcurrency } from '../../utils/concurrency.js';
import { describeFailure, httpStatus, isWorkflowFile } from '../sbom/sbom-files.js';
import { ORG_DEFAULT_REPOSITORY } from '../sbom/sbom-org-fetcher.js';
import { fetchActionsPolicy } from './actions-policy-fetcher.js';
import { readActionsSettings } from './actions-settings.js';
import { checkActionsInUse, type WorkflowSource } from './actions-supply-chain-fetcher.js';

export { ACTIONS_CONTROL_ID } from './actions-settings.js';

/** Workflow files read per repository, as for HH-GH-022. */
export const MAX_WORKFLOWS_PER_REPOSITORY = 30;
const REPOSITORY_CONCURRENCY = 8;
const WORKFLOW_DIRECTORY = '.github/workflows';

interface RepositoryWorkflows {
  sources: WorkflowSource[];
  failure?: string;
}

/** Read the workflow files of one repository's default branch. */
async function readWorkflows(
  octokit: Octokit,
  fullName: string,
  branch: string | undefined
): Promise<RepositoryWorkflows> {
  const [owner, repo] = fullName.split('/');
  const ref = branch ? { ref: branch } : {};
  let listing: { path?: string; type?: string }[];
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
      owner,
      repo,
      path: WORKFLOW_DIRECTORY,
      ...ref,
    });
    listing = Array.isArray(data) ? data : [];
  } catch (error) {
    // No workflow directory: nothing to scan.
    if (httpStatus(error) === 404) return { sources: [] };
    return { sources: [], failure: `${fullName}: ${describeFailure('workflows', error)}` };
  }

  const paths = listing
    .filter((entry) => entry.type === 'file' && typeof entry.path === 'string')
    .map((entry) => entry.path as string)
    .filter(isWorkflowFile)
    .slice(0, MAX_WORKFLOWS_PER_REPOSITORY);

  const sources: WorkflowSource[] = [];
  const failures: string[] = [];
  for (const path of paths) {
    try {
      const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
        owner,
        repo,
        path,
        ...ref,
      });
      const file = data as { content?: unknown; encoding?: unknown };
      if (typeof file.content !== 'string') continue;
      const content = Buffer.from(
        file.content,
        file.encoding === 'base64' ? 'base64' : 'utf8'
      ).toString('utf8');
      sources.push({ repository: fullName, workflow: path, content });
    } catch (error) {
      failures.push(describeFailure(path, error));
    }
  }
  return failures.length > 0
    ? { sources, failure: `${fullName}: ${failures.join('; ')}` }
    : { sources };
}

/**
 * Collect the policy and check the actions in use. Archived repositories and repositories with
 * Actions turned off are not scanned: their workflows do not run.
 */
export async function collectActionsData(
  octokit: Octokit,
  org: string,
  repositories: Repository[],
  parameters: Record<string, unknown>
): Promise<ActionsSupplyChainSnapshot> {
  const settings = readActionsSettings(parameters);
  const policy = await fetchActionsPolicy(octokit, org);

  const orgRepository = `${org}/${ORG_DEFAULT_REPOSITORY}`;
  const targets = new Map<string, string | undefined>([[orgRepository.toLowerCase(), undefined]]);
  const names = new Map<string, string>([[orgRepository.toLowerCase(), orgRepository]]);
  if (settings.scanRepositoryWorkflows) {
    for (const repo of repositories) {
      if (repo.archived || repo.actions_enabled === false) continue;
      targets.set(repo.full_name.toLowerCase(), repo.default_branch);
      names.set(repo.full_name.toLowerCase(), repo.full_name);
    }
  }

  const scanned = await mapWithConcurrency(
    [...targets.entries()],
    REPOSITORY_CONCURRENCY,
    ([key, branch]) => readWorkflows(octokit, names.get(key) ?? key, branch)
  );
  const sources = scanned.flatMap((result) => result.sources);
  const repositoriesNotScanned = scanned
    .map((result) => result.failure)
    .filter((failure): failure is string => failure !== undefined);

  const checked = await checkActionsInUse(octokit, sources, { maxDepth: settings.maxDepth });

  return {
    org,
    policy,
    actions: checked.actions,
    workflowsScanned: sources.length,
    actionsNotChecked: checked.actionsNotChecked,
    repositoriesNotScanned,
  };
}

/**
 * The status line `analyze` shows after collection. A warning names what could not be read or
 * checked, so a gap in the results is never silent.
 */
export function describeActionsCollection(snapshot: ActionsSupplyChainSnapshot): {
  warning: boolean;
  message: string;
} {
  const gaps: string[] = [];
  if (snapshot.policy.unavailable) gaps.push(snapshot.policy.unavailable);
  else if (snapshot.policy.shaPinningRequired === undefined && snapshot.policy.allowedActions) {
    gaps.push('the SHA pinning setting is not available, so it was not assessed');
  }
  if (snapshot.repositoriesNotScanned.length > 0) {
    gaps.push(`${snapshot.repositoriesNotScanned.length} repositories could not be fully scanned`);
  }
  const unchecked = snapshot.actions.filter((usage) => usage.unavailable).length;
  if (unchecked > 0) gaps.push(`${unchecked} actions could not be fully checked`);
  if (snapshot.actionsNotChecked > 0) {
    gaps.push(`${snapshot.actionsNotChecked} actions over the limit were not checked`);
  }

  const summary = `Checked ${snapshot.actions.length} actions in ${snapshot.workflowsScanned} workflows`;
  return gaps.length > 0
    ? { warning: true, message: `${summary}; ${gaps.join('; ')}` }
    : { warning: false, message: summary };
}
