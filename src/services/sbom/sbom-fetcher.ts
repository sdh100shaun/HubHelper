/**
 * Per-repository SBOM evidence for HH-GH-023.
 *
 * Sources are checked in the profile's order and collection stops at the
 * first accepted evidence, so a repository covered by the organisation's SBOM
 * ruleset costs one request. Read-only; needs Metadata and Contents read.
 *
 * Any failed request (other than "not found") leaves the repository marked
 * `incomplete` when no evidence was found, so it is reported as not assessed
 * rather than as missing an SBOM.
 *
 * Files and workflows are written by repository authors, so evidence is
 * checked rather than taken on trust: committed SBOMs are read and their
 * format taken from the content, workflows must run on a recurring event, and
 * only rules from organisation rulesets count as `org-ruleset` evidence.
 *
 * @module services/sbom/sbom-fetcher
 */

import type { Octokit } from '@octokit/rest';
import type {
  Repository,
  SbomEvidence,
  SbomFormat,
  SbomSnapshot,
  SbomSource,
} from '../../types/index.js';
import {
  describeFailure,
  formatFromContent,
  formatFromName,
  generatesSbom,
  httpStatus,
  isWorkflowFile,
  matchesSbomFile,
  parseWorkflow,
  RECURRING_WORKFLOW_TRIGGERS,
} from './sbom-files.js';

/** Upper bounds on per-repository reads, so one very large repository cannot dominate a run. */
export const MAX_WORKFLOW_FILES = 30;
export const MAX_CONTENT_SNIFFS = 3;
/** Files larger than this are not returned by the contents API; their format is taken from the name. */
export const MAX_READABLE_FILE_BYTES = 1_000_000;

export interface SbomRepoOptions {
  sources: readonly SbomSource[];
  acceptedFormats: readonly SbomFormat[];
  filePatterns: readonly string[];
  workflowGenerators: readonly string[];
  /** The organisation's SBOM workflow; the `org-ruleset` source is skipped without it. */
  orgWorkflow?: { repositoryId: number; path: string };
  /** Read the dependency graph when no evidence is found, to tell "nothing to inventory" apart. */
  checkDependencies: boolean;
}

interface TreeEntry {
  path?: string;
  type?: string;
  size?: number;
}

interface Tree {
  entries: TreeEntry[];
  truncated: boolean;
  /** Commit the tree was read at; files are read at the same commit. */
  sha?: string;
}

interface BranchRule {
  type: string;
  ruleset_source_type?: string;
  ruleset_id?: number;
  parameters?: { workflows?: { repository_id?: number; path?: string }[] };
}

/** Thrown inside collection when the repository has no commits; nothing to inventory. */
class EmptyRepositoryError extends Error {}

class RepositoryReader {
  private tree: Tree | undefined;
  readonly failures: string[] = [];
  readonly owner: string;
  readonly name: string;
  readonly branch: string;

  constructor(
    private readonly octokit: Octokit,
    repo: Repository
  ) {
    [this.owner, this.name] = repo.full_name.split('/');
    this.branch = repo.default_branch ?? 'HEAD';
  }

  async getTree(): Promise<Tree> {
    if (this.tree) return this.tree;
    try {
      const { data } = await this.octokit.request(
        'GET /repos/{owner}/{repo}/git/trees/{tree_sha}',
        { owner: this.owner, repo: this.name, tree_sha: this.branch, recursive: '1' }
      );
      const tree = data as { sha?: string; tree?: TreeEntry[]; truncated?: boolean };
      this.tree = { entries: tree.tree ?? [], truncated: tree.truncated === true, sha: tree.sha };
    } catch (error) {
      // 409: the repository is empty.
      if (httpStatus(error) === 409) throw new EmptyRepositoryError();
      this.failures.push(describeFailure('repository tree', error));
      this.tree = { entries: [], truncated: false };
    }
    return this.tree;
  }

