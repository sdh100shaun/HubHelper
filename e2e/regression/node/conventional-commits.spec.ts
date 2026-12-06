import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { findInvalid, isConventional } from '../../../scripts/check-conventional-commits.mjs';

const SCRIPT = resolve(import.meta.dirname, '../../../scripts/check-conventional-commits.mjs');

test.describe('conventional commit check', () => {
  for (const subject of [
    'feat(webhooks): add core event handler',
    'fix: handle expired tokens',
    'build(deps)!: require Node.js 24',
    'chore(deps-dev): bump the minor-and-patch group with 2 updates',
    'docs(gh-aw): explain the weekly run',
    'security: redact webhook URLs',
  ]) {
    test(`accepts "${subject}"`, () => {
      expect(isConventional(subject)).toBe(true);
    });
  }

  for (const subject of [
    'Feat/regression tests',
    'feature: add a thing',
    'feat add a thing',
    'feat:',
    'feat: ',
    'FEAT: shouting',
    'feat(): empty scope',
    'chore(deps)(deps): double scope',
    'update readme',
  ]) {
    test(`rejects "${subject}"`, () => {
      expect(isConventional(subject)).toBe(false);
    });
  }

  test('skips subjects GitHub and Copilot generate, and blank lines', () => {
    expect(
      findInvalid([
        "Merge branch 'main' into feature",
        'Merge pull request #1 from owner/branch',
        'Revert "feat: add a thing"',
        'Apply suggestion from code review',
        'Apply suggestions from code review',
        'Update src/index.ts',
        'Update getting-started.md',
        'Initial plan',
        'Potential fix for pull request finding',
        'Potential fix for code scanning alert no. 3: Incomplete URL sanitization',
        '',
        'fix: real change',
      ])
    ).toEqual([]);
  });

  test('only exact generated subjects are skipped', () => {
    const lookalikes = [
      'Apply suggestions from code review to the parser',
      'Merge stuff',
      'Update the readme',
      'Initial plan for the parser',
    ];
    expect(findInvalid(lookalikes)).toEqual(lookalikes);
  });

  test('a pull request title gets no exemptions for generated subjects', () => {
    const generated = [
      "Merge branch 'main' into feature",
      'Apply suggestions from code review',
      'Revert "feat: add a thing"',
      'Update src/index.ts',
      'Initial plan',
    ];
    expect(findInvalid(generated, { title: true })).toEqual(generated);
    expect(findInvalid(['revert: feat: add a thing'], { title: true })).toEqual([]);
  });

  test('the CLI checks a title with --title', () => {
    const r = spawnSync(
      process.execPath,
      [SCRIPT, '--title', 'Apply suggestions from code review'],
      {
        encoding: 'utf-8',
      }
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Not a conventional commit: Apply suggestions from code review');
  });

  test('the CLI fails when there is nothing to check', () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf-8', input: '\n' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('No subjects to check.');
  });

  test('the CLI lists every failing subject and exits 1', () => {
    const r = spawnSync(process.execPath, [SCRIPT, 'fix: ok', 'Feat/regression tests', 'oops'], {
      encoding: 'utf-8',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Not a conventional commit: Feat/regression tests');
    expect(r.stderr).toContain('Not a conventional commit: oops');
    expect(r.stderr).not.toContain('fix: ok');
  });

  test('the CLI reads subjects from stdin and passes conventional ones', () => {
    const r = spawnSync(process.execPath, [SCRIPT], {
      encoding: 'utf-8',
      input: 'feat: one\nfix(api): two\n',
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Checked 2 subjects');
  });
});
