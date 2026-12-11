/**
 * Actions in use, and the checks HH-GH-023 makes that the organisation's
 * Actions policy cannot:
 *
 * - known advisories for the version in use (the policy allows by name, not version);
 * - a pinned SHA that is not in the action's own repository (a commit from a
 *   fork resolves through the fork network and still satisfies SHA pinning);
 * - an archived or disabled action repository (the policy does not track maintenance).
 *
 * Composite actions and reusable workflows are expanded to `maxDepth`, with a
 * cycle guard, and every lookup is cached for the run. Read-only. Failed
 * requests are recorded with their HTTP status only.
 *
 * @module services/actions/actions-supply-chain-fetcher
 */

import type { Octokit } from '@octokit/rest';
import type { ActionAdvisory, ActionRisk, ActionUsage, ActionUse } from '../../types/index.js';
import { mapWithConcurrency } from '../../utils/concurrency.js';
import { describeFailure, httpStatus, parseWorkflow } from '../sbom/sbom-files.js';
import {
  type ActionReference,
  actionKey,
  actionName,
  compositeActionUses,
  isShaRef,
  parseActionReference,
  resolveVersion,
} from './action-references.js';

/** Unique actions checked per run; each costs a few requests. The rest are counted, not checked. */
export const MAX_ACTIONS_CHECKED = 200;
/** Pages of 100 tags read per action repository, to find the release a SHA belongs to. */
export const MAX_TAG_PAGES = 3;
const ACTION_CONCURRENCY = 4;

/** A workflow file already read, with where it came from. */
export interface WorkflowSource {
  repository: string;
  workflow: string;
  content: string;
}

export interface ActionCheckOptions {
  /** How many levels of composite actions and reusable workflows to follow (1 = direct uses only). */
  maxDepth: number;
  maxActions?: number;
}

export interface ActionCheckResult {
  actions: ActionUsage[];
  actionsNotChecked: number;
}

interface Entry {
  reference: ActionReference;
  depth: number;
  direct: ActionUse[];
  parents: Set<string>;
  risks: ActionRisk[];
  advisories: ActionAdvisory[];
  version?: string;
  failures: string[];
}

interface RepoInfo {
  archived?: boolean;
  disabled?: boolean;
  default_branch?: string;
}

interface Tag {
  name: string;
  sha: string;
}

interface Advisory {
  ghsa_id?: string;
  severity?: string;
  summary?: string;
  html_url?: string;
  withdrawn_at?: string | null;
}

/** Results of request-level lookups, shared by every action from the same repository. */
class LookupCache {
  private readonly repos = new Map<string, Promise<RepoInfo | { failure: string }>>();
  private readonly tags = new Map<string, Promise<Tag[]>>();
  private readonly advisories = new Map<string, Promise<Advisory[] | { failure: string }>>();

  constructor(private readonly octokit: Octokit) {}

  repo(owner: string, repo: string): Promise<RepoInfo | { failure: string }> {
    const key = `${owner}/${repo}`.toLowerCase();
    let cached = this.repos.get(key);
    if (!cached) {
      cached = this.octokit
        .request('GET /repos/{owner}/{repo}', { owner, repo })
        .then(({ data }) => data as RepoInfo)
        .catch((error: unknown) => ({ failure: describeFailure('action repository', error) }));
      this.repos.set(key, cached);
    }
    return cached;
  }

  /** Up to MAX_TAG_PAGES pages of tags; an error gives the tags read so far. */
  tagList(owner: string, repo: string): Promise<Tag[]> {
    const key = `${owner}/${repo}`.toLowerCase();
    let cached = this.tags.get(key);
    if (!cached) {
      cached = this.readTags(owner, repo);
      this.tags.set(key, cached);
    }
    return cached;
  }

  private async readTags(owner: string, repo: string): Promise<Tag[]> {
    const tags: Tag[] = [];
    for (let page = 1; page <= MAX_TAG_PAGES; page++) {
      try {
        const { data } = await this.octokit.request('GET /repos/{owner}/{repo}/tags', {
          owner,
          repo,
          per_page: 100,
          page,
        });
        const batch = (data as { name?: string; commit?: { sha?: string } }[])
          .filter((tag) => typeof tag.name === 'string' && typeof tag.commit?.sha === 'string')
          .map((tag) => ({ name: tag.name as string, sha: tag.commit?.sha as string }));
        tags.push(...batch);
        if (batch.length < 100) break;
      } catch {
        break;
      }
    }
    return tags;
  }

