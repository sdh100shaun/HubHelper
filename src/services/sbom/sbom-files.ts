/**
 * SBOM file and workflow recognition for HH-GH-023.
 *
 * Pure helpers: no network access, so they are shared by the repository and
 * organisation fetchers and tested on their own.
 *
 * @module services/sbom/sbom-files
 */

import { posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SbomFormat, SbomSource } from '../../types/index.js';

/** Every evidence source HH-GH-023 understands, in the default checking order. */
export const SBOM_SOURCES: readonly SbomSource[] = [
  'org-ruleset',
  'committed',
  'release-asset',
  'workflow',
];

export const SBOM_FORMATS: readonly SbomFormat[] = ['spdx', 'cyclonedx', 'unknown'];

/** Events a ruleset workflow can run on; the SBOM workflow needs at least one of them. */
export const RULESET_WORKFLOW_TRIGGERS = ['pull_request', 'pull_request_target', 'merge_group'];

/**
 * Events after which a repository's own workflow counts as generating SBOMs. A workflow that only
 * runs by hand (`workflow_dispatch`) or from another workflow is not evidence on its own.
 */
export const RECURRING_WORKFLOW_TRIGGERS = [
  ...RULESET_WORKFLOW_TRIGGERS,
  'push',
  'release',
  'schedule',
];

/** Limits on profile glob patterns, which are matched against every path in every repository. */
export const MAX_FILE_PATTERNS = 50;
export const MAX_FILE_PATTERN_LENGTH = 200;
const MAX_PATTERN_WILDCARDS = 6;

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;
/** Directories whose files are test data or third-party code, not the repository's own SBOM. */
const IGNORED_DIRECTORY =
  /(^|\/)(tests?|__tests__|testdata|fixtures?|examples?|node_modules|vendor)\//i;

/**
 * Why a glob pattern is refused, or undefined when it is safe. Braces and extglobs are refused
 * because Node's matcher expands them on every call, so `{1..200000}` or `*(a|aa)` can stall a run
 * for seconds per path; the length and wildcard caps bound the cost of the rest.
 */
export function unsafeFilePatternReason(pattern: string): string | undefined {
  if (pattern.length === 0) return 'is empty';
  if (pattern.length > MAX_FILE_PATTERN_LENGTH) {
    return `is longer than ${MAX_FILE_PATTERN_LENGTH} characters`;
  }
  if (/[{}()]/.test(pattern)) return 'uses braces or extglob groups, which are not supported';
  if ((pattern.match(/\*+/g) ?? []).length > MAX_PATTERN_WILDCARDS) {
    return `has more than ${MAX_PATTERN_WILDCARDS} wildcards`;
  }
  return undefined;
}

/**
 * True when a path or asset name matches any of the glob patterns, ignoring case. Files in test,
 * fixture, example and vendored directories never match. `**` in Node's matcher skips dot
 * directories, so a path is also tried with the leading dot of each directory removed, which lets
 * `**` patterns find `.sbom/sbom.json`.
 */
export function matchesSbomFile(name: string, patterns: readonly string[]): boolean {
  const lower = name.toLowerCase();
  if (IGNORED_DIRECTORY.test(lower)) return false;
  const segments = lower.split('/');
  const undotted = segments
    .map((segment, index) => (index < segments.length - 1 ? segment.replace(/^\.+/, '') : segment))
    .join('/');
  return patterns.some((pattern) => {
    const glob = pattern.toLowerCase();
    return (
      posix.matchesGlob(lower, glob) || (undotted !== lower && posix.matchesGlob(undotted, glob))
    );
  });
}

/** SBOM format from a file name; `unknown` for ambiguous names such as `sbom.json`. */
export function formatFromName(name: string): SbomFormat {
  const base = posix.basename(name.toLowerCase());
  if (/\.spdx(\.(json|ya?ml|xml|rdf|tv))?$/.test(base)) return 'spdx';
  if (/\.(cdx|cyclonedx)\.(json|xml)$/.test(base) || /^bom\.(json|xml)$/.test(base)) {
    return 'cyclonedx';
  }
  return 'unknown';
}

