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
import { describeFailure, httpStatus, isWorkflowFile, parseWorkflow } from '../sbom/sbom-files.js';
import { ORG_DEFAULT_REPOSITORY } from '../sbom/sbom-org-fetcher.js';
import {
  compositeActionUses,
  isReusableWorkflowPath,
  parseLocalReference,
} from './action-references.js';
import { fetchActionsPolicy } from './actions-policy-fetcher.js';
import { readActionsSettings } from './actions-settings.js';
import { checkActionsInUse, type WorkflowSource } from './actions-supply-chain-fetcher.js';
import { decodeFileContent } from './file-content.js';

export { ACTIONS_CONTROL_ID } from './actions-settings.js';

/** Workflow files read per repository, as for HH-GH-022. */
export const MAX_WORKFLOWS_PER_REPOSITORY = 30;
const REPOSITORY_CONCURRENCY = 8;
const WORKFLOW_DIRECTORY = '.github/workflows';
/** Local actions and reusable workflows read per repository. */
export const MAX_LOCAL_FILES_PER_REPOSITORY = 20;

interface RepositoryWorkflows {
  sources: WorkflowSource[];
  failure?: string;
}

/** Reads files from one repository's default branch, recording each gap. */
class RepositoryFiles {
  readonly failures: string[] = [];
  private readonly owner: string;
  private readonly repo: string;

  constructor(
    private readonly octokit: Octokit,
    readonly fullName: string,
    private readonly branch: string | undefined
  ) {
    [this.owner, this.repo] = fullName.split('/');
  }

  /** The response for a path, or undefined when it is not there (a failure is recorded). */
  async get(path: string): Promise<unknown> {
    try {
      const { data } = await this.octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
        owner: this.owner,
        repo: this.repo,
        path,
        ...(this.branch ? { ref: this.branch } : {}),
      });
      return data;
    } catch (error) {
      if (httpStatus(error) !== 404) this.failures.push(describeFailure(path, error));
      return undefined;
    }
  }

  async text(path: string): Promise<string | undefined> {
    const file = decodeFileContent(await this.get(path));
    if (file && 'tooLarge' in file) {
      this.failures.push(`${path}: too large to read`);
      return undefined;
    }
    return file?.text;
  }
}

/**
 * The local actions and reusable workflows (`./...`) the sources use, read from the same
 * repository, so a remote action wrapped in a local one is still checked. Followed to `maxDepth`
 * levels, at most MAX_LOCAL_FILES_PER_REPOSITORY files.
 */
async function readLocalSources(
  files: RepositoryFiles,
  sources: WorkflowSource[],
  maxDepth: number
): Promise<WorkflowSource[]> {
  const found: WorkflowSource[] = [];
  const seen = new Set<string>();
  let level = sources;
  for (let depth = 1; depth < maxDepth && level.length > 0; depth++) {
    const next: WorkflowSource[] = [];
    for (const source of level) {
      const uses =
        source.kind === 'action'
          ? (compositeActionUses(source.content) ?? [])
          : (parseWorkflow(source.content)?.uses ?? []);
      for (const value of uses) {
        const path = parseLocalReference(value);
        if (path === undefined || seen.has(path)) continue;
        if (seen.size >= MAX_LOCAL_FILES_PER_REPOSITORY) {
          files.failures.push(
            `more than ${MAX_LOCAL_FILES_PER_REPOSITORY} local actions; the rest were not read`
          );
          return found;
        }
        seen.add(path);
        const local = await readLocalSource(files, source, path);
        if (local) next.push(local);
      }
    }
    found.push(...next);
    level = next;
  }
  return found;
}

async function readLocalSource(
  files: RepositoryFiles,
  source: WorkflowSource,
  path: string
): Promise<WorkflowSource | undefined> {
  const via = `./${path}`;
  if (isReusableWorkflowPath(path)) {
    const content = await files.text(path);
    if (content === undefined) return undefined;
    if (!parseWorkflow(content)) files.failures.push(`${path}: could not be parsed`);
    return { repository: files.fullName, workflow: source.workflow, content, via };
  }
  const content =
    (await files.text(`${path}/action.yml`)) ?? (await files.text(`${path}/action.yaml`));
  if (content === undefined) return undefined;
  if (!compositeActionUses(content)) files.failures.push(`${path}/action.yml: could not be parsed`);
  return { repository: files.fullName, workflow: source.workflow, content, kind: 'action', via };
}

/** Read the workflow files of one repository's default branch, and the local actions they use. */
async function readWorkflows(
  octokit: Octokit,
  fullName: string,
  branch: string | undefined,
  maxDepth: number
): Promise<RepositoryWorkflows> {
  const files = new RepositoryFiles(octokit, fullName, branch);
  const listing = await files.get(WORKFLOW_DIRECTORY);
  const paths = (Array.isArray(listing) ? (listing as { path?: unknown; type?: unknown }[]) : [])
    .filter((entry) => entry.type === 'file' && typeof entry.path === 'string')
    .map((entry) => entry.path as string)
    .filter(isWorkflowFile);
  if (paths.length > MAX_WORKFLOWS_PER_REPOSITORY) {
    // Never silent: a workflow past the limit could be the one that matters.
    files.failures.push(
      `${paths.length} workflow files; only the first ${MAX_WORKFLOWS_PER_REPOSITORY} were read`
    );
  }

  const sources: WorkflowSource[] = [];
  for (const path of paths.slice(0, MAX_WORKFLOWS_PER_REPOSITORY)) {
    const content = await files.text(path);
    if (content === undefined) continue;
    // A file the YAML parser rejects may still run on GitHub, so it is a gap, not an empty file.
    if (!parseWorkflow(content)) files.failures.push(`${path}: could not be parsed`);
    sources.push({ repository: fullName, workflow: path, content });
  }
  sources.push(...(await readLocalSources(files, sources, maxDepth)));

  return files.failures.length > 0
    ? { sources, failure: `${fullName}: ${files.failures.join('; ')}` }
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
    ([key, branch]) => readWorkflows(octokit, names.get(key) ?? key, branch, settings.maxDepth)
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
    workflowsScanned: sources.filter((source) => source.via === undefined).length,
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
