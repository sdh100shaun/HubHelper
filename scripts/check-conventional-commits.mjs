#!/usr/bin/env node
/**
 * Check commit subjects and pull request titles against Conventional Commits v1.0.0,
 * using the types CLAUDE.md allows. Squash merges use the pull request title as the
 * commit message, so the title matters most.
 *
 * Usage: check-conventional-commits.mjs [--title] "<subject>" ...   (or one subject per line on stdin)
 * Exits 1 and lists every subject that does not match, or when there is nothing to check.
 * --title checks a pull request title: it becomes the squash commit, so GitHub's own
 * merge and suggestion subjects are not exempt there.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'security',
  'revert',
];

const PATTERN = new RegExp(`^(${TYPES.join('|')})(\\([\\w./-]+\\))?!?: \\S`);

/**
 * Subjects GitHub writes itself: merge commits, the Revert button's default title and
 * committed review suggestions. Squash merges replace them with the pull request title.
 */
const GITHUB_GENERATED =
  /^(Merge (branch|pull request|remote-tracking branch) |Revert "|Apply suggestions? from code review$)/;

/** @param {string} subject */
export const isConventional = (subject) => PATTERN.test(subject);

/**
 * @param {string[]} subjects
 * @param {{ title?: boolean }} [options] title: no GitHub-generated exemptions
 * @returns {string[]} the subjects that fail the check
 */
export const findInvalid = (subjects, { title = false } = {}) =>
  subjects
    .map((s) => s.trim())
    .filter((s) => s && !(!title && GITHUB_GENERATED.test(s)) && !isConventional(s));

const main = () => {
  const args = process.argv.slice(2);
  const title = args[0] === '--title';
  if (title) args.shift();
  const subjects = (args.length > 0 ? args : readFileSync(0, 'utf-8').split('\n')).filter((s) =>
    s.trim()
  );
  // Nothing to check usually means fetching the subjects failed: fail rather than pass.
  if (subjects.length === 0) {
    console.error('No subjects to check.');
    process.exitCode = 1;
    return;
  }
  const invalid = findInvalid(subjects, { title });
  if (invalid.length === 0) {
    console.log(`All ${subjects.length} checked subjects are conventional.`);
    return;
  }
  for (const subject of invalid) console.error(`Not a conventional commit: ${subject}`);
  console.error(
    `\nExpected "<type>[(scope)][!]: <description>", where type is one of: ${TYPES.join(', ')}.` +
      '\nSee https://www.conventionalcommits.org/en/v1.0.0/'
  );
  process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
