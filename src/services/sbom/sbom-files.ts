/**
 * SBOM file and workflow recognition for HH-GH-022.
 *
 * Pure helpers: no network access, so they are shared by the repository and
 * organisation fetchers and tested on their own.
 *
 * @module services/sbom/sbom-files
 */

import { posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SbomFormat, SbomSource } from '../../types/index.js';

/** Every evidence source HH-GH-022 understands, in the default checking order. */
export const SBOM_SOURCES: readonly SbomSource[] = [
  'org-ruleset',
  'committed',
  'release-asset',
  'workflow',
];

export const SBOM_FORMATS: readonly SbomFormat[] = ['spdx', 'cyclonedx', 'unknown'];

/** Events a ruleset workflow can run on; the SBOM workflow needs at least one of them. */
export const RULESET_WORKFLOW_TRIGGERS = ['pull_request', 'pull_request_target', 'merge_group'];

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;

/** True when a path or asset name matches any of the glob patterns, ignoring case. */
export function matchesSbomFile(name: string, patterns: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return patterns.some((pattern) => posix.matchesGlob(lower, pattern.toLowerCase()));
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
  /** Every `run:` script. */
  runs: string[];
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
    const { uses: jobUses, steps } = job as { uses?: unknown; steps?: unknown };
    if (typeof jobUses === 'string') uses.push(jobUses);
    if (!Array.isArray(steps)) continue;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const { uses: stepUses, run } = step as { uses?: unknown; run?: unknown };
      if (typeof stepUses === 'string') uses.push(stepUses);
      if (typeof run === 'string') runs.push(run);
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