  /** Read a file at the commit the tree was read at, so a push in between cannot change the answer. */
  async readFile(path: string): Promise<string | undefined> {
    try {
      const { data } = await this.octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
        owner: this.owner,
        repo: this.name,
        path,
        ref: this.tree?.sha ?? this.branch,
      });
      const file = data as { content?: string; encoding?: string };
      if (typeof file.content !== 'string') return undefined;
      return Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8').toString(
        'utf8'
      );
    } catch (error) {
      this.failures.push(describeFailure(path, error));
      return undefined;
    }
  }

  async request<T>(what: string, run: () => Promise<{ data: unknown }>): Promise<T | undefined> {
    try {
      return (await run()).data as T;
    } catch (error) {
      if (httpStatus(error) !== 404) this.failures.push(describeFailure(what, error));
      return undefined;
    }
  }
}

async function fromOrgRuleset(
  reader: RepositoryReader,
  octokit: Octokit,
  orgWorkflow: NonNullable<SbomRepoOptions['orgWorkflow']>
): Promise<SbomEvidence[]> {
  // Returns only rules from active rulesets that apply to this branch, so the
  // ruleset's conditions, exclusions and evaluate mode are already resolved.
  const rules = await reader.request<BranchRule[]>('branch rules', async () => ({
    data: await octokit.paginate('GET /repos/{owner}/{repo}/rules/branches/{branch}', {
      owner: reader.owner,
      repo: reader.name,
      branch: reader.branch,
      per_page: 100,
    }),
  }));

  // Repository rulesets also appear here. A repository administrator chooses
  // their commit and can remove them, so only organisation rulesets count.
  return (rules ?? [])
    .filter(
      (rule) =>
        rule.type === 'workflows' &&
        rule.ruleset_source_type === 'Organization' &&
        rule.parameters?.workflows?.some(
          (workflow) =>
            workflow.repository_id === orgWorkflow.repositoryId &&
            workflow.path === orgWorkflow.path
        )
    )
    .map((rule) => ({
      source: 'org-ruleset' as const,
      location: orgWorkflow.path,
      format: 'unknown' as const,
      rulesetId: rule.ruleset_id,
    }));
}

async function fromCommittedFiles(
  reader: RepositoryReader,
  options: SbomRepoOptions
): Promise<SbomEvidence[]> {
  const tree = await reader.getTree();
  const candidates = tree.entries.filter(
    (entry): entry is { path: string; type: string; size?: number } =>
      entry.type === 'blob' &&
      typeof entry.path === 'string' &&
      entry.size !== 0 &&
      matchesSbomFile(entry.path, options.filePatterns)
  );

  let reads = 0;
  for (const { path, size } of candidates) {
    let format: SbomFormat;
    if (size !== undefined && size > MAX_READABLE_FILE_BYTES) {
      // Too large for the contents API; a file this size is unlikely to be a placeholder.
      format = formatFromName(path);
    } else {
      // A name alone is not evidence: an empty or unrelated file could carry it.
      if (reads >= MAX_CONTENT_SNIFFS) break;
      reads++;
      const content = await reader.readFile(path);
      if (content === undefined || content.trim().length === 0) continue;
      format = formatFromContent(content);
    }
    if (options.acceptedFormats.includes(format)) {
      return [{ source: 'committed', location: path, format }];
    }
  }
  return [];
}

async function fromReleaseAssets(
  reader: RepositoryReader,
  octokit: Octokit,
  options: SbomRepoOptions
): Promise<SbomEvidence[]> {
  const release = await reader.request<{ assets?: { name?: string }[] }>('latest release', () =>
    octokit.request('GET /repos/{owner}/{repo}/releases/latest', {
      owner: reader.owner,
      repo: reader.name,
    })
  );

  for (const asset of release?.assets ?? []) {
    if (typeof asset.name !== 'string' || !matchesSbomFile(asset.name, options.filePatterns)) {
      continue;
    }
    const format = formatFromName(asset.name);
    if (options.acceptedFormats.includes(format)) {
      return [{ source: 'release-asset', location: asset.name, format }];
    }
  }
  return [];
}

