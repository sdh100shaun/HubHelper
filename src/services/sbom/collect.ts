/**
 * Collect HH-GH-022 data for `analyze`, using the control's own resolved
 * parameters so collection and evaluation always agree.
 *
 * @module services/sbom/collect
 */

import type { Octokit } from '@octokit/rest';
import type { Repository, SbomOrgSnapshot } from '../../types/index.js';
import { mapWithConcurrency } from '../../utils/concurrency.js';
import { fetchSbomSnapshot, type SbomRepoOptions } from './sbom-fetcher.js';
import { fetchSbomOrgSnapshot } from './sbom-org-fetcher.js';
import { readSbomSettings } from './sbom-settings.js';

export { SBOM_CONTROL_ID } from './sbom-settings.js';

/** Same as the repository fetcher's limit: enough to be quick, low enough for secondary rate limits. */
const SBOM_CONCURRENCY = 8;

export interface SbomCollection {
  repositories: Repository[];
  sbomOrg?: SbomOrgSnapshot;
}

/**
 * Collect the organisation snapshot (when the `org-ruleset` source is used) and
 * per-repository evidence. Archived repositories, and forks when skipped, get
 * no snapshot, so they cost no requests.
 */
export async function collectSbomData(
  octokit: Octokit,
  org: string,
  repositories: Repository[],
  parameters: Record<string, unknown>
): Promise<SbomCollection> {
  const settings = readSbomSettings(parameters);

  let sbomOrg: SbomOrgSnapshot | undefined;
  if (settings.sources.includes('org-ruleset')) {
    sbomOrg = await fetchSbomOrgSnapshot(octokit, org, {
      workflowPath: settings.orgWorkflowPath,
      workflowGenerators: settings.workflowGenerators,
    });
  }

  const options: SbomRepoOptions = {
    sources: settings.sources,
    acceptedFormats: settings.acceptedFormats,
    filePatterns: settings.filePatterns,
    workflowGenerators: settings.workflowGenerators,
    orgWorkflow:
      sbomOrg?.orgRepoId === undefined
        ? undefined
        : { repositoryId: sbomOrg.orgRepoId, path: settings.orgWorkflowPath },
    checkDependencies: settings.skipWithoutDependencies,
  };

  const enriched = await mapWithConcurrency(repositories, SBOM_CONCURRENCY, async (repo) => {
    if (repo.archived || (settings.skipForks && repo.fork)) return repo;
    return { ...repo, sbom: await fetchSbomSnapshot(octokit, repo, options) };
  });

  return { repositories: enriched, sbomOrg };
}
