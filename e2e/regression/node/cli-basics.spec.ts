import { expect, test } from '@playwright/test';
import { createSandbox } from './cli-helper.js';

test.describe('CLI basics', () => {
  test('--version prints the package version', () => {
    const sb = createSandbox();
    const r = sb.run(['--version']);
    sb.cleanup();
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  test('--help lists every top-level command', () => {
    const sb = createSandbox();
    const r = sb.run(['--help']);
    sb.cleanup();
    expect(r.code).toBe(0);
    for (const cmd of [
      'analyze',
      'check-repo',
      'watch',
      'query',
      'list',
      'report',
      'stream',
      'author-policy',
      'copilot',
    ]) {
      expect(r.stdout).toMatch(new RegExp(`^\\s+${cmd}\\b`, 'm'));
    }
  });

  const helpOptions: Record<string, string[]> = {
    analyze: [
      '--org',
      '--token',
      '--days',
      '--json',
      '--html',
      '--markdown',
      '--sarif',
      '--compliance',
      '--no-ai',
      '--ai-explain',
      '--ai-summary',
      '--ai-model',
      '--legacy',
    ],
    watch: ['--org', '--interval', '--days', '--once', '--reset', '--no-ai', '--verbose'],
    query: ['--org', '--from', '--days', '--interactive'],
    report: ['--org', '--format', '--output'],
    stream: ['--org', '--interval', '--min-severity', '--show-compliant', '--verbose'],
    'author-policy': ['--save', '--output-dir', '--ai-model'],
    'check-repo': ['--token', '--days'],
  };

  for (const [cmd, options] of Object.entries(helpOptions)) {
    test(`${cmd} --help documents its options`, () => {
      const sb = createSandbox();
      const r = sb.run([cmd, '--help']);
      sb.cleanup();
      expect(r.code).toBe(0);
      for (const o of options) {
        expect(r.stdout).toContain(o);
      }
    });
  }

  test('unknown command exits 1 with an error', () => {
    const sb = createSandbox();
    const r = sb.run(['bogus']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown command 'bogus'");
  });

  test('analyze without credentials fails fast without network access', () => {
    const sb = createSandbox();
    const r = sb.run(['analyze']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.output).toContain('No GitHub credentials found');
  });
});
