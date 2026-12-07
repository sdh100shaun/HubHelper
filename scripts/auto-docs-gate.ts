/**
 * Decides whether the auto-docs workflow (.github/workflows/auto-docs.md) should
 * run its agent for a pull request.
 *
 * Usage (Node 24 runs TypeScript directly):
 *   node scripts/auto-docs-gate.ts < gate-input.json
 *
 * Reads a GateInput JSON object on stdin and prints `should-run=true|false` and
 * `reason=<text>` lines, ready to append to $GITHUB_OUTPUT.
 *
 * Kept free of imports beyond Node built-ins, and free of TypeScript-only
 * runtime syntax (enums, parameter properties), so Node's type stripping can
 * run it without a build step.
 */

import { readFileSync } from 'node:fs';

/** Conventional-commit types that are documented automatically. */
export const AUTO_TYPES = ['feat', 'fix'] as const;

/** Label that forces a run for any PR type, and re-runs it on demand. */
export const GENERATE_LABEL = 'docs:generate';

/** Label that turns the workflow off for a PR. */
export const SKIP_LABEL = 'docs:skip';

/** Marker the workflow puts in the subject of every docs commit it pushes. */
export const COMMIT_MARKER = '[auto-docs]';

/** Prefix of the placeholder values set before the auto-docs App exists. */
export const PLACEHOLDER_PREFIX = 'PLACEHOLDER';

export interface GateInput {
  /**
   * `pull_request` activity type (`opened`, `synchronize`, `labeled`…), or
   * `workflow_dispatch` for a manual run.
   */
  action: string;
  /** `open` or `closed`. Only checked for manual runs; PR events are always on open PRs. */
  state?: string;
  /** `vars.AUTO_DOCS_APP_CLIENT_ID`: empty or a placeholder means the App isn't set up. */
  appClientId?: string;
  /** Name of the label that was added, for `labeled` events. */
  addedLabel?: string;
  title: string;
  draft: boolean;
  labels: string[];
  /** `owner/repo` of the PR head and of the base repository. */
  headRepo: string;
  baseRepo: string;
  /** Login of the account that caused the event (`github.actor`). */
  actor: string;
  /** Login of the auto-docs GitHub App's bot user, e.g. `hubhelper-docs[bot]`. */
  botLogin?: string;
  /** Full message of the PR's head commit. */
  headCommitMessage: string;
}

export interface GateDecision {
  run: boolean;
  reason: string;
}

const TYPE_PATTERN = /^([a-z]+)(\([^)]*\))?!?:\s/;

/** Returns the conventional-commit type of a PR title, or undefined if it has none. */
export function conventionalType(title: string): string | undefined {
  return TYPE_PATTERN.exec(title.trim())?.[1];
}

function sameLogin(a: string, b: string): boolean {
  const normalise = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '');
  return normalise(a) === normalise(b);
}

/** True when the App's client ID is missing or still the placeholder. */
export function appMissing(clientId: string | undefined): boolean {
  const value = clientId?.trim() ?? '';
  return value === '' || value.toUpperCase().startsWith(PLACEHOLDER_PREFIX);
}

export function decide(input: GateInput): GateDecision {
  const labels = input.labels.map((label) => label.toLowerCase());

  // Without the App, safe outputs can't push or comment: skip before paying for inference.
  if (appMissing(input.appClientId)) {
    return { run: false, reason: 'auto-docs GitHub App is not configured yet' };
  }
  if (input.headRepo.toLowerCase() !== input.baseRepo.toLowerCase()) {
    return { run: false, reason: 'pull request is from a fork' };
  }
  // A manual run is an explicit request: it runs on any type, on drafts and
  // despite docs:skip, but only on an open pull request in this repository.
  if (input.action === 'workflow_dispatch') {
    if (input.state !== 'open') {
      return { run: false, reason: 'pull request is not open' };
    }
    return { run: true, reason: 'manual run' };
  }
  if (input.draft) {
    return { run: false, reason: 'pull request is a draft' };
  }
  if (labels.includes(SKIP_LABEL)) {
    return { run: false, reason: `pull request has the ${SKIP_LABEL} label` };
  }
  if (input.botLogin && sameLogin(input.actor, input.botLogin)) {
    return { run: false, reason: 'event was caused by the auto-docs App' };
  }

  // A label only matters when it is the label that asks for docs; any other
  // label being added must not start a (paid) run.
  if (input.action === 'labeled') {
    if (input.addedLabel?.toLowerCase() === GENERATE_LABEL) {
      return { run: true, reason: `${GENERATE_LABEL} label added` };
    }
    return { run: false, reason: 'label added is not docs:generate' };
  }

  if (input.headCommitMessage.split('\n', 1)[0].includes(COMMIT_MARKER)) {
    return { run: false, reason: 'head commit was pushed by auto-docs' };
  }
  if (labels.includes(GENERATE_LABEL)) {
    return { run: true, reason: `pull request has the ${GENERATE_LABEL} label` };
  }

  const type = conventionalType(input.title);
  if (type && (AUTO_TYPES as readonly string[]).includes(type)) {
    return { run: true, reason: `pull request type is ${type}` };
  }
  return {
    run: false,
    reason: `pull request type is ${type ?? 'not conventional'}; only feat and fix run automatically`,
  };
}

/** Formats a decision as `$GITHUB_OUTPUT` lines. */
export function toOutputLines(decision: GateDecision): string {
  return `should-run=${decision.run}\nreason=${decision.reason.replace(/[\r\n]+/g, ' ')}\n`;
}

// Run only as a script, not when a test imports it. `import.meta` is avoided
// because the test runner compiles this file to CommonJS.
if (process.argv[1]?.endsWith('auto-docs-gate.ts')) {
  const input = JSON.parse(readFileSync(0, 'utf8')) as GateInput;
  process.stdout.write(toOutputLines(decide(input)));
}
