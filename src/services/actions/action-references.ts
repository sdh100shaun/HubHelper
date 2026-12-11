/**
 * Parsing of `uses:` references and release versions for HH-GH-023.
 *
 * Pure helpers: no network access, so they are tested on their own.
 *
 * @module services/actions/action-references
 */

import { parse as parseYaml } from 'yaml';
import { isCommitSha } from '../sbom/sbom-files.js';

/** A remote action or reusable workflow named in a `uses:` value. */
export interface ActionReference {
  owner: string;
  repo: string;
  /** Sub-directory of the action, or the reusable workflow's path; undefined for a root action. */
  path?: string;
  ref: string;
  /** True for a reusable workflow (`owner/repo/.github/workflows/x.yml@ref`). */
  isWorkflow: boolean;
}

// GitHub owner names are letters, digits and hyphens; repository names also allow `.` and `_`.
const USES = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)((?:\/[^@\s]+)?)@([^\s@]+)$/;
const REUSABLE_WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const FULL_VERSION = /^v?(\d+\.\d+\.\d+)$/;

/**
 * Parse a `uses:` value. Local actions (`./...`), Docker images (`docker://...`) and anything
 * malformed give undefined: they are not remote actions the Actions policy or advisories cover.
 */
export function parseActionReference(uses: string): ActionReference | undefined {
  const match = USES.exec(uses.trim());
  if (!match) return undefined;
  const [, owner, repo, rest, ref] = match;
  if (repo === '.' || repo === '..') return undefined;
  const path = rest ? rest.slice(1).replace(/\/+$/, '') : undefined;
  if (path?.split('/').some((segment) => segment === '..' || segment === '')) return undefined;
  return {
    owner,
    repo,
    path: path || undefined,
    ref,
    isWorkflow: path !== undefined && REUSABLE_WORKFLOW.test(path),
  };
}

/** `owner/repo` or `owner/repo/path`; owner and repository are lower-cased, as GitHub ignores case. */
export function actionName(reference: ActionReference): string {
  const base = `${reference.owner}/${reference.repo}`.toLowerCase();
  return reference.path ? `${base}/${reference.path}` : base;
}

/** A key for one action at one ref. */
export function actionKey(reference: ActionReference): string {
  return `${actionName(reference)}@${reference.ref}`;
}

/** True when the ref is a full commit SHA rather than a tag or branch. */
export function isShaRef(reference: ActionReference): boolean {
  return isCommitSha(reference.ref);
}

/** `1.2.3` from a tag such as `v1.2.3`; undefined for anything less specific (`v1`, `main`). */
export function fullVersion(tag: string): string | undefined {
  return FULL_VERSION.exec(tag)?.[1];
}

/**
 * The release version a ref runs. A full version tag gives itself; otherwise (a SHA, or a
 * moving tag such as `v4`) the version is that of a full version tag on the same commit.
 *
 * @param tags - Tag names with the commit each points to.
 */
export function resolveVersion(
  ref: string,
  tags: readonly { name: string; sha: string }[]
): string | undefined {
  const direct = fullVersion(ref);
  if (direct) return direct;
  const commit = isCommitSha(ref)
    ? ref.toLowerCase()
    : tags.find((tag) => tag.name === ref)?.sha.toLowerCase();
  if (!commit) return undefined;
  const versions = tags
    .filter((tag) => tag.sha.toLowerCase() === commit)
    .map((tag) => fullVersion(tag.name))
    .filter((version): version is string => version !== undefined);
  // The highest, in case a commit carries several release tags.
  return versions.sort(compareVersions).at(-1);
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * The `uses:` values of a composite action's steps. Other action types (JavaScript, Docker) use
 * no other actions, and invalid YAML gives none, so one bad file does not stop the scan.
 */
export function compositeActionUses(content: string): string[] {
  let document: unknown;
  try {
    document = parseYaml(content);
  } catch {
    return [];
  }
  const runs = (document as { runs?: { using?: unknown; steps?: unknown } } | null)?.runs;
  if (runs?.using !== 'composite' || !Array.isArray(runs.steps)) return [];
  return runs.steps
    .map((step) => (step as { uses?: unknown } | null)?.uses)
    .filter((uses): uses is string => typeof uses === 'string');
}