  advisoriesFor(affects: string[]): Promise<Advisory[] | { failure: string }> {
    const key = affects.join(',');
    let cached = this.advisories.get(key);
    if (!cached) {
      cached = this.octokit
        .request('GET /advisories', { ecosystem: 'actions', affects: key, per_page: 100 })
        .then(({ data }) => (data as Advisory[]).filter((advisory) => !advisory.withdrawn_at))
        .catch((error: unknown) => ({ failure: describeFailure('advisories', error) }));
      this.advisories.set(key, cached);
    }
    return cached;
  }
}

function decode(data: unknown): string | undefined {
  const file = data as { content?: unknown; encoding?: unknown };
  if (typeof file.content !== 'string') return undefined;
  return Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
}

/** Read a file from an action's repository; undefined when it is not there. */
async function readActionFile(
  octokit: Octokit,
  reference: ActionReference,
  path: string,
  failures: string[]
): Promise<string | undefined> {
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
      owner: reference.owner,
      repo: reference.repo,
      path,
      ref: reference.ref,
    });
    return decode(data);
  } catch (error) {
    if (httpStatus(error) !== 404) failures.push(describeFailure(path, error));
    return undefined;
  }
}

/** The `uses:` values inside a composite action or reusable workflow. */
async function nestedUses(octokit: Octokit, entry: Entry): Promise<string[]> {
  const { reference, failures } = entry;
  if (reference.isWorkflow && reference.path) {
    const content = await readActionFile(octokit, reference, reference.path, failures);
    return content === undefined ? [] : (parseWorkflow(content)?.uses ?? []);
  }
  const prefix = reference.path ? `${reference.path}/` : '';
  const content =
    (await readActionFile(octokit, reference, `${prefix}action.yml`, failures)) ??
    (await readActionFile(octokit, reference, `${prefix}action.yaml`, failures));
  return content === undefined ? [] : compositeActionUses(content);
}

/**
 * Whether a SHA belongs to the action's own repository: it is a release tag's commit, or it is
 * on the default branch. Undefined when that could not be determined.
 */
async function isOwnCommit(
  octokit: Octokit,
  reference: ActionReference,
  info: RepoInfo,
  tags: Tag[],
  failures: string[]
): Promise<boolean | undefined> {
  const sha = reference.ref.toLowerCase();
  if (tags.some((tag) => tag.sha.toLowerCase() === sha)) return true;
  if (!info.default_branch) return undefined;
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/compare/{basehead}', {
      owner: reference.owner,
      repo: reference.repo,
      basehead: `${info.default_branch}...${reference.ref}`,
      per_page: 1,
    });
    const status = (data as { status?: string }).status;
    // "behind" or "identical": the commit is in the default branch's history.
    return status === 'behind' || status === 'identical';
  } catch (error) {
    const status = httpStatus(error);
    // Not found in the repository at all.
    if (status === 404 || status === 422) return false;
    failures.push(describeFailure('commit comparison', error));
    return undefined;
  }
}

async function checkEntry(octokit: Octokit, cache: LookupCache, entry: Entry): Promise<void> {
  const { reference, failures } = entry;
  const info = await cache.repo(reference.owner, reference.repo);
  if ('failure' in info) {
    failures.push(info.failure);
    return;
  }
  if (info.archived || info.disabled) entry.risks.push('unmaintained');

  const tags = await cache.tagList(reference.owner, reference.repo);
  entry.version = resolveVersion(reference.ref, tags);

  if (isShaRef(reference)) {
    const own = await isOwnCommit(octokit, reference, info, tags, failures);
    if (own === false) entry.risks.push('unreachable-sha');
  }

  // Advisories name the repository, or for an action in a sub-directory, sometimes its path.
  const names = [`${reference.owner}/${reference.repo}`.toLowerCase()];
  if (reference.path && !reference.isWorkflow) names.push(actionName(reference));
  const affects = names.map((name) => (entry.version ? `${name}@${entry.version}` : name));
  const advisories = await cache.advisoriesFor(affects);
  if ('failure' in advisories) {
    failures.push(advisories.failure);
    return;
  }
  if (advisories.length > 0) {
    entry.risks.push(entry.version ? 'vulnerable' : 'advisory-version-unknown');
    entry.advisories = advisories.map((advisory) => ({
      ghsaId: advisory.ghsa_id ?? 'unknown',
      severity: advisory.severity,
      summary: advisory.summary,
      url: advisory.html_url,
    }));
  }
}