/** SBOM format from the start of a file's content; `unknown` when neither marker is present. */
export function formatFromContent(content: string): SbomFormat {
  const head = content.slice(0, 4096);
  if (/spdxversion/i.test(head)) return 'spdx';
  if (/"bomFormat"\s*:\s*"CycloneDX"|cyclonedx\.org\/schema\/bom/i.test(head)) return 'cyclonedx';
  return 'unknown';
}

/** True for workflow files under `.github/workflows/`. */
export function isWorkflowFile(path: string): boolean {
  return WORKFLOW_FILE.test(path);
}

/** True when a ref is a full 40-character commit SHA. */
export function isCommitSha(ref: string | undefined): boolean {
  return ref !== undefined && COMMIT_SHA.test(ref);
}

export interface ParsedWorkflow {
  /** Event names under `on:`. */
  triggers: string[];
  /** Every `uses:` value, from steps and from jobs that call reusable workflows. */
  uses: string[];
  /** Every `run:` script, without shell comments. Jobs and steps with `if: false` are left out. */
  runs: string[];
}

/** True for a job or step `if:` that can never be true, such as `false` or `${{ false }}`. */
function isNeverRun(condition: unknown): boolean {
  if (condition === false) return true;
  return typeof condition === 'string' && /^\s*(\$\{\{\s*)?false(\s*\}\})?\s*$/i.test(condition);
}

/** A shell script without its comments, so a generator named only in a comment does not count. */
export function stripShellComments(script: string): string {
  return script
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, '$1'))
    .join('\n');
}

function triggerNames(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.filter((event): event is string => typeof event === 'string');
  if (on && typeof on === 'object') return Object.keys(on);
  return [];
}

/**
 * Parse a workflow file. Returns undefined for content that is not a workflow
 * (invalid YAML or no `jobs:`), so one bad file does not stop the scan.
 */
export function parseWorkflow(content: string): ParsedWorkflow | undefined {
  let document: unknown;
  try {
    document = parseYaml(content);
  } catch {
    return undefined;
  }
  if (!document || typeof document !== 'object') return undefined;

  const { on, jobs } = document as { on?: unknown; jobs?: unknown };
  if (!jobs || typeof jobs !== 'object') return undefined;

  const uses: string[] = [];
  const runs: string[] = [];
  for (const job of Object.values(jobs as Record<string, unknown>)) {
    if (!job || typeof job !== 'object') continue;
    const {
      uses: jobUses,
      steps,
      if: jobIf,
    } = job as { uses?: unknown; steps?: unknown; if?: unknown };
    if (isNeverRun(jobIf)) continue;
    if (typeof jobUses === 'string') uses.push(jobUses);
    if (!Array.isArray(steps)) continue;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const {
        uses: stepUses,
        run,
        if: stepIf,
      } = step as { uses?: unknown; run?: unknown; if?: unknown };
      if (isNeverRun(stepIf)) continue;
      if (typeof stepUses === 'string') uses.push(stepUses);
      if (typeof run === 'string') runs.push(stripShellComments(run));
    }
  }

  return { triggers: triggerNames(on), uses, runs };
}

/** True when any `uses:` or `run:` contains one of the generator markers, ignoring case. */
export function generatesSbom(workflow: ParsedWorkflow, generators: readonly string[]): boolean {
  const haystacks = [...workflow.uses, ...workflow.runs].map((text) => text.toLowerCase());
  return generators.some((generator) => {
    const needle = generator.toLowerCase();
    return needle.length > 0 && haystacks.some((text) => text.includes(needle));
  });
}

/** HTTP status of an Octokit error, if it has one. */
export function httpStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/** A short, safe description of a failed request: the status only, never the message or URL. */
export function describeFailure(what: string, error: unknown): string {
  const status = httpStatus(error);
  return status === undefined ? `${what} could not be read` : `${what}: HTTP ${status}`;
}
