/**
 * Organisation-wide SBOM setup for HH-GH-023, collected once per run:
 * the rulesets that require the SBOM workflow in `<org>/.github`, whether that
 * workflow is sound at the commit the rulesets use, whether `<org>/.github` is
 * protected, and whether other repositories are allowed to use its workflow.
 *
 * Read-only. Needs organisation Administration read for rulesets and the
 * repository's Actions access setting; without it those parts are reported
 * as unavailable rather than as findings.
 *
 * @module services/sbom/sbom-org-fetcher
 */

import type { Octokit } from '@octokit/rest';
import {
  branchProtectionGaps,
  DEFAULT_BRANCH_PROTECTION_REQUIREMENTS,
} from '../../evaluators/default-branch-protection-evaluator.js';
import type { SbomOrgSnapshot, SbomRuleset } from '../../types/index.js';
import { fetchRepositoryWithProtection } from '../branch-protection-fetcher.js';
import {
  describeFailure,
  generatesSbom,
  httpStatus,
  isCommitSha,
  parseWorkflow,
  RULESET_WORKFLOW_TRIGGERS,
} from './sbom-files.js';

/** The organisation's default repository, which holds the shared SBOM workflow. */
export const ORG_DEFAULT_REPOSITORY = '.github';

export interface SbomOrgOptions {
  /** Path of the SBOM workflow in `<org>/.github`. */
  workflowPath: string;
  /** Markers that show a workflow generates an SBOM. */
  workflowGenerators: readonly string[];
}

interface RulesetSummary {
  id: number;
  target?: string;
}

interface WorkflowReference {
  repository_id?: number;
  path?: string;
  ref?: string;
  sha?: string;
}

interface RulesetDetail {
  id: number;
  name: string;
  target?: string;
  enforcement: SbomRuleset['enforcement'];
  bypass_actors?: { actor_id?: number | null; actor_type?: string }[];
  rules?: { type: string; parameters?: { workflows?: WorkflowReference[] } }[];
}

interface OrgRepo {
  id: number;
  visibility?: string;
  private: boolean;
  default_branch: string;
}

/** The workflow reference in a ruleset that names the SBOM workflow, if there is one. */
export function findSbomWorkflowReference(
  rules: RulesetDetail['rules'],
  orgRepoId: number,
  workflowPath: string
): WorkflowReference | undefined {
  for (const rule of rules ?? []) {
    if (rule.type !== 'workflows') continue;
    const match = rule.parameters?.workflows?.find(
      (workflow) => workflow.repository_id === orgRepoId && workflow.path === workflowPath
    );
    if (match) return match;
  }
  return undefined;
}

function toSbomRuleset(detail: RulesetDetail, reference: WorkflowReference): SbomRuleset {
  // Only `sha` pins a commit: `ref` names a branch or tag, even one whose name looks like a SHA.
  const pinnedBy = isCommitSha(reference.sha) ? 'sha' : 'ref';
  return {
    id: detail.id,
    name: detail.name,
    enforcement: detail.enforcement,
    pinnedBy,
    pin: reference.sha ?? reference.ref,
    bypassActors: (detail.bypass_actors ?? []).map(
      (actor) => `${actor.actor_type ?? 'unknown'}:${actor.actor_id ?? 'any'}`
    ),
  };
}

type OrgRepoRead = { repo: OrgRepo } | { missing: true } | { failure: string };

async function readOrgRepo(octokit: Octokit, org: string): Promise<OrgRepoRead> {
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}', {
      owner: org,
      repo: ORG_DEFAULT_REPOSITORY,
    });
    return { repo: data as OrgRepo };
  } catch (error) {
    if (httpStatus(error) === 404) return { missing: true };
    return { failure: describeFailure(`${org}/${ORG_DEFAULT_REPOSITORY}`, error) };
  }
}

interface RulesetRead {
  rulesets: SbomRuleset[];
  /** Set when the list, or any ruleset in it, could not be read. */
  failure?: string;
}

async function readSbomRulesets(
  octokit: Octokit,
  org: string,
  orgRepoId: number,
  workflowPath: string
): Promise<RulesetRead> {
  let summaries: RulesetSummary[];
  try {
    summaries = (await octokit.paginate('GET /orgs/{org}/rulesets', {
      org,
      per_page: 100,
    })) as RulesetSummary[];
  } catch (error) {
    return { rulesets: [], failure: describeFailure('organisation rulesets', error) };
  }

  // Read each ruleset on its own, so one failure keeps the rest for the workflow checks.
  const rulesets: SbomRuleset[] = [];
  const failures: string[] = [];
  for (const summary of summaries) {
    if (summary.target !== undefined && summary.target !== 'branch') continue;
    try {
      const { data } = await octokit.request('GET /orgs/{org}/rulesets/{ruleset_id}', {
        org,
        ruleset_id: summary.id,
      });
      const detail = data as RulesetDetail;
      const reference = findSbomWorkflowReference(detail.rules, orgRepoId, workflowPath);
      if (reference) rulesets.push(toSbomRuleset(detail, reference));
    } catch (error) {
      failures.push(describeFailure(`organisation ruleset ${summary.id}`, error));
    }
  }
  return failures.length > 0 ? { rulesets, failure: failures.join('; ') } : { rulesets };
}