function sameUse(a: ActionUse, b: ActionUse): boolean {
  return a.repository === b.repository && a.workflow === b.workflow && a.via === b.via;
}

/** Every place an action is used: directly, and through each action that pulls it in. */
function usesOf(
  key: string,
  entries: Map<string, Entry>,
  visiting = new Set<string>()
): ActionUse[] {
  const entry = entries.get(key);
  if (!entry || visiting.has(key)) return [];
  visiting.add(key);
  const uses = [...entry.direct];
  for (const parentKey of entry.parents) {
    const parent = entries.get(parentKey);
    if (!parent) continue;
    for (const use of usesOf(parentKey, entries, visiting)) {
      const nested = {
        repository: use.repository,
        workflow: use.workflow,
        via: actionName(parent.reference),
      };
      if (!uses.some((existing) => sameUse(existing, nested))) uses.push(nested);
    }
  }
  visiting.delete(key);
  return uses;
}

/** Find every remote action the workflows use, follow nested actions, and check each one. */
export async function checkActionsInUse(
  octokit: Octokit,
  sources: readonly WorkflowSource[],
  options: ActionCheckOptions
): Promise<ActionCheckResult> {
  const cache = new LookupCache(octokit);
  const maxActions = options.maxActions ?? MAX_ACTIONS_CHECKED;
  const entries = new Map<string, Entry>();
  let notChecked = 0;
  const skipped = new Set<string>();

  /** Record a use; returns the entry when it is new and should be checked. */
  const add = (
    uses: string,
    depth: number,
    use?: ActionUse,
    parent?: string
  ): Entry | undefined => {
    const reference = parseActionReference(uses);
    if (!reference) return undefined;
    const key = actionKey(reference);
    const existing = entries.get(key);
    if (existing) {
      if (use && !existing.direct.some((known) => sameUse(known, use))) existing.direct.push(use);
      if (parent && parent !== key) existing.parents.add(parent);
      return undefined;
    }
    if (entries.size >= maxActions) {
      if (!skipped.has(key)) {
        skipped.add(key);
        notChecked++;
      }
      return undefined;
    }
    const entry: Entry = {
      reference,
      depth,
      direct: use ? [use] : [],
      parents: new Set(parent ? [parent] : []),
      risks: [],
      advisories: [],
      failures: [],
    };
    entries.set(key, entry);
    return entry;
  };

  let level: Entry[] = [];
  for (const source of sources) {
    for (const uses of parseWorkflow(source.content)?.uses ?? []) {
      const entry = add(uses, 1, { repository: source.repository, workflow: source.workflow });
      if (entry) level.push(entry);
    }
  }

  while (level.length > 0) {
    const nested = await mapWithConcurrency(level, ACTION_CONCURRENCY, async (entry) => {
      await checkEntry(octokit, cache, entry);
      return entry.depth < options.maxDepth ? nestedUses(octokit, entry) : [];
    });
    const next: Entry[] = [];
    level.forEach((entry, index) => {
      for (const uses of nested[index]) {
        const child = add(uses, entry.depth + 1, undefined, actionKey(entry.reference));
        if (child) next.push(child);
      }
    });
    level = next;
  }

  const actions = [...entries.entries()].map(([key, entry]) => {
    const usage: ActionUsage = {
      action: actionName(entry.reference),
      ref: entry.reference.ref,
      version: entry.version,
      usedIn: usesOf(key, entries),
      risks: entry.risks,
      advisories: entry.advisories,
    };
    if (entry.failures.length > 0) usage.unavailable = entry.failures.join('; ');
    return usage;
  });
  return { actions, actionsNotChecked: notChecked };
}