async function fromOwnWorkflows(
  reader: RepositoryReader,
  octokit: Octokit,
  options: SbomRepoOptions
): Promise<SbomEvidence[]> {
  const tree = await reader.getTree();
  // A truncated tree may leave out .github/workflows, so list that directory directly.
  const paths = tree.truncated
    ? await listWorkflowDirectory(reader, octokit)
    : tree.entries.map((entry) => entry.path);
  const workflowFiles = paths
    .filter((path): path is string => typeof path === 'string' && isWorkflowFile(path))
    .slice(0, MAX_WORKFLOW_FILES);

  for (const path of workflowFiles) {
    const content = await reader.readFile(path);
    const workflow = content === undefined ? undefined : parseWorkflow(content);
    if (
      workflow?.triggers.some((trigger) => RECURRING_WORKFLOW_TRIGGERS.includes(trigger)) &&
      generatesSbom(workflow, options.workflowGenerators)
    ) {
      return [{ source: 'workflow', location: path, format: 'unknown' }];
    }
  }
  return [];
}

async function listWorkflowDirectory(
  reader: RepositoryReader,
  octokit: Octokit
): Promise<(string | undefined)[]> {
  const entries = await reader.request<{ path?: string; type?: string }[]>(
    'workflow directory',
    () =>
      octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
        owner: reader.owner,
        repo: reader.name,
        path: '.github/workflows',
        ref: reader.branch,
      })
  );
  return Array.isArray(entries)
    ? entries.filter((entry) => entry.type === 'file').map((entry) => entry.path)
    : [];
}

async function readHasDependencies(
  reader: RepositoryReader,
  octokit: Octokit
): Promise<boolean | undefined> {
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/dependency-graph/sbom', {
      owner: reader.owner,
      repo: reader.name,
    });
    const sbom = (
      data as { sbom?: { packages?: { SPDXID?: string }[]; documentDescribes?: string[] } }
    ).sbom;
    const described = new Set(sbom?.documentDescribes ?? []);
    // The export lists the repository itself as a package; anything else is a dependency.
    return (sbom?.packages ?? []).some((pkg) => !described.has(pkg.SPDXID ?? ''));
  } catch {
    // Dependency graph off or not readable: unknown, so the repository is still assessed.
    return undefined;
  }
}

/** Collect SBOM evidence for one repository. */
export async function fetchSbomSnapshot(
  octokit: Octokit,
  repo: Repository,
  options: SbomRepoOptions
): Promise<SbomSnapshot> {
  const reader = new RepositoryReader(octokit, repo);
  const evidence: SbomEvidence[] = [];
  let truncated = false;

  try {
    for (const source of options.sources) {
      if (source === 'org-ruleset' && options.orgWorkflow) {
        evidence.push(...(await fromOrgRuleset(reader, octokit, options.orgWorkflow)));
      } else if (source === 'committed') {
        evidence.push(...(await fromCommittedFiles(reader, options)));
        truncated = truncated || (await reader.getTree()).truncated;
      } else if (source === 'release-asset') {
        evidence.push(...(await fromReleaseAssets(reader, octokit, options)));
      } else if (source === 'workflow') {
        evidence.push(...(await fromOwnWorkflows(reader, octokit, options)));
      }
      if (evidence.length > 0) return { evidence };
    }
  } catch (error) {
    if (error instanceof EmptyRepositoryError) return { evidence: [], hasDependencies: false };
    throw error;
  }

  const snapshot: SbomSnapshot = { evidence };
  if (truncated) reader.failures.push('repository tree too large to list in full');
  if (reader.failures.length > 0) snapshot.incomplete = reader.failures.join('; ');
  if (options.checkDependencies)
    snapshot.hasDependencies = await readHasDependencies(reader, octokit);
  return snapshot;
}