/** Problems with the workflow file at one ref; empty when it would generate an SBOM. */
async function checkWorkflowAt(
  octokit: Octokit,
  org: string,
  options: SbomOrgOptions,
  ref: string
): Promise<string[]> {
  let content: string;
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
      owner: org,
      repo: ORG_DEFAULT_REPOSITORY,
      path: options.workflowPath,
      ref,
    });
    const file = data as { content?: string; encoding?: string };
    if (typeof file.content !== 'string') return [`${options.workflowPath} is not a file`];
    content = Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8').toString(
      'utf8'
    );
  } catch (error) {
    if (httpStatus(error) === 404) return [`${options.workflowPath} does not exist at ${ref}`];
    return [describeFailure(`${options.workflowPath} at ${ref}`, error)];
  }

  const workflow = parseWorkflow(content);
  if (!workflow) return [`${options.workflowPath} at ${ref} is not a valid workflow`];

  const problems: string[] = [];
  if (!workflow.triggers.some((trigger) => RULESET_WORKFLOW_TRIGGERS.includes(trigger))) {
    problems.push(
      `${options.workflowPath} at ${ref} has no ${RULESET_WORKFLOW_TRIGGERS.join(', ')} trigger, so a ruleset cannot run it`
    );
  }
  if (!generatesSbom(workflow, options.workflowGenerators)) {
    problems.push(`${options.workflowPath} at ${ref} has no recognised SBOM generation step`);
  }
  return problems;
}

/** The refs to validate: what active rulesets pin, else what any ruleset pins, else the default branch. */
function refsToCheck(rulesets: SbomRuleset[], defaultBranch: string): string[] {
  const active = rulesets.filter((ruleset) => ruleset.enforcement === 'active');
  const pins = (active.length > 0 ? active : rulesets)
    .map((ruleset) => ruleset.pin)
    .filter((pin): pin is string => pin !== undefined);
  return pins.length > 0 ? [...new Set(pins)] : [defaultBranch];
}

/**
 * Collect the organisation's SBOM setup. Failures are recorded on the
 * snapshot, never thrown, so one failed read does not drop the whole control.
 */
export async function fetchSbomOrgSnapshot(
  octokit: Octokit,
  org: string,
  options: SbomOrgOptions
): Promise<SbomOrgSnapshot> {
  const snapshot: SbomOrgSnapshot = {
    org,
    workflowPath: options.workflowPath,
    rulesets: [],
    workflowProblems: [],
    orgRepoProtectionGaps: [],
  };

  const read = await readOrgRepo(octokit, org);
  if ('failure' in read) {
    snapshot.orgRepoUnavailable = read.failure;
    return snapshot;
  }
  if ('missing' in read) {
    snapshot.workflowProblems.push(
      `${org}/${ORG_DEFAULT_REPOSITORY} does not exist, or the token cannot see it`
    );
    return snapshot;
  }
  const orgRepo = read.repo;
  snapshot.orgRepoId = orgRepo.id;
  snapshot.orgRepoVisibility = (orgRepo.visibility ??
    (orgRepo.private ? 'private' : 'public')) as SbomOrgSnapshot['orgRepoVisibility'];

  const rulesets = await readSbomRulesets(octokit, org, orgRepo.id, options.workflowPath);
  snapshot.rulesets = rulesets.rulesets;
  if (rulesets.failure) snapshot.rulesetsUnavailable = rulesets.failure;

  for (const ref of refsToCheck(snapshot.rulesets, orgRepo.default_branch)) {
    snapshot.workflowProblems.push(...(await checkWorkflowAt(octokit, org, options, ref)));
  }

  try {
    const repository = await fetchRepositoryWithProtection(
      octokit,
      `${org}/${ORG_DEFAULT_REPOSITORY}`
    );
    if (repository.branch_protection) {
      snapshot.orgRepoProtectionGaps = branchProtectionGaps(
        repository.branch_protection,
        DEFAULT_BRANCH_PROTECTION_REQUIREMENTS
      );
    }
  } catch (error) {
    snapshot.orgRepoProtectionUnavailable = describeFailure('branch protection', error);
  }

  if (snapshot.orgRepoVisibility !== 'public') {
    try {
      const { data } = await octokit.request(
        'GET /repos/{owner}/{repo}/actions/permissions/access',
        { owner: org, repo: ORG_DEFAULT_REPOSITORY }
      );
      snapshot.accessLevel = (data as { access_level?: string }).access_level;
    } catch {
      // Unknown access level: reported as not assessed, not as a finding.
    }
  }

  return snapshot;
}
