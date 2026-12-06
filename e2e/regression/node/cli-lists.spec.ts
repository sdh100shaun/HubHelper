import { expect, test } from '@playwright/test';
import { createSandbox } from './cli-helper.js';

test.describe('list commands', () => {
  test('show with no lists explains how to create one', () => {
    const sb = createSandbox();
    const r = sb.run(['list', 'show']);
    sb.cleanup();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('No lists found');
  });

  test('full lifecycle: create, add, show, repos, remove, delete', () => {
    const sb = createSandbox();
    try {
      expect(sb.run(['list', 'create', 'core', '-d', 'Core repos']).stdout).toContain(
        "Created list 'core'"
      );
      expect(sb.run(['list', 'add', 'core', 'acme/api']).stdout).toContain(
        "Added acme/api to list 'core'"
      );
      sb.run(['list', 'add', 'core', 'acme/web']);

      const show = sb.run(['list', 'show']).stdout;
      expect(show).toContain('core (2 repos)');
      expect(show).toContain('Core repos');

      const repos = sb.run(['list', 'repos', 'core']).stdout;
      expect(repos).toContain('acme/api');
      expect(repos).toContain('acme/web');

      expect(sb.run(['list', 'remove', 'core', 'acme/api']).stdout).toContain(
        "Removed acme/api from list 'core'"
      );
      expect(sb.run(['list', 'repos', 'core']).stdout).not.toContain('acme/api');

      expect(sb.run(['list', 'delete', 'core']).stdout).toContain("Deleted list 'core'");
      expect(sb.run(['list', 'show']).stdout).toContain('No lists found');
    } finally {
      sb.cleanup();
    }
  });

  test('empty list reports (empty)', () => {
    const sb = createSandbox();
    sb.run(['list', 'create', 'empty']);
    const r = sb.run(['list', 'repos', 'empty']);
    sb.cleanup();
    expect(r.stdout).toContain('(empty)');
  });

  test('duplicate list is rejected', () => {
    const sb = createSandbox();
    sb.run(['list', 'create', 'dup']);
    const r = sb.run(['list', 'create', 'dup']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("List 'dup' already exists");
  });

  test('invalid repository format is rejected', () => {
    const sb = createSandbox();
    sb.run(['list', 'create', 'l']);
    const r = sb.run(['list', 'add', 'l', 'not-a-repo']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Invalid repository format: not-a-repo. Expected: org/repo');
  });

  for (const sub of [
    ['repos', 'missing'],
    ['delete', 'missing'],
  ]) {
    test(`list ${sub[0]} on unknown list fails`, () => {
      const sb = createSandbox();
      const r = sb.run(['list', ...sub]);
      sb.cleanup();
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("List 'missing' not found");
    });
  }

  test('lists are isolated per working directory', () => {
    const a = createSandbox();
    const b = createSandbox();
    a.run(['list', 'create', 'only-a']);
    // Same HOME, different working directory: lists must not follow HOME.
    const r = b.run(['list', 'show'], { HOME: a.dir });
    a.cleanup();
    b.cleanup();
    expect(r.stdout).toContain('No lists found');
  });
});
